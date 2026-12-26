import * as Y from 'yjs'
import { workbookRevisionOrigin } from '#universal/collaborative-document.ts'
import {
	agentEditRanges,
	agentSelectionMs,
	type AgentEdit,
} from './file-agent-edit-ranges.ts'
import { actorColor, sessionNumber } from '#universal/collaboration-color.ts'
import { Awareness, applyAwarenessUpdate } from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import {
	DbClient,
	collectionOptions,
	type SyncConfig,
} from '@tanstack/react-db'
import {
	encodeCollaborationBytes,
	decodeCollaborationBytes,
	type FileThread,
	type FileComment,
	type FilePresence,
	type RecentParticipant,
	type RoomServerMessage,
	type RoomClientMessage,
	type RoomSnapshot,
	type CommentCommand,
} from '#universal/file-collaboration.ts'
import {
	sendFileComment,
	readFileCollaboration,
	readFileThreadComments,
} from '#start/server/file-collaboration'

type Cache = {
	state: Uint8Array
	pending: Array<[string, string]>
	comments: Array<CommentCommand>
}
export type RoomConnection = {
	status: 'connecting' | 'saved' | 'pending' | 'offline' | 'forbidden' | 'error'
	ready: boolean
	locallySaved: boolean
	message: string
	snapshot: RoomSnapshot | null
}
function remoteCollection<T extends { id: string }>(db: DbClient, id: string) {
	let publish: (rows: Array<T>) => void = () => {},
		queued: Array<T> = []
	const options = collectionOptions<T>({
		id,
		getKey: (row) => row.id,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				publish = (rows) => {
					begin({ snapshot: true })
					for (const value of rows) write({ type: 'insert', value })
					commit()
					markReady()
				}
				publish(queued)
				return () => {
					publish = () => {}
				}
			},
		} satisfies SyncConfig<T>,
	})
	const collection = db.collection(options)
	collection.startSyncImmediate()
	return {
		options,
		collection,
		replace(rows: Array<T>) {
			queued = rows
			publish(rows)
		},
	}
}
/** How long a socket may stay in CONNECTING before it is closed and retried. */
const connectTimeoutMs = 10_000
async function openCache() {
	return new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open('kody-file-collaboration', 1)
		request.onupgradeneeded = () => request.result.createObjectStore('files')
		request.onsuccess = () => resolve(request.result)
		request.onerror = () => reject(request.error)
	})
}

function readPresenceCursor(selection: FilePresence['selection']) {
	if (!selection) return null
	try {
		const anchor = JSON.parse(selection.anchor)
		const head = JSON.parse(selection.head)
		if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor))
			return null
		if (!head || typeof head !== 'object' || Array.isArray(head)) return null
		return { anchor, head }
	} catch {
		return null
	}
}

export class FileRoomClient {
	readonly doc = new Y.Doc()
	readonly awareness = new Awareness(this.doc)
	readonly db = new DbClient()
	readonly threads = remoteCollection<FileThread>(this.db, 'threads')
	readonly comments = remoteCollection<FileComment>(this.db, 'comments')
	readonly recent = remoteCollection<RecentParticipant>(this.db, 'recent')
	readonly participants = remoteCollection<FilePresence & { id: string }>(
		this.db,
		'participants',
	)
	private listeners = new Set<() => void>()
	private editListeners = new Set<
		(edit: AgentEdit, phase: 'before' | 'after') => boolean
	>()
	private stagedUpdate:
		| { timer: ReturnType<typeof setTimeout>; apply: () => void }
		| undefined
	private value: RoomConnection = {
		status: 'connecting',
		ready: false,
		locallySaved: false,
		message: '',
		snapshot: null,
	}
	private pending = new Map<string, string>()
	private trackedWorkbookRevisions = new Set<string>()
	private pendingComments: Array<CommentCommand> = []
	private awaiting = new Map<
		string,
		{ resolve: () => void; reject: (error: Error) => void }
	>()
	private socket: WebSocket | null = null
	private cache: IDBDatabase | null = null
	private disposed = false
	private reconnect: ReturnType<typeof setTimeout> | undefined
	private connecting: ReturnType<typeof setTimeout> | undefined
	private heartbeat: ReturnType<typeof setInterval> | undefined
	private presentingSlideId: string | undefined
	private presentingFragment: number | undefined
	private presenceTimer: ReturnType<typeof setTimeout> | undefined
	private persistTimer: ReturnType<typeof setTimeout> | undefined
	private headTimer: ReturnType<typeof setTimeout> | undefined
	private savedTimer: ReturnType<typeof setTimeout> | undefined
	private head: { revisionId: string; sequence: number } | undefined
	private failedConnections = 0
	private retryMs = 500
	readonly sessionId = crypto.randomUUID()
	readonly orgSlug: string
	readonly fileId: string
	private key: string
	trackWorkbookRevision(revisionId: string) {
		this.trackedWorkbookRevisions.add(revisionId)
		return () => this.trackedWorkbookRevisions.delete(revisionId)
	}

