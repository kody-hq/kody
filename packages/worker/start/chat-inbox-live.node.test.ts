import { DbClient } from '@tanstack/react-db'
import { QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { expect, test, onTestFinished, vi } from 'vitest'
import type { ChatInboxRoom } from '#universal/chat-inbox.ts'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { inboxSource } from './chat-inbox-live.ts'
import { chatInboxQuery } from './chat-inbox-query.ts'

vi.mock('#start/server/chat-inbox', () => ({
	loadChatInboxPage: vi.fn(),
	readInboxChanges: vi.fn(),
}))

const room: ChatInboxRoom = {
	id: 'one',
	orgSlug: 'org',
	kind: 'room',
	name: 'One',
	href: '/',
	createdAt: '2026-01-01',
	canManage: false,
	canWrite: true,
	actions: [],
	latest: null,
}
const current = {
	...room,
	inboxRevision: 2,
	cursor: 3,
	unreadCount: 1,
	latest: { at: '2026-01-02', author: 'Alex', mine: false, text: 'Hello' },
}

function setup() {
	const client = new QueryClient()
	const db = new DbClient()
	let apply: (rooms: Array<ChatInboxRoom>) => void
	const key = chatInboxQuery('alex', {}).queryKey
	const collection = db.collection(
		inboxSource(client, 'alex', (_client, _person, receive) => {
			apply = receive
			return () => {}
		}),
	)
	collection.startSyncImmediate()
	onTestFinished(async () => {
		await db.cleanup()
		client.clear()
	})
	function publish(...rooms: Array<ChatInboxRoom>) {
		client.setQueryData(key, { enabled: true, rooms, workspaces: [] })
	}
	async function fail(error: unknown) {
		await expect(
			client.fetchQuery({
				queryKey: key,
				queryFn: async () => {
					throw error
				},
				retry: false,
				staleTime: 0,
			}),
		).rejects.toBe(error)
	}
	publish(current)
	return {
		publish,
		fail,
		change: (item: ChatInboxRoom) => apply([item]),
		read: () => collection.get(room.id)?.room,
		remove: () => client.removeQueries({ queryKey: key }),
	}
}

test('a partial or older snapshot can rename a room without losing its newer preview', () => {
	const { publish, read } = setup()
	publish({ ...room, name: 'New', previewIncomplete: true })
	expect(read()).toMatchObject({ ...current, name: 'New' })
	publish({ ...room, inboxRevision: 1 })
	expect(read()).toMatchObject(current)
	publish({ ...room, unreadCount: 0 })
	expect(read()?.latest).toBeNull()
	expect(read()?.inboxRevision).toBeUndefined()
})

test('access changes and removals clear private previews', () => {
	const { publish, read, remove } = setup()
	publish({ ...room, canWrite: false, previewIncomplete: true })
	expect(read()?.latest).toBeNull()
	publish()
	expect(read()).toBeUndefined()
	publish(current)
	remove()
	expect(read()).toBeUndefined()
})

test('a transient refresh failure retains rows but cannot restore denied data', async () => {
	const { fail, read, publish } = setup()
	await fail(new Error('offline'))
	expect(read()).toMatchObject(current)
	await fail(new PermissionDeniedError('denied'))
	expect(read()).toBeUndefined()
	await fail(new Error('offline'))
	expect(read()).toBeUndefined()
	publish(current)
	await fail(notFound())
	expect(read()).toBeUndefined()
})

test('a delayed listing updates grants independently of the live preview', () => {
	const { publish, change, read } = setup()
	const newer = { ...current, inboxRevision: 3, unreadCount: 5 }
	change(newer)
	publish({ ...room, canWrite: false, inboxRevision: 1, unreadCount: 0 })
	expect(read()).toMatchObject({ ...newer, canWrite: false })
})

test('a delayed change cannot reinsert a room removed from the list', () => {
	const { publish, change, read } = setup()
	publish()
	change({ ...current, inboxRevision: 3 })
	expect(read()).toBeUndefined()
	publish(current)
	expect(read()).toMatchObject(current)
})

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

test('a repeated listing clears a live preview even when Query shares the same array', () => {
	const { publish, change, read } = setup()
	publish(room)
	change(current)
	expect(read()?.latest).toEqual(current.latest)
	publish(room)
	expect(read()?.latest).toBeNull()
})

function setupSocket() {
	const socket = {
		onmessage: (_event: { data: string }) => {},
		close: vi.fn(),
	}
	vi.stubGlobal('WebSocket', function WebSocket() {
		return socket
	})
	vi.stubGlobal('document', new EventTarget())
	vi.stubGlobal('window', new EventTarget())
	vi.stubGlobal('location', { origin: 'https://example.com' })
	const client = new QueryClient()
	const db = new DbClient()
	onTestFinished(async () => {
		await db.cleanup()
		client.clear()
		vi.unstubAllGlobals()
	})
	const key = chatInboxQuery('alex', {}).queryKey
	const collection = db.collection(inboxSource(client, 'alex'))
	collection.startSyncImmediate()
	const data = { enabled: true, rooms: [current], workspaces: [] }
	client.setQueryData(key, data)
	return { socket, client, key, collection, data }
}

test('a listing that wins a race with a room read keeps its grants and cleared preview', async () => {
	const { readInboxChanges } = await import('#start/server/chat-inbox')
	const first = deferred<Array<typeof current>>()
	const retry = deferred<Array<typeof current>>()
	const readChanges = vi.mocked(readInboxChanges).mockReset()
	readChanges
		.mockReturnValueOnce(first.promise)
		.mockReturnValueOnce(retry.promise)
	const { socket, client, key, collection, data } = setupSocket()
	socket.onmessage({ data: 'change' })
	const denied = { ...room, canWrite: false }
	client.setQueryData(key, { ...data, rooms: [denied] })
	first.resolve([current])
	await vi.waitFor(() => expect(readChanges).toHaveBeenCalledTimes(2))
	expect(readChanges.mock.calls[1]?.[0].data).toEqual(
		readChanges.mock.calls[0]?.[0].data,
	)
	expect(collection.get(room.id)?.room).toMatchObject(denied)
	retry.resolve([{ ...current, canWrite: false, inboxRevision: 3 }])
	await vi.waitFor(() =>
		expect(collection.get(room.id)?.room.inboxRevision).toBe(3),
	)
})

test('a stalled room read times out, reconciles and cannot overwrite later updates', async () => {
	const { readInboxChanges } = await import('#start/server/chat-inbox')
	vi.useFakeTimers()
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const stalled = deferred<Array<typeof current>>()
	const readChanges = vi.mocked(readInboxChanges).mockReset()
	readChanges
		.mockReturnValueOnce(stalled.promise)
		.mockResolvedValueOnce([{ ...current, inboxRevision: 3 }])
	const { socket, client, collection } = setupSocket()
	const reconcile = vi.spyOn(client, 'refetchQueries')
	socket.onmessage({ data: 'pong' })
	socket.onmessage({ data: 'slow' })
	await vi.advanceTimersByTimeAsync(10_000)
	expect(readChanges.mock.calls[0]?.[0].signal?.aborted).toBe(true)
	expect(reconcile).toHaveBeenCalledTimes(1)
	socket.onmessage({ data: 'next' })
	await vi.advanceTimersByTimeAsync(0)
	expect(collection.get(room.id)?.room.inboxRevision).toBe(3)
	stalled.resolve([{ ...current, inboxRevision: 4 }])
	await vi.advanceTimersByTimeAsync(0)
	expect(collection.get(room.id)?.room.inboxRevision).toBe(3)
})
