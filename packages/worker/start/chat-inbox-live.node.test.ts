import { DbClient } from '@tanstack/react-db'
import { QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { expect, test, onTestFinished } from 'vitest'
import type { ChatInboxRoom } from '#universal/chat-inbox.ts'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { inboxSource } from './chat-inbox-live.ts'
import { chatInboxQuery } from './chat-inbox-query.ts'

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
