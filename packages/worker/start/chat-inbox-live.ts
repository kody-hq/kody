import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	collectionOptions,
	DbClient,
	useLiveQuery,
	type SyncConfig,
} from '@tanstack/react-db'
import {
	hashKey,
	useQueryClient,
	type QueryClient,
} from '@tanstack/react-query'
import { readInboxChanges } from '#start/server/chat-inbox'
import type { ChatInboxRoom } from '#universal/chat-inbox.ts'
import { isPageAccessError } from './page-query.ts'
import { chatInboxQuery } from './chat-inbox-query.ts'

// One serialized batch at a time. A notification received during a read
// belongs to the next batch. Reconcile after gaps or expired change IDs.
function followInbox(
	client: QueryClient,
	person: string,
	apply: (rooms: Array<ChatInboxRoom>) => void,
) {
	const { queryKey } = chatInboxQuery(person, {})
	let socket: WebSocket | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	let delay = 1000
	let running = false
	let stopped = false
	let reconcile = false
	const ids = new Set<string>()
	async function receive(id?: string) {
		if (!id || id === 'refresh' || ids.size >= 32) reconcile = true
		else ids.add(id)
		if (running) return
		running = true
		try {
			while (!stopped && (ids.size || reconcile)) {
				const batch = [...ids]
				ids.clear()
				if (reconcile) {
					reconcile = false
					await client.refetchQueries({ queryKey, exact: true, type: 'active' })
					continue
				}
				const listing = client.getQueryState(queryKey)?.dataUpdateCount
				const changes = await withDeadline(
					{ label: 'chat-inbox-changes', timeoutMs: 10_000 },
					(signal) =>
						readInboxChanges({ signal, data: { person, ids: batch } }),
				).catch(() => null)
				if (stopped) return
				if (!changes || changes.some((room) => !room)) {
					reconcile = true
					continue
				}
				// Room revisions don't order grants or access denials. Retry the
				// affected IDs if a full listing finished during this read, even
				// when Query structurally shared the previous rooms array.
				if (client.getQueryState(queryKey)?.dataUpdateCount !== listing) {
					for (const id of batch) ids.add(id)
					if (ids.size > 32) reconcile = true
					continue
				}
				apply(changes.filter((room) => room !== null))
			}
		} finally {
			running = false
		}
	}
	function disconnect() {
		clearTimeout(timer)
		const previous = socket
		socket = undefined
		previous?.close()
	}
	function retry() {
		disconnect()
		if (!stopped && !document.hidden) {
			timer = setTimeout(connect, delay + Math.random() * 500)
			delay = Math.min(delay * 2, 30000)
		}
	}
	function connect() {
		disconnect()
		if (stopped || document.hidden || typeof WebSocket === 'undefined') return
		const url = new URL('/chat-inbox-stream', location.origin)
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
		url.searchParams.set('person', person)
		try {
			const current = new WebSocket(url)
			socket = current
			timer = setTimeout(retry, 10000)
			function ping() {
				if (socket !== current || current.readyState !== WebSocket.OPEN) return
				current.send('ping')
				timer = setTimeout(retry, 15000)
			}
			current.onopen = () => {
				if (socket !== current) return
				clearTimeout(timer)
				delay = 1000
				ping()
				void receive()
			}
			current.onmessage = (e) => {
				if (current !== socket) return
				if (e.data === 'pong') {
					clearTimeout(timer)
					timer = setTimeout(ping, 45000)
				} else if (typeof e.data === 'string') void receive(e.data)
			}
			current.onclose = () => {
				if (current === socket) retry()
			}
		} catch {
			retry()
		}
	}
	connect()
	document.addEventListener('visibilitychange', connect)
	window.addEventListener('online', connect)
	return () => {
		stopped = true
		disconnect()
		document.removeEventListener('visibilitychange', connect)
		window.removeEventListener('online', connect)
	}
}

