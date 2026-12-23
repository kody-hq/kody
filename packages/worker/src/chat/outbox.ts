import {
	chatTranscriptType,
	type ChatNoticeType,
} from '#universal/chat-protocol.ts'
import type { ChatEvent } from '#universal/kody-chat.ts'
import type { ChatPublisher, ChatViewer } from './access.ts'
import type { dispatchChatNotice } from './notifications.ts'
import type { deliverChatAlerts } from './mentions.ts'
import { ChatInbox } from './inbox.ts'
import { chunkArray } from '@kody-internal/shared/chunk.ts'

type PendingNotice =
	| {
			channel: 'automation'
			data: Omit<Parameters<typeof dispatchChatNotice>[0], 'env'>
	  }
	| {
			channel: 'browser'
			notBefore?: number
			data: Omit<Parameters<typeof deliverChatAlerts>[0], 'env'>
	  }

const topics = {
	join: 'joined',
	leave: 'left',
	invite: 'invited',
	create: 'created',
	delete: 'deleted',
	pause: 'paused',
	resume: 'resumed',
	stop: 'stopped',
	allow: 'allowed',
} as const

/** A message with a file, a reply and a question can match multiple subscriptions. */
export function chatTopics(event: ChatEvent): Array<ChatNoticeType> {
	switch (event.type) {
		case 'message': {
			const types: Array<ChatNoticeType> = ['message']
			if (event.attachments.length) types.push('attachment')
			if (event.question) types.push('question')
			if (event.question?.approval) types.push('approval')
			if (event.replyTo) types.push('reply')
			if (event.threadId) types.push('thread')
			return types
		}
		case 'media':
			if (event.archive) return ['imported']
			if (event.mediaType === chatTranscriptType)
				return ['stream', 'transcript']
			return /^(audio|video)\//i.test(event.mediaType ?? '')
				? ['stream', 'media']
				: ['stream']
		case 'control':
			return [topics[event.action]]
		default:
			return [event.type]
	}
}

export class ChatOutbox {
	private readonly sql: SqlStorage
	private readonly inbox: ChatInbox
	constructor(sql: SqlStorage, inbox = new ChatInbox(sql)) {
		this.sql = sql
		this.inbox = inbox
	}

	private insert(notice: PendingNotice) {
		this.sql.exec(
			'INSERT INTO outbox(notice) VALUES(?)',
			JSON.stringify(
				notice.channel === 'automation'
					? {
							...notice,
							data: { emittedAt: new Date().toISOString(), ...notice.data },
						}
					: notice,
			),
		)
	}

	/** Save only the delivery coordinates needed for a later offline transition. */
	online(viewer: ChatViewer) {
		const { orgId, room, actor, packageId, resourceEventDepth, directUserIds } =
			viewer
		const data = {
			orgId,
			roomId: room.id,
			actorId: actor.id,
			packageId,
			resourceEventDepth,
			directUserIds,
			type: 'presence' as const,
			sequence: Date.now(),
		}
		if (
			this.sql.exec(
				'INSERT OR IGNORE INTO presence(actor,routing) VALUES(?,?)',
				actor.id,
				JSON.stringify(data),
			).rowsWritten === 0
		)
			return false
		this.insert({ channel: 'automation', data })
		return true
	}

	offline(actorId: string) {
		const row = this.sql
			.exec<{ routing: string }>(
				'DELETE FROM presence WHERE actor=? RETURNING routing',
				actorId,
			)
			.toArray()[0]
		if (!row) return false
		const data = JSON.parse(row.routing) as Extract<
			PendingNotice,
			{ channel: 'automation' }
		>['data']
		this.insert({
			channel: 'automation',
			data: { ...data, sequence: Math.max(Date.now(), data.sequence + 1) },
		})
		return true
	}

	activity(viewer: ChatViewer, now: number, threadId?: number) {
		this.queue(viewer, now, 'activity', { threadId })
	}

	private queue(
		viewer: ChatPublisher,
		sequence: number,
		type: ChatNoticeType,
		routing: Pick<
			Parameters<typeof dispatchChatNotice>[0],
			'recipientUserIds' | 'media' | 'threadId' | 'emittedAt'
		> = {},
	) {
		const { orgId, room, actor, packageId, resourceEventDepth, directUserIds } =
			viewer
		this.insert({
			channel: 'automation',
			data: {
				orgId,
				roomId: room.id,
				type,
				sequence,
				actorId: actor.id,
				packageId,
				resourceEventDepth,
				directUserIds,
				// The object may be purged before the queue delivers the tombstone.
				// Its final exclusion list stays internal, just like the DM audience.
				...(type === 'deleted' && {
					stoppedActorIds: this.sql
						.exec<{ id: string }>(
							"SELECT id FROM participants WHERE state='stopped'",
						)
						.toArray()
						.map((row) => row.id),
				}),
				...routing,
			},
		})
	}