	constructor(orgSlug: string, fileId: string, personId: string) {
		this.orgSlug = orgSlug
		this.fileId = fileId
		this.key = `${personId}:${orgSlug}:${fileId}`
		this.doc.on('update', (update: Uint8Array, origin: unknown) => {
			if (
				origin === 'remote' ||
				origin === 'cache' ||
				origin === workbookRevisionOrigin
			)
				return
			// Send each edit once as it happens. Reconnects resend whatever is
			// still unacknowledged (see flush), and the local cache catches up on
			// a short debounce instead of re-encoding the document per keystroke.
			const id = crypto.randomUUID()
			const encoded = encodeCollaborationBytes(update)
			this.pending.set(id, encoded)
			const open = this.socket?.readyState === WebSocket.OPEN
			if (open && this.canSendUpdates())
				this.send({ type: 'update', operationId: id, update: encoded })
			this.setStatus(open ? 'pending' : 'offline')
			this.schedulePersist()
		})
		this.awareness.on(
			'update',
			({
				added,
				updated,
			}: {
				added: Array<number>
				updated: Array<number>
			}) => {
				if ([...added, ...updated].includes(this.doc.clientID))
					this.sendPresence()
			},
		)
	}
	subscribe = (listener: () => void) => {
		this.listeners.add(listener)
		return () => {
			this.listeners.delete(listener)
		}
	}
	subscribeToAgentEdits(
		listener: (edit: AgentEdit, phase: 'before' | 'after') => boolean,
	) {
		this.editListeners.add(listener)
		return () => {
			this.editListeners.delete(listener)
		}
	}
	getSnapshot = () => this.value
	private set(patch: Partial<RoomConnection>) {
		this.value = { ...this.value, ...patch }
		for (const listener of this.listeners) listener()
	}
	private setStatus(status: RoomConnection['status']) {
		if (this.savedTimer) clearTimeout(this.savedTimer)
		this.savedTimer = undefined
		if (this.value.status !== status) this.set({ status })
	}
	/** Shows "saved" once edits pause, instead of flipping on every ack. */
	private settleStatus() {
		if (this.pending.size || this.pendingComments.length) return
		if (this.value.status !== 'pending') return
		if (this.savedTimer) return
		this.savedTimer = setTimeout(() => {
			this.savedTimer = undefined
			if (
				!this.pending.size &&
				!this.pendingComments.length &&
				this.value.status === 'pending'
			)
				this.set({ status: 'saved' })
		}, 300)
	}
	/**
	 * Records the room head from acks and remote edits and publishes it to
	 * subscribers at most every 100ms, so typing does not re-render the view
	 * once per keystroke.
	 */
	private advanceHead(revisionId: string, sequence: number) {
		if (this.head && sequence < this.head.sequence) return
		this.head = { revisionId, sequence }
		if (this.headTimer) return
		this.headTimer = setTimeout(() => this.publishHead(), 100)
	}
	private publishHead() {
		if (this.headTimer) clearTimeout(this.headTimer)
		this.headTimer = undefined
		const head = this.head,
			snapshot = this.value.snapshot
		if (
			!head ||
			!snapshot ||
			(snapshot.revisionId === head.revisionId &&
				snapshot.sequence === head.sequence)
		)
			return
		this.set({ snapshot: { ...snapshot, ...head } })
	}
	private canSendUpdates() {
		return (
			this.value.ready &&
			!!this.value.snapshot?.access.write &&
			this.value.status !== 'error' &&
			this.value.status !== 'forbidden'
		)
	}
	async start() {
		try {
			this.cache = await openCache()
			const cache = await new Promise<Cache | undefined>((resolve, reject) => {
				const r = this.cache!.transaction('files')
					.objectStore('files')
					.get(this.key)
				r.onsuccess = () => resolve(r.result)
				r.onerror = () => reject(r.error)
			})
			if (cache) {
				Y.applyUpdate(this.doc, cache.state, 'cache')
				this.pending = new Map(cache.pending)
				this.pendingComments = cache.comments
				this.set({ locallySaved: true })
			}
		} catch {
			this.set({ locallySaved: false })
		}
		if (!this.disposed) this.connect()
	}
	private async persist() {
		if (!this.cache) return
		try {
			await new Promise<void>((resolve, reject) => {
				const tx = this.cache!.transaction('files', 'readwrite')
				tx.objectStore('files').put(
					{
						state: Y.encodeStateAsUpdate(this.doc),
						pending: Array.from(this.pending),
						comments: this.pendingComments,
					} satisfies Cache,
					this.key,
				)
				tx.oncomplete = () => resolve()
				tx.onerror = () => reject(tx.error)
				tx.onabort = () => reject(tx.error)
			})
			this.set({ locallySaved: true })
		} catch {
			this.set({ locallySaved: false })
		}
	}
	private connect() {
		const url = new URL(
			`/file-session/${encodeURIComponent(this.orgSlug)}/${this.fileId}`,
			location.origin,
		)
		url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
		url.searchParams.set('session', this.sessionId)
		const socket = new WebSocket(url)
		this.socket = socket
		// A socket can hang while connecting (a proxy that never answers) and
		// then reports nothing. Closing it runs onclose, which retries.
		if (this.connecting) clearTimeout(this.connecting)
		this.connecting = setTimeout(() => {
			if (socket.readyState === WebSocket.CONNECTING) socket.close()
		}, connectTimeoutMs)
		socket.onmessage = (e) => {
			try {
				this.receive(JSON.parse(e.data) as RoomServerMessage)
			} catch {
				this.set({
					status: 'error',
					message: 'Could not read a collaboration update.',
				})
			}
		}
		socket.onclose = (e) => {
			if (this.socket === socket) clearTimeout(this.connecting)
			for (const pending of this.awaiting.values()) pending.resolve()
			this.awaiting.clear()
			this.awareness.setLocalStateField('cursor', null)
			if (this.disposed) return
			if (e.code === 4003) {
				this.set({
					status: 'forbidden',
					message: 'Your access to this file changed.',
				})
				return
			}
			this.set({ status: 'offline' })
			if (!this.value.ready && ++this.failedConnections >= 3) {
				void readFileCollaboration({
					data: { orgSlug: this.orgSlug, fileId: this.fileId },
				}).then(
					(snapshot) => {
						if (!this.disposed) {
							this.receive({ type: 'snapshot', snapshot })
							this.set({ status: 'offline' })
							// The copy read over HTTP only shows the file meanwhile.
							// Keep trying, or its edits wait for a reload to sync.
							this.reconnect = setTimeout(() => this.connect(), this.retryMs)
						}
					},
					() => {
						if (!this.disposed)
							this.set({
								status: 'forbidden',
								message:
									'Could not open this file. Check your access and reconnect.',
							})
					},
				)
				return
			}
			this.reconnect = setTimeout(() => this.connect(), this.retryMs)
			this.retryMs = Math.min(10_000, this.retryMs * 2)
		}
		socket.onerror = () => this.set({ status: 'offline' })
	}
	private finishStagedUpdate() {
		const staged = this.stagedUpdate
		if (!staged) return
		this.stagedUpdate = undefined
		clearTimeout(staged.timer)
		staged.apply()
		if (!this.disposed) this.schedulePersist()
	}
	private receive(message: RoomServerMessage) {
		if (
			message.type === 'snapshot' ||
			message.type === 'update' ||
			message.type === 'ack' ||
			message.type === 'file'
		)
			this.finishStagedUpdate()
		if (message.type === 'snapshot') {
			Y.applyUpdate(
				this.doc,
				decodeCollaborationBytes(message.snapshot.state),
				'remote',
			)
			this.retryMs = 500
			this.failedConnections = 0
			if (this.headTimer) clearTimeout(this.headTimer)
			this.headTimer = undefined
			this.head = {
				revisionId: message.snapshot.revisionId,
				sequence: message.snapshot.sequence,
			}
			this.set({
				snapshot: message.snapshot,
				ready: true,
				status:
					this.pending.size || this.pendingComments.length
						? 'pending'
						: 'saved',
				message: '',
			})
			this.awareness.setLocalStateField('user', {
				name: message.snapshot.actor.name,
				color: actorColor(message.snapshot.actor.id),
			})
			this.threads.replace(message.snapshot.threads)
			this.comments.replace(message.snapshot.comments)
			this.presence(message.snapshot.presence, message.snapshot.recent)
			this.flush()
			if (this.heartbeat) clearInterval(this.heartbeat)
			this.heartbeat = setInterval(() => this.sendPresence(), 15_000)
			this.sendPresence()
		} else if (message.type === 'file') {
			this.advanceHead(message.revisionId, message.sequence)
		} else if (message.type === 'update') {
			const update = decodeCollaborationBytes(message.update)
			const edit =
				message.agent && this.editListeners.size
					? { agent: message.agent, ...agentEditRanges(this.doc, update) }
					: undefined
			const apply = () => {
				Y.applyUpdate(
					this.doc,
					update,
					this.trackedWorkbookRevisions.delete(message.revisionId)
						? workbookRevisionOrigin
						: 'remote',
				)
				this.advanceHead(message.revisionId, message.sequence)
				if (edit)
					for (const listener of this.editListeners) listener(edit, 'after')
			}
			let selecting = false
			if (
				edit?.before.length &&
				document.visibilityState === 'visible' &&
				!matchMedia('(prefers-reduced-motion: reduce)').matches
			)
				for (const listener of this.editListeners)
					selecting = listener(edit, 'before') || selecting
			if (selecting) {
				const timer = setTimeout(
					() => this.finishStagedUpdate(),
					agentSelectionMs,
				)
				this.stagedUpdate = { timer, apply }
			} else apply()
		} else if (message.type === 'ack') {
			this.awaiting.get(message.operationId)?.resolve()
			this.awaiting.delete(message.operationId)
			this.pending.delete(message.operationId)
			const before = this.pendingComments.length
			this.pendingComments = this.pendingComments.filter(
				(c) => c.operationId !== message.operationId,
			)
			this.advanceHead(message.revisionId, message.sequence)
			// Comment acks publish right away so their UI sees the new revision.
			if (this.pendingComments.length !== before) this.publishHead()
			this.settleStatus()
		} else if (message.type === 'notifications') {
			if (this.value.snapshot)
				this.set({
					snapshot: {
						...this.value.snapshot,
						notifications: message.notifications,
					},
				})
		} else if (message.type === 'comments') {
			this.publishHead()
			this.mergeComments(message.threads, message.comments)
			if (this.value.snapshot)
				this.set({
					snapshot: {
						...this.value.snapshot,
						sequence: message.sequence,
						commentCursors: {
							...message.commentCursors,
							...this.value.snapshot.commentCursors,
						},
					},
				})
		} else if (message.type === 'presence')
			this.presence(message.presence, message.recent)
		else {
			const waiting = message.operationId
				? this.awaiting.get(message.operationId)
				: undefined
			if (message.operationId) {
				waiting?.reject(new Error(message.message))
				this.awaiting.delete(message.operationId)
			}
			const rejected = this.pendingComments.find(
				(command) => command.operationId === message.operationId,
			)
			if (
				rejected &&
				(rejected.kind === 'decide-suggestion' || message.code !== 'forbidden')
			) {
				// The room refused this command, so it would fail the same way on
				// every reconnect. Kept in the queue it holds the file in an error
				// state, and document edits stop syncing.
				this.pendingComments = this.pendingComments.filter(
					(command) => command.operationId !== message.operationId,
				)
				// A document edit that failed earlier keeps its own error.
				if (this.value.status !== 'error' && this.value.status !== 'forbidden')
					this.set({
						status:
							this.pending.size || this.pendingComments.length
								? 'pending'
								: 'saved',
						// Nobody is waiting on a command queued while offline, so say
						// here that it was dropped.
						message:
							waiting ||
							rejected.kind === 'read' ||
							rejected.kind === 'decide-suggestion'
								? ''
								: `A comment change made while offline was not saved. ${message.message}`,
					})
			} else {
				this.set({
					status: message.code === 'forbidden' ? 'forbidden' : 'error',
					message: message.message,
				})
			}
		}
		if (message.type !== 'presence' && message.type !== 'notifications')
			this.schedulePersist()
	}
	/**
	 * Encoding the whole document for the local cache is O(document), so it
	 * runs once edits pause (or at least every second while they continue).
	 */
	private schedulePersist() {
		if (this.persistTimer) return
		this.persistTimer = setTimeout(() => {
			this.persistTimer = undefined
			void this.persist()
		}, 1000)
	}
	private presence(
		participants: Array<FilePresence>,
		recent: Array<RecentParticipant>,
	) {
		const sessions = new Map<string, FilePresence>()
		for (const participant of participants) {
			const previous = sessions.get(participant.sessionId)
			if (!previous || participant.lastSeen >= previous.lastSeen)
				sessions.set(participant.sessionId, participant)
		}
		this.participants.replace(
			Array.from(sessions.values(), (p) => ({ ...p, id: p.sessionId })),
		)
		this.recent.replace(recent)
		const remote = new Map<
			number,
			{ clock: number; state: Record<string, unknown> | null }
		>()
		for (const p of sessions.values()) {
			if (p.sessionId === this.sessionId) continue
			const id = sessionNumber(p.sessionId)
			remote.set(id, {
				clock: Date.now(),
				state: {
					user: {
						name: p.actor.name,
						color: actorColor(p.actor.id),
						sessionId: p.sessionId,
					},
					cursor: readPresenceCursor(p.selection),
				},
			})
		}
		for (const id of this.awareness.getStates().keys())
			if (id !== this.doc.clientID && !remote.has(id))
				remote.set(id, { clock: Date.now(), state: null })
		const encoder = encoding.createEncoder()
		encoding.writeVarUint(encoder, remote.size)
		for (const [id, value] of remote) {
			encoding.writeVarUint(encoder, id)
			encoding.writeVarUint(encoder, value.clock)
			encoding.writeVarString(encoder, JSON.stringify(value.state))
		}
		applyAwarenessUpdate(
			this.awareness,
			encoding.toUint8Array(encoder),
			'remote',
		)
	}
	private sendPresence() {
		if (this.presenceTimer || this.disposed) return
		this.presenceTimer = setTimeout(() => {
			this.presenceTimer = undefined
			this.publishPresence()
		}, 80)
	}
	setPresentingSlide(slideId: string | undefined, fragment?: number) {
		if (
			this.presentingSlideId === slideId &&
			this.presentingFragment === fragment
		)
			return
		this.presentingSlideId = slideId
		this.presentingFragment = fragment
		this.sendPresence()
	}
	private publishPresence() {
		const cursor = this.awareness.getLocalState()?.cursor
		this.send({
			type: 'presence',
			presentingSlideId: this.presentingSlideId,
			presentingFragment: this.presentingFragment,
			state: document.hidden ? 'idle' : cursor ? 'editing' : 'viewing',
			selection: cursor
				? {
						anchor: JSON.stringify(cursor.anchor),
						head: JSON.stringify(cursor.head),
					}
				: undefined,
		})
	}
	private send(message: RoomClientMessage) {
		if (this.socket?.readyState === WebSocket.OPEN)
			this.socket.send(JSON.stringify(message))
	}
	private flush() {
		if (this.value.status === 'error' || this.value.status === 'forbidden')
			return
		if (this.value.snapshot?.access.write && this.pending.size) {
			// Resend unacknowledged edits as one update. Yjs ignores parts the
			// room already applied, so a merged retry is safe.
			if (this.pending.size > 1)
				this.pending = new Map([
					[
						crypto.randomUUID(),
						encodeCollaborationBytes(
							Y.mergeUpdates(
								Array.from(this.pending.values(), decodeCollaborationBytes),
							),
						),
					],
				])
			for (const [operationId, update] of this.pending)
				this.send({ type: 'update', operationId, update })
		}
		const access = this.value.snapshot?.access
		for (const command of this.pendingComments)
			if (
				command.kind === 'decide-suggestion' ? access?.write : access?.comment
			)
				this.send({ type: 'comment', command })
	}
	async loadMoreThreads() {
		const cursor = this.value.snapshot?.nextCursor
		if (!cursor) return
		const result = await readFileCollaboration({
			data: { orgSlug: this.orgSlug, fileId: this.fileId, cursor },
		})
		this.mergeComments(result.threads, result.comments)
		if (this.value.snapshot)
			this.set({
				snapshot: {
					...this.value.snapshot,
					nextCursor: result.nextCursor,
					commentCursors: {
						...this.value.snapshot.commentCursors,
						...result.commentCursors,
					},
				},
			})
	}
	async loadMoreComments(threadId: string) {
		const cursor = this.value.snapshot?.commentCursors[threadId]
		if (!cursor) return
		const result = await readFileThreadComments({
			data: { orgSlug: this.orgSlug, fileId: this.fileId, threadId, cursor },
		})
		this.mergeComments([], result.comments)
		if (this.value.snapshot)
			this.set({
				snapshot: {
					...this.value.snapshot,
					commentCursors: {
						...this.value.snapshot.commentCursors,
						[threadId]: result.nextCursor,
					},
				},
			})
	}

