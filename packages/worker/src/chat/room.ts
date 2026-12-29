import {
	meterNamedWrites,
	withWriteAttribution,
} from '#worker/usage/write-scope.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { DurableObject } from 'cloudflare:workers'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	isMcpCallerError,
	McpCallerError,
} from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { ChatRoomGlance } from '#universal/chat-inbox.ts'
import type { ChatUploadInput } from '#universal/chat-protocol.ts'
import type { ChatSnapshot, ChatEvent } from '#universal/kody-chat.ts'
import {
	canReceiveChat,
	livePermissions,
	type ChatViewer,
	type ChatSession,
} from './access.ts'
import { archiveChat } from './archive.ts'
import { attachChatAvatars } from './avatars.ts'
import {
	ChatHistory,
	recordedEvent,
	visibleChatEvent,
	type RoomRead,
} from './history.ts'
import { ChatMembers } from './participants.ts'
import { orphanedChatHolds } from './hold-recovery.ts'
import { ChatCommands, type RoomCommand, type Recipients } from './commands.ts'
import { ChatMediaStore } from './media.ts'
import { ChatLive } from './live.ts'

type Scope = { orgId: OwnerId; roomId: string }
type ResolveTargets = () => Promise<Recipients | { error: string }>
const retryMs = 5_000

/** Preserve caller-correctable refusals across the Durable Object RPC boundary. */
async function callerResult<T>(viewer: ChatViewer, run: () => Promise<T> | T) {
	try {
		return {
			ok: true as const,
			value: await withWriteAttribution({ actorUserId: viewer.userId }, run),
		}
	} catch (error) {
		if (!isMcpCallerError(error) || !(error instanceof Error)) throw error
		return { ok: false as const, message: error.message }
	}
}

/** Each room owns its sequence, projections, file claims and durable delivery
 * intents. No network I/O occurs inside a message transaction. */
export class ChatRoom extends DurableObject<Env> {
	private readonly history: ChatHistory
	private readonly members: ChatMembers
	private readonly live: ChatLive
	private media?: ChatMediaStore
	private scope?: Scope
	private mediaQueue: Promise<unknown> = Promise.resolve()
	private accessQueue: Promise<unknown> = Promise.resolve()
	private checkingHolds?: Promise<void>
	private delivering?: Promise<void>
	private purging?: Promise<void>
	private waiters = new Map<() => void, string | undefined>()

	constructor(original: DurableObjectState, env: Env) {
		super(original, env)
		const ctx = meterNamedWrites(this.ctx, env, 'ChatRoom')
		this.ctx = ctx
		this.history = new ChatHistory(ctx.storage.sql)
		this.members = new ChatMembers(ctx.storage.sql)
		this.live = new ChatLive(ctx, env, this.history, this.members)
		this.scope = this.history.sql
			.exec<Scope>('SELECT org_id AS orgId,room_id AS roomId FROM room')
			.toArray()[0]
		// A previous publisher may have consumed the retry alarm while it
		// drained ordinary notices. Resume on the first wake after recovery.
		if (this.scope && this.history.outbox.hasRoutedNotices())
			ctx.blockConcurrencyWhile(() => this.schedule())
	}

	private bind({ orgId, roomId }: Scope) {
		if (this.purging) throw new McpCallerError('This room has been deleted.')
		if (!this.scope) {
			const expected = this.env.CHAT_ROOM.idFromName(
				`${orgId}:chat:${roomId}:v1`,
			)
			if (!this.ctx.id.equals(expected))
				throw new Error('Chat room namespace mismatch.')
			this.history.sql.exec(
				'INSERT INTO room(singleton,org_id,room_id) VALUES(1,?,?)',
				orgId,
				roomId,
			)
			this.scope = { orgId, roomId }
		}
		if (this.scope.orgId !== orgId || this.scope.roomId !== roomId)
			throw new Error('Chat room scope mismatch.')
		return (this.media ??= new ChatMediaStore(
			this.env,
			this.ctx.storage,
			orgId,
			roomId,
		))
	}

