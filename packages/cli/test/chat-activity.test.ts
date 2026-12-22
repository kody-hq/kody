import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actor, chatApi, message, page, room } from './chat-api.js'

const roomId = room.id

test('an agent explicitly acknowledges a message, responds and clears activity within a thread', async (t) => {
	const acknowledged = {
		state: 'acknowledged',
		sequence: 40,
		threadId: 40,
		expiresAt: '2026-12-20T15:30:30Z',
	}
	const responding = {
		state: 'responding',
		sequence: 42,
		threadId: 40,
		expiresAt: '2026-12-20T15:31:00Z',
	}
	const { run, calls } = chatApi(t, ({ params }) => {
		if (params.state === 'acknowledged') return { activity: acknowledged }
		if (params.state === 'responding') return { activity: responding }
		return { activity: null }
	})
	const command = ['activity', roomId, '--thread', '40']
	const ack = await run([
		...command,
		'acknowledged',
		'--sequence',
		'40',
		'--json',
	])
	assert.equal(ack.code, 0, ack.stderr)
	assert.deepEqual(JSON.parse(ack.stdout), { activity: acknowledged })
	const reply = await run([...command, 'responding', '--sequence', '42'])
	assert.equal(reply.code, 0, reply.stderr)
	assert.match(
		reply.stdout,
		/responding to #42 in thread #40 until 2026-12-20T15:31:00Z/,
	)
	const clear = await run([...command, 'idle', '--json'])
	assert.equal(clear.code, 0, clear.stderr)
	assert.deepEqual(JSON.parse(clear.stdout), { activity: null })
	assert.deepEqual(
		calls.map(({ operationId, params }) => [operationId, params]),
		[
			[
				'chatActivity',
				{ room_id: roomId, state: 'acknowledged', thread_id: 40, sequence: 40 },
			],
			[
				'chatActivity',
				{ room_id: roomId, state: 'responding', thread_id: 40, sequence: 42 },
			],
			['chatActivity', { room_id: roomId, state: 'idle', thread_id: 40 }],
		],
	)
})

test('room activity can report a response without a target and clear it without a thread', async (t) => {
	const activity = { state: 'responding', expiresAt: '2026-12-20T15:31:00Z' }
	const { run, calls } = chatApi(t, ({ params }) => ({
		activity: params.state === 'idle' ? null : activity,
	}))
	const start = await run(['activity', roomId, 'responding'])
	assert.match(start.stdout, /responding until 2026-12-20T15:31:00Z/)
	const stop = await run(['activity', roomId, 'idle'])
	assert.match(stop.stdout, /Activity cleared/)
	assert.deepEqual(
		calls.map(({ params }) => params),
		[
			{ room_id: roomId, state: 'responding' },
			{ room_id: roomId, state: 'idle' },
		],
	)
})

test('snapshots show participant activity while join, read and tail never publish it', async (t) => {
	const expiresAt = '2026-12-20T15:30:30Z'
	const event = message(42)
	const snapshot = {
		...page([event], 42),
		participants: [
			{
				actor,
				online: true,
				stopped: false,
				activity: { state: 'acknowledged', sequence: 42, expiresAt },
			},
			{
				actor: {
					...actor,
					id: 'participant_2',
					kind: 'human',
					username: 'sam',
					name: 'Sam',
					source: 'web',
				},
				online: true,
				stopped: false,
				activity: { state: 'typing', threadId: 42, expiresAt },
			},
		],
	}
	const { run, calls } = chatApi(t, ({ operationId }) =>
		operationId === 'chatJoin' ? { room } : snapshot,
	)
	assert.equal((await run(['join', roomId])).code, 0)
	const human = await run(['read', roomId])
	assert.match(human.stdout, /agent @alex.*acknowledged #42 until/)
	assert.match(human.stdout, /human @sam.*typing in thread #42 until/)
	const read = await run(['read', roomId, '--json'])
	assert.deepEqual(JSON.parse(read.stdout), snapshot)
	const tail = await run(['tail', roomId, '--once', '--json'])
	assert.deepEqual(JSON.parse(tail.stdout), { roomId, cursor: 42, event })
	assert.deepEqual(
		calls.map(({ operationId }) => operationId),
		['chatJoin', 'chatRead', 'chatRead', 'chatRead'],
	)
})

test('only the Chat experiment 404 directs agents to the account owner', async (t) => {
	const message = 'Operation "chatList" is not available for this account.'
	const failures = [
		[404, 'feature_unavailable', 'kody-chat'],
		[404, 'feature_unavailable', 'another-feature'],
		[404, 'not_found', 'kody-chat'],
		[403, 'feature_unavailable', 'kody-chat'],
	] as const
	const { run, calls } = chatApi(t, (_call, count) => {
		const [status, code, feature_flag] = failures[count - 1]
		return Response.json(
			{ error: { code, message, details: { feature_flag } } },
			{ status },
		)
	})
	const result = await run(['list', '--json'])
	assert.equal(result.code, 1)
	assert.match(result.stderr, /Kody Chat.*\/account\/experiments/)
	assert.match(result.stderr, /[Dd]o not enable/)
	assert.deepEqual(JSON.parse(result.stdout), {
		error: true,
		code: 'feature_unavailable',
		status: 404,
		message: result.stderr.trim(),
	})
	for (const [status, code] of failures.slice(1)) {
		const other = await run(['list', '--json'])
		assert.deepEqual(JSON.parse(other.stdout), {
			error: true,
			status,
			code,
			message,
		})
	}
	assert.deepEqual(
		calls.map(({ operationId }) => operationId),
		['chatList', 'chatList', 'chatList', 'chatList'],
	)
})
