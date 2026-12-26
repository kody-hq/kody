import { afterEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import {
	encodeCollaborationBytes,
	type RoomClientMessage,
	type RoomServerMessage,
	type RoomSnapshot,
} from '#universal/file-collaboration.ts'
import { FileRoomClient } from './file-room-client.ts'

vi.mock('#start/server/file-collaboration', () => ({
	sendFileComment: vi.fn(),
	readFileCollaboration: vi.fn(),
	readFileThreadComments: vi.fn(),
}))

class FakeSocket {
	static readonly OPEN = 1
	static last: FakeSocket
	readyState = FakeSocket.OPEN
	sent: Array<RoomClientMessage> = []
	onmessage: ((event: { data: string }) => void) | null = null
	onclose: ((event: { code: number }) => void) | null = null
	onerror: (() => void) | null = null
	constructor() {
		FakeSocket.last = this
	}
	send(raw: string) {
		this.sent.push(JSON.parse(raw) as RoomClientMessage)
	}
	close() {}
	receive(message: RoomServerMessage) {
		this.onmessage?.({ data: JSON.stringify(message) })
	}
}

const actor = {
	id: 'jane',
	personId: 'jane',
	name: 'jane',
	kind: 'person' as const,
	profileId: null,
	runId: null,
}
function snapshot(): RoomSnapshot {
	const doc = new Y.Doc()
	doc.getText('content').insert(0, 'Launch plan')
	return {
		commentCursors: {},
		nextCursor: null,
		notifications: [],
		state: encodeCollaborationBytes(Y.encodeStateAsUpdate(doc)),
		revisionId: '00000000-0000-4000-8000-000000000001',
		sequence: 1,
		threads: [],
		comments: [],
		recent: [],
		presence: [],
		actor,
		access: { read: true, write: true, comment: true, manage: true },
	}
}
const resolveCommand = {
	kind: 'resolve' as const,
	operationId: '00000000-0000-4000-8000-0000000000aa',
	threadId: '00000000-0000-4000-8000-0000000000bb',
	expectedVersion: 0,
	resolved: true,
}

async function connect() {
	vi.stubGlobal('WebSocket', FakeSocket)
	vi.stubGlobal('location', { origin: 'https://kody.test', protocol: 'https:' })
	vi.stubGlobal('document', { hidden: false, visibilityState: 'visible' })
	const client = new FileRoomClient('acme', 'file', 'jane')
	await client.start()
	const socket = FakeSocket.last
	socket.receive({ type: 'snapshot', snapshot: snapshot() })
	return { client, socket }
}
function updates(socket: FakeSocket) {
	return socket.sent.filter((message) => message.type === 'update')
}

afterEach(() => {
	vi.unstubAllGlobals()
})

test('a comment change queued offline and refused by the room is dropped, reported, and leaves edits syncing', async () => {
	const { client, socket } = await connect()
	try {
		socket.readyState = 3
		socket.onclose?.({ code: 1006 })
		await client.comment(resolveCommand)
		expect(client.getSnapshot().status).toBe('offline')

		socket.readyState = FakeSocket.OPEN
		socket.receive({ type: 'snapshot', snapshot: snapshot() })
		expect(socket.sent).toContainEqual({
			type: 'comment',
			command: resolveCommand,
		})
		socket.receive({
			type: 'error',
			operationId: resolveCommand.operationId,
			code: 'invalid',
			message: 'Discussion changed. Refresh and try again.',
		})

		expect(client.getSnapshot()).toMatchObject({
			status: 'saved',
			message:
				'A comment change made while offline was not saved. Discussion changed. Refresh and try again.',
		})
		client.doc.getText('content').insert(0, 'Edited ')
		expect(updates(socket)).toHaveLength(1)

		socket.sent = []
		client.retry()
		expect(client.getSnapshot().message).toBe('')
		expect(socket.sent.filter((message) => message.type === 'comment')).toEqual(
			[],
		)
	} finally {
		client.dispose()
	}
})

test('a refused comment the composer is waiting on rejects without a sync notice or a queued retry', async () => {
	const { client, socket } = await connect()
	try {
		const sent = client.comment(resolveCommand)
		await vi.waitFor(() =>
			expect(socket.sent.some((message) => message.type === 'comment')).toBe(
				true,
			),
		)
		socket.receive({
			type: 'error',
			operationId: resolveCommand.operationId,
			code: 'invalid',
			message: 'Discussion changed. Refresh and try again.',
		})
		await expect(sent).rejects.toThrow('Discussion changed.')
		expect(client.getSnapshot()).toMatchObject({ status: 'saved', message: '' })

		socket.sent = []
		client.retry()
		expect(socket.sent.filter((message) => message.type === 'comment')).toEqual(
			[],
		)
	} finally {
		client.dispose()
	}
})

test('a refused document edit still stops sync until retried', async () => {
	const { client, socket } = await connect()
	try {
		client.doc.getText('content').insert(0, 'Edited ')
		const [update] = updates(socket)
		socket.receive({
			type: 'error',
			operationId: update!.type === 'update' ? update!.operationId : undefined,
			code: 'invalid',
			message: 'File storage is full.',
		})
		expect(client.getSnapshot()).toMatchObject({
			status: 'error',
			message: 'File storage is full.',
		})
	} finally {
		client.dispose()
	}
})

test('marking a discussion read does not show the file as saving', async () => {
	const { client, socket } = await connect()
	try {
		const read = client.comment({
			kind: 'read',
			operationId: resolveCommand.operationId,
			threadId: resolveCommand.threadId,
			sequence: 1,
		})
		await vi.waitFor(() =>
			expect(socket.sent.some((message) => message.type === 'comment')).toBe(
				true,
			),
		)
		expect(client.getSnapshot().status).toBe('saved')
		socket.receive({
			type: 'ack',
			operationId: resolveCommand.operationId,
			sequence: 2,
			revisionId: '00000000-0000-4000-8000-000000000001',
		})
		await read
		expect(client.getSnapshot().status).toBe('saved')

		const reply = client.comment({
			kind: 'reply',
			operationId: '00000000-0000-4000-8000-0000000000cc',
			threadId: resolveCommand.threadId,
			commentId: '00000000-0000-4000-8000-0000000000dd',
			body: 'Looks right.',
		})
		expect(client.getSnapshot().status).toBe('pending')
		await vi.waitFor(() =>
			expect(
				socket.sent.filter((message) => message.type === 'comment'),
			).toHaveLength(2),
		)
		socket.receive({
			type: 'ack',
			operationId: '00000000-0000-4000-8000-0000000000cc',
			sequence: 3,
			revisionId: '00000000-0000-4000-8000-000000000001',
		})
		await reply
	} finally {
		client.dispose()
	}
})