	private files(viewer: ChatViewer) {
		return this.bind({ orgId: viewer.orgId, roomId: viewer.room.id })
	}

	private serializeMedia<T>(run: () => Promise<T>) {
		const next = this.mediaQueue.then(run)
		// The caller awaits next and receives its failure. Keep only the queue usable for the following operation.
		this.mediaQueue = next.catch(() => {})
		return next
	}

	// Only access changes queue behind a cross-store grant. Messages and reads
	// stay independent. A stopped manager never gets to start the grant callback.
	private serializeAccess<T>(run: () => Promise<T>) {
		const next = this.accessQueue.then(run)
		// The caller receives next's failure. Keep later controls usable after a refusal.
		this.accessQueue = next.catch(() => {})
		return next
	}

	private async schedule(at = Date.now() + retryMs) {
		const current = await this.ctx.storage.getAlarm()
		if (current === null || current > at) await this.ctx.storage.setAlarm(at)
	}

	// Serialize against placing, releasing and replacing a hold. Read callers
	// share the check. No D1 work on the ordinary unpaused publishing path.
	private recoverHolds() {
		return (this.checkingHolds ??= this.serializeAccess(async () => {
			if (!this.scope || this.purging || this.members.state === 'deleted')
				return
			// A stop for another actor can precede the hold blocking this request.
			// Walk every page, checking a person with many live stops just once.
			const retained = new Set<string>()
			let after = 0
			for (;;) {
				const page = this.members.holdBatch(after)
				const last = page.at(-1)
				if (!last) return
				after = last.id
				const batch = page.filter((row) => !retained.has(row.person))
				if (!batch.length) continue
				const recovery = await orphanedChatHolds(this.env, this.scope, batch)
				for (const row of batch)
					if (!recovery?.ids.includes(row.id)) retained.add(row.person)
				if (!recovery) continue
				await this.schedule()
				const before = this.history.head
				const commands = new ChatCommands(
					this.history,
					this.members,
					this.bind(this.scope),
				)
				this.ctx.storage.transactionSync(() =>
					commands.releaseOrphans(recovery.publisher, recovery.ids),
				)
				if (before !== this.history.head) this.publish(before)
			}
		})
			.catch((error) => reportHandledError('chat-hold-recovery', error))
			.finally(() => {
				this.checkingHolds = undefined
			}))
	}

	private async flush() {
		if (this.delivering) return this.delivering
		if (!this.scope || this.purging || !this.history.outbox.pending()) return
		this.delivering = this.history.outbox.flush(this.env).finally(() => {
			this.delivering = undefined
		})
		await this.delivering
		// A successful full batch should continue promptly. A failed handoff
		// leaves its notice for the slower, pre-commit retry alarm.
		if (!this.purging) {
			const next = this.history.outbox.nextDelivery(Date.now())
			if (next !== null) await this.schedule(next)
		}
	}

	private deliver() {
		// A drain can pick up other viewers' notices while delivery is pending.
		this.ctx.waitUntil(
			withWriteAttribution({}, () => this.flush()).catch((error) =>
				reportHandledError('chat-outbox', error),
			),
		)
	}

	private wake(events?: Array<ChatEvent>) {
		for (const [finish, stream] of this.waiters)
			if (
				!stream ||
				!events ||
				events.some((e) => e.type === 'media' && e.streamId === stream)
			)
				finish()
	}

	private wait(ms: number, stream?: string) {
		if (this.waiters.size >= 512)
			throw new McpCallerError('This room is busy. Retry from the same cursor.')
		return new Promise<void>((resolve) => {
			const finish = () => {
				this.waiters.delete(finish)
				clearTimeout(timer)
				resolve()
			}
			const timer = setTimeout(finish, ms)
			this.waiters.set(finish, stream)
		})
	}

