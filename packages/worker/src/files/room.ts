import {
	type PresentationPosition,
	presentationAudiencePosition,
	type PresentationSession,
	presentationSessionStatus,
} from '#universal/presentation-session.ts'
import {
	readWorkspacePresentation,
	publicWorkspacePresentation,
	presentationSnapshotsSchema,
	type PresentationAudienceData,
	workspacePresentationMediaType,
} from '#universal/workspace-presentation.ts'
import {
	isMcpCallerError,
	McpCallerError,
} from '#worker/errors/caller-error.ts'
import { reportConsumerWarning } from '#worker/outbound/consumer-errors.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { allStorageRows } from './storage-pages.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { DurableObject } from 'cloudflare:workers'
import { AsyncLocalStorage } from 'node:async_hooks'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import * as Y from 'yjs'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { fileStoreRpc } from './client.ts'
import {
	filesTransferState,
	readFilesTransferAttempt,
	type FilesTransferFence,
} from './transfer-fence.ts'
import {
	fileCollaborationAccess,
	type FileAccessLookups,
} from './collaboration-access.ts'
import { workspacePageMediaType } from '#universal/workspace-page.ts'
import { commentAnchorExists } from '#universal/comment-anchor.ts'
import { CommentLedger } from './comment-ledger.ts'
import {
	createCollaborativeDocument,
	createPageSuggestionAnchor,
	applyCollaborativePageSuggestion,
	initializePresentationNotes,
	initializePageBlockRanks,
	collaborativeContent,
	replaceCollaborativeContent,
} from '#universal/collaborative-document.ts'
import {
	collaborationLimits,
	pageSuggestionAnchorSchema,
	decodeCollaborationBytes,
	encodeCollaborationBytes,
	roomClientMessageSchema,
	type CollaborationActor,
	type FilePresence,
	type RecentParticipant,
	type RoomSnapshot,
	type RoomServerMessage,
	type CommentCommand,
	type FileThread,
} from '#universal/file-collaboration.ts'
import type { FileMetadata } from '#universal/files.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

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
	presentationNotesVersion?: 1
	pageBlockRanksVersion?: 1
}
type RoomHead = Pick<
	RoomState,
	'revisionId' | 'sequence' | 'updatedAt' | 'author' | 'actorId' | 'profileId'
>
/**
 * Live keystrokes append one entry instead of rewriting the room record.
 * {@link FileRoom.room} folds entries back into `room` under the serial lock.
 */
type RoomLogEntry = { updates: Array<Uint8Array>; head: RoomHead }
const roomLogPrefix = 'room-log:'
const roomLogKey = (sequence: number) =>
	roomLogPrefix + String(sequence).padStart(16, '0')
type UpdateReceipt = {
	fingerprint: string
	sequence: number
	revisionId: string
}
/** The in-memory document the socket fast path edits. Storage stays authoritative. */
type LiveRoom = {
	doc: Y.Doc
	state: RoomState
	generation: number
	logEntries: number
	contentBytes: number
	stateBytes: number
	dirty: boolean
	lastActor?: CollaborationActor
	receipts: Map<string, UpdateReceipt>
}
/**
 * Socket edits skip per-keystroke D1, lease and FileStore round trips. Access
 * and the account write lease are reused for these windows; the alarm's full
 * pass still rechecks every socket at least every five seconds.
 */
const liveRoomTiming = {
	accessMs: 10_000,
	leaseMs: 10_000,
	commitMs: 250,
	compactEntries: 100,
	exactPathMs: 30_000,
} as const
const liveClientOrigin = Symbol('file-room-client')
const liveServerOrigin = Symbol('file-room-server')
const insideSerial = new AsyncLocalStorage<object>()
export type FileSessionProof = { issuedAt: number; expiresAt: number }
type PresentationAudienceAccess =
	| { kind: 'member'; request: RequestContext; session: FileSessionProof }
	| { kind: 'public'; orgSlug: string; rootId: string; tokenHash: string }
	| { kind: 'invite'; orgSlug: string; tokenHash: string }

type AudienceSubscription = {
	ownerId: OwnerId
	fileId: string
	sessionId: string
	access: PresentationAudienceAccess
}

const audienceTag = 'presentation-audience'
const observerTag = 'file-observer'
const audienceSessionTag = (id: string) => 'presentation:' + id

type ObserverAttachment = {
	request: RequestContext
	session: FileSessionProof
	revisionId: string
}

