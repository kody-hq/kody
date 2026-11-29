// effect-edge: Durable Object RPC and lifecycle callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { allStorageRows } from './storage-pages.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { DurableObject } from 'cloudflare:workers'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import * as Y from 'yjs'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { fileStoreRpc } from './client.ts'
import {
	fileCollaborationAccess,
	type FileAccessLookups,
} from './collaboration-access.ts'
import { commentAnchorExists } from '#universal/comment-anchor.ts'
import { CommentLedger } from './comment-ledger.ts'
import {
	createCollaborativeDocument,
	collaborativeContent,
	replaceCollaborativeContent,
} from '#universal/collaborative-document.ts'
import {
	collaborationLimits,
	decodeCollaborationBytes,
	encodeCollaborationBytes,
	roomClientMessageSchema,
	type CollaborationActor,
	type FilePresence,
	type RecentParticipant,
	type RoomSnapshot,
	type RoomServerMessage,
	type CommentCommand,
} from '#universal/file-collaboration.ts'
import type { FileMetadata } from '#universal/files.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'

type RoomState = {
	ownerId: OwnerId
	fileId: string
	mediaType: string
	state: Uint8Array
	revisionId: string
	checkpointId: string
	sequence: number
	updatedAt: string
	author: string
	actorId: string
	profileId: string | null
	hash: string
	bytes: number
}
export type FileSessionProof = { issuedAt: number; expiresAt: number }
type Attachment = {
	request: RequestContext
	presence: FilePresence
	session: FileSessionProof
}
type SessionAccess = Awaited<ReturnType<typeof fileCollaborationAccess>>
/**
 * Access resolved during one handler run, keyed by session. Sockets from the
 * same session share one lookup; the next handler run resolves again, so a
 * revoked grant still closes its sockets on the next broadcast.
 */
type AccessPass = ReturnType<typeof createAccessPass>
type LiveUserRow = {
	stable_user_id: string
	password_changed_at: string | null
	suspended_at: string | null
	deleting_at: string | null
}
function createAccessPass() {
	const lookups: FileAccessLookups = { bindings: new Map(), enabled: new Map() }
	return {
		sessions: new Map<string, Effect.Effect<SessionAccess, unknown>>(),
		liveUsers: new Map<string, Effect.Effect<LiveUserRow | null, unknown>>(),
		lookups,
	}
}
const sessionKey = (attachment: Attachment) =>
	JSON.stringify([attachment.request, attachment.session.issuedAt])
const assertUnexpired = Effect.fn('files.room.assertUnexpired')(function* (
	session: FileSessionProof | undefined,
) {
	if (
		!session?.expiresAt ||
		session.expiresAt <= (yield* Clock.currentTimeMillis)
	)
		return yield* Effect.fail(new Error('Session expired.'))
})
const unavailableCode = (error: unknown) =>
	error instanceof Error && error.message === 'Session expired.' ? 4000 : 4003