	// The room only signals a change. Each browser reads its own authorized
	// projection, including unread counts and any access changes.
	private notifyInboxes(extra: Array<string> = [], only?: string) {
		if (!this.scope) return
		const { orgId, roomId } = this.scope
		// A read receipt changes the preview without advancing the message cursor.
		const kv = this.ctx.storage.kv
		this.ctx.storage.kv.put(
			'inboxRevision',
			(kv.get<number>('inboxRevision') ?? 0) + 1,
		)
		const watchers = this.history.sql
			.exec<{ person: string }>(
				'SELECT person FROM inbox_watchers WHERE expires>?' +
					(only ? ' AND person=?' : ''),
				Date.now(),
				...(only ? [only] : []),
			)
			.toArray()
		const people = new Set([...extra, ...watchers.map((row) => row.person)])
		if (!people.size) return
		this.ctx.waitUntil(
			mapWithConcurrency([...people], 8, async (person) => {
				try {
					await this.env.DESKTOP_ALERTS.getByName(person).inboxChanged(
						orgId,
						roomId,
					)
				} catch (error) {
					reportHandledError('chat-inbox-notify', error)
				}
			}),
		)
	}

	private publish(
		before: number,
		presence = false,
		newReaders: Array<string> = [],
	) {
		const events: Array<ChatEvent> = []
		const head = this.history.head
		for (let i = before + 1; i <= head; i++) events.push(this.history.event(i))
		if (events.length) this.wake(events)
		if (events.some((e) => e.type !== 'media' || e.final))
			this.notifyInboxes(newReaders)
		this.live.broadcast(
			events,
			presence || events.some((e) => e.type === 'control'),
		)
		this.deliver()
	}

	private async archive() {
		if (!this.scope) return
		const { orgId, roomId } = this.scope
		const { deleted_by } = this.history.sql
			.exec<{ deleted_by: string | null }>('SELECT deleted_by FROM room')
			.one()
		if (deleted_by) await archiveChat(this.env, orgId, roomId, deleted_by)
	}

	async command(
		viewer: ChatViewer,
		input: RoomCommand,
		targets: Recipients | ResolveTargets = {},
	) {
		const run = () =>
			callerResult(viewer, async () => {
				const files = this.files(viewer)
				if (
					input.type !== 'invite' &&
					input.type !== 'delete' &&
					input.type !== 'control' &&
					input.type !== 'seen' &&
					input.type !== 'subscribe' &&
					this.members.hasHolds(viewer.actor.id)
				)
					await this.recoverHolds()
				const commands = new ChatCommands(this.history, this.members, files)
				let recipients: Recipients
				if (input.type === 'invite') {
					this.members.check(viewer)
					if (
						!viewer.room.canManage ||
						viewer.room.kind !== 'room' ||
						typeof targets !== 'function'
					)
						throw new McpCallerError(
							'Only a room manager can invite people to a shared room.',
						)
				}
				if (typeof targets === 'function') {
					if (input.type === 'send') {
						this.members.check(viewer, true)
						const prior = commands.sent(viewer, input)
						if (prior) return { event: prior }
					} else if (input.type !== 'invite')
						throw new Error('Unexpected recipient callback.')
					const result = await targets()
					if ('error' in result) {
						// Another copy may have committed during recipient lookup.
						if (input.type === 'send') {
							this.members.check(viewer, true)
							const prior = commands.sent(viewer, input)
							if (prior) return { event: prior }
						}
						throw new McpCallerError(result.error)
					}
					recipients = result
				} else recipients = targets
				// Arm after any grant I/O, immediately before the transaction, so
				// eviction between commit and notice delivery cannot lose the retry.
				if (input.type !== 'subscribe' && input.type !== 'seen')
					await this.schedule()
				const before = this.history.head
				let presence = input.type === 'activity'
				const result = this.ctx.storage.transactionSync(() => {
					const receipt = commands.apply(viewer, input, recipients)
					const event = 'event' in receipt ? receipt.event : undefined
					if (
						event &&
						event.sequence > before &&
						(event.type === 'message' || event.type === 'answer')
					)
						presence = this.members.clearActivity(
							viewer.actor.id,
							event.threadId,
						)
					presence ||= commands.rosterChanged
					return receipt
				})
				if (input.type === 'seen' || input.type === 'subscribe')
					this.notifyInboxes([], viewer.userId)
				if (input.type === 'delete') {
					this.notifyInboxes()
					this.wake()
					this.live.close()
					await this.archive()
					this.deliver()
				} else {
					if (
						input.type === 'control' &&
						(input.action === 'stop' || input.action === 'leave')
					) {
						const id =
							input.action === 'leave' ? viewer.actor.id : input.participant_id!
						this.live.close(id)
						this.history.outbox.offline(id)
					}
					if (presence || this.history.head !== before)
						this.publish(
							before,
							presence,
							input.type === 'invite' && recipients.invitee
								? [recipients.invitee]
								: input.type === 'create'
									? [viewer.userId, ...(viewer.directUserIds ?? [])]
									: [],
						)
				}
				return result
			})
		if (
			input.type === 'invite' ||
			input.type === 'delete' ||
			(input.type === 'control' &&
				(input.action === 'stop' ||
					input.action === 'allow' ||
					input.action === 'pause' ||
					input.action === 'resume'))
		)
			return this.serializeAccess(run)
		return run()
	}

