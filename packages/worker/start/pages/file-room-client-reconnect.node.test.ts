import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import {
	encodeCollaborationBytes,
	type RoomSnapshot,
} from '#universal/file-collaboration.ts'
import { readFileCollaboration } from '#start/server/file-collaboration'
import { FileRoomClient } from './file-room-client.ts'

vi.mock('#start/server/file-collaboration', () => ({
	sendFileComment: vi.fn(),
	readFileCollaboration: vi.fn(),
	readFileThreadComments: vi.fn(),
}))

class FakeSocket {
	static readonly CONNECTING = 0
	static readonly OPEN = 1
	static all: Array<FakeSocket> = []
	readyState = FakeSocket.CONNECTING
	onmessage: ((event: { data: string }) => void) | null = null
	onclose: ((event: { code: number }) => void) | null = null
	onerror: (() => void) | null = null
	constructor() {
		FakeSocket.all.push(this)
	}
	send() {}
	/** As a browser does: closing a socket that never opened reports 1006. */
	close() {
		if (this.readyState === 3) return
		this.readyState = 3
		this.onclose?.({ code: 1006 })
	}
	open(snapshot: RoomSnapshot) {
		this.readyState = FakeSocket.OPEN
		this.onmessage?.({ data: JSON.stringify({ type: 'snapshot', snapshot }) })
	}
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
		actor: {
			id: 'jane',
			personId: 'jane',
			name: 'jane',
			kind: 'person',
			profileId: null,
			runId: null,
		},
		access: { read: true, write: true, comment: true, manage: true },
	}
}

let client: FileRoomClient
beforeEach(async () => {
	vi.useFakeTimers()
	FakeSocket.all = []
	vi.stubGlobal('WebSocket', FakeSocket)
	vi.stubGlobal('location', { origin: 'https://kody.test', protocol: 'https:' })
	vi.stubGlobal('document', { hidden: false, visibilityState: 'visible' })
	client = new FileRoomClient('acme', 'file', 'jane')
	await client.start()
})
afterEach(() => {
	client.dispose()
	vi.useRealTimers()
	vi.unstubAllGlobals()
	vi.mocked(readFileCollaboration).mockReset()
})

test('a socket that hangs while connecting is closed and tried again', async () => {
	expect(FakeSocket.all).toHaveLength(1)
	expect(client.getSnapshot().status).toBe('connecting')
	await vi.advanceTimersByTimeAsync(9_000)
	expect(FakeSocket.all).toHaveLength(1)
	// Past the timeout the hung socket is closed, and the retry opens another.
	await vi.advanceTimersByTimeAsync(2_000)
	expect(FakeSocket.all[0]!.readyState).toBe(3)
	expect(FakeSocket.all).toHaveLength(2)
	FakeSocket.all[1]!.open(snapshot())
	expect(client.getSnapshot()).toMatchObject({ ready: true, status: 'saved' })
	// An open socket is left alone.
	await vi.advanceTimersByTimeAsync(60_000)
	expect(FakeSocket.all).toHaveLength(2)
	expect(FakeSocket.all[1]!.readyState).toBe(FakeSocket.OPEN)
})

test('after falling back to the copy read over HTTP the room is still retried', async () => {
	vi.mocked(readFileCollaboration).mockResolvedValue(snapshot())
	for (let attempt = 0; attempt < 3; attempt++) {
		FakeSocket.all.at(-1)!.close()
		await vi.advanceTimersByTimeAsync(2_500)
	}
	expect(readFileCollaboration).toHaveBeenCalledTimes(1)
	expect(client.getSnapshot()).toMatchObject({ ready: true, status: 'offline' })
	// Three failed sockets, then a fourth: the retry after the fallback.
	expect(FakeSocket.all).toHaveLength(4)
	expect(FakeSocket.all.at(-1)!.readyState).toBe(FakeSocket.CONNECTING)
	FakeSocket.all.at(-1)!.open(snapshot())
	expect(client.getSnapshot().status).toBe('saved')
})