	post(
		viewer: ChatPublisher,
		event: ChatEvent,
		targets: Array<string>,
		alerts: { targeted: Array<string>; all: Array<string> },
	) {
		const { orgId, room } = viewer
		const threadId = event.type === 'control' ? undefined : event.threadId
		const media =
			event.type === 'media'
				? {
						media_type: event.mediaType,
						...(event.sourceStreamId && {
							source_stream_id: event.sourceStreamId,
						}),
						stream_id: event.streamId,
						part_index: event.index,
						final: event.final,
						interrupted: event.interrupted ?? false,
					}
				: undefined
		for (const type of chatTopics(event))
			this.queue(viewer, event.sequence, type, {
				media,
				threadId,
				emittedAt: event.at,
			})
		if (event.type === 'message') {
			for (const recipients of chunkArray(targets, 100))
				this.queue(viewer, event.sequence, 'mention', {
					recipientUserIds: recipients,
					emittedAt: event.at,
					threadId,
				})
		}
		// A question can also mention other people. Only the account recorded
		// by the room can answer, even if the original handle changes owners.
		const question = event.type === 'message' ? event.question : null
		const addressee =
			question && alerts.targeted.length
				? this.sql
						.exec<{ person: string }>(
							'SELECT person FROM questions WHERE target=?',
							event.sequence,
						)
						.toArray()[0]?.person
				: undefined
		for (const [people, reason] of [
			[alerts.targeted, event.type === 'control' ? 'invite' : 'mention'],
			[alerts.all, 'message'],
		] as const) {
			for (const recipientUserIds of chunkArray(people, 100)) {
				this.insert({
					channel: 'browser',
					// Let a focused reader's receipt arrive before notifying their devices.
					// This timestamp survives a room restart. Automation is always eligible.
					notBefore: Date.now() + 2000,
					data: {
						orgId,
						orgSlug: room.orgSlug,
						roomId: room.id,
						sequence: event.sequence,
						threadId,
						...(question &&
							addressee &&
							recipientUserIds.includes(addressee) && {
								question: {
									userId: addressee,
									approval: question.approval === true,
								},
							}),
						recipientUserIds,
						reason,
					},
				})
			}
		}
	}

	pending() {
		return this.sql.exec('SELECT 1 FROM outbox LIMIT 1').toArray().length > 0
	}

	// Look only at the first batch. A ready notice beyond it needs a
	// prompt continuation, even if the first batch is waiting on receipts.
	nextDelivery(now: number) {
		const rows = this.sql
			.exec<{ ready: number }>(
				`SELECT coalesce(json_extract(notice,'$.notBefore'),0) AS ready FROM outbox ORDER BY id LIMIT 33`,
			)
			.toArray()
		if (!rows.length) return null
		return rows.length > 32
			? now + 100
			: Math.max(now + 100, Math.min(...rows.map((row) => row.ready)))
	}

	/** Delivery is at least once. Subscription keys include topic, actor, room and cursor. */
	async flush(env: Env, now = Date.now()) {
		// New commands can commit while a queue write is in flight. Pick up
		// those notices without waiting for the retry alarm, within one budget.
		let remaining = 32
		while (remaining > 0) {
			const page = this.sql
				.exec<{ id: number; notice: string }>(
					`SELECT id,notice FROM outbox WHERE coalesce(json_extract(notice,'$.notBefore'),0)<=? ORDER BY id LIMIT ?`,
					env.VAPID_PRIVATE_KEY?.trim() ? now : Number.MAX_SAFE_INTEGER,
					remaining,
				)
				.toArray()
			if (!page.length) break
			remaining -= page.length
			for (const { id, notice } of page) {
				const item = JSON.parse(notice) as PendingNotice
				if (item.channel === 'automation') {
					const { dispatchChatNotice } = await import('./notifications.ts')
					await dispatchChatNotice({ env, ...item.data })
				} else {
					const { deliverChatAlerts } = await import('./mentions.ts')
					await deliverChatAlerts({ env, ...item.data }, (person) =>
						this.inbox.acceptsPush(
							person,
							item.data.sequence,
							item.data.reason === 'message',
						),
					)
				}
				this.sql.exec('DELETE FROM outbox WHERE id=?', id)
			}
		}
	}
}