	private async reauthorize(viewer: ChatViewer, proof?: ChatSession) {
		if (
			!proof ||
			proof.request.actor?.userId !== viewer.userId ||
			proof.request.org.id !== viewer.orgId ||
			!this.scope ||
			this.purging ||
			!(await canReceiveChat(
				this.env,
				proof,
				viewer.room.id,
				livePermissions(viewer),
			))
		)
			throw new McpCallerError('Chat access expired. Sign in again.')
	}

	async read(viewer: ChatViewer, input: RoomRead, proof?: ChatSession) {
		return callerResult(viewer, async (): Promise<ChatSnapshot> => {
			this.files(viewer)
			if (this.members.hasHolds()) await this.recoverHolds()
			const member = this.members.check(viewer)
			if (
				(input.after !== undefined && input.before !== undefined) ||
				(input.wait_ms && input.after === undefined)
			)
				throw new McpCallerError(
					'Choose after or before. Waiting requires an after cursor.',
				)
			if (input.after !== undefined && input.after > this.history.head)
				throw new McpCallerError('The cursor is beyond the end of this room.')
			// An opt-in heartbeat can extend an existing lease, never join a
			// passive reader or undo an explicit leave.
			if (
				input.presence &&
				viewer.room.actions.includes('presence') &&
				member?.state === 'joined'
			) {
				await this.schedule()
				const before = this.history.head
				const changed = this.ctx.storage.transactionSync(() => {
					return (
						this.members.renew(viewer, Date.now()) &&
						this.history.outbox.online(viewer)
					)
				})
				if (changed) this.publish(before, true)
			}
			if (proof && input.wait_ms && input.after === this.history.head) {
				await this.wait(input.wait_ms)
				await this.reauthorize(viewer, proof)
			}
			this.members.check(viewer)
			const page = this.history.page(input, viewer)
			if (!viewer.room.actions.includes('read_stream')) {
				page.events = page.events.map((event) =>
					visibleChatEvent(viewer, event),
				)
				if (page.threadRoot?.type === 'media') {
					const root = visibleChatEvent(viewer, page.threadRoot)
					if (root.type === 'media') page.threadRoot = root
				}
			}
			const snapshot: ChatSnapshot = {
				...page,
				room: viewer.room,
				self: this.members.actor(viewer.actor),
				teamSlugs: [],
				paused: this.members.state === 'paused',
				canResume: this.members.canResume(viewer),
				activeStreams: viewer.room.actions.includes('read_stream')
					? this.history.activeStreams()
					: [],
				participants: this.members.list(
					viewer,
					this.live.connected(),
					Date.now(),
				),
				trustedActorIds: this.members.trusted(viewer),
				notificationMode: this.history.inbox.preference(viewer).mode,
				unreadCount: this.history.inbox.unread(viewer),
			}
			if (input.transcript && viewer.actor.kind === 'human')
				await attachChatAvatars(
					this.env.APP_DB,
					this.history.sql,
					viewer.userId,
					snapshot,
				)
			return snapshot
		})
	}