type Row = { id: string; activity: string; room: ChatInboxRoom }
function reconcilePreview(
	room: ChatInboxRoom,
	previous: ChatInboxRoom | undefined,
): ChatInboxRoom {
	if (
		previous?.inboxRevision === undefined ||
		(!room.previewIncomplete &&
			(room.inboxRevision === undefined ||
				room.inboxRevision >= previous.inboxRevision)) ||
		room.orgSlug !== previous.orgSlug ||
		// A versioned glance confirms read access even when write permissions
		// changed. A skipped glance cannot confirm that after a grant change.
		(room.previewIncomplete &&
			(room.canWrite !== previous.canWrite ||
				room.canManage !== previous.canManage ||
				room.canDelete !== previous.canDelete ||
				room.actions.join() !== previous.actions.join()))
	)
		return room
	// The list owns membership and room details. Only reuse the newer glance.
	const { inboxRevision, cursor, notificationMode, unreadCount, latest } =
		previous
	return {
		...room,
		previewIncomplete: undefined,
		inboxRevision,
		cursor,
		notificationMode,
		unreadCount,
		latest,
	}
}

export function inboxSource(
	client: QueryClient,
	person: string | null,
	follow = followInbox,
) {
	const key = chatInboxQuery(person, {}).queryKey
	const hash = hashKey(key)
	return collectionOptions<Row>({
		id: 'inbox:' + hash,
		getKey: (row) => row.id,
		gcTime: 0,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				let lastListing: number | undefined
				const current = new Map<string, ChatInboxRoom>()
				function publish(rooms: Array<ChatInboxRoom>, snapshot = false) {
					begin()
					if (snapshot) {
						const keep = new Set(rooms.map((room) => room.id))
						for (const key of current.keys())
							if (!keep.has(key)) {
								write({ type: 'delete', key })
								current.delete(key)
							}
					}
					for (const incoming of rooms) {
						const previous = current.get(incoming.id)
						if (previous === incoming) continue
						// Watchers can outlive a listing. Only a full list can add rooms.
						if (!snapshot) {
							if (!previous || previous.orgSlug !== incoming.orgSlug) continue
							if (
								incoming.inboxRevision !== undefined &&
								(previous.inboxRevision ?? -1) > incoming.inboxRevision
							)
								continue
						}
						const room = snapshot
							? reconcilePreview(incoming, previous)
							: incoming
						current.set(room.id, room)
						write({
							type: previous ? 'update' : 'insert',
							value: {
								id: room.id,
								activity: room.latest?.at ?? room.createdAt,
								room,
							},
						})
					}
					commit()
				}
				let stop: (() => void) | undefined
				function update() {
					const state = client.getQueryState(key)
					// A failed refresh has no new snapshot. Keep the mounted stream,
					// but never restart one from a failed read.
					if (
						state?.status === 'error' &&
						state.data &&
						!isPageAccessError(state.error)
					)
						return
					const data = state?.status === 'success' ? state.data : undefined
					if (person && data?.enabled && !stop)
						stop = follow(client, person, publish)
					if (!data?.enabled) {
						stop?.()
						stop = undefined
					}
					// A completed read can share every row with Query's previous
					// result even though the live collection changed in between.
					const listing = data ? state?.dataUpdateCount : undefined
					if (listing === lastListing) return
					lastListing = listing
					publish(data?.rooms ?? [], true)
				}
				const unsubscribe = client.getQueryCache().subscribe((event) => {
					if (
						event.query.queryHash === hash &&
						(event.type === 'updated' || event.type === 'removed')
					)
						update()
				})
				update()
				markReady()
				return () => {
					unsubscribe()
					stop?.()
				}
			},
		} satisfies SyncConfig<Row>,
	})
}

const databases = new WeakMap<QueryClient, DbClient>()
export const useInboxRooms: typeof useClientInboxRooms = import.meta.env.SSR
	? (_person, initial) => initial ?? []
	: useClientInboxRooms

function useClientInboxRooms(
	person: string | null,
	initial: Array<ChatInboxRoom> | undefined,
) {
	const client = useQueryClient()
	let db = databases.get(client)
	if (!db) {
		db = new DbClient()
		databases.set(client, db)
	}
	const source = inboxSource(client, person)
	const { data, isReady } = useLiveQuery({
		client: db,
		queryKey: ['chat-inbox', person],
		query: (q) =>
			q.from({ row: source }).orderBy(({ row }) => row.activity, 'desc'),
	})
	return isReady ? data.map((row) => row.room) : (initial ?? [])
}