type Attachment = Omit<ObserverAttachment, 'revisionId'> & {
	presence: FilePresence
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
/** `reuse` lets hot paths take a session's recently verified access. */
function createAccessPass(reuse = false) {
	const lookups: FileAccessLookups = { bindings: new Map(), enabled: new Map() }
	return {
		reuse,
		sessions: new Map<string, Promise<SessionAccess>>(),
		liveUsers: new Map<string, Promise<LiveUserRow | null>>(),
		lookups,
	}
}
/**
 * Applies logged live edits to `doc` and returns the newest head. A serial
 * write (an agent's `write`, an accepted suggestion) can land after earlier
 * live entries; its higher sequence keeps its revision id as the head.
 */
function applyRoomLog(
	doc: Y.Doc,
	state: RoomState,
	log: Map<string, RoomLogEntry>,
): RoomHead {
	let head: RoomHead = state
	for (const entry of log.values()) {
		for (const update of entry.updates) Y.applyUpdate(doc, update)
		if (entry.head.sequence > head.sequence) head = entry.head
	}
	return {
		revisionId: head.revisionId,
		sequence: head.sequence,
		updatedAt: head.updatedAt,
		author: head.author,
		actorId: head.actorId,
		profileId: head.profileId,
	}
}
function presenceActor(actor: CollaborationActor): CollaborationActor {
	return actor.kind === 'agent' && !actor.profileId
		? { ...actor, id: `${actor.id}:client:${actor.clientKind ?? 'unknown'}` }
		: actor
}
const sessionKey = (attachment: Attachment) =>
	JSON.stringify([attachment.request, attachment.session.issuedAt])
function assertUnexpired(session: FileSessionProof | undefined) {
	if (!session?.expiresAt || session.expiresAt <= Date.now())
		throw new Error('Session expired.')
}
const unavailableCode = (error: unknown) =>
	error instanceof Error && error.message === 'Session expired.' ? 4000 : 4003
export class FileRoom extends DurableObject<Env> {
	private ledger: CommentLedger
	private agentPresence = new Map<string, FilePresence>()
	private queue: Promise<unknown> = Promise.resolve()
	private live: LiveRoom | undefined
	private liveLoad: Promise<LiveRoom | undefined> | undefined
	private generation = 0
	private lastSequence = 0
	private textFile: boolean | undefined
	private scope: Pick<RoomState, 'ownerId' | 'fileId' | 'mediaType'> | undefined
	private accessCache = new Map<
		string,
		{
			expiresAt: number
			promise: Promise<SessionAccess>
			value?: SessionAccess
		}
	>()
	private writableUntil = 0
	private leaseCheck: Promise<boolean> | undefined
	private exactUntil = 0
	private commitTimer: ReturnType<typeof setTimeout> | undefined
	private alarmAt: number | undefined
	private transferBlocked = false
	private touched = new Map<string, number>()
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		this.ledger = new CommentLedger(ctx.storage)
	}
	private collaborationSockets() {
		return this.ctx
			.getWebSockets()
			.filter((ws) => this.ctx.getTags(ws).length === 0)
	}

	async issueAudienceTicket(
		subscription: AudienceSubscription,
		knownRevision?: string,
	) {
		const ticket = crypto.randomUUID()
		await this.ctx.storage.put(`ticket:${ticket}`, {
			subscription,
			knownRevision,
			expiresAt: Date.now() + 30_000,
		})
		await this.schedule()
		return ticket
	}

	private async audienceCanRead({
		ownerId,
		fileId,
		access,
	}: AudienceSubscription) {
		if (access.kind === 'member') {
			await this.assertSession(access.request, access.session)
			const verified = await fileCollaborationAccess(
				this.env,
				access.request,
				fileId,
			)
			if (verified.request.org.id !== ownerId || !verified.access.read)
				throw new Error('Presentation unavailable.')
			return
		}
		const { resolveLivePresentationFile, resolvePublicPresentationFile } =
			await import('./public-links.ts')
		const result =
			access.kind === 'invite'
				? await resolveLivePresentationFile(this.env, access.orgSlug, fileId)
				: await resolvePublicPresentationFile(
						this.env,
						access.orgSlug,
						access.rootId,
						fileId,
						access.tokenHash,
					)
		if (result.ownerId !== ownerId) throw new Error('Presentation unavailable.')
	}

	private async openAudience(
		subscription: AudienceSubscription,
		knownRevision?: string,
	) {
		return this.serial(async () => {
			await this.audienceCanRead(subscription)
			const { ownerId, fileId, sessionId, access } = subscription
			const snapshot = await this.publicPresentationSession(
				ownerId,
				fileId,
				sessionId,
				knownRevision,
				access.kind === 'invite' ? access.tokenHash : undefined,
			)
			if (!snapshot) throw new Error('Presentation unavailable.')
			const { 0: client, 1: server } = new WebSocketPair()
			this.ctx.acceptWebSocket(server, [
				audienceTag,
				audienceSessionTag(sessionId),
			])
			server.serializeAttachment(subscription)
			server.send(JSON.stringify(snapshot))
			if (snapshot.status === 'ended') server.close(1000, 'Presentation ended')
			else await this.schedule()
			return new Response(null, { status: 101, webSocket: client })
		})
	}

	private async broadcastAudience(sessionId?: string) {
		const sockets = this.ctx.getWebSockets(
			sessionId ? audienceSessionTag(sessionId) : audienceTag,
		)
		const sessions = new Map<string, Promise<PresentationSession | undefined>>()
		const sharedAccess = new Map<string, Promise<void>>()
		await Promise.all(
			sockets.map(async (ws) => {
				if (ws.readyState !== WebSocket.OPEN) return
				const subscription = ws.deserializeAttachment() as AudienceSubscription
				try {
					const id = subscription.sessionId
					let pending = sessions.get(id)
					if (!pending) {
						pending = this.ctx.storage.get<PresentationSession>(
							`presentation-session:${id}`,
						)
						sessions.set(id, pending)
					}
					const session = await pending
					if (
						!session ||
						(subscription.access.kind === 'invite' &&
							session.invitationHash !== subscription.access.tokenHash)
					)
						throw new Error('Presentation unavailable.')
					const { access } = subscription
					if (access.kind === 'member') await this.audienceCanRead(subscription)
					else {
						const key = JSON.stringify(access)
						let verified = sharedAccess.get(key)
						if (!verified) {
							verified = this.audienceCanRead(subscription)
							sharedAccess.set(key, verified)
						}
						await verified
					}
					const snapshot = presentationAudiencePosition(session)
					ws.send(JSON.stringify(snapshot))
					if (snapshot.status === 'ended') ws.close(1000, 'Presentation ended')
				} catch (error) {
					console.info('Presentation audience access ended', error)
					if (ws.readyState === WebSocket.OPEN) {
						ws.send(JSON.stringify({ unavailable: true }))
						ws.close(4003, 'Presentation unavailable')
					}
				}
			}),
		)
	}

	/**
	 * Serializes room operations with an in-memory queue. It does not hold the
	 * input gate: `blockConcurrencyWhile` around D1/RPC work stalled every
	 * socket and could starve until the runtime reset the object. Live socket
	 * edits run beside this queue and only append log entries.
	 */
	private serial<T>(run: () => Promise<T>, transfer = false) {
		if (insideSerial.getStore() === this) return run()
		const settled = this.queue.then(() =>
			insideSerial.run(this, async () => {
				try {
					if (!transfer) await this.assertTransferAvailable()
					return { ok: true as const, value: await run() }
				} catch (error) {
					return {
						ok: false as const,
						message:
							error instanceof Error ? error.message : 'File operation failed.',
						caller: isMcpCallerError(error),
					}
				}
			}),
		)
		this.queue = settled
		return settled.then((result) => {
			if (!result.ok) {
				throw result.caller
					? new McpCallerError(result.message)
					: new Error(result.message)
			}
			return result.value
		})
	}
	private async assertTransferAvailable() {
		const fence = await this.ctx.storage.get<
			FilesTransferFence & { ownerId: OwnerId }
		>('transfer-fence')
		if (!fence && !this.transferBlocked) return
		if (fence && (await this.recoverExpiredTransfer(fence))) return
		if (
			fence?.role === 'target' &&
			(await filesTransferState(this.env.APP_DB, fence.ownerId, fence)) ===
				'committed'
		) {
			const released = await this.ctx.storage.transaction(async (tx) => {
				const current = await tx.get<FilesTransferFence>('transfer-fence')
				if (!current) return true
				if (current.id !== fence.id) return false
				await tx.delete('transfer-fence')
				return true
			})
			if (!released)
				throw new McpCallerError(
					'File collaboration is temporarily unavailable during transfer.',
				)
			this.transferBlocked = false
			await this.schedule()
			return
		}
		throw new McpCallerError(
			'File collaboration is temporarily unavailable during transfer.',
		)
	}
	private async recoverExpiredTransfer(
		fence: FilesTransferFence & { ownerId: OwnerId },
	) {
		const attempt = await readFilesTransferAttempt(
			this.env.APP_DB,
			fence.ownerId,
			fence,
		)
		if (!attempt.expired || attempt.state !== 'aborted') return false
		await this.transferReleaseFence(fence.ownerId, fence)
		return true
	}
	private async bound(request: RequestContext, fileId: string) {
		const verified = await fileCollaborationAccess(this.env, request, fileId)
		if (!verified.access.read) throw new Error('File access was revoked.')
		const store = fileStoreRpc(this.env, request.org.id),
			file = await withDeadline(
				{ label: 'store.metadata', timeoutMs: outboundTimeoutMs.durableObject },
				() => store.metadata(request.org.id, fileId),
			)
		if (!file?.revisionId || file.trashedAt)
			throw new McpCallerError('File not found.')
		this.textFile = file.encoding !== 'base64'
		let state = await this.room()
		if (state && (state.ownerId !== request.org.id || state.fileId !== fileId))
			throw new Error('File room scope mismatch.')
		if (!state) {
			const original =
				file.encoding === 'base64'
					? { ...file, content: '' }
					: await withDeadline(
							{
								label: 'store.read',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => store.read(request.org.id, fileId),
						)
			const checkpoint = await withDeadline(
				{
					label: 'store.read_collaboration_checkpoint',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => store.readCollaborationCheckpoint(request.org.id, fileId),
			)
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
			this.invalidateLive()
			await withDeadline(
				{
					label: 'store.activate_collaboration',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => store.activateCollaboration(request.org.id, fileId),
			)
			await this.ctx.storage.put('room', state)
		}
		if (
			state.mediaType === workspacePresentationMediaType &&
			state.presentationNotesVersion !== 1
		) {
			const document = new Y.Doc()
			Y.applyUpdate(document, state.state)
			initializePresentationNotes(document)
			state.state = Y.encodeStateAsUpdate(document)
			document.destroy()
			state.presentationNotesVersion = 1
			await this.ctx.storage.put('room', state)
			this.invalidateLive()
		}
		if (
			state.mediaType === workspacePageMediaType &&
			state.pageBlockRanksVersion !== 1
		) {
			const document = new Y.Doc()
			Y.applyUpdate(document, state.state)
			initializePageBlockRanks(document)
			state.state = Y.encodeStateAsUpdate(document)
			document.destroy()
			state.pageBlockRanksVersion = 1
			await this.ctx.storage.put('room', state)
			this.invalidateLive()
		}
		state.sequence = Math.max(
			state.sequence,
			(await this.ctx.storage.get<number>('sequence')) ?? 0,
		)
		if (file.encoding === 'base64' && state.checkpointId !== file.revisionId) {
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
			await this.ledger.refreshAnchors((anchor) =>
				anchor.kind === 'audio' || anchor.kind === 'image'
					? anchor.revisionId === file.revisionId
					: undefined,
			)
			await this.ctx.storage.put({ room: state, sequence: state.sequence })
			this.invalidateLive()
		}
		this.scope = state
		this.noteSequence(state.sequence)
		return { ...verified, state, file, store }
	}
	private metadata(file: FileMetadata, state: RoomState): FileMetadata {
		return {
			...file,
			headVersion: state.revisionId,
			headBytes: state.bytes,
			updatedAt: state.updatedAt,
		}
	}

	private content(state: RoomState) {
		const doc = new Y.Doc()
		try {
			Y.applyUpdate(doc, state.state)
			return collaborativeContent(doc, state.mediaType)
		} finally {
			doc.destroy()
		}
	}
	/**
	 * Returns the room record with every live log entry folded in. Only call it
	 * under {@link serial}: a fold racing another serial write could drop edits.
	 */
	private async room(persist = true) {
		const [state, log] = await Promise.all([
			this.ctx.storage.get<RoomState>('room'),
			this.ctx.storage.list<RoomLogEntry>({ prefix: roomLogPrefix }),
		])
		if (!state || !log.size) return state
		const doc = new Y.Doc()
		try {
			Y.applyUpdate(doc, state.state)
			const head = applyRoomLog(doc, state, log)
			const bytes = new TextEncoder().encode(
				collaborativeContent(doc, state.mediaType),
			)
			const next: RoomState = {
				...state,
				...head,
				state: Y.encodeStateAsUpdate(doc),
				hash: await sha256Hex(bytes),
				bytes: bytes.byteLength,
			}
			if (!persist) return next
			const keys = [...log.keys()]
			await this.ctx.storage.transaction(async (tx) => {
				await tx.put('room', next)
				for (let i = 0; i < keys.length; i += 128)
					await tx.delete(keys.slice(i, i + 128))
			})
			if (this.live) this.live.logEntries = 0
			return next
		} finally {
			doc.destroy()
		}
	}
	/**
	 * Current document bytes and head. Live edits may have landed after the
	 * caller's fold, so prefer the live document when one is loaded.
	 */
	private currentState(state: RoomState) {
		const live = this.live
		return live
			? {
					state: Y.encodeStateAsUpdate(live.doc),
					revisionId: live.state.revisionId,
					sequence: live.state.sequence,
				}
			: state
	}
	/** Drops the live document after a serial write changed the room content. */
	private invalidateLive() {
		this.generation++
		this.live?.doc.destroy()
		this.live = undefined
	}
	private noteSequence(sequence: number) {
		this.lastSequence = Math.max(this.lastSequence, sequence)
	}
	/** Owner, file and media type never change for a room. */
	private async roomScope() {
		if (this.scope) return this.scope
		const state = await this.ctx.storage.get<RoomState>('room')
		if (state)
			this.scope = {
				ownerId: state.ownerId,
				fileId: state.fileId,
				mediaType: state.mediaType,
			}
		return this.scope
	}
	/** Rebuilds the live document from the room record and its log. Read-only. */
	private loadLive() {
		if (this.live) return Promise.resolve(this.live)
		if (this.liveLoad) return this.liveLoad
		const generation = this.generation
		const load = (async () => {
			const { state, log, sequence } = await this.ctx.storage.transaction(
				async (tx) => ({
					state: await tx.get<RoomState>('room'),
					log: await tx.list<RoomLogEntry>({ prefix: roomLogPrefix }),
					sequence: (await tx.get<number>('sequence')) ?? 0,
				}),
			)
			if (!state) return undefined
			const doc = new Y.Doc()
			Y.applyUpdate(doc, state.state)
			const head = applyRoomLog(doc, state, log)
			let contentBytes = Number.POSITIVE_INFINITY
			try {
				contentBytes = new TextEncoder().encode(
					collaborativeContent(doc, state.mediaType),
				).byteLength
			} catch {
				// An invalid document keeps every edit on the exact path.
			}
			if (generation !== this.generation || this.live) {
				doc.destroy()
				return this.live
			}
			const live: LiveRoom = {
				doc,
				state: {
					...state,
					...head,
					sequence: Math.max(head.sequence, sequence),
				},
				generation,
				logEntries: log.size,
				contentBytes,
				stateBytes: Y.encodeStateAsUpdate(doc).byteLength,
				dirty: false,
				receipts: new Map(),
			}
			this.scope = state
			this.noteSequence(live.state.sequence)
			this.live = live
			return live
		})()
		const settled = load.finally(() => {
			if (this.liveLoad === settled) this.liveLoad = undefined
		})
		this.liveLoad = settled
		return settled
	}
	private rememberAccess(key: string, promise: Promise<SessionAccess>) {
		const entry: {
			expiresAt: number
			promise: Promise<SessionAccess>
			value?: SessionAccess
		} = { expiresAt: Date.now() + liveRoomTiming.accessMs, promise }
		this.accessCache.set(key, entry)
		promise.then(
			(value) => {
				entry.value = value
			},
			(error: unknown) => {
				// Callers awaiting `promise` answer the socket; forget it here.
				console.info('File room access check failed', error)
				if (this.accessCache.get(key) === entry) this.accessCache.delete(key)
			},
		)
	}
	/** Recently verified access for a session, or `undefined` when stale. */
	private freshAccess(attachment: Attachment) {
		const entry = this.accessCache.get(sessionKey(attachment))
		return entry && entry.expiresAt > Date.now() ? entry : undefined
	}
	/**
	 * Confirms the owner account accepted a write lease recently. Live edits
	 * reuse it instead of taking a D1 check and UserMeter lease per keystroke;
	 * {@link commit} renews it while people type.
	 */
	private leaseFresh(ownerId: OwnerId) {
		if (this.writableUntil > Date.now()) return Promise.resolve(true)
		this.leaseCheck ??= withAccountWriteLease({
			db: this.env.APP_DB,
			env: this.env,
			stableUserId: ownerId,
			holder: 'file-socket',
			write: async () => {},
		})
			.then(
				() => {
					this.writableUntil = Date.now() + liveRoomTiming.leaseMs
					return true
				},
				(error: unknown) => {
					// The exact path takes the lease again and reports the refusal.
					console.info('File room write lease unavailable', error)
					return false
				},
			)
			.finally(() => {
				this.leaseCheck = undefined
			})
		return this.leaseCheck
	}
	/**
	 * Applies a socket edit to the live document, appends it to the room log,
	 * relays it and acknowledges it, without a D1 query or RPC in the common
	 * case. Returns false when the exact path in {@link update} must decide:
	 * binary files, stale access or lease, pending forced checkpoints, reused
	 * operation ids, quota trouble, or an update the room would reject.
	 */
	private async fastUpdate(
		ws: WebSocket,
		attachment: Attachment,
		message: { operationId: string; update: string },
	) {
		if (
			this.textFile !== true ||
			this.exactUntil > Date.now() ||
			this.transferBlocked
		)
			return false
		if (await this.ctx.storage.get('transfer-fence')) return false
		const bytes = decodeCollaborationBytes(message.update)
		if (bytes.byteLength > collaborationLimits.updateBytes) return false
		const live = await this.loadLive()
		if (!live) return false
		const { access, actor } = await this.sessionAccess(
			attachment,
			live.state.fileId,
			createAccessPass(true),
		)
		if (!access.read || !access.write) return false
		if (!(await this.leaseFresh(live.state.ownerId))) return false
		if (await this.ctx.storage.get('must-checkpoint')) return false
		const fingerprint = await sha256Hex(
			new TextEncoder().encode(
				JSON.stringify({ actor: actor.id, update: message.update }),
			),
		)
		const stored =
			live.receipts.get(message.operationId) ??
			(await this.ctx.storage.get<UpdateReceipt>(
				`update-receipt:${message.operationId}`,
			))
		// Everything below is synchronous, so no serial write can interleave.
		if (
			this.transferBlocked ||
			live !== this.live ||
			live.generation !== this.generation
		)
			return false
		const receipt = live.receipts.get(message.operationId) ?? stored
		if (receipt) {
			if (receipt.fingerprint !== fingerprint) return false
			this.send(
				ws,
				JSON.stringify({
					type: 'ack',
					operationId: message.operationId,
					sequence: receipt.sequence,
					revisionId: receipt.revisionId,
				} satisfies RoomServerMessage),
			)
			return true
		}
		const { mediaType } = live.state
		const applied: Array<Uint8Array> = [],
			generated: Array<Uint8Array> = []
		const collect = (update: Uint8Array, origin: unknown) =>
			(origin === liveServerOrigin ? generated : applied).push(update)
		let contentBytes: number, stateBytes: number
		live.doc.on('update', collect)
		try {
			Y.applyUpdate(live.doc, bytes, liveClientOrigin)
			if (mediaType === workspacePageMediaType)
				live.doc.transact(
					() => initializePageBlockRanks(live.doc),
					liveServerOrigin,
				)
			contentBytes = applied.length
				? new TextEncoder().encode(collaborativeContent(live.doc, mediaType))
						.byteLength
				: live.contentBytes
			stateBytes = applied.length
				? Y.encodeStateAsUpdate(live.doc).byteLength
				: live.stateBytes
		} catch {
			// Partly applied: rebuild from storage and let the exact path reject it.
			this.invalidateLive()
			return false
		} finally {
			live.doc.off('update', collect)
		}
		if (contentBytes > 65536 || stateBytes > collaborationLimits.stateBytes) {
			this.invalidateLive()
			return false
		}
		const sequence = Math.max(live.state.sequence, this.lastSequence) + 1
		const head: RoomHead = {
			revisionId: crypto.randomUUID(),
			sequence,
			updatedAt: new Date().toISOString(),
			author: actor.name,
			actorId: actor.personId,
			profileId: actor.profileId,
		}
		const accepted: UpdateReceipt = {
			fingerprint,
			sequence,
			revisionId: head.revisionId,
		}
		// Not awaited: the output gate holds the relay and the ack until this
		// write is durable, so nothing is acknowledged before it persists.
		this.ctx.storage
			.put({
				[roomLogKey(sequence)]: {
					updates: [bytes, ...generated],
					head,
				} satisfies RoomLogEntry,
				sequence,
				[`update-receipt:${message.operationId}`]: accepted,
				'checkpoint-outbox': { revisionId: head.revisionId },
			})
			.catch((error: unknown) =>
				reportHandledError('file-room-live-log-write', error),
			)
		live.state = { ...live.state, ...head }
		live.logEntries++
		live.contentBytes = contentBytes
		live.stateBytes = stateBytes
		live.dirty = true
		live.lastActor = actor
		live.receipts.set(message.operationId, accepted)
		if (live.receipts.size > 512)
			live.receipts.delete(live.receipts.keys().next().value!)
		this.noteSequence(sequence)
		const relay = (update: Uint8Array) =>
			JSON.stringify({
				type: 'update',
				update: encodeCollaborationBytes(update),
				...(actor.kind === 'agent' && {
					agent: { id: presenceActor(actor).id, name: actor.name },
				}),
				sequence,
				revisionId: head.revisionId,
			} satisfies RoomServerMessage)
		if (applied.length) {
			const others = relay(
				applied.length === 1 ? applied[0]! : Y.mergeUpdates(applied),
			)
			for (const socket of this.collaborationSockets())
				if (socket !== ws) this.deliver(socket, others, live.state.fileId)
		}
		if (generated.length)
			this.send(
				ws,
				relay(
					generated.length === 1 ? generated[0]! : Y.mergeUpdates(generated),
				),
			)
		this.send(
			ws,
			JSON.stringify({
				type: 'ack',
				operationId: message.operationId,
				sequence,
				revisionId: head.revisionId,
			} satisfies RoomServerMessage),
		)
		this.scheduleCommit()
		if (this.alarmAt === undefined || this.alarmAt > Date.now() + 5000)
			void this.schedule().catch((error: unknown) =>
				reportHandledError('file-room-live-schedule', error),
			)
		return true
	}
	/** Sends to a socket whose access is fresh, rechecking stale sessions first. */
	private deliver(ws: WebSocket, payload: string, fileId: string) {
		if (ws.readyState !== WebSocket.OPEN) return
		const attachment = ws.deserializeAttachment() as Attachment | null
		try {
			if (!attachment) throw new Error('Missing file session.')
			assertUnexpired(attachment.session)
		} catch (error) {
			ws.close(unavailableCode(error), 'Session unavailable')
			return
		}
		const verified = this.freshAccess(attachment)?.value
		if (verified) {
			if (verified.access.read) this.send(ws, payload)
			else ws.close(4003, 'Access revoked')
			return
		}
		void this.sessionAccess(attachment, fileId, createAccessPass(true)).then(
			({ access }) => {
				if (ws.readyState !== WebSocket.OPEN) return
				if (access.read) this.send(ws, payload)
				else ws.close(4003, 'Access revoked')
			},
			(error: unknown) => {
				console.info('File room session unavailable', error)
				ws.close(unavailableCode(error), 'Session unavailable')
			},
		)
	}
	private scheduleCommit() {
		if (this.commitTimer) return
		this.commitTimer = setTimeout(() => {
			this.commitTimer = undefined
			void this.serial(() => this.commit()).catch((error: unknown) =>
				reportHandledError('file-room-live-commit', error),
			)
		}, liveRoomTiming.commitMs)
	}
	/**
	 * The per-edit work the fast path defers: quota reservation (which also
	 * renews the write lease), comment anchor refresh, recent activity,
	 * revision observers and log compaction. Runs at most every
	 * {@link liveRoomTiming.commitMs} while people type.
	 */
	private async commit() {
		const live = this.live
		if (!live?.dirty) return
		live.dirty = false
		const { state } = live
		try {
			await withAccountWriteLease({
				db: this.env.APP_DB,
				env: this.env,
				stableUserId: state.ownerId,
				holder: 'file-socket',
				write: () =>
					withDeadline(
						{
							label: 'file_store.reserve_collaboration',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							fileStoreRpc(this.env, state.ownerId).reserveCollaboration({
								ownerId: state.ownerId,
								fileId: state.fileId,
								bytes: live.contentBytes + live.stateBytes,
								maxBytes: Number(this.env.FILES_INCLUDED_BYTES ?? 0),
							}),
					),
			})
			this.writableUntil = Date.now() + liveRoomTiming.leaseMs
		} catch (error) {
			// Over quota or the account stopped accepting writes: send the next
			// edits through the exact path so they are refused per update.
			reportHandledError('file-room-live-reserve', error)
			this.exactUntil = Date.now() + liveRoomTiming.exactPathMs
			this.writableUntil = 0
		}
		const anchorsChanged = await this.ledger.refreshAnchors(
			(anchor, thread) => {
				if (thread.suggestion?.status === 'pending') {
					const target = pageSuggestionAnchorSchema.safeParse(anchor)
					if (!target.success) return false
					const probe = new Y.Doc()
					try {
						Y.applyUpdate(probe, Y.encodeStateAsUpdate(live.doc))
						applyCollaborativePageSuggestion(
							probe,
							target.data,
							target.data.quote,
						)
						return true
					} catch {
						return false
					} finally {
						probe.destroy()
					}
				}
				return commentAnchorExists(
					live.doc,
					state.mediaType,
					anchor,
					live.state.revisionId,
				)
			},
		)
		if (anchorsChanged) {
			const comments = await this.ledger.list()
			await this.broadcast(
				{
					type: 'comments',
					threads: comments.threads,
					comments: comments.comments,
					sequence: live.state.sequence,
				},
				createAccessPass(true),
			)
		}
		if (live.lastActor) await this.touch(live.lastActor, 'edited')
		await this.notifyObservers(live.state)
		if (live.logEntries >= liveRoomTiming.compactEntries) await this.room()
	}
	async read(request: RequestContext, fileId: string) {
		return this.serial(async () => {
			const { state, file, actor } = await this.bound(request, fileId)
			await this.touch(actor, 'viewed')
			return { ...this.metadata(file, state), content: this.content(state) }
		})
	}
	async noteActivity(
		request: RequestContext,
		fileId: string,
		action: 'viewed' | 'edited',
	) {
		return this.serial(async () => {
			const { actor, access, state } = await this.bound(request, fileId)
			if (action === 'edited' && !access.write)
				throw new Error('Write access is required.')
			await this.touch(actor, action)
			const pass = createAccessPass()
			if (action === 'edited')
				await this.broadcast(
					{
						type: 'file',
						revisionId: state.revisionId,
						sequence: state.sequence,
					},
					pass,
				)
			await this.broadcastPresence(pass)
		})
	}
	private async recent() {
		const now = Date.now()
		const rows = await this.ctx.storage.list<RecentParticipant>({
			prefix: 'recent:',
		})
		return Array.from(rows.values())
			.filter((p) => now - p.lastSeen < collaborationLimits.recentMs)
			.sort((a, b) => b.lastSeen - a.lastSeen)
			.slice(0, 64)
	}
	private presence() {
		const now = Date.now()
		const connected = this.collaborationSockets()
			.filter((ws) => ws.readyState === WebSocket.OPEN)
			.map((ws) => (ws.deserializeAttachment() as Attachment)?.presence)
			.filter(
				(p): p is FilePresence =>
					!!p &&
					(p.actor.kind !== 'agent' ||
						now - p.lastSeen < collaborationLimits.agentPresenceMs),
			)
			.map((p) => ({ ...p, actor: presenceActor(p.actor) }))
		for (const [id, presence] of this.agentPresence)
			if (now - presence.lastSeen >= collaborationLimits.agentPresenceMs)
				this.agentPresence.delete(id)
		return [...connected, ...this.agentPresence.values()]
	}
	async setAgentPresence(
		request: RequestContext,
		fileId: string,
		presence: Pick<FilePresence, 'state' | 'blockId' | 'selection'> | null,
	) {
		return this.serial(async () => {
			const { actor, access } = await this.bound(request, fileId)
			if (actor.kind !== 'agent')
				throw new Error('Agent credentials are required.')
			if (presence?.state === 'editing' && !access.write)
				throw new Error('File edit access is required.')
			const participant = presenceActor(actor)
			const { kind, id } = request.credential
			const key =
				kind === 'mcp-oauth' && id && !actor.profileId
					? JSON.stringify([actor.id, id, request.clientKind])
					: participant.id
			if (presence) {
				this.agentPresence.set(key, {
					...presence,
					sessionId:
						this.agentPresence.get(key)?.sessionId ?? crypto.randomUUID(),
					actor: participant,
					lastSeen: Date.now(),
				})
				await this.touch(
					actor,
					presence.state === 'editing' ? 'edited' : 'viewed',
				)
				await this.schedule()
			} else this.agentPresence.delete(key)
			await this.broadcastPresence()
			return { ok: true as const }
		})
	}

	private async touch(
		participant: CollaborationActor,
		lastAction: RecentParticipant['lastAction'],
	) {
		const actor = presenceActor(participant)
		const previous = await this.ctx.storage.get<RecentParticipant>(
			`recent:${actor.id}`,
		)
		if (
			!previous ||
			Date.now() - previous.lastSeen >
				(actor.kind === 'agent' ? 5000 : 30_000) ||
			lastAction !== previous.lastAction ||
			actor.clientKind !== previous.actor.clientKind
		) {
			const entry = {
				id: actor.id,
				actor,
				lastSeen: Date.now(),
				lastAction,
				...(actor.kind === 'agent' ? { activeUntil: Date.now() + 15_000 } : {}),
			} satisfies RecentParticipant
			if (!previous && actor.id !== participant.id) {
				await this.ctx.storage.transaction(async (tx) => {
					await tx.put(`recent:${actor.id}`, entry)
					await tx.delete(`recent:${participant.id}`)
				})
			} else await this.ctx.storage.put(`recent:${actor.id}`, entry)
		}
	}
	async snapshot(request: RequestContext, fileId: string, cursor?: string) {
		return this.serial(async () => {
			const { state, actor, access } = await this.bound(request, fileId)
			const comments = await this.ledger.list(cursor)
			const current = this.currentState(state)
			return {
				...comments,
				notifications: await this.ledger.notifications(actor.id),
				state: encodeCollaborationBytes(current.state),
				revisionId: current.revisionId,
				sequence: current.sequence,
				actor,
				access,
				presence: this.presence(),
				recent: await this.recent(),
			}
		})
	}
	async threadComments(
		request: RequestContext,
		fileId: string,
		threadId: string,
		cursor?: string,
	) {
		return this.serial(async () => {
			await this.bound(request, fileId)
			return this.ledger.listComments(threadId, cursor)
		})
	}

	async threadCommentsResult(...args: Parameters<FileRoom['threadComments']>) {
		return callerResult(() => this.threadComments(...args))
	}

	async issueTicket(
		request: RequestContext,
		fileId: string,
		sessionId: string,
		session: FileSessionProof,
		observe = false,
	) {
		return this.serial(async () => {
			await this.bound(request, fileId)
			const ticket = crypto.randomUUID()
			await this.schedule()
			await this.ctx.storage.put(`ticket:${ticket}`, {
				request,
				fileId,
				sessionId,
				session,
				observe,
				expiresAt: Date.now() + 30_000,
			})
			return ticket
		})
	}
	async fetch(request: Request) {
		if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
			return new Response('Not found', { status: 404 })
		const key = `ticket:${new URL(request.url).searchParams.get('ticket') ?? ''}`
		const ticket = await this.ctx.storage.transaction(async (tx) => {
			const value = await tx.get<
				(
					| {
							request: RequestContext
							fileId: string
							sessionId: string
							session: FileSessionProof
							observe?: boolean
					  }
					| { subscription: AudienceSubscription; knownRevision?: string }
				) & { expiresAt: number }
			>(key)
			await tx.delete(key)
			return value
		})
		if (!ticket || ticket.expiresAt < Date.now())
			return new Response('Connection expired', { status: 403 })
		if ('subscription' in ticket) {
			try {
				return await this.openAudience(
					ticket.subscription,
					ticket.knownRevision,
				)
			} catch (error) {
				console.info('Presentation audience connection unavailable', error)
				return new Response('Presentation unavailable', { status: 403 })
			}
		}
		if (ticket.observe) {
			try {
				return await this.openObserver(
					ticket.request,
					ticket.fileId,
					ticket.session,
				)
			} catch (error) {
				console.info('File observer connection unavailable', error)
				return new Response('File unavailable', { status: 403 })
			}
		}
		return this.openSession(
			ticket.request,
			ticket.fileId,
			ticket.sessionId,
			ticket.session,
		)
	}

	private async openObserver(
		request: RequestContext,
		fileId: string,
		session: FileSessionProof,
	) {
		return this.serial(async () => {
			await this.assertSession(request, session)
			const { state, enabled } = await this.bound(request, fileId)
			if (!enabled) throw new Error('File collaboration is not enabled.')
			if (
				this.ctx.getWebSockets(observerTag).length >=
				collaborationLimits.participants
			)
				throw new Error('This file has too many observers.')
			const { 0: client, 1: server } = new WebSocketPair()
			this.ctx.acceptWebSocket(server, [observerTag])
			server.serializeAttachment({
				request,
				session: {
					...session,
					expiresAt: Math.min(session.expiresAt, Date.now() + 15 * 60_000),
				},
				revisionId: state.revisionId,
			} satisfies ObserverAttachment)
			server.send(
				JSON.stringify({ type: 'revision', revisionId: state.revisionId }),
			)
			await this.schedule()
			return new Response(null, { status: 101, webSocket: client })
		})
	}

	private async notifyObservers(state: RoomState) {
		for (const ws of this.ctx.getWebSockets(observerTag)) {
			if (ws.readyState !== WebSocket.OPEN) continue
			try {
				const attachment = ws.deserializeAttachment() as ObserverAttachment
				await this.assertSession(attachment.request, attachment.session)
				const { access, enabled } = await fileCollaborationAccess(
					this.env,
					attachment.request,
					state.fileId,
				)
				if (!access.read || !enabled) {
					ws.close(4003, 'Access revoked')
					continue
				}
				if (attachment.revisionId !== state.revisionId) {
					ws.send(
						JSON.stringify({ type: 'revision', revisionId: state.revisionId }),
					)
					ws.serializeAttachment({
						...attachment,
						revisionId: state.revisionId,
					})
				}
			} catch (error) {
				console.info('File observer access ended', error)
				ws.close(
					error instanceof Error && error.message === 'Session expired.'
						? 4000
						: 4003,
					'Session unavailable',
				)
			}
		}
	}

	async openSession(
		request: RequestContext,
		fileId: string,
		sessionId: string,
		session: FileSessionProof,
	) {
		return this.serial(async () => {
			await this.assertSession(request, session)
			const verified = await this.bound(request, fileId)
			const { state, actor, access } = verified
			if (
				this.collaborationSockets().length >= collaborationLimits.participants
			)
				throw new Error('This file has too many active sessions.')
			const pair = new WebSocketPair(),
				client = pair[0],
				server = pair[1]
			const presence: FilePresence = {
				sessionId,
				actor,
				lastSeen: Date.now(),
				state: 'viewing',
			}
			this.ctx.acceptWebSocket(server)
			const attachment = {
				request,
				presence,
				session: {
					...session,
					expiresAt: Math.min(session.expiresAt, Date.now() + 15 * 60_000),
				},
			} satisfies Attachment
			server.serializeAttachment(attachment)
			// Live edits relay to this socket from here on, so the snapshot must
			// include everything accepted up to this point.
			const current = this.currentState(state)
			this.rememberAccess(
				sessionKey(attachment),
				Promise.resolve({
					request: verified.request,
					access,
					actor,
					enabled: verified.enabled,
				}),
			)
			await this.touch(actor, 'viewed')
			const comments = await this.ledger.list()
			const snapshot: RoomSnapshot = {
				...comments,
				notifications: await this.ledger.notifications(actor.id),
				state: encodeCollaborationBytes(current.state),
				revisionId: current.revisionId,
				sequence: current.sequence,
				actor,
				access,
				presence: this.presence(),
				recent: await this.recent(),
			}
			server.send(
				JSON.stringify({
					type: 'snapshot',
					snapshot,
				} satisfies RoomServerMessage),
			)
			await this.broadcastPresence()
			await this.schedule()
			return new Response(null, { status: 101, webSocket: client })
		})
	}
	private async schedule(delayMs = 5000) {
		const current = await this.ctx.storage.getAlarm()
		if (current === null || current > Date.now() + delayMs) {
			this.alarmAt = Date.now() + delayMs
			await this.ctx.storage.setAlarm(this.alarmAt)
		} else this.alarmAt = current
	}
	private async assertSession(
		request: RequestContext,
		session: FileSessionProof,
	) {
		assertUnexpired(session)
		await this.assertSessionLive(request, session.issuedAt)
	}
	private loadLiveUser(userId: string) {
		return this.env.APP_DB.prepare(
			'SELECT stable_user_id, password_changed_at, suspended_at, deleting_at FROM users WHERE stable_user_id = ? AND deleted_at IS NULL',
		)
			.bind(userId)
			.first<LiveUserRow>()
	}
	/** Loads liveness rows for every not-yet-cached person in one query. */
	private prefetchLiveUsers(userIds: Array<string>, pass: AccessPass) {
		const missing = [...new Set(userIds)].filter(
			(id) => !pass.liveUsers.has(id),
		)
		if (!missing.length) return
		// openSession serializes admission and caps the room at 64 sockets.
		const rows = this.loadLiveUsers(missing)
		for (const id of missing) {
			const row = rows.then((byId) => byId.get(id) ?? null)
			// A session can expire before it awaits the lookup.
			row.catch(() => {})
			pass.liveUsers.set(id, row)
		}
	}
	private async loadLiveUsers(userIds: Array<string>) {
		const { results } = await this.env.APP_DB.prepare(
			`SELECT stable_user_id, password_changed_at, suspended_at, deleting_at FROM users WHERE stable_user_id IN (${userIds.map(() => '?').join(', ')}) AND deleted_at IS NULL`,
		)
			.bind(...userIds)
			.all<LiveUserRow>()
		return new Map(results.map((row) => [row.stable_user_id, row]))
	}
	private async assertSessionLive(
		request: RequestContext,
		issuedAt: number,
		pass?: AccessPass,
	) {
		const userId = request.actor!.userId
		let lookup = pass?.liveUsers.get(userId)
		if (!lookup) {
			lookup = this.loadLiveUser(userId)
			pass?.liveUsers.set(userId, lookup)
		}
		const person = await lookup
		if (
			!person ||
			person.suspended_at ||
			person.deleting_at ||
			isCredentialInvalidatedByStoredPasswordChange({
				issuedAtMs: issuedAt,
				storedPasswordChangedAt: person.password_changed_at,
			})
		)
			throw new Error('Session access was revoked.')
	}
	private async sessionAccess(
		attachment: Attachment,
		fileId: string,
		pass = createAccessPass(),
	) {
		assertUnexpired(attachment.session)
		const key = sessionKey(attachment)
		let access = pass.sessions.get(key)
		if (!access) {
			const recent = pass.reuse ? this.freshAccess(attachment) : undefined
			if (recent) access = recent.promise
			else {
				access = this.resolveAccess(attachment, fileId, pass)
				this.rememberAccess(key, access)
			}
			pass.sessions.set(key, access)
		}
		return access
	}
	private async resolveAccess(
		attachment: Attachment,
		fileId: string,
		pass: AccessPass,
	) {
		await this.assertSessionLive(
			attachment.request,
			attachment.session.issuedAt,
			pass,
		)
		return fileCollaborationAccess(
			this.env,
			attachment.request,
			fileId,
			pass.lookups,
		)
	}
	/** Closes sockets that lost access and returns the rest with their actors. */
	private async readableSockets(fileId: string, pass: AccessPass) {
		const sockets = this.collaborationSockets()
		const attachments = await Promise.allSettled(
			sockets.map(async (ws) => {
				const attachment = ws.deserializeAttachment() as Attachment | null
				if (!attachment) throw new Error('Missing file session.')
				assertUnexpired(attachment.session)
				return attachment
			}),
		)
		this.prefetchLiveUsers(
			attachments.flatMap((result) => {
				if (result.status !== 'fulfilled') return []
				if (pass.reuse && this.freshAccess(result.value)) return []
				const userId = result.value.request?.actor?.userId
				return userId ? [userId] : []
			}),
			pass,
		)
		const outcomes = await Promise.allSettled(
			attachments.map(async (result) => {
				if (result.status === 'rejected') throw result.reason
				return this.sessionAccess(result.value, fileId, pass)
			}),
		)
		const readable: Array<{ ws: WebSocket; actor: CollaborationActor }> = []
		sockets.forEach((ws, index) => {
			const outcome = outcomes[index]!
			if (outcome.status === 'rejected')
				ws.close(unavailableCode(outcome.reason), 'Session unavailable')
			else if (!outcome.value.access.read) ws.close(4003, 'Access revoked')
			else readable.push({ ws, actor: outcome.value.actor })
		})
		return readable
	}
	private send(ws: WebSocket, payload: string) {
		try {
			ws.send(payload)
		} catch (error) {
			ws.close(unavailableCode(error), 'Session unavailable')
		}
	}

	private async broadcast(
		message: RoomServerMessage,
		pass = createAccessPass(),
	) {
		const state = await this.roomScope()
		if (!state) return
		const payload = JSON.stringify(message)
		for (const { ws } of await this.readableSockets(state.fileId, pass))
			this.send(ws, payload)
	}
	private async broadcastNotifications(pass = createAccessPass()) {
		const state = await this.roomScope()
		if (!state) return
		await Promise.all(
			(await this.readableSockets(state.fileId, pass)).map(
				async ({ ws, actor }) => {
					try {
						this.send(
							ws,
							JSON.stringify({
								type: 'notifications',
								notifications: await this.ledger.notifications(actor.id),
							} satisfies RoomServerMessage),
						)
					} catch (error) {
						reportHandledError('broadcast-notifications-read', error)
						ws.close(4003, 'Session unavailable')
					}
				},
			),
		)
	}

	private async broadcastPresence(pass = createAccessPass()) {
		await this.broadcast(
			{
				type: 'presence',
				presence: this.presence(),
				recent: await this.recent(),
			},
			pass,
		)
	}
	private async prepareAcceptedUpdate(
		state: RoomState,
		candidate: Y.Doc,
		actor: CollaborationActor,
		revisionId: string,
	) {
		if (state.mediaType === workspacePageMediaType)
			initializePageBlockRanks(candidate)
		const content = collaborativeContent(candidate, state.mediaType),
			bytes = new TextEncoder().encode(content)
		const update = Y.encodeStateAsUpdate(candidate)
		if (
			bytes.byteLength > 65536 ||
			update.byteLength > collaborationLimits.stateBytes
		)
			throw new Error('This shared document is too large.')
		const next = {
			...state,
			state: update,
			revisionId,
			sequence: Math.max(state.sequence, this.lastSequence) + 1,
			updatedAt: new Date().toISOString(),
			author: actor.name,
			actorId: actor.personId,
			profileId: actor.profileId,
			hash: await sha256Hex(bytes),
			bytes: bytes.byteLength,
		}
		await withDeadline(
			{
				label: 'file_store.reserve_collaboration',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				fileStoreRpc(this.env, state.ownerId).reserveCollaboration({
					ownerId: state.ownerId,
					fileId: state.fileId,
					bytes: bytes.byteLength + update.byteLength,
					maxBytes: Number(this.env.FILES_INCLUDED_BYTES ?? 0),
				}),
		)
		return next
	}
	private async broadcastAcceptedUpdate(
		state: RoomState,
		next: RoomState,
		candidate: Y.Doc,
		actor: CollaborationActor,
	) {
		const anchorsChanged = await this.ledger.refreshAnchors(
			(anchor, thread) => {
				if (thread.suggestion?.status === 'pending') {
					const target = pageSuggestionAnchorSchema.safeParse(anchor)
					if (!target.success) return false
					try {
						applyCollaborativePageSuggestion(
							candidate,
							target.data,
							target.data.quote,
						)
						return true
					} catch {
						return false
					}
				}
				return commentAnchorExists(
					candidate,
					state.mediaType,
					anchor,
					next.revisionId,
				)
			},
		)
		if (anchorsChanged) {
			const comments = await this.ledger.list()
			await this.broadcast({
				type: 'comments',
				threads: comments.threads,
				comments: comments.comments,
				sequence: next.sequence,
			})
		}
		await this.touch(actor, 'edited')
		await this.schedule()
		const previous = new Y.Doc()
		Y.applyUpdate(previous, state.state)
		const difference = Y.encodeStateAsUpdate(
			candidate,
			Y.encodeStateVector(previous),
		)
		previous.destroy()
		await this.broadcast({
			type: 'update',
			update: encodeCollaborationBytes(difference),
			...(actor.kind === 'agent' && {
				agent: { id: presenceActor(actor).id, name: actor.name },
			}),
			sequence: next.sequence,
			revisionId: next.revisionId,
		})
		await this.notifyObservers(next)
	}
	private async accept(
		state: RoomState,
		candidate: Y.Doc,
		operationId: string,
		actor: CollaborationActor,
		fingerprint: string,
		revisionId: string = crypto.randomUUID(),
		requireCheckpoint = false,
	) {
		const next = await this.prepareAcceptedUpdate(
			state,
			candidate,
			actor,
			revisionId,
		)
		await this.ctx.storage.transaction(async (tx) => {
			await tx.put({
				room: next,
				sequence: next.sequence,
				[`update-receipt:${operationId}`]: {
					fingerprint,
					sequence: next.sequence,
					revisionId: next.revisionId,
				},
				'checkpoint-outbox': { revisionId: next.revisionId },
				...(requireCheckpoint ? { 'must-checkpoint': next.revisionId } : {}),
			})
		})
		this.invalidateLive()
		this.noteSequence(next.sequence)
		await this.broadcastAcceptedUpdate(state, next, candidate, actor)
		return next
	}
	async update(
		request: RequestContext,
		fileId: string,
		operationId: string,
		update: string,
	) {
		return this.serial(async () => {
			if (await this.ctx.storage.get('must-checkpoint')) await this.checkpoint()
			const { state, actor, access, file } = await this.bound(request, fileId)
			if (file.encoding === 'base64')
				throw new Error('This file uses revision-safe replacement.')
			if (!access.write) throw new Error('File edit access is required.')
			const fingerprint = await sha256Hex(
				new TextEncoder().encode(JSON.stringify({ actor: actor.id, update })),
			)
			const receipt = await this.ctx.storage.get<{
				fingerprint: string
				sequence: number
				revisionId: string
			}>(`update-receipt:${operationId}`)
			if (receipt) {
				if (receipt.fingerprint !== fingerprint)
					throw new Error('Operation id was already used.')
				return { sequence: receipt.sequence, revisionId: receipt.revisionId }
			}
			const bytes = decodeCollaborationBytes(update)
			if (bytes.byteLength > collaborationLimits.updateBytes)
				throw new Error('Update is too large.')
			const candidate = new Y.Doc()
			try {
				Y.applyUpdate(candidate, state.state)
				Y.applyUpdate(candidate, bytes)
				const next = await this.accept(
					state,
					candidate,
					operationId,
					actor,
					fingerprint,
				)
				return { sequence: next.sequence, revisionId: next.revisionId }
			} finally {
				candidate.destroy()
			}
		})
	}
	async write(
		request: RequestContext,
		fileId: string,
		writeId: string,
		baseRevisionId: string,
		content: string,
	) {
		return this.serial(async () => {
			if (await this.ctx.storage.get('must-checkpoint')) await this.checkpoint()
			const { state, file, actor, access } = await this.bound(request, fileId)
			if (file.encoding === 'base64')
				throw new Error('This file uses revision-safe replacement.')
			if (!access.write) throw new Error('File edit access is required.')
			const fingerprint = await sha256Hex(
				new TextEncoder().encode(
					JSON.stringify({ actor: actor.id, baseRevisionId, content }),
				),
			)
			const receipt = await this.ctx.storage.get<{
				revisionId: string
				fingerprint: string
			}>(`update-receipt:${writeId}`)
			if (receipt && receipt.fingerprint !== fingerprint)
				throw new Error('Operation id was already used.')
			if (receipt)
				return {
					ok: true as const,
					file: await withDeadline(
						{
							label: 'file_store.read',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							fileStoreRpc(this.env, state.ownerId).read(
								state.ownerId,
								fileId,
								receipt.revisionId,
							),
					),
				}
			if (baseRevisionId !== state.revisionId)
				return {
					ok: false as const,
					code: 'revision_conflict' as const,
					current_revision_id: state.revisionId,
					current: this.content(state),
					proposed: content,
				}
			const doc = new Y.Doc()
			try {
				Y.applyUpdate(doc, state.state)
				replaceCollaborativeContent(doc, state.mediaType, content)
				const next = await this.accept(
					state,
					doc,
					writeId,
					actor,
					fingerprint,
					writeId,
					true,
				)
				await this.checkpoint()
				return {
					ok: true as const,
					file: {
						...this.metadata(
							(await withDeadline(
								{
									label: 'file_store.metadata',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() =>
									fileStoreRpc(this.env, state.ownerId).metadata(
										state.ownerId,
										fileId,
									),
							))!,
							{ ...next, checkpointId: next.revisionId },
						),
						content,
					},
				}
			} finally {
				doc.destroy()
			}
		})
	}
	async comment(
		request: RequestContext,
		fileId: string,
		command: CommentCommand,
	) {
		return this.serial(async () => {
			let { state, actor, access } = await this.bound(request, fileId)
			const validateAnchor = () => {
				if (command.kind !== 'create') return
				const document = new Y.Doc()
				try {
					Y.applyUpdate(document, state.state)
					if (
						!commentAnchorExists(
							document,
							state.mediaType,
							command.anchor,
							state.revisionId,
						)
					)
						throw new Error('The selected content is no longer available.')
				} finally {
					document.destroy()
				}
			}
			if (command.kind === 'create' || command.kind === 'suggest') {
				await this.checkpoint()
				state = (await this.room())!
			}
			const resolveSuggestionAnchor = () => {
				if (
					command.kind !== 'suggest' ||
					state.mediaType !== workspacePageMediaType
				)
					throw new Error('Suggested edits are available on Pages.')
				const document = new Y.Doc()
				try {
					Y.applyUpdate(document, state.state)
					const target = command.target
					if (!('kind' in target) && target.revisionId !== state.revisionId)
						throw new Error(
							'The Page changed. Reload it before suggesting an edit.',
						)
					const anchor =
						'kind' in target
							? target
							: createPageSuggestionAnchor(document, target)
					if (anchor.quote === command.replacement)
						throw new Error(
							'Enter a replacement that changes the selected text.',
						)
					applyCollaborativePageSuggestion(document, anchor, anchor.quote)
					return anchor
				} finally {
					document.destroy()
				}
			}
			let candidate: Y.Doc | undefined
			let next = undefined as RoomState | undefined
			const result = await (async () => {
				try {
					if (
						command.kind === 'decide-suggestion' &&
						command.accept &&
						access.read &&
						access.write &&
						!(await this.ctx.storage.get(
							`comment-receipt:${command.operationId}`,
						))
					) {
						const thread = await this.ctx.storage.get<FileThread>(
							`thread:${command.threadId}`,
						)
						if (
							state.mediaType !== workspacePageMediaType ||
							thread?.suggestion?.status !== 'pending' ||
							thread.version !== command.expectedVersion
						)
							throw new Error('The suggested edit has already changed.')
						const anchor = pageSuggestionAnchorSchema.parse(thread.anchor)
						candidate = new Y.Doc()
						Y.applyUpdate(candidate, state.state)
						applyCollaborativePageSuggestion(
							candidate,
							anchor,
							thread.suggestion.replacement,
						)
						next = await this.prepareAcceptedUpdate(
							state,
							candidate,
							actor,
							crypto.randomUUID(),
						)
					}
					const result = await this.ledger.command({
						command,
						actor,
						access,
						fileId,
						revisionId: state.revisionId,
						sequence: Math.max(state.sequence, this.lastSequence),
						validateAnchor,
						resolveSuggestionAnchor,
						commitSuggestion: next
							? async (tx, sequence) => {
									await tx.put({
										room: { ...next!, sequence },
										'checkpoint-outbox': { revisionId: next!.revisionId },
									})
								}
							: undefined,
					})
					if (!result.replayed) {
						this.noteSequence(result.sequence)
						if (next && candidate) {
							this.invalidateLive()
							await this.broadcastAcceptedUpdate(
								state,
								{ ...next, sequence: result.sequence },
								candidate,
								actor,
							)
						} else {
							await this.ctx.storage.put('room', {
								...state,
								sequence: result.sequence,
							})
							if (command.kind !== 'read') await this.touch(actor, 'commented')
							await this.schedule()
						}
					}
					return result
				} finally {
					candidate?.destroy()
				}
			})()

			const page = await this.ledger.list()
			const comments = {
				...page,
				threads: [
					...new Map(
						[...page.threads, ...(result.thread ? [result.thread] : [])].map(
							(thread) => [thread.id, thread],
						),
					).values(),
				],
				comments: [
					...new Map(
						[...page.comments, ...(result.comment ? [result.comment] : [])].map(
							(comment) => [comment.id, comment],
						),
					).values(),
				],
			}
			await this.broadcast({
				type: 'comments',
				threads: comments.threads,
				comments: comments.comments,
				commentCursors: comments.commentCursors,
				sequence: result.sequence,
			})
			if (command.kind === 'read') await this.broadcastNotifications()
			return { ...result, ...comments }
		})
	}
	async commentResult(...args: Parameters<FileRoom['comment']>) {
		return callerResult(() => this.comment(...args))
	}
	async flushForRead(request: RequestContext, fileId: string) {
		return this.serial(async () => {
			await this.bound(request, fileId)
			await this.checkpoint()
		})
	}
	/** Called only after a server-side public grant check. No comments or people escape this boundary. */
	async readPublished(ownerId: OwnerId, fileId: string) {
		return this.serial(async () => {
			const state = await this.room()
			if (!state)
				return withDeadline(
					{
						label: 'file_store.read',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => fileStoreRpc(this.env, ownerId).read(ownerId, fileId),
				)
			if (state.ownerId !== ownerId || state.fileId !== fileId)
				throw new Error('File room scope mismatch.')
			await this.checkpoint()
			const file = await withDeadline(
				{
					label: 'file_store.metadata',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => fileStoreRpc(this.env, ownerId).metadata(ownerId, fileId),
			)
			if (!file || file.trashedAt) throw new McpCallerError('File not found.')
			return { ...this.metadata(file, state), content: this.content(state) }
		})
	}

	async approvePresentationAudienceData(
		request: RequestContext,
		fileId: string,
		revisionId: string,
		snapshots: PresentationAudienceData,
	) {
		return this.serial(async () => {
			const { access, state } = await this.bound(request, fileId)
			if (
				!access.manage ||
				state.mediaType !== workspacePresentationMediaType ||
				state.revisionId !== revisionId
			)
				throw new Error(
					'Approval requires management access and the current deck revision.',
				)
			const deck = readWorkspacePresentation(this.content(state))
			const data = presentationSnapshotsSchema.parse(snapshots)
			for (const key of Object.keys(data)) {
				if (!Object.hasOwn(deck.dataSources ?? {}, key))
					throw new Error('Data source is not declared in this deck.')
			}
			await this.ctx.storage.put('presentation-audience-data', {
				revisionId,
				data,
			})
		})
	}

	async presentationAudienceData(
		ownerId: OwnerId,
		fileId: string,
		revisionId: string,
	) {
		await this.assertTransferAvailable()
		const state = await this.roomScope()
		if (state?.ownerId !== ownerId || state.fileId !== fileId) return undefined
		const approved = await this.ctx.storage.get<{
			revisionId: string
			data: PresentationAudienceData
		}>('presentation-audience-data')
		return approved?.revisionId === revisionId ? approved.data : undefined
	}
	async setPresentationSession(
		request: RequestContext,
		fileId: string,
		id: string,
		command:
			| 'start'
			| 'resume'
			| 'advance'
			| 'end'
			| 'invite'
			| 'revoke-invite',
		position?: PresentationPosition,
		invitationToken?: string,
	) {
		return this.serial(async () => {
			const { state, access, store } = await this.bound(request, fileId)
			if (
				!access.write ||
				state.mediaType !== workspacePresentationMediaType ||
				!request.actor
			)
				throw new Error('You cannot present this file.')
			const key = `presentation-session:${id}`
			const current = await this.ctx.storage.get<PresentationSession>(key)
			const now = Date.now()
			const presenterId = request.actor.userId
			if (
				current &&
				(current.presenterId !== presenterId ||
					presentationSessionStatus(current, now) === 'ended')
			)
				throw new Error('This presentation session has ended.')
			if (!current && command !== 'start')
				throw new McpCallerError('Presentation session not found.')
			if (command === 'invite' || command === 'revoke-invite') {
				if (!current || !access.manage)
					throw new Error('You cannot share this presentation.')
				if (command === 'invite' && !invitationToken)
					throw new Error('Invitation token is required.')
				if (command === 'invite') {
					const pinned = await withDeadline(
						{ label: 'room.read', timeoutMs: outboundTimeoutMs.durableObject },
						() => store.read(state.ownerId, fileId, current.revisionId),
					)
					publicWorkspacePresentation(pinned.content)
					const deck = readWorkspacePresentation(pinned.content)
					const timelineFile = deck.timelineFile
					if (timelineFile) {
						const linked = await fileCollaborationAccess(
							this.env,
							request,
							timelineFile.fileId,
						)
						if (!linked.access.read)
							throw new Error('You cannot share the linked timeline.')
						const timeline = await withDeadline(
							{
								label: 'room.read',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								store.read(
									state.ownerId,
									timelineFile.fileId,
									timelineFile.revisionId,
								),
						)
						if (timeline.mediaType !== 'text/html')
							throw new Error('The timeline file must be HTML.')
						const source =
							timeline.encoding === 'base64'
								? new TextDecoder().decode(
										decodeCollaborationBytes(timeline.content),
									)
								: timeline.content
						const { importHyperFramesPresentation } =
							await import('./hyperframes-import.ts')
						const validated = await importHyperFramesPresentation(
							fileId,
							source,
							deck.slides.map((slide) => slide.sceneId ?? slide.title),
						)
						if (
							validated.hasPrivateNotes ||
							validated.presentation.importDiagnostics?.some(
								(issue) => issue.severity === 'error',
							)
						)
							throw new Error(
								'Fix the linked timeline before sharing this deck.',
							)
					}
				}
				const session = {
					...current,
					invitationHash:
						command === 'invite' && invitationToken
							? await sha256Hex(new TextEncoder().encode(invitationToken))
							: undefined,
				}
				await this.ctx.storage.put(key, session)
				await this.broadcastAudience(id)
				return { session, content: undefined }
			}
			if (
				current &&
				(command === 'end' ||
					(command === 'advance' &&
						position?.slideId === current.slideId &&
						position.fragment === current.fragment &&
						JSON.stringify(position.media) === JSON.stringify(current.media)))
			) {
				const session = {
					...current,
					lastSeenAt: now,
					endedAt: command === 'end' ? now : undefined,
				}
				await this.ctx.storage.put(key, session)
				await this.broadcastAudience(id)
				return { session, content: undefined }
			}
			if (!current) await this.checkpoint()
			const revisionId = current?.revisionId ?? state.revisionId
			const file = await withDeadline(
				{ label: 'room.read', timeoutMs: outboundTimeoutMs.durableObject },
				() => store.read(state.ownerId, fileId, revisionId),
			)
			const presentation = readWorkspacePresentation(file.content)
			const desired =
				command === 'end' || command === 'resume'
					? current
					: (position ?? current)
			const slide = presentation.slides.find(
				(item) => item.id === desired?.slideId,
			)
			if (
				!slide ||
				!desired ||
				desired.fragment >= (slide.fragments?.length ?? 1)
			)
				throw new Error('This reveal is not in the live revision.')
			const session: PresentationSession = {
				id,
				presenterId,
				revisionId,
				slideId: desired.slideId,
				fragment: desired.fragment,
				media: desired.media,
				mediaObservedAt: desired.media ? now : undefined,
				startedAt: current?.startedAt ?? now,
				invitationHash: current?.invitationHash,
				audienceData: current
					? current.audienceData
					: await this.presentationAudienceData(
							state.ownerId,
							fileId,
							revisionId,
						),
				lastSeenAt: now,
				endedAt: command === 'end' ? now : undefined,
			}
			await this.ctx.storage.put(key, session)
			await this.broadcastAudience(id)
			return {
				session,
				content:
					command === 'start' || command === 'resume'
						? file.content
						: undefined,
			}
		})
	}

	async publicPresentationSession(
		ownerId: OwnerId,
		fileId: string,
		id: string,
		knownRevision?: string,
		invitationHash?: string,
	) {
		await this.assertTransferAvailable()
		const state = await this.roomScope()
		if (state?.ownerId !== ownerId || state.fileId !== fileId) return null
		const session = await this.ctx.storage.get<PresentationSession>(
			`presentation-session:${id}`,
		)
		if (
			!session ||
			(invitationHash !== undefined &&
				session.invitationHash !== invitationHash)
		)
			return null
		const status = presentationSessionStatus(session)
		const deck =
			status !== 'ended' && knownRevision !== session.revisionId
				? await withDeadline(
						{ label: 'room.read', timeoutMs: outboundTimeoutMs.durableObject },
						() =>
							fileStoreRpc(this.env, ownerId).read(
								ownerId,
								fileId,
								session.revisionId,
							),
					)
				: undefined
		return {
			...presentationAudiencePosition(session),
			deck: deck && {
				id: deck.id,
				name: deck.name,
				revisionId: session.revisionId,
				mediaType: deck.mediaType,
				encoding: deck.encoding,
				content: publicWorkspacePresentation(
					deck.content,
					session.audienceData,
				),
			},
		}
	}
	async exportMetadata(ownerId: OwnerId, fileId: string) {
		return this.serial(async () => {
			const state = await this.room()
			if (!state) return null
			if (state.ownerId !== ownerId || state.fileId !== fileId)
				throw new Error('File room scope mismatch.')
			const rows = await allStorageRows(this.ctx.storage, '')
			return {
				fileId,
				room: { ...state, state: encodeCollaborationBytes(state.state) },
				records: Array.from(rows.entries()).filter(
					([key]) => !key.startsWith('ticket:') && key !== 'room',
				),
			}
		})
	}
	async transferAcquireFence(
		ownerId: OwnerId,
		fileId: string,
		fence: FilesTransferFence,
	) {
		return this.serial(async () => {
			const attempt = await readFilesTransferAttempt(
				this.env.APP_DB,
				ownerId,
				fence,
			)
			if (attempt.state !== 'staging') return false
			const current = await this.ctx.storage.get<
				FilesTransferFence & { ownerId: OwnerId }
			>('transfer-fence')
			if (current && !(await this.recoverExpiredTransfer(current)))
				return current.id === fence.id && current.role === fence.role
			this.transferBlocked = true
			try {
				await this.ctx.storage.sync()
				const state = await this.ctx.storage.get<RoomState>('room')
				if (
					state &&
					(state.ownerId !== ownerId ||
						state.fileId !== fileId ||
						fence.role === 'target')
				)
					return false
				await this.ctx.storage.transaction(async (tx) => {
					await tx.put('transfer-fence', { ...fence, ownerId })
					if ((await tx.getAlarm()) === null)
						await tx.setAlarm(attempt.expiresAt * 1000)
				})
			} finally {
				this.transferBlocked = !!(await this.ctx.storage.get('transfer-fence'))
			}
			for (const socket of this.ctx.getWebSockets())
				socket.close(1012, 'File transfer in progress')
			this.invalidateLive()
			this.writableUntil = 0
			if (this.commitTimer) clearTimeout(this.commitTimer)
			this.commitTimer = undefined
			return true
		}, true)
	}
	async transferRecords(
		ownerId: OwnerId,
		fileId: string,
		expected: Array<{ key: string; digest: string }>,
	) {
		return this.serial(async () => {
			await this.assertTransferReadable(ownerId, fileId)
			if (expected.length > transferRecordKeyLimit)
				throw new Error('Too many collaboration records in one batch.')
			const records: Array<{ key: string; value: unknown }> = []
			let bytes = 0
			for (const { key, digest } of expected) {
				const value = isTransferRecordKey(key)
					? await this.ctx.storage.get(key)
					: undefined
				if (value === undefined)
					throw new Error(
						'The source collaboration records changed after review.',
					)
				const encoded = transferRecordBytes(key, value)
				bytes += encoded.byteLength
				if (records.length > 0 && bytes > transferRecordByteBudget)
					throw new Error('The collaboration record batch is too large.')
				if ((await sha256Hex(encoded)) !== digest)
					throw new Error(
						'The source collaboration records changed after review.',
					)
				records.push({ key, value })
			}
			return records
		}, true)
	}
	private async assertTransferReadable(ownerId: OwnerId, fileId: string) {
		const fence = await this.ctx.storage.get<
			FilesTransferFence & { ownerId: OwnerId }
		>('transfer-fence')
		const recovered = fence && (await this.recoverExpiredTransfer(fence))
		const state = await this.ctx.storage.get<RoomState>('room')
		if (state && (state.ownerId !== ownerId || state.fileId !== fileId))
			throw new Error('File room scope mismatch.')
		if (
			fence &&
			!recovered &&
			(fence.role !== 'source' ||
				(await filesTransferState(this.env.APP_DB, ownerId, fence)) !==
					'staging')
		)
			throw new Error('File room cannot be reviewed during this transfer.')
	}
	async transferReviewRecord(
		ownerId: OwnerId,
		fileId: string,
		cursor: string | null,
		measureCheckpoint = false,
	) {
		return this.serial(async () => {
			await this.assertTransferReadable(ownerId, fileId)
			const entries = await this.ctx.storage.list({
				startAfter: cursor ?? undefined,
				limit: transferRecordKeyLimit + 2,
			})
			const state =
				cursor === null
					? await this.ctx.storage.get<RoomState>('room')
					: undefined
			const pendingCheckpoint =
				!!state &&
				(state.checkpointId !== state.revisionId ||
					(await this.ctx.storage.list({ prefix: roomLogPrefix, limit: 1 }))
						.size > 0)
			const head =
				measureCheckpoint && pendingCheckpoint
					? await this.room(false)
					: undefined
			const checkpointBytes =
				head && head.checkpointId !== head.revisionId
					? head.bytes + head.state.byteLength
					: 0
			const rows: Array<{ key: string; digest: string }> = []
			let lastKey = cursor
			let bytes = 0
			let roomBytes = 0
			let scanned = 0
			const page = (nextCursor: string | null) => ({
				rows,
				nextCursor,
				pendingCheckpoint,
				roomBytes,
				checkpointBytes,
			})
			for (const [key, value] of entries) {
				if (key === 'transfer-fence') continue
				if (scanned++ === transferRecordKeyLimit) return page(lastKey)
				if (isTransferRecordKey(key)) {
					const encoded = transferRecordBytes(key, value)
					if (
						rows.length > 0 &&
						bytes + encoded.byteLength > transferRecordByteBudget
					)
						return page(lastKey)
					bytes += encoded.byteLength
					if (key === 'room' || key.startsWith(roomLogPrefix))
						roomBytes += encoded.byteLength
					rows.push({ key, digest: await sha256Hex(encoded) })
				}
				lastKey = key
			}
			return page(null)
		}, true)
	}
	async transferInstallRecords(input: {
		source: OwnerId
		ownerId: OwnerId
		fileId: string
		transferId: string
		records: Array<{ key: string; digest: string }>
	}): Promise<void> {
		const { source, ownerId, fileId, transferId } = input
		const records = await withDeadline(
			{
				label: 'file_room.transfer_record',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				fileRoomRpc(this.env, source, fileId).transferRecords(
					source,
					fileId,
					input.records,
				),
		)
		return this.serial(async () => {
			const fence = { id: transferId, role: 'target' } as const
			const current =
				await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
			if (
				current?.id !== transferId ||
				current.role !== 'target' ||
				(await filesTransferState(this.env.APP_DB, ownerId, fence)) !==
					'staging'
			)
				throw new Error('The Files transfer does not hold this room fence.')
			await this.ctx.storage.put(
				Object.fromEntries(
					records.map(({ key, value }) => [
						key,
						key === 'room' ? { ...(value as RoomState), ownerId } : value,
					]),
				),
			)
		}, true)
	}
	async transferReleaseFence(ownerId: OwnerId, fence: FilesTransferFence) {
		return this.serial(async () => {
			const current =
				await this.ctx.storage.get<FilesTransferFence>('transfer-fence')
			if (current?.id !== fence.id || current.role !== fence.role) return
			const state = await filesTransferState(this.env.APP_DB, ownerId, fence)
			if (state === 'staging')
				throw new Error('Cannot release an active Files transfer fence.')
			if (state === 'committed' && fence.role === 'source') return
			if (state === 'aborted' && fence.role === 'target') {
				await this.ctx.storage.deleteAll()
				this.invalidateLive()
				this.scope = undefined
				this.textFile = undefined
			} else await this.ctx.storage.delete('transfer-fence')
			this.transferBlocked = false
			if (await this.ctx.storage.get('room')) await this.schedule()
		}, true)
	}
	async purge(ownerId: OwnerId, fileId: string) {
		return this.serial(async () => {
			const fence = await this.ctx.storage.get<
				FilesTransferFence & { ownerId: OwnerId }
			>('transfer-fence')
			if (
				fence &&
				!(await this.recoverExpiredTransfer(fence)) &&
				(await filesTransferState(this.env.APP_DB, ownerId, fence)) !==
					'committed'
			)
				throw new McpCallerError(
					'File collaboration is temporarily unavailable during transfer.',
				)
			const state = await this.ctx.storage.get<RoomState>('room')
			if (state && (state.ownerId !== ownerId || state.fileId !== fileId))
				throw new Error('File room scope mismatch.')
			for (const ws of this.ctx.getWebSockets()) ws.close(4003, 'File removed')
			this.invalidateLive()
			this.scope = undefined
			this.textFile = undefined
			this.accessCache.clear()
			this.writableUntil = 0
			if (this.commitTimer) clearTimeout(this.commitTimer)
			this.commitTimer = undefined
			await this.ctx.storage.deleteAll()
			await this.ctx.storage.deleteAlarm()
			this.alarmAt = undefined
			this.transferBlocked = false
		}, true)
	}

	async checkpoint() {
		return this.serial(async () => {
			if ((await this.checkpointNow()) === 'trashed')
				throw new Error('This file is in trash. Restore it before editing.')
		})
	}
	private async checkpointNow() {
		const scope = await this.roomScope()
		if (
			scope &&
			(
				await withDeadline(
					{
						label: 'store.metadata',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						fileStoreRpc(this.env, scope.ownerId).metadata(
							scope.ownerId,
							scope.fileId,
						),
				)
			)?.trashedAt
		) {
			const state = await this.ctx.storage.get<RoomState>('room')
			if (
				state &&
				(state.checkpointId !== state.revisionId ||
					(await this.ctx.storage.list({ prefix: roomLogPrefix, limit: 1 }))
						.size > 0)
			)
				return 'trashed' as const
			return
		}
		const state = await this.room()
		if (!state || state.checkpointId === state.revisionId) return
		return withAccountWriteLease({
			db: this.env.APP_DB,
			env: this.env,
			stableUserId: state.ownerId,
			holder: 'file-checkpoint',
			write: () => this.persistCheckpoint(),
		})
	}
	private async persistCheckpoint() {
		const state = await this.room()
		if (!state || state.checkpointId === state.revisionId) return
		const store = fileStoreRpc(this.env, state.ownerId)
		const result = await withDeadline(
			{ label: 'store.write', timeoutMs: outboundTimeoutMs.durableObject },
			() =>
				store.write({
					ownerId: state.ownerId,
					fileId: state.fileId,
					writeId: state.revisionId,
					baseRevisionId: state.checkpointId,
					content: this.content(state),
					collaborationState: state.state,
					actorId: state.actorId,
					profileId: state.profileId,
					author: state.author,
					maxBytes: Number(this.env.FILES_INCLUDED_BYTES ?? 0),
				}),
		)
		if (!result.ok)
			throw new Error(
				'The file checkpoint changed outside its collaboration room.',
			)
		await this.ctx.storage.transaction(async (tx) => {
			await tx.put('room', { ...state, checkpointId: state.revisionId })
			await tx.delete('checkpoint-outbox')
			await tx.delete('must-checkpoint')
		})
	}
	async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
		if (this.ctx.getTags(ws).length) {
			ws.close(1008, 'Connection is read-only')
			return
		}
		const attachment = ws.deserializeAttachment() as Attachment
		let operationId: string | undefined
		try {
			if (typeof raw !== 'string' || raw.length > 700_000)
				throw new Error('Invalid collaboration message.')
			const message = roomClientMessageSchema.parse(JSON.parse(raw))
			operationId =
				message.type === 'update'
					? message.operationId
					: message.type === 'comment'
						? message.command.operationId
						: undefined
			if (
				message.type === 'update' &&
				(await this.fastUpdate(ws, attachment, message).catch((error) => {
					// The exact path below reports and answers every failure,
					// including expired sessions and revoked access.
					if (
						!(error instanceof Error && /expired|revoked/i.test(error.message))
					)
						reportHandledError('file-room-live-update', error)
					return false
				}))
			)
				return
			const state = await this.roomScope()
			if (!state) throw new McpCallerError('File not found.')
			// Presence and sync reuse recently verified access; edits and
			// comments on this path keep a fresh check.
			const pass = createAccessPass(
				message.type === 'presence' || message.type === 'sync',
			)
			const { access } = await this.sessionAccess(
				attachment,
				state.fileId,
				pass,
			)
			if (!access.read) {
				ws.close(4003, 'Access revoked')
				return
			}
			if (message.type === 'update') {
				const receipt = await withAccountWriteLease({
					db: this.env.APP_DB,
					env: this.env,
					stableUserId: state.ownerId,
					holder: 'file-socket',
					write: () =>
						this.update(
							attachment.request,
							state.fileId,
							message.operationId,
							message.update,
						),
				})
				ws.send(
					JSON.stringify({
						type: 'ack',
						operationId: message.operationId,
						...receipt,
					} satisfies RoomServerMessage),
				)
			} else if (message.type === 'comment') {
				const receipt = await withAccountWriteLease({
					db: this.env.APP_DB,
					env: this.env,
					stableUserId: state.ownerId,
					holder: 'file-comment-socket',
					write: () =>
						this.comment(attachment.request, state.fileId, message.command),
				})
				const revisionId =
					this.live?.state.revisionId ??
					(await this.ctx.storage.get<RoomState>('room'))!.revisionId
				ws.send(
					JSON.stringify({
						type: 'ack',
						operationId: message.command.operationId,
						sequence: receipt.sequence,
						revisionId,
					} satisfies RoomServerMessage),
				)
			} else if (message.type === 'sync') {
				const live = await this.loadLive()
				if (!live) throw new McpCallerError('File not found.')
				ws.send(
					JSON.stringify({
						type: 'update',
						update: encodeCollaborationBytes(
							Y.encodeStateAsUpdate(
								live.doc,
								decodeCollaborationBytes(message.stateVector),
							),
						),
						sequence: live.state.sequence,
						revisionId: live.state.revisionId,
					} satisfies RoomServerMessage),
				)
				const comments = await this.ledger.list()
				ws.send(
					JSON.stringify({
						type: 'comments',
						threads: comments.threads,
						comments: comments.comments,
						sequence: live.state.sequence,
					} satisfies RoomServerMessage),
				)
			} else {
				attachment.presence = {
					...attachment.presence,
					lastSeen: Date.now(),
					state:
						message.state === 'editing' && !access.write
							? 'viewing'
							: message.state,
					blockId: message.blockId,
					selection: message.selection,
					presentingSlideId:
						access.write && state.mediaType === workspacePresentationMediaType
							? message.presentingSlideId
							: undefined,
					presentingFragment:
						access.write &&
						state.mediaType === workspacePresentationMediaType &&
						message.presentingSlideId
							? message.presentingFragment
							: undefined,
				}
				ws.serializeAttachment(attachment)
				const action = message.state === 'editing' ? 'edited' : 'viewed'
				const touchKey = `${attachment.presence.actor.id}:${action}`
				if ((this.touched.get(touchKey) ?? 0) < Date.now() - 5000) {
					this.touched.set(touchKey, Date.now())
					await this.touch(attachment.presence.actor, action)
				}
				await this.broadcastPresence(pass)
			}
		} catch (error) {
			if (error instanceof Error && error.message === 'Session expired.') {
				ws.close(4000, 'Session expired')
				return
			}
			reportHandledError('file-room-web-socket-message', error)
			ws.send(
				JSON.stringify({
					type: 'error',
					operationId,
					code:
						error instanceof Error && /access|revoked/i.test(error.message)
							? 'forbidden'
							: 'invalid',
					message: error instanceof Error ? error.message : 'Could not sync.',
				} satisfies RoomServerMessage),
			)
		}
	}
	async webSocketClose(ws: WebSocket, code: number) {
		if (code === 1005 || code === 1006 || code === 1015) ws.close()
		else ws.close(code, 'Session closed')
		if (!this.ctx.getTags(ws).length) await this.broadcastPresence()
	}
	async webSocketError(ws: WebSocket) {
		ws.close(1011, 'Connection failed')
		if (!this.ctx.getTags(ws).length) await this.broadcastPresence()
	}
	async alarm() {
		this.alarmAt = undefined
		const fence = await this.ctx.storage.get<
			FilesTransferFence & { ownerId: OwnerId }
		>('transfer-fence')
		if (fence) {
			const attempt = await readFilesTransferAttempt(
				this.env.APP_DB,
				fence.ownerId,
				fence,
			)
			if (attempt.state === 'staging') {
				await this.ctx.storage.setAlarm(attempt.expiresAt * 1000)
				return
			}
			if (attempt.state === 'committed' && fence.role === 'source') return
			await this.transferReleaseFence(fence.ownerId, fence)
		}
		for (const [key, entry] of this.accessCache)
			if (entry.expiresAt <= Date.now()) this.accessCache.delete(key)
		for (const [key, at] of this.touched)
			if (at < Date.now() - 60_000) this.touched.delete(key)
		await this.serial(async () => {
			await this.ledger.deliverNotifications(async (name) => {
				const user = await this.env.APP_DB.prepare(
					'SELECT stable_user_id FROM users WHERE username = ? AND deleted_at IS NULL',
				)
					.bind(name)
					.first<{ stable_user_id: string }>()
				return user?.stable_user_id ?? null
			})
			const pass = createAccessPass()
			await this.broadcastNotifications(pass)
			const tickets = await this.ctx.storage.list<{ expiresAt: number }>({
				prefix: 'ticket:',
			})
			for (const [key, ticket] of tickets)
				if (ticket.expiresAt < Date.now()) await this.ctx.storage.delete(key)
			if (tickets.size) await this.schedule()
			try {
				if ((await this.checkpointNow()) === 'trashed')
					await this.schedule(60_000)
			} catch (error) {
				reportConsumerWarning('file-room-alarm-checkpoint-failed', { error })
				await this.schedule()
			}
			for (const ws of this.collaborationSockets()) {
				const attachment = ws.deserializeAttachment() as Attachment
				if (
					attachment.presence.actor.kind === 'agent' &&
					Date.now() - attachment.presence.lastSeen >=
						collaborationLimits.agentPresenceMs
				)
					ws.close(4000, 'Session expired')
			}
			await this.broadcastPresence(pass)
			const expired = await this.ctx.storage.list<RecentParticipant>({
				prefix: 'recent:',
			})
			for (const [key, value] of expired)
				if (Date.now() - value.lastSeen > collaborationLimits.recentMs)
					await this.ctx.storage.delete(key)
			await this.broadcastAudience()
			if (this.ctx.getWebSockets(observerTag).length) {
				const state = this.live?.state ?? (await this.room())
				if (state) await this.notifyObservers(state)
			}
			if (
				this.ctx
					.getWebSockets()
					.some((ws) => ws.readyState === WebSocket.OPEN) ||
				this.agentPresence.size
			)
				await this.schedule()
		})
	}
}
const transferRecordKeyLimit = 32
const transferRecordByteBudget = 256 * 1024

function isTransferRecordKey(key: string) {
	return key !== 'transfer-fence' && !key.startsWith('ticket:')
}

function transferRecordBytes(key: string, value: unknown) {
	return new TextEncoder().encode(
		JSON.stringify([key, value], (_key, entry: unknown) =>
			entry instanceof Uint8Array
				? { bytes: encodeCollaborationBytes(entry) }
				: entry,
		),
	)
}

async function callerResult<T>(run: () => Promise<T>) {
	try {
		return { ok: true as const, value: await run() }
	} catch (error) {
		if (!isMcpCallerError(error)) throw error
		return {
			ok: false as const,
			message: error instanceof Error ? error.message : String(error),
		}
	}
}

async function unwrapCallerResult<T>(
	result: Promise<{ ok: true; value: T } | { ok: false; message: string }>,
) {
	const response = await result
	if (!response.ok) throw new McpCallerError(response.message)
	return response.value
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
		| 'setPresentationSession'
		| 'issueAudienceTicket'
		| 'approvePresentationAudienceData'
		| 'presentationAudienceData'
		| 'publicPresentationSession'
		| 'threadCommentsResult'
		| 'snapshot'
		| 'issueTicket'
		| 'update'
		| 'write'
		| 'commentResult'
		| 'flushForRead'
		| 'exportMetadata'
		| 'transferAcquireFence'
		| 'transferRecords'
		| 'transferReviewRecord'
		| 'transferInstallRecords'
		| 'transferReleaseFence'
		| 'purge'
	>
	return {
		setAgentPresence: (...args: Parameters<FileRoom['setAgentPresence']>) =>
			rpc.setAgentPresence(...args),
		noteActivity: (...args: Parameters<FileRoom['noteActivity']>) =>
			rpc.noteActivity(...args),
		read: (...args: Parameters<FileRoom['read']>) => rpc.read(...args),
		threadComments: (...args: Parameters<FileRoom['threadComments']>) =>
			unwrapCallerResult(rpc.threadCommentsResult(...args)),
		approvePresentationAudienceData: (
			...args: Parameters<FileRoom['approvePresentationAudienceData']>
		) => rpc.approvePresentationAudienceData(...args),
		presentationAudienceData: (
			...args: Parameters<FileRoom['presentationAudienceData']>
		) => rpc.presentationAudienceData(...args),
		setPresentationSession: (
			...args: Parameters<FileRoom['setPresentationSession']>
		) => rpc.setPresentationSession(...args),
		publicPresentationSession: (
			...args: Parameters<FileRoom['publicPresentationSession']>
		) => rpc.publicPresentationSession(...args),
		readPublished: (...args: Parameters<FileRoom['readPublished']>) =>
			rpc.readPublished(...args),
		snapshot: (...args: Parameters<FileRoom['snapshot']>) =>
			rpc.snapshot(...args),
		update: (...args: Parameters<FileRoom['update']>) => rpc.update(...args),
		write: (...args: Parameters<FileRoom['write']>) => rpc.write(...args),
		comment: (...args: Parameters<FileRoom['comment']>) =>
			unwrapCallerResult(rpc.commentResult(...args)),
		flushForRead: (...args: Parameters<FileRoom['flushForRead']>) =>
			rpc.flushForRead(...args),
		exportMetadata: (...args: Parameters<FileRoom['exportMetadata']>) =>
			rpc.exportMetadata(...args),
		transferAcquireFence: (
			...args: Parameters<FileRoom['transferAcquireFence']>
		) => rpc.transferAcquireFence(...args),
		transferRecords: (...args: Parameters<FileRoom['transferRecords']>) =>
			rpc.transferRecords(...args),
		transferReviewRecord: (
			...args: Parameters<FileRoom['transferReviewRecord']>
		) => rpc.transferReviewRecord(...args),
		transferInstallRecords: (
			...args: Parameters<FileRoom['transferInstallRecords']>
		) => rpc.transferInstallRecords(...args),
		transferReleaseFence: (
			...args: Parameters<FileRoom['transferReleaseFence']>
		) => rpc.transferReleaseFence(...args),
		purge: (...args: Parameters<FileRoom['purge']>) => rpc.purge(...args),

		openAudience: async (
			subscription: AudienceSubscription,
			knownRevision?: string,
		) => {
			const ticket = await rpc.issueAudienceTicket(subscription, knownRevision)
			return withDeadline(
				{ label: 'room.fetch', timeoutMs: outboundTimeoutMs.durableObject },
				(signal) =>
					stub.fetch(
						new Request(`https://file-room/socket?ticket=${ticket}`, {
							headers: { Upgrade: 'websocket' },
							signal,
						}),
					),
			)
		},

		openSession: async (
			request: RequestContext,
			id: string,
			sessionId: string,
			session: FileSessionProof = {
				issuedAt: Date.now(),
				expiresAt: Date.now() + 15 * 60_000,
			},
			observe = false,
		) => {
			const ticket = await rpc.issueTicket(
				request,
				id,
				sessionId,
				session,
				observe,
			)
			// No signal: the deadline covers only the wait for the 101.
			return withDeadline(
				{
					label: 'file_room.socket_upgrade',
					timeoutMs: outboundTimeoutMs.http,
				},
				() =>
					stub.fetch(
						new Request(`https://file-room/socket?ticket=${ticket}`, {
							headers: { Upgrade: 'websocket' },
						}),
					),
			)
		},
	}
}