	async noticeRecipients(
		scope: Scope,
		actorIds: Array<string>,
		cursor: number,
		presence: boolean,
	) {
		if (!this.scope || this.purging || this.members.state === 'deleted')
			return []
		this.bind(scope)
		return this.members.noticeRecipients(actorIds, cursor, presence)
	}

	async unread(viewer: ChatViewer) {
		if (!this.scope || this.purging || this.members.state === 'deleted')
			return 0
		this.files(viewer)
		try {
			this.members.check(viewer)
			return this.history.inbox.unread(viewer)
		} catch (error) {
			if (isMcpCallerError(error)) return 0
			throw error
		}
	}

	/** One line for an inbox: what is new, and the newest message. Does not mark messages read. */
	async glance(viewer: ChatViewer): Promise<ChatRoomGlance> {
		const nothing = { unreadCount: 0, latest: null }
		if (!this.scope || this.purging || this.members.state === 'deleted')
			return nothing
		this.files(viewer)
		try {
			this.members.check(viewer)
			// A bounded lease survives hibernation. Reads renew it, so abandoned
			// tabs and former members stop generating work.
			const now = Date.now()
			this.history.sql.exec('DELETE FROM inbox_watchers WHERE expires<=?', now)
			this.history.sql.exec(
				'INSERT INTO inbox_watchers(person,expires) VALUES(?,?) ON CONFLICT(person) DO UPDATE SET expires=excluded.expires WHERE inbox_watchers.expires<?',
				viewer.userId,
				now + 90_000,
				now + 50_000,
			)
			// Joins and pauses share the feed. Look a little past them.
			const { events } = this.history.page({ limit: 10, transcript: true })
			const message = events.findLast((event) => event.type === 'message')
			return {
				inboxRevision: this.ctx.storage.kv.get<number>('inboxRevision') ?? 0,
				cursor: this.history.head,
				notificationMode: this.history.inbox.preference(viewer).mode,
				unreadCount: this.history.inbox.unread(viewer),
				latest: message
					? {
							at: message.at,
							author: message.actor.name,
							mine: message.actor.id === viewer.actor.id,
							text: message.deleted
								? 'Message deleted'
								: (message.text || message.attachments[0]?.name || '').slice(
										0,
										140,
									),
						}
					: null,
			}
		} catch (error) {
			if (isMcpCallerError(error)) return nothing
			throw error
		}
	}

	async issueTicket(viewer: ChatViewer, session: ChatSession) {
		return callerResult(viewer, async () => {
			this.files(viewer)
			await this.schedule(Date.now() + 30_000)
			return this.live.issue({ viewer, session })
		})
	}

	async fetch(request: Request) {
		if (
			!this.scope ||
			this.purging ||
			request.headers.get('Upgrade')?.toLowerCase() !== 'websocket'
		)
			return new Response('Not found', { status: 404 })
		const proof = await this.live.consume(request)
		if (!proof) return new Response('Session expired', { status: 403 })
		const { viewer } = proof
		return withWriteAttribution({ actorUserId: viewer.userId }, async () => {
			await this.schedule()
			if (!viewer.room.actions.includes('presence'))
				return this.live.open(proof)
			const before = this.history.head
			const commands = new ChatCommands(
				this.history,
				this.members,
				this.files(viewer),
			)
			this.ctx.storage.transactionSync(() => commands.join(viewer))
			const response = this.live.open(proof)
			this.history.outbox.online(viewer)
			this.publish(before, true)
			return response
		})
	}

	async webSocketMessage(socket: WebSocket) {
		socket.close(1008, 'Use the Chat API to send messages.')
	}

	async webSocketClose(socket: WebSocket) {
		const [id, mode] = this.ctx.getTags(socket)
		socket.close()
		if (
			!id ||
			mode === 'passive' ||
			!this.scope ||
			this.purging ||
			this.members.state === 'deleted'
		)
			return
		if (!this.live.connected().has(id) && !this.members.isLeased(id)) {
			this.history.sql.exec('DELETE FROM activity WHERE actor=?', id)
			await this.schedule()
			if (
				!this.live.connected().has(id) &&
				!this.members.isLeased(id) &&
				this.history.outbox.offline(id)
			)
				this.publish(this.history.head, true)
		}
	}

