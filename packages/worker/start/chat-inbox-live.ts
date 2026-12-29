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
import type { ChatInboxRoom } from '#universal/chat-inbox.ts'
import { chatInboxQuery } from './chat-inbox-query.ts'

// A signal contains no room identity, text or counts. Query remains the only
// way to obtain an authorized projection. Collapse bursts without losing a
// change committed after the current read began.
function followInbox(client: QueryClient, person: string) {
	const options = chatInboxQuery(person, {})
	let socket: WebSocket | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	let delay = 1000
	let running = false
	let dirty = false
	let stopped = false
	async function refresh() {
		dirty = true
		if (running) return
		running = true
		try {
			while (dirty && !stopped) {
				dirty = false
				const pending = client
					.getQueryCache()
					.find({ queryKey: options.queryKey, exact: true })?.promise
				if (pending && client.isFetching({ queryKey: options.queryKey }))
					await pending.catch(() => {})
				if (stopped) return
				dirty = false
				await client.refetchQueries(
					{ queryKey: options.queryKey, exact: true, type: 'active' },
					{ cancelRefetch: false },
				)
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
				void refresh()
			}
			current.onmessage = (e) => {
				if (current !== socket) return
				if (e.data === 'pong') {
					clearTimeout(timer)
					timer = setTimeout(ping, 45000)
				} else if (e.data === 'refresh') void refresh()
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

type Row = { id: string; position: number; room: ChatInboxRoom }
function inboxSource(client: QueryClient, person: string | null) {
	const key = chatInboxQuery(person, {}).queryKey
	const hash = hashKey(key)
	return collectionOptions<Row>({
		id: 'inbox:' + hash,
		getKey: (row) => row.id,
		gcTime: 0,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				let last: Array<ChatInboxRoom> | undefined
				let stop: (() => void) | undefined
				function update() {
					const state = client.getQueryState(key)
					const data = state?.status === 'success' ? state.data : undefined
					if (person && data?.enabled && !stop)
						stop = followInbox(client, person)
					if (!data?.enabled) {
						stop?.()
						stop = undefined
					}
					if (data?.rooms === last) return
					last = data?.rooms
					begin({ snapshot: true })
					last?.forEach((room, position) =>
						write({ type: 'insert', value: { id: room.id, position, room } }),
					)
					commit()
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
export function useInboxRooms(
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
		query: (q) =>
			q.from({ row: source }).orderBy(({ row }) => row.position, 'asc'),
	})
	return isReady ? data.map((row) => row.room) : (initial ?? [])
}