function withDocument<A>(use: (document: Y.Doc) => A) {
	return Effect.acquireUseRelease(
		Effect.sync(() => new Y.Doc()),
		(document) =>
			Effect.try({ try: () => use(document), catch: (error) => error }),
		(document) => Effect.sync(() => document.destroy()),
	)
}
export class FileRoom extends DurableObject<Env> {
	private ledger: CommentLedger
	private agentPresence = new Map<string, FilePresence>()
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		this.ledger = new CommentLedger(ctx.storage)
	}
	private serial<T>(operation: Effect.Effect<T, unknown>) {
		return durableObject('files.room.serializeOperation', () =>
			this.ctx.blockConcurrencyWhile(() => runEdge(Effect.exit(operation))),
		).pipe(
			Effect.mapError(outboundCause),
			Effect.flatMap(
				Exit.match({
					onSuccess: Effect.succeed,
					onFailure: (cause) => {
						const error = Cause.squash(cause)
						return Effect.fail(
							new Error(
								error instanceof Error
									? error.message
									: 'File operation failed.',
							),
						)
					},
				}),
			),
		)
	}
	private bound = Effect.fn('files.room.bound')(
		{ self: this },
		function* (request: RequestContext, fileId: string) {
			const verified = yield* legacy(
				'files.room.bound.fileCollaborationAccess',
				() => fileCollaborationAccess(this.env, request, fileId),
			)
			if (!verified.access.read)
				return yield* Effect.fail(new Error('File access was revoked.'))
			const store = fileStoreRpc(this.env, request.org.id),
				file = yield* durableObject('files.room.bound.metadata', () =>
					store.metadata(request.org.id, fileId),
				).pipe(Effect.mapError(outboundCause))
			if (!file?.revisionId || file.trashedAt)
				return yield* Effect.fail(new Error('File not found.'))
			let state = yield* durableObject('files.room.bound.get', () =>
				this.ctx.storage.get<RoomState>('room'),
			).pipe(Effect.mapError(outboundCause))
			if (
				state &&
				(state.ownerId !== request.org.id || state.fileId !== fileId)
			)
				return yield* Effect.fail(new Error('File room scope mismatch.'))
			if (!state) {
				const original =
					file.encoding === 'base64'
						? { ...file, content: '' }
						: yield* durableObject('files.room.bound.read', () =>
								store.read(request.org.id, fileId),
							).pipe(Effect.mapError(outboundCause))
				const checkpoint = yield* durableObject(
					'files.room.bound.readCollaborationCheckpoint',
					() => store.readCollaborationCheckpoint(request.org.id, fileId),
				).pipe(Effect.mapError(outboundCause))
				const doc = checkpoint
					? new Y.Doc()
					: createCollaborativeDocument(
							original.encoding === 'base64' ? '' : original.content,
							file.mediaType,
						)
				if (checkpoint) Y.applyUpdate(doc, checkpoint)
				const revision = file.revisions.find((r) => r.id === file.revisionId)!
				state = {
					ownerId: request.org.id,
					fileId,
					mediaType: file.mediaType,
					state: Y.encodeStateAsUpdate(doc),
					revisionId: file.revisionId,
					checkpointId: file.revisionId,
					sequence: 0,
					updatedAt: file.updatedAt,
					author: revision.author,
					actorId: request.actor!.userId,
					profileId: request.credential.profileId ?? null,
					hash: revision.sha256,
					bytes: revision.bytes,
				}
				doc.destroy()
				yield* durableObject('files.room.bound.activateCollaboration', () =>
					store.activateCollaboration(request.org.id, fileId),
				).pipe(Effect.mapError(outboundCause))
				yield* durableObject('files.room.bound.put', () =>
					this.ctx.storage.put('room', state),
				).pipe(Effect.mapError(outboundCause))
			}
			state.sequence = Math.max(
				state.sequence,
				(yield* durableObject('files.room.bound.get', () =>
					this.ctx.storage.get<number>('sequence'),
				).pipe(Effect.mapError(outboundCause))) ?? 0,
			)
			if (
				file.encoding === 'base64' &&
				state.checkpointId !== file.revisionId
			) {
				const revision = file.revisions.find((r) => r.id === file.revisionId)!
				state = {
					...state,
					revisionId: file.revisionId,
					checkpointId: file.revisionId,
					bytes: revision.bytes,
					hash: revision.sha256,
					updatedAt: file.updatedAt,
					sequence: state.sequence + 1,
				}
				yield* this.ledger.refreshAnchors((anchor) =>
					anchor.kind === 'audio' || anchor.kind === 'image'
						? anchor.revisionId === file.revisionId
						: undefined,
				)
				const updated = state
				yield* durableObject('files.room.bound.put', () =>
					this.ctx.storage.put({ room: updated, sequence: updated.sequence }),
				).pipe(Effect.mapError(outboundCause))
			}
			return { ...verified, state, file, store }
		},
	)
	private metadata(file: FileMetadata, state: RoomState): FileMetadata {
		return {
			...file,
			headVersion: state.revisionId,
			headBytes: state.bytes,
			updatedAt: state.updatedAt,
		}
	}

	private content(state: RoomState) {
		return withDocument((doc) => {
			Y.applyUpdate(doc, state.state)
			return collaborativeContent(doc, state.mediaType)
		})
	}
	read(request: RequestContext, fileId: string) {
		return runEdge(this.readEffect(request, fileId))
	}
	private readEffect = Effect.fn('files.room.read')(
		{ self: this },
		function* (request: RequestContext, fileId: string) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					const { state, file, actor } = yield* this.bound(request, fileId)
					yield* this.touch(actor, 'viewed')
					return {
						...this.metadata(file, state),
						content: yield* this.content(state),
					}
				}),
			)
		},
	)
	noteActivity(
		request: RequestContext,
		fileId: string,
		action: 'viewed' | 'edited',
	) {
		return runEdge(this.noteActivityEffect(request, fileId, action))
	}
	private noteActivityEffect = Effect.fn('files.room.noteActivity')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			action: 'viewed' | 'edited',
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					const { actor, access, state } = yield* this.bound(request, fileId)
					if (action === 'edited' && !access.write)
						return yield* Effect.fail(new Error('Write access is required.'))
					yield* this.touch(actor, action)
					const pass = createAccessPass()
					if (action === 'edited')
						yield* this.broadcast(
							{
								type: 'file',
								revisionId: state.revisionId,
								sequence: state.sequence,
							},
							pass,
						)
					yield* this.broadcastPresence(pass)
				}),
			)
		},
	)
	private recent = Effect.fn('files.room.recent')({ self: this }, function* () {
		const now = yield* Clock.currentTimeMillis
		const rows = yield* durableObject('files.room.recent.list', () =>
			this.ctx.storage.list<RecentParticipant>({
				prefix: 'recent:',
			}),
		).pipe(Effect.mapError(outboundCause))
		return Array.from(rows.values())
			.filter((p) => now - p.lastSeen < collaborationLimits.recentMs)
			.sort((a, b) => b.lastSeen - a.lastSeen)
			.slice(0, 64)
	})
	private presence(now: number) {
		const connected = this.ctx
			.getWebSockets()
			.filter((ws) => ws.readyState === WebSocket.OPEN)
			.map((ws) => (ws.deserializeAttachment() as Attachment)?.presence)
			.filter(
				(p): p is FilePresence =>
					!!p &&
					(p.actor.kind !== 'agent' ||
						now - p.lastSeen < collaborationLimits.agentPresenceMs),
			)
		for (const [id, presence] of this.agentPresence)
			if (now - presence.lastSeen >= collaborationLimits.agentPresenceMs)
				this.agentPresence.delete(id)
		return [...connected, ...this.agentPresence.values()]
	}
	setAgentPresence(
		request: RequestContext,
		fileId: string,
		presence: Pick<FilePresence, 'state' | 'blockId' | 'selection'> | null,
	) {
		return runEdge(this.setAgentPresenceEffect(request, fileId, presence))
	}
	private setAgentPresenceEffect = Effect.fn('files.room.setAgentPresence')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			presence: Pick<FilePresence, 'state' | 'blockId' | 'selection'> | null,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					const { actor, access } = yield* this.bound(request, fileId)
					if (actor.kind !== 'agent')
						return yield* Effect.fail(
							new Error('Agent credentials are required.'),
						)
					if (presence?.state === 'editing' && !access.write)
						return yield* Effect.fail(
							new Error('File edit access is required.'),
						)
					const previous = this.agentPresence.get(actor.id)
					if (presence) {
						this.agentPresence.set(actor.id, {
							...presence,
							sessionId: previous?.sessionId ?? crypto.randomUUID(),
							actor,
							lastSeen: yield* Clock.currentTimeMillis,
						})
						yield* this.touch(
							actor,
							presence.state === 'editing' ? 'edited' : 'viewed',
						)
						yield* this.schedule()
					} else this.agentPresence.delete(actor.id)
					yield* this.broadcastPresence()
					return { ok: true as const }
				}),
			)
		},
	)

	private touch = Effect.fn('files.room.touch')(
		{ self: this },
		function* (
			actor: CollaborationActor,
			lastAction: RecentParticipant['lastAction'],
		) {
			const previous = yield* durableObject('files.room.touch.get', () =>
				this.ctx.storage.get<RecentParticipant>(`recent:${actor.id}`),
			).pipe(Effect.mapError(outboundCause))
			if (
				!previous ||
				(yield* Clock.currentTimeMillis) - previous.lastSeen >
					(actor.kind === 'agent' ? 5000 : 30_000) ||
				lastAction !== previous.lastAction
			) {
				const now = yield* Clock.currentTimeMillis
				yield* durableObject('files.room.touch.put', () =>
					this.ctx.storage.put(`recent:${actor.id}`, {
						id: actor.id,
						actor,
						lastSeen: now,
						lastAction,
						...(actor.kind === 'agent' ? { activeUntil: now + 15_000 } : {}),
					} satisfies RecentParticipant),
				).pipe(Effect.mapError(outboundCause))
			}
		},
	)
	snapshot(request: RequestContext, fileId: string, cursor?: string) {
		return runEdge(this.snapshotEffect(request, fileId, cursor))
	}
	private snapshotEffect = Effect.fn('files.room.snapshot')(
		{ self: this },
		function* (request: RequestContext, fileId: string, cursor?: string) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					const { state, actor, access } = yield* this.bound(request, fileId)
					const comments = yield* this.ledger.list(cursor)
					return {
						...comments,
						notifications: yield* this.ledger.notifications(actor.id),
						state: encodeCollaborationBytes(state.state),
						revisionId: state.revisionId,
						sequence: state.sequence,
						actor,
						access,
						presence: this.presence(yield* Clock.currentTimeMillis),
						recent: yield* this.recent(),
					}
				}),
			)
		},
	)
	threadComments(
		request: RequestContext,
		fileId: string,
		threadId: string,
		cursor?: string,
	) {
		return runEdge(this.threadCommentsEffect(request, fileId, threadId, cursor))
	}
	private threadCommentsEffect = Effect.fn('files.room.threadComments')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			threadId: string,
			cursor?: string,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.bound(request, fileId)
					return yield* this.ledger.listComments(threadId, cursor)
				}),
			)
		},
	)

	issueTicket(
		request: RequestContext,
		fileId: string,
		sessionId: string,
		session: FileSessionProof,
	) {
		return runEdge(this.issueTicketEffect(request, fileId, sessionId, session))
	}
	private issueTicketEffect = Effect.fn('files.room.issueTicket')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			sessionId: string,
			session: FileSessionProof,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.bound(request, fileId)
					const ticket = crypto.randomUUID()
					yield* this.schedule()
					const expiresAt = (yield* Clock.currentTimeMillis) + 30_000
					yield* durableObject('files.room.issueTicket.put', () =>
						this.ctx.storage.put(`ticket:${ticket}`, {
							request,
							fileId,
							sessionId,
							session,
							expiresAt,
						}),
					).pipe(Effect.mapError(outboundCause))
					return ticket
				}),
			)
		},
	)
	fetch(request: Request) {
		return runEdge(this.fetchEffect(request))
	}
	private fetchEffect = Effect.fn('files.room.fetch')(
		{ self: this },
		function* (request: Request) {
			if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
				return new Response('Not found', { status: 404 })
			const key = `ticket:${new URL(request.url).searchParams.get('ticket') ?? ''}`
			const ticket = yield* durableObject('files.room.fetch.transaction', () =>
				this.ctx.storage.transaction((tx) =>
					runEdge(
						Effect.gen({ self: this }, function* () {
							const value = yield* durableObject('files.room.fetch.get', () =>
								tx.get<{
									request: RequestContext
									fileId: string
									sessionId: string
									session: FileSessionProof
									expiresAt: number
								}>(key),
							).pipe(Effect.mapError(outboundCause))
							yield* durableObject('files.room.fetch.delete', () =>
								tx.delete(key),
							).pipe(Effect.mapError(outboundCause))
							return value
						}),
					),
				),
			).pipe(Effect.mapError(outboundCause))
			if (!ticket || ticket.expiresAt < (yield* Clock.currentTimeMillis))
				return new Response('Connection expired', { status: 403 })
			return yield* this.openSessionEffect(
				ticket.request,
				ticket.fileId,
				ticket.sessionId,
				ticket.session,
			)
		},
	)

	openSession(
		request: RequestContext,
		fileId: string,
		sessionId: string,
		session: FileSessionProof,
	) {
		return runEdge(this.openSessionEffect(request, fileId, sessionId, session))
	}
	private openSessionEffect = Effect.fn('files.room.openSession')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			sessionId: string,
			session: FileSessionProof,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.assertSession(request, session)
					const { state, actor, access } = yield* this.bound(request, fileId)
					if (
						this.ctx.getWebSockets().length >= collaborationLimits.participants
					)
						return yield* Effect.fail(
							new Error('This file has too many active sessions.'),
						)
					const pair = new WebSocketPair(),
						client = pair[0],
						server = pair[1]
					const presence: FilePresence = {
						sessionId,
						actor,
						lastSeen: yield* Clock.currentTimeMillis,
						state: 'viewing',
					}
					this.ctx.acceptWebSocket(server)
					server.serializeAttachment({
						request,
						presence,
						session: {
							...session,
							expiresAt: Math.min(
								session.expiresAt,
								(yield* Clock.currentTimeMillis) + 15 * 60_000,
							),
						},
					} satisfies Attachment)
					yield* this.touch(actor, 'viewed')
					const comments = yield* this.ledger.list()
					const snapshot: RoomSnapshot = {
						...comments,
						notifications: yield* this.ledger.notifications(actor.id),
						state: encodeCollaborationBytes(state.state),
						revisionId: state.revisionId,
						sequence: state.sequence,
						actor,
						access,
						presence: this.presence(yield* Clock.currentTimeMillis),
						recent: yield* this.recent(),
					}
					server.send(
						JSON.stringify({
							type: 'snapshot',
							snapshot,
						} satisfies RoomServerMessage),
					)
					yield* this.broadcastPresence()
					yield* this.schedule()
					return new Response(null, { status: 101, webSocket: client })
				}),
			)
		},
	)
	private schedule = Effect.fn('files.room.schedule')(
		{ self: this },
		function* () {
			const current = yield* durableObject('files.room.schedule.getAlarm', () =>
				this.ctx.storage.getAlarm(),
			).pipe(Effect.mapError(outboundCause))
			if (
				current === null ||
				current > (yield* Clock.currentTimeMillis) + 5000
			) {
				const next = (yield* Clock.currentTimeMillis) + 5000
				yield* durableObject('files.room.schedule.setAlarm', () =>
					this.ctx.storage.setAlarm(next),
				).pipe(Effect.mapError(outboundCause))
			}
		},
	)
	private assertSession = Effect.fn('files.room.assertSession')(
		{ self: this },
		function* (request: RequestContext, session: FileSessionProof) {
			yield* assertUnexpired(session)
			yield* this.assertSessionLive(request, session.issuedAt)
		},
	)
	private loadLiveUser(userId: string) {
		return d1('files.room.loadLiveUser', () =>
			this.env.APP_DB.prepare(
				'SELECT stable_user_id, password_changed_at, suspended_at, deleting_at FROM users WHERE stable_user_id = ? AND deleted_at IS NULL',
			)
				.bind(userId)
				.first<LiveUserRow>(),
		).pipe(Effect.mapError(outboundCause))
	}
	private prefetchLiveUsers = Effect.fn('files.room.prefetchLiveUsers')(
		{ self: this },
		function* (userIds: Array<string>, pass: AccessPass) {
			const missing = [...new Set(userIds)].filter(
				(id) => !pass.liveUsers.has(id),
			)
			if (!missing.length) return
			// openSession serializes admission and caps the room at 64 sockets.
			const rows = yield* Effect.cached(this.loadLiveUsers(missing))
			for (const id of missing)
				pass.liveUsers.set(
					id,
					Effect.map(rows, (byId) => byId.get(id) ?? null),
				)
		},
	)
	private loadLiveUsers = Effect.fn('files.room.loadLiveUsers')(
		{ self: this },
		function* (userIds: Array<string>) {
			const { results } = yield* d1('files.room.loadLiveUsers.all', () =>
				this.env.APP_DB.prepare(
					`SELECT stable_user_id, password_changed_at, suspended_at, deleting_at FROM users WHERE stable_user_id IN (${userIds.map(() => '?').join(', ')}) AND deleted_at IS NULL`,
				)
					.bind(...userIds)
					.all<LiveUserRow>(),
			).pipe(Effect.mapError(outboundCause))
			return new Map(results.map((row) => [row.stable_user_id, row]))
		},
	)
	private assertSessionLive = Effect.fn('files.room.assertSessionLive')(
		{ self: this },
		function* (request: RequestContext, issuedAt: number, pass?: AccessPass) {
			const userId = request.actor!.userId
			let lookup = pass?.liveUsers.get(userId)
			if (!lookup) {
				lookup = yield* Effect.cached(this.loadLiveUser(userId))
				pass?.liveUsers.set(userId, lookup)
			}
			const person = yield* lookup
			if (
				!person ||
				person.suspended_at ||
				person.deleting_at ||
				isCredentialInvalidatedByStoredPasswordChange({
					issuedAtMs: issuedAt,
					storedPasswordChangedAt: person.password_changed_at,
				})
			)
				return yield* Effect.fail(new Error('Session access was revoked.'))
		},
	)
	private sessionAccess = Effect.fn('files.room.sessionAccess')(
		{ self: this },
		function* (
			attachment: Attachment,
			fileId: string,
			pass = createAccessPass(),
		): Effect.fn.Return<SessionAccess, unknown> {
			yield* assertUnexpired(attachment.session)
			const key = sessionKey(attachment)
			let access = pass.sessions.get(key)
			if (!access) {
				access = yield* Effect.cached(
					this.resolveAccess(attachment, fileId, pass),
				)
				pass.sessions.set(key, access)
			}
			return yield* access
		},
	)
	private resolveAccess = Effect.fn('files.room.resolveAccess')(
		{ self: this },
		function* (
			attachment: Attachment,
			fileId: string,
			pass: AccessPass,
		): Effect.fn.Return<SessionAccess, unknown> {
			yield* this.assertSessionLive(
				attachment.request,
				attachment.session.issuedAt,
				pass,
			)
			return yield* legacy(
				'files.room.resolveAccess.fileCollaborationAccess',
				() =>
					fileCollaborationAccess(
						this.env,
						attachment.request,
						fileId,
						pass.lookups,
					),
			)
		},
	)
	/** Closes sockets that lost access and returns the rest with their actors. */
	private readableSockets = Effect.fn('files.room.readableSockets')(
		{ self: this },
		function* (
			fileId: string,
			pass: AccessPass,
		): Effect.fn.Return<
			Array<{ ws: WebSocket; actor: CollaborationActor }>,
			unknown
		> {
			const sockets = this.ctx.getWebSockets()
			const attachments = yield* Effect.forEach(
				sockets,
				(ws) =>
					Effect.exit(
						Effect.gen(function* () {
							const attachment = ws.deserializeAttachment() as Attachment | null
							if (!attachment)
								return yield* Effect.fail(new Error('Missing file session.'))
							yield* assertUnexpired(attachment.session)
							return attachment
						}),
					),
				{ concurrency: 'unbounded' },
			)
			yield* this.prefetchLiveUsers(
				attachments.flatMap((result) => {
					const userId = Exit.isSuccess(result)
						? result.value.request?.actor?.userId
						: undefined
					return userId ? [userId] : []
				}),
				pass,
			)
			const outcomes = yield* Effect.forEach(
				attachments,
				(result) =>
					Effect.exit(
						Exit.isFailure(result)
							? Effect.failCause(result.cause)
							: this.sessionAccess(result.value, fileId, pass),
					),
				{ concurrency: 'unbounded' },
			)
			const readable: Array<{ ws: WebSocket; actor: CollaborationActor }> = []
			sockets.forEach((ws, index) => {
				const outcome = outcomes[index]!
				if (Exit.isFailure(outcome))
					ws.close(
						unavailableCode(Cause.squash(outcome.cause)),
						'Session unavailable',
					)
				else if (!outcome.value.access.read) ws.close(4003, 'Access revoked')
				else readable.push({ ws, actor: outcome.value.actor })
			})
			return readable
		},
	)
	private send(ws: WebSocket, payload: string) {
		return Effect.try({
			try: () => ws.send(payload),
			catch: (error) => error,
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() =>
					ws.close(unavailableCode(error), 'Session unavailable'),
				),
			),
		)
	}

	private broadcast = Effect.fn('files.room.broadcast')(
		{ self: this },
		function* (
			message: RoomServerMessage,
			pass = createAccessPass(),
		): Effect.fn.Return<void, unknown> {
			const state = yield* durableObject('files.room.broadcast.get', () =>
				this.ctx.storage.get<RoomState>('room'),
			).pipe(Effect.mapError(outboundCause))
			if (!state) return
			const payload = JSON.stringify(message)
			for (const { ws } of yield* this.readableSockets(state.fileId, pass))
				yield* this.send(ws, payload)
		},
	)
	private broadcastNotifications = Effect.fn(
		'files.room.broadcastNotifications',
	)({ self: this }, function* (pass = createAccessPass()): Effect.fn.Return<
		void,
		unknown
	> {
		const state = yield* durableObject(
			'files.room.broadcastNotifications.getRoom',
			() => this.ctx.storage.get<RoomState>('room'),
		).pipe(Effect.mapError(outboundCause))
		if (!state) return
		const sockets = yield* this.readableSockets(state.fileId, pass)
		yield* Effect.forEach(
			sockets,
			({ ws, actor }) =>
				Effect.gen({ self: this }, function* () {
					const notifications = yield* this.ledger.notifications(actor.id)
					yield* this.send(
						ws,
						JSON.stringify({
							type: 'notifications',
							notifications,
						} satisfies RoomServerMessage),
					)
				}).pipe(
					Effect.catchCause(() =>
						Effect.sync(() => ws.close(4003, 'Session unavailable')),
					),
				),
			{ concurrency: 'unbounded', discard: true },
		)
	})

	private broadcastPresence = Effect.fn('files.room.broadcastPresence')(
		{ self: this },
		function* (pass = createAccessPass()): Effect.fn.Return<void, unknown> {
			yield* this.broadcast(
				{
					type: 'presence',
					presence: this.presence(yield* Clock.currentTimeMillis),
					recent: yield* this.recent(),
				},
				pass,
			)
		},
	)
	private accept = Effect.fn('files.room.accept')(
		{ self: this },
		function* (
			state: RoomState,
			candidate: Y.Doc,
			operationId: string,
			actor: CollaborationActor,
			fingerprint: string,
			revisionId: string = crypto.randomUUID(),
			requireCheckpoint = false,
		) {
			const content = collaborativeContent(candidate, state.mediaType),
				bytes = new TextEncoder().encode(content)
			const update = Y.encodeStateAsUpdate(candidate)
			if (
				bytes.byteLength > 65536 ||
				update.byteLength > collaborationLimits.stateBytes
			)
				return yield* Effect.fail(
					new Error('This shared document is too large.'),
				)
			const next = {
				...state,
				state: update,
				revisionId,
				sequence: state.sequence + 1,
				updatedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
				author: actor.name,
				actorId: actor.personId,
				profileId: actor.profileId,
				hash: yield* legacy('files.room.accept.sha256Hex', () =>
					sha256Hex(bytes),
				),
				bytes: bytes.byteLength,
			}
			yield* durableObject('files.room.accept.reserveCollaboration', () =>
				fileStoreRpc(this.env, state.ownerId).reserveCollaboration({
					ownerId: state.ownerId,
					fileId: state.fileId,
					bytes: bytes.byteLength + update.byteLength,
					maxBytes: Number(this.env.FILES_INCLUDED_BYTES ?? 0),
				}),
			).pipe(Effect.mapError(outboundCause))
			yield* durableObject('files.room.accept.transaction', () =>
				this.ctx.storage.transaction((tx) =>
					runEdge(
						Effect.gen({ self: this }, function* () {
							yield* durableObject('files.room.accept.put', () =>
								tx.put({
									room: next,
									sequence: next.sequence,
									[`update-receipt:${operationId}`]: {
										fingerprint,
										sequence: next.sequence,
										revisionId: next.revisionId,
									},
									'checkpoint-outbox': { revisionId: next.revisionId },
									...(requireCheckpoint
										? { 'must-checkpoint': next.revisionId }
										: {}),
								}),
							).pipe(Effect.mapError(outboundCause))
						}),
					),
				),
			).pipe(Effect.mapError(outboundCause))
			const anchorsChanged = yield* this.ledger.refreshAnchors((anchor) =>
				commentAnchorExists(
					candidate,
					state.mediaType,
					anchor,
					next.revisionId,
				),
			)
			if (anchorsChanged) {
				const comments = yield* this.ledger.list()
				yield* this.broadcast({
					type: 'comments',
					threads: comments.threads,
					comments: comments.comments,
					sequence: next.sequence,
				})
			}
			yield* this.touch(actor, 'edited')
			yield* this.schedule()
			const previous = new Y.Doc()
			Y.applyUpdate(previous, state.state)
			const difference = Y.encodeStateAsUpdate(
				candidate,
				Y.encodeStateVector(previous),
			)
			previous.destroy()
			yield* this.broadcast({
				type: 'update',
				update: encodeCollaborationBytes(difference),
				sequence: next.sequence,
				revisionId: next.revisionId,
			})
			return next
		},
	)
	update(
		request: RequestContext,
		fileId: string,
		operationId: string,
		update: string,
	) {
		return runEdge(this.updateEffect(request, fileId, operationId, update))
	}
	private updateEffect = Effect.fn('files.room.update')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			operationId: string,
			update: string,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					if (
						yield* durableObject('files.room.update.get', () =>
							this.ctx.storage.get('must-checkpoint'),
						).pipe(Effect.mapError(outboundCause))
					)
						yield* this.checkpointEffect()
					const { state, actor, access, file } = yield* this.bound(
						request,
						fileId,
					)
					if (file.encoding === 'base64')
						return yield* Effect.fail(
							new Error('This file uses revision-safe replacement.'),
						)
					if (!access.write)
						return yield* Effect.fail(
							new Error('File edit access is required.'),
						)
					const fingerprint = yield* legacy('files.room.update.sha256Hex', () =>
						sha256Hex(
							new TextEncoder().encode(
								JSON.stringify({ actor: actor.id, update }),
							),
						),
					)
					const receipt = yield* durableObject('files.room.update.get', () =>
						this.ctx.storage.get<{
							fingerprint: string
							sequence: number
							revisionId: string
						}>(`update-receipt:${operationId}`),
					).pipe(Effect.mapError(outboundCause))
					if (receipt) {
						if (receipt.fingerprint !== fingerprint)
							return yield* Effect.fail(
								new Error('Operation id was already used.'),
							)
						return {
							sequence: receipt.sequence,
							revisionId: receipt.revisionId,
						}
					}
					const bytes = decodeCollaborationBytes(update)
					if (bytes.byteLength > collaborationLimits.updateBytes)
						return yield* Effect.fail(new Error('Update is too large.'))
					const candidate = new Y.Doc()
					return yield* Effect.gen({ self: this }, function* () {
						Y.applyUpdate(candidate, state.state)
						Y.applyUpdate(candidate, bytes)
						const next = yield* this.accept(
							state,
							candidate,
							operationId,
							actor,
							fingerprint,
						)
						return { sequence: next.sequence, revisionId: next.revisionId }
					}).pipe(
						Effect.ensuring(
							Effect.sync(() => {
								candidate.destroy()
							}),
						),
					)
				}),
			)
		},
	)
	write(
		request: RequestContext,
		fileId: string,
		writeId: string,
		baseRevisionId: string,
		content: string,
	) {
		return runEdge(
			this.writeEffect(request, fileId, writeId, baseRevisionId, content),
		)
	}
	private writeEffect = Effect.fn('files.room.write')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			writeId: string,
			baseRevisionId: string,
			content: string,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					if (
						yield* durableObject('files.room.write.get', () =>
							this.ctx.storage.get('must-checkpoint'),
						).pipe(Effect.mapError(outboundCause))
					)
						yield* this.checkpointEffect()
					const { state, file, actor, access } = yield* this.bound(
						request,
						fileId,
					)
					if (file.encoding === 'base64')
						return yield* Effect.fail(
							new Error('This file uses revision-safe replacement.'),
						)
					if (!access.write)
						return yield* Effect.fail(
							new Error('File edit access is required.'),
						)
					const fingerprint = yield* legacy('files.room.write.sha256Hex', () =>
						sha256Hex(
							new TextEncoder().encode(
								JSON.stringify({ actor: actor.id, baseRevisionId, content }),
							),
						),
					)
					const receipt = yield* durableObject('files.room.write.get', () =>
						this.ctx.storage.get<{
							revisionId: string
							fingerprint: string
						}>(`update-receipt:${writeId}`),
					).pipe(Effect.mapError(outboundCause))
					if (receipt && receipt.fingerprint !== fingerprint)
						return yield* Effect.fail(
							new Error('Operation id was already used.'),
						)
					if (receipt)
						return {
							ok: true as const,
							file: yield* durableObject('files.room.write.read', () =>
								fileStoreRpc(this.env, state.ownerId).read(
									state.ownerId,
									fileId,
									receipt.revisionId,
								),
							).pipe(Effect.mapError(outboundCause)),
						}
					if (baseRevisionId !== state.revisionId)
						return {
							ok: false as const,
							code: 'revision_conflict' as const,
							current_revision_id: state.revisionId,
							current: yield* this.content(state),
							proposed: content,
						}
					const doc = new Y.Doc()
					return yield* Effect.gen({ self: this }, function* () {
						Y.applyUpdate(doc, state.state)
						replaceCollaborativeContent(doc, state.mediaType, content)
						const next = yield* this.accept(
							state,
							doc,
							writeId,
							actor,
							fingerprint,
							writeId,
							true,
						)
						yield* this.checkpointEffect()
						return {
							ok: true as const,
							file: {
								...this.metadata(
									(yield* durableObject('files.room.write.metadata', () =>
										fileStoreRpc(this.env, state.ownerId).metadata(
											state.ownerId,
											fileId,
										),
									).pipe(Effect.mapError(outboundCause)))!,
									{ ...next, checkpointId: next.revisionId },
								),
								content,
							},
						}
					}).pipe(
						Effect.ensuring(
							Effect.sync(() => {
								doc.destroy()
							}),
						),
					)
				}),
			)
		},
	)
	comment(request: RequestContext, fileId: string, command: CommentCommand) {
		return runEdge(this.commentEffect(request, fileId, command))
	}
	private commentEffect = Effect.fn('files.room.comment')(
		{ self: this },
		function* (
			request: RequestContext,
			fileId: string,
			command: CommentCommand,
		) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					let { state, actor, access } = yield* this.bound(request, fileId)
					const validateAnchor = () =>
						command.kind !== 'create'
							? Effect.void
							: withDocument((document) => {
									Y.applyUpdate(document, state.state)
									if (
										!commentAnchorExists(
											document,
											state.mediaType,
											command.anchor,
											state.revisionId,
										)
									)
										throw new Error(
											'The selected content is no longer available.',
										)
								})
					if (command.kind === 'create') {
						yield* this.checkpointEffect()
						state = (yield* durableObject('files.room.comment.get', () =>
							this.ctx.storage.get<RoomState>('room'),
						).pipe(Effect.mapError(outboundCause)))!
					}
					const result = yield* this.ledger.command({
						command,
						actor,
						access,
						fileId,
						revisionId: state.revisionId,
						sequence: state.sequence,
						validateAnchor,
					})
					if (!result.replayed) {
						yield* durableObject('files.room.comment.put', () =>
							this.ctx.storage.put('room', {
								...state,
								sequence: result.sequence,
							}),
						).pipe(Effect.mapError(outboundCause))
						if (command.kind !== 'read') yield* this.touch(actor, 'commented')
						yield* this.schedule()
					}

					const page = yield* this.ledger.list()
					const comments = {
						...page,
						threads: [
							...new Map(
								[
									...page.threads,
									...(result.thread ? [result.thread] : []),
								].map((thread) => [thread.id, thread]),
							).values(),
						],
						comments: [
							...new Map(
								[
									...page.comments,
									...(result.comment ? [result.comment] : []),
								].map((comment) => [comment.id, comment]),
							).values(),
						],
					}
					yield* this.broadcast({
						type: 'comments',
						threads: comments.threads,
						comments: comments.comments,
						commentCursors: comments.commentCursors,
						sequence: result.sequence,
					})
					if (command.kind === 'read') yield* this.broadcastNotifications()
					return { ...result, ...comments }
				}),
			)
		},
	)
	flushForRead(request: RequestContext, fileId: string) {
		return runEdge(this.flushForReadEffect(request, fileId))
	}
	private flushForReadEffect = Effect.fn('files.room.flushForRead')(
		{ self: this },
		function* (request: RequestContext, fileId: string) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.bound(request, fileId)
					yield* this.checkpointEffect()
				}),
			)
		},
	)
	/** Called only after a server-side public grant check. No comments or people escape this boundary. */
	readPublished(ownerId: OwnerId, fileId: string) {
		return runEdge(this.readPublishedEffect(ownerId, fileId))
	}
	private readPublishedEffect = Effect.fn('files.room.readPublished')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					const state = yield* durableObject(
						'files.room.readPublished.get',
						() => this.ctx.storage.get<RoomState>('room'),
					).pipe(Effect.mapError(outboundCause))
					if (!state)
						return yield* durableObject('files.room.readPublished.read', () =>
							fileStoreRpc(this.env, ownerId).read(ownerId, fileId),
						).pipe(Effect.mapError(outboundCause))
					if (state.ownerId !== ownerId || state.fileId !== fileId)
						return yield* Effect.fail(new Error('File room scope mismatch.'))
					yield* this.checkpointEffect()
					const file = yield* durableObject(
						'files.room.readPublished.metadata',
						() => fileStoreRpc(this.env, ownerId).metadata(ownerId, fileId),
					).pipe(Effect.mapError(outboundCause))
					if (!file || file.trashedAt)
						return yield* Effect.fail(new Error('File not found.'))
					return {
						...this.metadata(file, state),
						content: yield* this.content(state),
					}
				}),
			)
		},
	)

	exportMetadata(ownerId: OwnerId, fileId: string) {
		return runEdge(this.exportMetadataEffect(ownerId, fileId))
	}
	private exportMetadataEffect = Effect.fn('files.room.exportMetadata')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					const state = yield* durableObject(
						'files.room.exportMetadata.get',
						() => this.ctx.storage.get<RoomState>('room'),
					).pipe(Effect.mapError(outboundCause))
					if (!state) return null
					if (state.ownerId !== ownerId || state.fileId !== fileId)
						return yield* Effect.fail(new Error('File room scope mismatch.'))
					const rows = yield* allStorageRows(this.ctx.storage, '')
					return {
						fileId,
						room: { ...state, state: encodeCollaborationBytes(state.state) },
						records: Array.from(rows.entries()).filter(
							([key]) => !key.startsWith('ticket:') && key !== 'room',
						),
					}
				}),
			)
		},
	)
	purge(ownerId: OwnerId, fileId: string) {
		return runEdge(this.purgeEffect(ownerId, fileId))
	}
	private purgeEffect = Effect.fn('files.room.purge')(
		{ self: this },
		function* (ownerId: OwnerId, fileId: string) {
			return yield* this.serial(
				Effect.gen({ self: this }, function* () {
					const state = yield* durableObject('files.room.purge.get', () =>
						this.ctx.storage.get<RoomState>('room'),
					).pipe(Effect.mapError(outboundCause))
					if (state && (state.ownerId !== ownerId || state.fileId !== fileId))
						return yield* Effect.fail(new Error('File room scope mismatch.'))
					for (const ws of this.ctx.getWebSockets())
						ws.close(4003, 'File removed')
					yield* durableObject('files.room.purge.deleteAll', () =>
						this.ctx.storage.deleteAll(),
					).pipe(Effect.mapError(outboundCause))
					yield* durableObject('files.room.purge.deleteAlarm', () =>
						this.ctx.storage.deleteAlarm(),
					).pipe(Effect.mapError(outboundCause))
				}),
			)
		},
	)

	checkpoint() {
		return runEdge(this.checkpointEffect())
	}
	private checkpointEffect = Effect.fn('files.room.checkpoint')(
		{ self: this },
		function* (): Effect.fn.Return<void, unknown> {
			const state = yield* durableObject('files.room.checkpoint.get', () =>
				this.ctx.storage.get<RoomState>('room'),
			).pipe(Effect.mapError(outboundCause))
			if (!state || state.checkpointId === state.revisionId) return
			return yield* legacy('files.room.checkpoint.withAccountWriteLease', () =>
				withAccountWriteLease({
					db: this.env.APP_DB,
					env: this.env,
					stableUserId: state.ownerId,
					holder: 'file-checkpoint',
					write: () => runEdge(this.persistCheckpoint()),
				}),
			)
		},
	)
	private persistCheckpoint = Effect.fn('files.room.persistCheckpoint')(
		{ self: this },
		function* (): Effect.fn.Return<void, unknown> {
			const state = yield* durableObject(
				'files.room.persistCheckpoint.get',
				() => this.ctx.storage.get<RoomState>('room'),
			).pipe(Effect.mapError(outboundCause))
			if (!state || state.checkpointId === state.revisionId) return
			const store = fileStoreRpc(this.env, state.ownerId)
			const content = yield* this.content(state)
			const result = yield* durableObject(
				'files.room.persistCheckpoint.write',
				() =>
					store.write({
						ownerId: state.ownerId,
						fileId: state.fileId,
						writeId: state.revisionId,
						baseRevisionId: state.checkpointId,
						content,
						collaborationState: state.state,
						actorId: state.actorId,
						profileId: state.profileId,
						author: state.author,
						maxBytes: Number(this.env.FILES_INCLUDED_BYTES ?? 0),
					}),
			).pipe(Effect.mapError(outboundCause))
			if (!result.ok)
				return yield* Effect.fail(
					new Error(
						'The file checkpoint changed outside its collaboration room.',
					),
				)
			yield* durableObject('files.room.persistCheckpoint.transaction', () =>
				this.ctx.storage.transaction((tx) =>
					runEdge(
						Effect.gen({ self: this }, function* () {
							yield* durableObject('files.room.persistCheckpoint.put', () =>
								tx.put('room', { ...state, checkpointId: state.revisionId }),
							).pipe(Effect.mapError(outboundCause))
							yield* durableObject('files.room.persistCheckpoint.delete', () =>
								tx.delete('checkpoint-outbox'),
							).pipe(Effect.mapError(outboundCause))
							yield* durableObject('files.room.persistCheckpoint.delete', () =>
								tx.delete('must-checkpoint'),
							).pipe(Effect.mapError(outboundCause))
						}),
					),
				),
			).pipe(Effect.mapError(outboundCause))
			yield* durableObject(
				'files.room.persistCheckpoint.releaseCollaboration',
				() => store.releaseCollaboration(state.ownerId, state.fileId),
			).pipe(Effect.mapError(outboundCause))
		},
	)
	webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
		return runEdge(this.webSocketMessageEffect(ws, raw))
	}
	private webSocketMessageEffect = Effect.fn('files.room.webSocketMessage')(
		{ self: this },
		function* (ws: WebSocket, raw: string | ArrayBuffer) {
			const attachment = ws.deserializeAttachment() as Attachment
			let operationId: string | undefined
			yield* Effect.gen({ self: this }, function* () {
				if (typeof raw !== 'string' || raw.length > 700_000)
					return yield* Effect.fail(new Error('Invalid collaboration message.'))
				const message = roomClientMessageSchema.parse(JSON.parse(raw)),
					state = yield* durableObject('files.room.webSocketMessage.get', () =>
						this.ctx.storage.get<RoomState>('room'),
					).pipe(Effect.mapError(outboundCause))
				operationId =
					message.type === 'update'
						? message.operationId
						: message.type === 'comment'
							? message.command.operationId
							: undefined
				if (!state) return yield* Effect.fail(new Error('File not found.'))
				const pass = createAccessPass()
				const { access } = yield* this.sessionAccess(
					attachment,
					state.fileId,
					pass,
				)
				if (!access.read) {
					ws.close(4003, 'Access revoked')
					return
				}
				if (message.type === 'update') {
					const receipt = yield* legacy(
						'files.room.webSocketMessage.withAccountWriteLease',
						() =>
							withAccountWriteLease({
								db: this.env.APP_DB,
								env: this.env,
								stableUserId: state.ownerId,
								holder: 'file-socket',
								write: () =>
									runEdge(
										this.updateEffect(
											attachment.request,
											state.fileId,
											message.operationId,
											message.update,
										),
									),
							}),
					)
					ws.send(
						JSON.stringify({
							type: 'ack',
							operationId: message.operationId,
							...receipt,
						} satisfies RoomServerMessage),
					)
				} else if (message.type === 'comment') {
					const receipt = yield* legacy(
						'files.room.webSocketMessage.withAccountWriteLease',
						() =>
							withAccountWriteLease({
								db: this.env.APP_DB,
								env: this.env,
								stableUserId: state.ownerId,
								holder: 'file-comment-socket',
								write: () =>
									runEdge(
										this.commentEffect(
											attachment.request,
											state.fileId,
											message.command,
										),
									),
							}),
					)
					const current = yield* durableObject(
						'files.room.webSocketMessage.get',
						() => this.ctx.storage.get<RoomState>('room'),
					).pipe(Effect.mapError(outboundCause))
					ws.send(
						JSON.stringify({
							type: 'ack',
							operationId: message.command.operationId,
							sequence: receipt.sequence,
							revisionId: current!.revisionId,
						} satisfies RoomServerMessage),
					)
				} else if (message.type === 'sync') {
					const doc = new Y.Doc()
					Y.applyUpdate(doc, state.state)
					ws.send(
						JSON.stringify({
							type: 'update',
							update: encodeCollaborationBytes(
								Y.encodeStateAsUpdate(
									doc,
									decodeCollaborationBytes(message.stateVector),
								),
							),
							sequence: state.sequence,
							revisionId: state.revisionId,
						} satisfies RoomServerMessage),
					)
					doc.destroy()
					const comments = yield* this.ledger.list()
					ws.send(
						JSON.stringify({
							type: 'comments',
							threads: comments.threads,
							comments: comments.comments,
							sequence: state.sequence,
						} satisfies RoomServerMessage),
					)
				} else {
					attachment.presence = {
						...attachment.presence,
						lastSeen: yield* Clock.currentTimeMillis,
						state:
							message.state === 'editing' && !access.write
								? 'viewing'
								: message.state,
						blockId: message.blockId,
						selection: message.selection,
					}
					ws.serializeAttachment(attachment)
					yield* this.touch(
						attachment.presence.actor,
						message.state === 'editing' ? 'edited' : 'viewed',
					)
					yield* this.broadcastPresence(pass)
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						if (
							error instanceof Error &&
							error.message === 'Session expired.'
						) {
							ws.close(4000, 'Session expired')
							return
						}
						ws.send(
							JSON.stringify({
								type: 'error',
								operationId,
								code:
									error instanceof Error &&
									/access|revoked/i.test(error.message)
										? 'forbidden'
										: 'invalid',
								message:
									error instanceof Error ? error.message : 'Could not sync.',
							} satisfies RoomServerMessage),
						)
					}),
				),
			)
		},
	)
	webSocketClose(ws: WebSocket, code: number) {
		return runEdge(this.webSocketCloseEffect(ws, code))
	}
	private webSocketCloseEffect = Effect.fn('files.room.webSocketClose')(
		{ self: this },
		function* (ws: WebSocket, code: number) {
			if (code === 1005 || code === 1006 || code === 1015) ws.close()
			else ws.close(code, 'Session closed')
			yield* this.broadcastPresence()
		},
	)
	webSocketError(ws: WebSocket) {
		return runEdge(this.webSocketErrorEffect(ws))
	}
	private webSocketErrorEffect = Effect.fn('files.room.webSocketError')(
		{ self: this },
		function* (ws: WebSocket) {
			ws.close(1011, 'Connection failed')
			yield* this.broadcastPresence()
		},
	)
	alarm() {
		return runEdge(this.alarmEffect())
	}
	private alarmEffect = Effect.fn('files.room.alarm')(
		{ self: this },
		function* () {
			yield* this.serial(
				Effect.gen({ self: this }, function* () {
					yield* this.ledger.deliverNotifications((name) =>
						d1('files.room.resolveMention', () =>
							this.env.APP_DB.prepare(
								'SELECT stable_user_id FROM users WHERE username = ? AND deleted_at IS NULL',
							)
								.bind(name)
								.first<{ stable_user_id: string }>(),
						).pipe(
							Effect.map((user) => user?.stable_user_id ?? null),
							Effect.mapError(outboundCause),
						),
					)
					const pass = createAccessPass()
					yield* this.broadcastNotifications(pass)
					const tickets = yield* durableObject('files.room.alarm.list', () =>
						this.ctx.storage.list<{ expiresAt: number }>({
							prefix: 'ticket:',
						}),
					).pipe(Effect.mapError(outboundCause))
					for (const [key, ticket] of tickets)
						if (ticket.expiresAt < (yield* Clock.currentTimeMillis))
							yield* durableObject('files.room.alarm.delete', () =>
								this.ctx.storage.delete(key),
							).pipe(Effect.mapError(outboundCause))
					if (tickets.size) yield* this.schedule()
					yield* this.checkpointEffect().pipe(
						Effect.catchCause(() => this.schedule()),
					)
					for (const ws of this.ctx.getWebSockets()) {
						const attachment = ws.deserializeAttachment() as Attachment
						if (
							attachment.presence.actor.kind === 'agent' &&
							(yield* Clock.currentTimeMillis) - attachment.presence.lastSeen >=
								collaborationLimits.agentPresenceMs
						)
							ws.close(4000, 'Session expired')
					}
					yield* this.broadcastPresence(pass)
					const expired = yield* durableObject('files.room.alarm.list', () =>
						this.ctx.storage.list<RecentParticipant>({
							prefix: 'recent:',
						}),
					).pipe(Effect.mapError(outboundCause))
					for (const [key, value] of expired)
						if (
							(yield* Clock.currentTimeMillis) - value.lastSeen >
							collaborationLimits.recentMs
						)
							yield* durableObject('files.room.alarm.delete', () =>
								this.ctx.storage.delete(key),
							).pipe(Effect.mapError(outboundCause))
					if (this.ctx.getWebSockets().length || this.agentPresence.size)
						yield* this.schedule()
				}),
			)
		},
	)
}
export function fileRoomRpc(env: Env, ownerId: OwnerId, fileId: string) {
	const stub = env.FILE_ROOM.get(
		env.FILE_ROOM.idFromName(`${ownerId}:file:${fileId}:v1`),
	)
	const rpc = stub as unknown as Pick<
		FileRoom,
		| 'read'
		| 'noteActivity'
		| 'setAgentPresence'
		| 'readPublished'
		| 'threadComments'
		| 'snapshot'
		| 'issueTicket'
		| 'update'
		| 'write'
		| 'comment'
		| 'flushForRead'
		| 'exportMetadata'
		| 'purge'
	>
	return {
		setAgentPresence: (...args: Parameters<FileRoom['setAgentPresence']>) =>
			rpc.setAgentPresence(...args),
		noteActivity: (...args: Parameters<FileRoom['noteActivity']>) =>
			rpc.noteActivity(...args),
		read: (...args: Parameters<FileRoom['read']>) => rpc.read(...args),
		threadComments: (...args: Parameters<FileRoom['threadComments']>) =>
			rpc.threadComments(...args),
		readPublished: (...args: Parameters<FileRoom['readPublished']>) =>
			rpc.readPublished(...args),
		snapshot: (...args: Parameters<FileRoom['snapshot']>) =>
			rpc.snapshot(...args),
		update: (...args: Parameters<FileRoom['update']>) => rpc.update(...args),
		write: (...args: Parameters<FileRoom['write']>) => rpc.write(...args),
		comment: (...args: Parameters<FileRoom['comment']>) => rpc.comment(...args),
		flushForRead: (...args: Parameters<FileRoom['flushForRead']>) =>
			rpc.flushForRead(...args),
		exportMetadata: (...args: Parameters<FileRoom['exportMetadata']>) =>
			rpc.exportMetadata(...args),
		purge: (...args: Parameters<FileRoom['purge']>) => rpc.purge(...args),

		openSession: (
			request: RequestContext,
			id: string,
			sessionId: string,
			session?: FileSessionProof,
		) =>
			runEdge(
				Effect.gen(function* () {
					const proof = session ?? {
						issuedAt: yield* Clock.currentTimeMillis,
						expiresAt: (yield* Clock.currentTimeMillis) + 15 * 60_000,
					}
					const ticket = yield* durableObject(
						'files.room.issueSessionTicket',
						() => rpc.issueTicket(request, id, sessionId, proof),
					).pipe(Effect.mapError(outboundCause))
					return yield* durableObject('files.room.upgradeSession', () =>
						stub.fetch(
							new Request(`https://file-room/socket?ticket=${ticket}`, {
								headers: { Upgrade: 'websocket' },
							}),
						),
					).pipe(Effect.mapError(outboundCause))
				}),
			),
	}
}