	async webSocketError(socket: WebSocket) {
		await this.webSocketClose(socket)
	}

	async upload(viewer: ChatViewer, input: ChatUploadInput) {
		return callerResult(viewer, async () => {
			if (!viewer.room.actions.includes('upload'))
				throw new McpCallerError('Uploads require chat:upload.')
			const files = this.files(viewer)
			if (this.members.hasHolds(viewer.actor.id)) await this.recoverHolds()
			return this.serializeMedia(async () => {
				this.members.check(viewer, true)
				await this.schedule(Date.now() + 24 * 60 * 60 * 1000)
				this.members.check(viewer, true)
				return files.upload(viewer.actor.id, input)
			})
		})
	}

	private requireDownload(viewer: ChatViewer, id: string) {
		this.members.check(viewer)
		if (!viewer.room.actions.includes('download'))
			throw new McpCallerError('Downloads require chat:download.')
		if (
			!viewer.room.actions.includes('read_stream') &&
			this.history.sql
				.exec(
					"SELECT 1 FROM events WHERE kind='media' AND json_extract(event,'$.attachment.id')=? LIMIT 1",
					id,
				)
				.toArray().length
		)
			throw new McpCallerError('Stream attachments require chat:read_stream.')
	}

	async download(
		viewer: ChatViewer,
		id: string,
		offset: number,
		length: number,
	) {
		return callerResult(viewer, async () => {
			const files = this.files(viewer)
			this.requireDownload(viewer, id)
			return files.download(id, offset, length)
		})
	}

	async info(viewer: ChatViewer, id: string) {
		return callerResult(viewer, () => {
			const files = this.files(viewer)
			this.requireDownload(viewer, id)
			return files.info(id)
		})
	}

	async streamParts(
		viewer: ChatViewer,
		streamId: string,
		from: number,
		limit: number,
		waitForPart: boolean | { ms: number; proof: ChatSession } = false,
	) {
		return callerResult(viewer, async () => {
			this.files(viewer)
			this.members.check(viewer)
			if (!viewer.room.actions.includes('read_stream'))
				throw new McpCallerError('Reading a stream requires chat:read_stream.')
			const metadata = () =>
				this.history.sql
					.exec<{
						mediaType: string
						bytes: number
						ended: number
						lastIndex: number
					}>(
						'SELECT media_type AS mediaType,bytes,ended,last_index AS lastIndex FROM streams WHERE id=?',
						streamId,
					)
					.toArray()[0]
			let meta = metadata()
			if (!meta) throw new McpCallerError('Stream not found in this room.')
			if (waitForPart && from > meta.lastIndex && !meta.ended) {
				// The website byte stream checks the browser session in its pull loop.
				// RPC clients need a fresh grant check before receiving any new metadata.
				await this.wait(
					waitForPart === true ? 10_000 : waitForPart.ms,
					streamId,
				)
				if (waitForPart !== true)
					await this.reauthorize(viewer, waitForPart.proof)
				this.members.check(viewer)
				meta = metadata()
				if (!meta) throw new McpCallerError('Stream unavailable.')
			}
			const rows = this.history.sql.exec<{ event: string }>(
				`SELECT ${recordedEvent} FROM stream_parts s JOIN events e ON e.sequence=s.sequence
 WHERE s.stream=? AND s.part>=? ORDER BY s.part LIMIT ?`,
				streamId,
				from,
				Math.min(100, limit) + 1,
			)
			// Bound the serialized response, including multibyte captions, below
			// the 100 KiB MCP api tool limit. A short page still advances by next.
			const parts: Array<Extract<ChatEvent, { type: 'media' }>> = []
			const encoder = new TextEncoder()
			let size = 0,
				hasMore = false
			for (const row of rows) {
				size += encoder.encode(row.event).byteLength
				if (parts.length >= limit || (parts.length && size > 88 * 1024)) {
					hasMore = true
					break
				}
				parts.push(
					JSON.parse(row.event) as Extract<ChatEvent, { type: 'media' }>,
				)
			}
			return {
				parts,
				hasMore,
				next: from + parts.length,
				mediaType: meta.mediaType,
				bytes: meta.bytes,
				final: Boolean(meta.ended),
			}
		})
	}

