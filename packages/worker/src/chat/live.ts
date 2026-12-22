import { McpCallerError } from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { ChatEvent, ChatFrame } from '#universal/kody-chat.ts'
import {
	canReceiveChat,
	livePermissions,
	type ChatViewer,
	type ChatSession,
} from './access.ts'
import { visibleChatEvent, type ChatHistory } from './history.ts'
import type { ChatMembers } from './participants.ts'

type Proof = { viewer: ChatViewer; session: ChatSession }
const lifetimeMs = 30_000
// Fall back to a durable cursor when live readers fall behind the writer.
// A full-size message can be tens of KiB. Never buffer an entire burst per socket.
const maxPendingEvents = 32

function send(socket: WebSocket, frame: ChatFrame) {
	if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame))
}

/** Sockets are receive-only. Even an accepted socket never names an author or changes state. */
export class ChatLive {
	private readonly ctx: DurableObjectState
	private readonly env: Env
	private readonly history: ChatHistory
	private readonly members: ChatMembers
	private readonly pending: Array<ChatEvent> = []
	private syncThrough = 0
	private broadcasting?: Promise<void>
	private updatePresence = false

	constructor(
		ctx: DurableObjectState,
		env: Env,
		history: ChatHistory,
		members: ChatMembers,
	) {
		this.ctx = ctx
		this.env = env
		this.history = history
		this.members = members
	}

	private sockets() {
		return this.ctx
			.getWebSockets()
			.filter((socket) => socket.readyState === WebSocket.OPEN)
	}

	connected() {
		return new Set(
			this.sockets().flatMap((socket) => {
				const [actor, present] = this.ctx.getTags(socket)
				return actor && present === 'present' ? [actor] : []
			}),
		)
	}

	issue(proof: Proof) {
		const { viewer, session } = proof
		this.members.check(viewer)
		if (
			viewer.actor.kind !== 'human' ||
			session.request.credential.kind !== 'session' ||
			!session.sessionId ||
			viewer.userId !== session.request.actor?.userId ||
			viewer.orgId !== session.request.org.id
		)
			throw new McpCallerError('A signed-in browser session is required.')
		const token = crypto.randomUUID()
		// Keep the single-use proof inside the object. Only the worker sees the ticket.
		this.history.sql.exec(
			'INSERT INTO tickets(token,proof,expires) VALUES(?,?,?)',
			token,
			JSON.stringify(proof),
			Date.now() + lifetimeMs,
		)
		return token
	}

	async consume(request: Request) {
		const token = new URL(request.url).searchParams.get('ticket')
		if (!token) return
		const row = this.history.sql
			.exec<{ proof: string; expires: number }>(
				'DELETE FROM tickets WHERE token=? RETURNING proof,expires',
				token,
			)
			.toArray()[0]
		if (!row || row.expires <= Date.now()) return
		const proof = JSON.parse(row.proof) as Proof
		if (
			!proof.viewer.room.actions ||
			!(await canReceiveChat(
				this.env,
				proof.session,
				proof.viewer.room.id,
				livePermissions(proof.viewer),
			))
		)
			return
		this.members.check(proof.viewer)
		return proof
	}

	open(proof: Proof) {
		const { 0: client, 1: server } = new WebSocketPair()
		this.ctx.acceptWebSocket(server, [
			proof.viewer.actor.id,
			proof.viewer.room.actions.includes('presence') ? 'present' : 'passive',
		])
		// Hibernatable socket attachments have a 2 KiB limit. Room display
		// strings and audit context are unnecessary for a permission recheck.
		const { userId, orgId, actor, room } = proof.viewer
		server.serializeAttachment({
			session: proof.session,
			viewer: {
				userId,
				orgId,
				actor,
				room: {
					...room,
					name: '',
					href: '',
					actions: room.actions.filter(
						(a) => a === 'read_stream' || a === 'presence' || a === 'moderate',
					),
				},
			},
		} satisfies Proof)
		send(server, { type: 'sync', cursor: this.history.head })
		return new Response(null, { status: 101, webSocket: client })
	}

	close(actorId?: string) {
		for (const socket of this.ctx.getWebSockets(actorId)) {
			if (socket.readyState === WebSocket.OPEN)
				socket.close(4003, 'Chat session ended')
		}
	}

	/** Coalesce bursts into one access check per open socket. Preserve event order
	 * across concurrent commits while the checks are in flight. */
	broadcast(events: Array<ChatEvent>, presence: boolean) {
		if (!this.ctx.getWebSockets().length) return
		if (
			this.syncThrough ||
			this.pending.length + events.length > maxPendingEvents
		) {
			this.pending.length = 0
			this.syncThrough = this.history.head
		} else this.pending.push(...events)
		this.updatePresence ||= presence
		if (!this.broadcasting) {
			this.broadcasting = this.drain().finally(() => {
				this.broadcasting = undefined
			})
			this.ctx.waitUntil(this.broadcasting)
		}
	}

	private async drain() {
		while (this.pending.length || this.updatePresence || this.syncThrough) {
			const cursor = this.syncThrough
			this.syncThrough = 0
			const events = this.pending.splice(0)
			const recipients = this.history.questionTargets(events)
			const presence = this.updatePresence
			this.updatePresence = false
			const connected = this.connected()
			await Promise.all(
				this.sockets().map(async (socket) => {
					try {
						const { viewer, session } = socket.deserializeAttachment() as Proof
						if (
							!viewer.room.actions ||
							!(await canReceiveChat(
								this.env,
								session,
								viewer.room.id,
								livePermissions(viewer),
							))
						) {
							socket.close(4003, 'Chat access expired')
							return
						}
						if (
							socket.readyState !== WebSocket.OPEN ||
							this.members.state === 'deleted'
						)
							return
						this.members.check(viewer)
						if (cursor) send(socket, { type: 'sync', cursor })
						for (const event of events) {
							const data =
								event.type === 'message' && event.question
									? {
											...event,
											addressedToMe:
												recipients.get(event.sequence) === viewer.userId,
										}
									: visibleChatEvent(viewer, event)
							send(socket, { type: 'event', event: data })
						}
						if (presence)
							send(socket, {
								type: 'presence',
								participants: this.members.list(viewer, connected, Date.now()),
							})
					} catch (error) {
						reportHandledError('chat-socket-delivery', error)
						socket.close(1011, 'Reconnect to refresh Chat')
					}
				}),
			)
		}
	}
}
