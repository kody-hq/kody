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
import { allStorageRows } from './storage-pages.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { DurableObject } from 'cloudflare:workers'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import * as Y from 'yjs'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { fileStoreRpc } from './client.ts'
import { fileCollaborationAccess } from './collaboration-access.ts'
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
export type FileSessionProof = { issuedAt: number; expiresAt: number }
export type PresentationAudienceAccess =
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
export class FileRoom extends DurableObject<Env> {
	private ledger: CommentLedger
	private agentPresence = new Map<string, FilePresence>()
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
				} catch {
					if (ws.readyState === WebSocket.OPEN) {
						ws.send(JSON.stringify({ unavailable: true }))
						ws.close(4003, 'Presentation unavailable')
					}
				}
			}),
		)
	}

	private serial<T>(run: () => Promise<T>) {
		const result = this.ctx.blockConcurrencyWhile(async () => {
			try {
				return { ok: true as const, value: await run() }
			} catch (error) {
				return {
					ok: false as const,
					message:
						error instanceof Error ? error.message : 'File operation failed.',
				}
			}
		})
		return result.then((result) => {
			if (!result.ok) throw new Error(result.message)
			return result.value
		})
	}
	private async bound(request: RequestContext, fileId: string) {
		const verified = await fileCollaborationAccess(this.env, request, fileId)
		if (!verified.access.read) throw new Error('File access was revoked.')
		const store = fileStoreRpc(this.env, request.org.id),
			file = await store.metadata(request.org.id, fileId)
		if (!file?.revisionId || file.trashedAt) throw new Error('File not found.')
		let state = await this.ctx.storage.get<RoomState>('room')
		if (state && (state.ownerId !== request.org.id || state.fileId !== fileId))
			throw new Error('File room scope mismatch.')
		if (!state) {
			const original =
				file.encoding === 'base64'
					? { ...file, content: '' }
					: await store.read(request.org.id, fileId)
			const checkpoint = await store.readCollaborationCheckpoint(
				request.org.id,
				fileId,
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
			await store.activateCollaboration(request.org.id, fileId)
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
		}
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
			if (action === 'edited')
				await this.broadcast({
					type: 'file',
					revisionId: state.revisionId,
					sequence: state.sequence,
				})
			await this.broadcastPresence()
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
			const previous = this.agentPresence.get(actor.id)
			if (presence) {
				this.agentPresence.set(actor.id, {
					...presence,
					sessionId: previous?.sessionId ?? crypto.randomUUID(),
					actor,
					lastSeen: Date.now(),
				})
				await this.touch(
					actor,
					presence.state === 'editing' ? 'edited' : 'viewed',
				)
				await this.schedule()
			} else this.agentPresence.delete(actor.id)
			await this.broadcastPresence()
			return { ok: true as const }
		})
	}

	private async touch(
		actor: CollaborationActor,
		lastAction: RecentParticipant['lastAction'],
	) {
		const previous = await this.ctx.storage.get<RecentParticipant>(
			`recent:${actor.id}`,
		)
		if (
			!previous ||
			Date.now() - previous.lastSeen >
				(actor.kind === 'agent' ? 5000 : 30_000) ||
			lastAction !== previous.lastAction
		)
			await this.ctx.storage.put(`recent:${actor.id}`, {
				id: actor.id,
				actor,
				lastSeen: Date.now(),
				lastAction,
				...(actor.kind === 'agent' ? { activeUntil: Date.now() + 15_000 } : {}),
			} satisfies RecentParticipant)
	}
	async snapshot(request: RequestContext, fileId: string, cursor?: string) {
		return this.serial(async () => {
			const { state, actor, access } = await this.bound(request, fileId)
			const comments = await this.ledger.list(cursor)
			return {
				...comments,
				notifications: await this.ledger.notifications(actor.id),
				state: encodeCollaborationBytes(state.state),
				revisionId: state.revisionId,
				sequence: state.sequence,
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
			} catch {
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
			} catch {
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
			const { state, actor, access } = await this.bound(request, fileId)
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
			server.serializeAttachment({
				request,
				presence,
				session: {
					...session,
					expiresAt: Math.min(session.expiresAt, Date.now() + 15 * 60_000),
				},
			} satisfies Attachment)
			await this.touch(actor, 'viewed')
			const comments = await this.ledger.list()
			const snapshot: RoomSnapshot = {
				...comments,
				notifications: await this.ledger.notifications(actor.id),
				state: encodeCollaborationBytes(state.state),
				revisionId: state.revisionId,
				sequence: state.sequence,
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
	private async schedule() {
		const current = await this.ctx.storage.getAlarm()
		if (current === null || current > Date.now() + 5000)
			await this.ctx.storage.setAlarm(Date.now() + 5000)
	}
	private async assertSession(
		request: RequestContext,
		session: FileSessionProof,
	) {
		if (!session?.expiresAt || session.expiresAt <= Date.now())
			throw new Error('Session expired.')
		const person = await this.env.APP_DB.prepare(
			'SELECT password_changed_at, suspended_at, deleting_at FROM users WHERE stable_user_id = ? AND deleted_at IS NULL',
		)
			.bind(request.actor!.userId)
			.first<{
				password_changed_at: string | null
				suspended_at: string | null
				deleting_at: string | null
			}>()
		if (
			!person ||
			person.suspended_at ||
			person.deleting_at ||
			isCredentialInvalidatedByStoredPasswordChange({
				issuedAtMs: session.issuedAt,
				storedPasswordChangedAt: person.password_changed_at,
			})
		)
			throw new Error('Session access was revoked.')
	}
	private async sessionAccess(attachment: Attachment, fileId: string) {
		await this.assertSession(attachment.request, attachment.session)
		return fileCollaborationAccess(this.env, attachment.request, fileId)
	}

	private async broadcast(message: RoomServerMessage) {
		const state = await this.ctx.storage.get<RoomState>('room')
		if (!state) return
		for (const ws of this.collaborationSockets()) {
			try {
				const attachment = ws.deserializeAttachment() as Attachment
				const { access } = await this.sessionAccess(attachment, state.fileId)
				if (!access.read) {
					ws.close(4003, 'Access revoked')
					continue
				}
				ws.send(JSON.stringify(message))
			} catch (error) {
				ws.close(
					error instanceof Error && error.message === 'Session expired.'
						? 4000
						: 4003,
					'Session unavailable',
				)
			}
		}
	}
	private async broadcastNotifications() {
		const state = await this.ctx.storage.get<RoomState>('room')
		if (!state) return
		await Promise.all(
			this.collaborationSockets().map(async (ws) => {
				try {
					const attachment = ws.deserializeAttachment() as Attachment
					const { actor, access } = await this.sessionAccess(
						attachment,
						state.fileId,
					)
					if (!access.read) {
						ws.close(4003, 'Access revoked')
						return
					}
					ws.send(
						JSON.stringify({
							type: 'notifications',
							notifications: await this.ledger.notifications(actor.id),
						} satisfies RoomServerMessage),
					)
				} catch (error) {
					ws.close(
						error instanceof Error && error.message === 'Session expired.'
							? 4000
							: 4003,
						'Session unavailable',
					)
				}
			}),
		)
	}

	private async broadcastPresence() {
		await this.broadcast({
			type: 'presence',
			presence: this.presence(),
			recent: await this.recent(),
		})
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
			sequence: state.sequence + 1,
			updatedAt: new Date().toISOString(),
			author: actor.name,
			actorId: actor.personId,
			profileId: actor.profileId,
			hash: await sha256Hex(bytes),
			bytes: bytes.byteLength,
		}
		await fileStoreRpc(this.env, state.ownerId).reserveCollaboration({
			ownerId: state.ownerId,
			fileId: state.fileId,
			bytes: bytes.byteLength + update.byteLength,
			maxBytes: Number(this.env.FILES_INCLUDED_BYTES ?? 0),
		})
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
					file: await fileStoreRpc(this.env, state.ownerId).read(
						state.ownerId,
						fileId,
						receipt.revisionId,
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
							(await fileStoreRpc(this.env, state.ownerId).metadata(
								state.ownerId,
								fileId,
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
				state = (await this.ctx.storage.get<RoomState>('room'))!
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
						sequence: state.sequence,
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
						if (next && candidate) {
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
	async flushForRead(request: RequestContext, fileId: string) {
		return this.serial(async () => {
			await this.bound(request, fileId)
			await this.checkpoint()
		})
	}
	/** Called only after a server-side public grant check. No comments or people escape this boundary. */
	async readPublished(ownerId: OwnerId, fileId: string) {
		return this.serial(async () => {
			const state = await this.ctx.storage.get<RoomState>('room')
			if (!state) return fileStoreRpc(this.env, ownerId).read(ownerId, fileId)
			if (state.ownerId !== ownerId || state.fileId !== fileId)
				throw new Error('File room scope mismatch.')
			await this.checkpoint()
			const file = await fileStoreRpc(this.env, ownerId).metadata(
				ownerId,
				fileId,
			)
			if (!file || file.trashedAt) throw new Error('File not found.')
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
		const state = await this.ctx.storage.get<RoomState>('room')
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
				throw new Error('Presentation session not found.')
			if (command === 'invite' || command === 'revoke-invite') {
				if (!current || !access.manage)
					throw new Error('You cannot share this presentation.')
				if (command === 'invite' && !invitationToken)
					throw new Error('Invitation token is required.')
				if (command === 'invite') {
					const pinned = await store.read(
						state.ownerId,
						fileId,
						current.revisionId,
					)
					publicWorkspacePresentation(pinned.content)
					const deck = readWorkspacePresentation(pinned.content)
					if (deck.timelineFile) {
						const linked = await fileCollaborationAccess(
							this.env,
							request,
							deck.timelineFile.fileId,
						)
						if (!linked.access.read)
							throw new Error('You cannot share the linked timeline.')
						const timeline = await store.read(
							state.ownerId,
							deck.timelineFile.fileId,
							deck.timelineFile.revisionId,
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
			const file = await store.read(state.ownerId, fileId, revisionId)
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
		const state = await this.ctx.storage.get<RoomState>('room')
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
				? await fileStoreRpc(this.env, ownerId).read(
						ownerId,
						fileId,
						session.revisionId,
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
			const state = await this.ctx.storage.get<RoomState>('room')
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
	async purge(ownerId: OwnerId, fileId: string) {
		return this.serial(async () => {
			const state = await this.ctx.storage.get<RoomState>('room')
			if (state && (state.ownerId !== ownerId || state.fileId !== fileId))
				throw new Error('File room scope mismatch.')
			for (const ws of this.ctx.getWebSockets()) ws.close(4003, 'File removed')
			await this.ctx.storage.deleteAll()
			await this.ctx.storage.deleteAlarm()
		})
	}

	async checkpoint() {
		const state = await this.ctx.storage.get<RoomState>('room')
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
		const state = await this.ctx.storage.get<RoomState>('room')
		if (!state || state.checkpointId === state.revisionId) return
		const store = fileStoreRpc(this.env, state.ownerId)
		const result = await store.write({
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
		})
		if (!result.ok)
			throw new Error(
				'The file checkpoint changed outside its collaboration room.',
			)
		await this.ctx.storage.transaction(async (tx) => {
			await tx.put('room', { ...state, checkpointId: state.revisionId })
			await tx.delete('checkpoint-outbox')
			await tx.delete('must-checkpoint')
		})
		await store.releaseCollaboration(state.ownerId, state.fileId)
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
			const message = roomClientMessageSchema.parse(JSON.parse(raw)),
				state = await this.ctx.storage.get<RoomState>('room')
			operationId =
				message.type === 'update'
					? message.operationId
					: message.type === 'comment'
						? message.command.operationId
						: undefined
			if (!state) throw new Error('File not found.')
			const { access } = await this.sessionAccess(attachment, state.fileId)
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
				const current = await this.ctx.storage.get<RoomState>('room')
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
				const comments = await this.ledger.list()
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
				await this.touch(
					attachment.presence.actor,
					message.state === 'editing' ? 'edited' : 'viewed',
				)
				await this.broadcastPresence()
			}
		} catch (error) {
			if (error instanceof Error && error.message === 'Session expired.') {
				ws.close(4000, 'Session expired')
				return
			}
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
		await this.serial(async () => {
			await this.ledger.deliverNotifications(async (name) => {
				const user = await this.env.APP_DB.prepare(
					'SELECT stable_user_id FROM users WHERE username = ? AND deleted_at IS NULL',
				)
					.bind(name)
					.first<{ stable_user_id: string }>()
				return user?.stable_user_id ?? null
			})
			await this.broadcastNotifications()
			const tickets = await this.ctx.storage.list<{ expiresAt: number }>({
				prefix: 'ticket:',
			})
			for (const [key, ticket] of tickets)
				if (ticket.expiresAt < Date.now()) await this.ctx.storage.delete(key)
			if (tickets.size) await this.schedule()
			try {
				await this.checkpoint()
			} catch {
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
			await this.broadcastPresence()
			const expired = await this.ctx.storage.list<RecentParticipant>({
				prefix: 'recent:',
			})
			for (const [key, value] of expired)
				if (Date.now() - value.lastSeen > collaborationLimits.recentMs)
					await this.ctx.storage.delete(key)
			await this.broadcastAudience()
			if (this.ctx.getWebSockets(observerTag).length) {
				const state = await this.ctx.storage.get<RoomState>('room')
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
		comment: (...args: Parameters<FileRoom['comment']>) => rpc.comment(...args),
		flushForRead: (...args: Parameters<FileRoom['flushForRead']>) =>
			rpc.flushForRead(...args),
		exportMetadata: (...args: Parameters<FileRoom['exportMetadata']>) =>
			rpc.exportMetadata(...args),
		purge: (...args: Parameters<FileRoom['purge']>) => rpc.purge(...args),

		openAudience: async (
			subscription: AudienceSubscription,
			knownRevision?: string,
		) => {
			const ticket = await rpc.issueAudienceTicket(subscription, knownRevision)
			return stub.fetch(
				new Request(`https://file-room/socket?ticket=${ticket}`, {
					headers: { Upgrade: 'websocket' },
				}),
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
			return stub.fetch(
				new Request(`https://file-room/socket?ticket=${ticket}`, {
					headers: { Upgrade: 'websocket' },
				}),
			)
		},
	}
}