	async exportPage(scope: Scope, after: number, limit = 50) {
		if (!this.scope || this.purging || this.members.state === 'deleted')
			return { events: [], next: null }
		this.bind(scope)
		const page = this.history.page({
			after,
			limit: Math.max(1, Math.min(limit, 100)),
		})
		return { events: page.events, next: page.hasMore ? page.cursor : null }
	}

	async exportMediaPage(scope: Scope, after: string | null, limit: number) {
		if (!this.scope || this.purging || this.members.state === 'deleted')
			return { keys: [], next: null }
		return this.bind(scope).exportMediaPage(after, limit)
	}

	async countExportMedia(scope: Scope) {
		if (!this.scope || this.purging || this.members.state === 'deleted')
			return 0
		return this.bind(scope).countExportMedia()
	}

	async purge(scope: Scope) {
		return this.serializeAccess(() => this.purgeRoom(scope))
	}

	private async purgeRoom(scope: Scope) {
		if (!this.scope || this.purging) return this.purging
		const files = this.bind(scope)
		this.history.sql.exec('UPDATE room SET deleted=1')
		this.wake()
		this.live.close()
		this.purging = this.erase(files).catch((error) => {
			this.purging = undefined
			throw error
		})
		return this.purging
	}

	private async erase(files: ChatMediaStore) {
		await this.serializeMedia(() => files.purge())
		await this.delivering
		await this.ctx.storage.deleteAlarm()
		await this.ctx.storage.deleteAll()
		this.scope = undefined
		this.media = undefined
	}

	/** One alarm multiplexes retry, idle sockets, expiring leases and orphaned uploads. */
	async alarm() {
		if (!this.scope || this.purging) return
		try {
			const { sql, outbox } = this.history
			const now = Date.now()
			if (this.members.state === 'deleted') {
				await this.archive()
				await this.flush()
				if (outbox.pending()) await this.schedule()
				else await this.purge(this.scope)
				return
			}
			sql.exec('DELETE FROM tickets WHERE expires<=?', now)
			const nextTicket = sql
				.exec<{ at: number | null }>('SELECT min(expires) at FROM tickets')
				.one().at
			const connected = this.live.connected()
			const sockets = this.ctx.getWebSockets().length
			if (sockets && this.members.hasHolds()) await this.recoverHolds()
			if (!this.scope || this.purging) return
			let changed = this.members.expireActivity(now)
			for (const { id } of this.members.expire(now)) {
				if (!connected.has(id) && outbox.offline(id)) changed = true
			}
			if (changed || sockets) this.live.broadcast([], true)
			const media = this.bind(this.scope)
			const before = this.history.head
			this.ctx.storage.transactionSync(() =>
				new ChatCommands(this.history, this.members, media).interrupt(
					undefined,
					now,
				),
			)
			if (before !== this.history.head) this.publish(before)
			const nextStream = sql
				.exec<{ at: number | null }>(
					'SELECT min(expires) at FROM streams WHERE ended=0',
				)
				.one().at
			const nextFile = await this.serializeMedia(() => media.sweep())
			await this.flush()
			const next = Math.min(
				nextTicket ?? Infinity,
				nextStream ?? Infinity,
				sockets ? now + 60_000 : Infinity,
				this.members.nextExpiry() ?? Infinity,
				nextFile ?? Infinity,
				outbox.pending() ? now + retryMs : Infinity,
			)
			if (Number.isFinite(next)) await this.schedule(next)
		} catch (error) {
			reportHandledError('chat-alarm', error)
			await this.schedule(Date.now() + 30_000)
		}
	}
}
