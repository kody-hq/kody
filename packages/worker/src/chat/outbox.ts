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
		case 'edit':
			return []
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
		const json = JSON.stringify(
			notice.channel === 'automation'
				? {
						...notice,
						data: { emittedAt: new Date().toISOString(), ...notice.data },
					}
				: notice,
		)
		// Older publishers acknowledge these rows without delivering the bot
		// recipients or callout marker. Keep the whole batch out of their reach.
		// The ordinary message or stream notice precedes it in this transaction.
		if (
			notice.channel === 'automation' &&
			(notice.data.recipientActors?.length || notice.data.media?.has_callout)
		) {
			this.sql.exec(
				'INSERT INTO routed_outbox(after_id,notice) SELECT max(id),? FROM outbox',
				json,
			)
		} else this.sql.exec('INSERT INTO outbox(notice) VALUES(?)', json)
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
			| 'recipientUserIds'
			| 'recipientActors'
			| 'media'
			| 'threadId'
			| 'emittedAt'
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
				// One router may serve multiple separately signed-in agents.
				// A cursor filter avoids starting that package for every cue.
				media:
					type === 'transcript' &&
					event.type === 'media' &&
					event.botMentions?.length &&
					media
						? { ...media, has_callout: true }
						: media,
				threadId,
				emittedAt: event.at,
			})
		if (
			event.type === 'message' ||
			(event.type === 'media' && event.botMentions)
		) {
			// Account mentions already reach that person's subscriptions. Keep
			// bot-only recipients scoped to the resolved actor, even across chunks.
			const people = new Set(targets)
			const bots = event.botMentions?.length
				? this.sql
						.exec<{ actorId: string; userId: string }>(
							`SELECT id AS actorId,user_id AS userId FROM participants
							 WHERE id IN (SELECT value FROM json_each(?))`,
							JSON.stringify(
								event.botMentions.map((bot) => bot.participant_id),
							),
						)
						.toArray()
						.filter(({ userId }) => !people.has(userId))
				: []
			for (const recipients of chunkArray([...people, ...bots], 100)) {
				const users = recipients.filter((r) => typeof r === 'string')
				const actors = recipients.filter((r) => typeof r !== 'string')
				this.queue(viewer, event.sequence, 'mention', {
					media,
					recipientUserIds: users.length ? users : undefined,
					recipientActors: actors.length ? actors : undefined,
					emittedAt: event.at,
					threadId,
				})
			}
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
		return (
			this.sql
				.exec(
					'SELECT 1 FROM outbox UNION ALL SELECT 1 FROM routed_outbox LIMIT 1',
				)
				.toArray().length > 0
		)
	}

	hasRoutedNotices() {
		return (
			this.sql.exec('SELECT 1 FROM routed_outbox LIMIT 1').toArray().length > 0
		)
	}

	// Look only at the first batch. A ready notice beyond it needs a
	// prompt continuation, even if the first batch is waiting on receipts.
	nextDelivery(now: number) {
		if (this.hasRoutedNotices()) return now + 100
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
			// Merge both in commit order without reading the backlog into memory.
			// A routed row follows its original position even after the ordinary
			// row has been handed off. The two queues share one delivery budget.
			const page = this.sql
				.exec<{ id: number; routedId: number; notice: string }>(
					`SELECT id,0 AS routedId,notice FROM outbox
					 WHERE coalesce(json_extract(notice,'$.notBefore'),0)<=?
					 UNION ALL SELECT after_id,id,notice FROM routed_outbox
					 ORDER BY 1,2 LIMIT ?`,
					now,
					remaining,
				)
				.toArray()
			if (!page.length) break
			remaining -= page.length
			for (const { id, routedId, notice } of page) {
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
				if (routedId)
					this.sql.exec('DELETE FROM routed_outbox WHERE id=?', routedId)
				else this.sql.exec('DELETE FROM outbox WHERE id=?', id)
			}
		}
	}
}