	private mergeComments(
		threads: Array<FileThread>,
		comments: Array<FileComment>,
	) {
		this.threads.replace([
			...new Map(
				[...this.threads.collection.toArray, ...threads].map((thread) => [
					thread.id,
					thread,
				]),
			).values(),
		])
		this.comments.replace([
			...new Map(
				[...this.comments.collection.toArray, ...comments].map((comment) => [
					comment.id,
					comment,
				]),
			).values(),
		])
	}

	async comment(command: CommentCommand) {
		const access = this.value.snapshot?.access
		if (command.kind === 'decide-suggestion') {
			if (!access?.write) throw new Error('File edit access is required.')
			if (
				this.socket?.readyState !== WebSocket.OPEN ||
				this.value.status === 'error' ||
				this.value.status === 'forbidden'
			)
				throw new Error('Reconnect to review suggested edits.')
		} else if (command.kind !== 'read' && !access?.comment) {
			throw new Error('Comment access is required.')
		}
		this.pendingComments.push(command)
		const open = this.socket?.readyState === WebSocket.OPEN
		// Opening a discussion marks it read. That is not a save the reader
		// made, so it does not show as "Saving…".
		if (command.kind !== 'read' || !open)
			this.set({ status: open ? 'pending' : 'offline' })
		await this.persist()
		if (this.socket?.readyState === WebSocket.OPEN) {
			await new Promise<void>((resolve, reject) => {
				this.awaiting.set(command.operationId, { resolve, reject })
				this.send({ type: 'comment', command })
			})
		} else if (this.value.status !== 'offline') {
			try {
				const result = await sendFileComment({
					data: { orgSlug: this.orgSlug, fileId: this.fileId, command },
				})
				this.mergeComments(result.threads, result.comments)
				this.pendingComments = this.pendingComments.filter(
					(c) => c.operationId !== command.operationId,
				)
				await this.persist()
			} catch (error) {
				this.set({
					status: 'error',
					message:
						error instanceof Error
							? error.message
							: 'Could not send the comment.',
				})
				throw error
			}
		}
	}
	retry() {
		if (this.disposed) return
		if (this.socket?.readyState === WebSocket.OPEN) {
			this.set({
				status:
					this.pending.size || this.pendingComments.length
						? 'pending'
						: 'saved',
				message: '',
			})
			this.flush()
			return
		}
		if (this.socket?.readyState === WebSocket.CONNECTING) return
		if (this.reconnect) clearTimeout(this.reconnect)
		this.failedConnections = 0
		this.set({ status: 'connecting', message: '' })
		this.connect()
	}

	dispose() {
		this.disposed = true
		this.editListeners.clear()
		this.finishStagedUpdate()
		if (this.reconnect) clearTimeout(this.reconnect)
		if (this.connecting) clearTimeout(this.connecting)
		if (this.heartbeat) clearInterval(this.heartbeat)
		if (this.presenceTimer) clearTimeout(this.presenceTimer)
		if (this.persistTimer) clearTimeout(this.persistTimer)
		if (this.headTimer) clearTimeout(this.headTimer)
		if (this.savedTimer) clearTimeout(this.savedTimer)
		void this.persist().finally(() => this.cache?.close())
		this.socket?.close(1000)
		this.awareness.destroy()
		this.doc.destroy()
		void this.db.cleanup().catch(() => {})
	}
}
