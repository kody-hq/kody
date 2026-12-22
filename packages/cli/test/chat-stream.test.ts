import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { chatApi, message, page, room } from './chat-api.js'

const roomId = room.id
const tail = ['tail', roomId, '--json']

function records(stdout: string) {
	return stdout
		.trimEnd()
		.split('\n')
		.map((line) => JSON.parse(line))
}

test('tail --once prints one compact NDJSON record per event with its own resume cursor', async (t) => {
	const events = [message(12, 'hi\nthere'), message(13, '🖼️')]
	const { run, calls } = chatApi(t, () => page(events, 90, true))
	const result = await run([...tail, '--once', '--limit', '2', '--after', '11'])
	assert.equal(result.code, 0, result.stderr)
	assert.equal(result.stderr, '')
	assert.ok(result.stdout.endsWith('\n'))
	assert.deepEqual(records(result.stdout), [
		{ roomId, cursor: 12, event: events[0] },
		{ roomId, cursor: 13, event: events[1] },
	])
	assert.deepEqual(
		calls.map((call) => call.params),
		[{ room_id: roomId, after: 11, limit: 2, wait_ms: 15000, presence: true }],
	)
	const replay = await run([...tail, '--once', '--after', '12'])
	assert.deepEqual(records(replay.stdout), [
		{ roomId, cursor: 13, event: events[1] },
	])
})

test('an empty --once snapshot is silent and the human tail preserves attribution', async (t) => {
	const { run, calls } = chatApi(t, (_call, count) =>
		count === 1 ? page([], 0) : page([message(1)], 1),
	)
	assert.deepEqual(await run([...tail, '--once']), {
		code: 0,
		stdout: '',
		stderr: '',
	})
	assert.deepEqual(calls[0]?.params, {
		room_id: roomId,
		wait_ms: 0,
		presence: true,
	})
	const result = await run(['tail', roomId, '--once', '--after', '0'])
	assert.match(result.stdout, /#1.*agent @alex.*Ready/)
	assert.equal(calls[1]?.params.after, 0)
})

test('the live tail drains backlog, ignores replays, and aborts its in-flight long poll', async (t) => {
	const previous = ['SIGINT', 'SIGTERM'].map((signal) =>
		process.listenerCount(signal),
	)
	const { run, calls } = chatApi(t, ({ signal }, count) => {
		if (count === 1) return page([message(8), message(9)], 99, true)
		if (count === 2) return page([message(9), message(10)], 99)
		return new Promise((_resolve, reject) => {
			signal.addEventListener('abort', () => reject(signal.reason), {
				once: true,
			})
			process.emit('SIGINT')
		})
	})
	const result = await run([...tail, '--after', '7'])
	assert.equal(result.code, 130, result.stderr)
	assert.equal(result.stderr, '')
	assert.deepEqual(
		records(result.stdout).map(({ cursor }) => cursor),
		[8, 9, 10],
	)
	assert.deepEqual(
		calls.map(({ params }) => params),
		[
			{ room_id: roomId, after: 7, wait_ms: 15000, presence: true },
			{ room_id: roomId, after: 9, wait_ms: 0, presence: true },
			{ room_id: roomId, after: 10, wait_ms: 15000, presence: true },
		],
	)
	assert.ok(calls.at(-1)?.signal.aborted)
	assert.deepEqual(
		['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal)),
		previous,
	)
})

test('notification tail skips past hidden events only after emitting each visible sequence', async (t) => {
	const { run, calls } = chatApi(t, (_call, count) => {
		if (count === 1) return page([message(2), message(5)], 7, true)
		if (count === 2) return page([], 50, true)
		if (count === 3) return page([message(52)], 60)
		return Response.json(
			{ error: { code: 'forbidden', message: 'Left the room.' } },
			{ status: 403 },
		)
	})
	const result = await run([...tail, '--after', '0', '--notifications'])
	assert.equal(result.code, 1)
	assert.deepEqual(
		records(result.stdout).map(({ cursor, status }) => cursor ?? status),
		[2, 5, 52, 403],
	)
	assert.deepEqual(
		calls.map(({ params }) => [
			params.after,
			params.notifications_only,
			params.wait_ms,
		]),
		[
			[0, true, 15000],
			[7, true, 0],
			[50, true, 0],
			[60, true, 15000],
		],
	)
})

test('a single batch never retries and emits structured errors without losing the exit status', async (t) => {
	const { run, calls } = chatApi(t, () =>
		Response.json({ error: 'Service unavailable' }, { status: 503 }),
	)
	const result = await run([...tail, '--once', '--after', '17'])
	assert.equal(result.code, 1)
	assert.equal(calls.length, 1)
	assert.deepEqual(records(result.stdout), [
		{ error: true, status: 503, message: 'Service unavailable' },
	])
})

test('malformed and misrouted pages cannot move a consumer cursor', async (t) => {
	const invalid = [
		{ ...page([message(1)], 1), room: { ...room, id: 'different' } },
		page([message(1), message(3), message(2)], 3),
		page([message(1), { ...message(2), actor: null }], 2),
		page([message(1.5)], 2),
		page([message(1)], -1),
		page([message(3)], 2),
	]
	const { run, calls } = chatApi(t, (_call, count) => invalid[count - 1])
	for (const _page of invalid) {
		const result = await run(tail)
		assert.equal(result.code, 1)
		assert.equal(records(result.stdout).length, 1)
		assert.equal(JSON.parse(result.stdout).error, true)
	}
	assert.equal(calls.length, invalid.length)
})

test('transient failures back off, respect Retry-After and resume at the last emitted sequence', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] })
	let notify!: () => void
	const failed = new Promise<void>((resolve) => {
		notify = resolve
	})
	const { run, calls } = chatApi(t, (_call, count) => {
		if (count === 1) return page([message(21)], 99)
		if (count === 2) {
			notify()
			throw new TypeError('network offline')
		}
		if (count === 3)
			return Response.json(
				{ error: 'busy' },
				{ status: 429, headers: { 'retry-after': '3' } },
			)
		if (count === 4) return page([message(21), message(22)], 22)
		return Response.json({ error: 'session expired' }, { status: 401 })
	})
	const running = run([...tail, '--after', '20'])
	await failed
	await nextTurn()
	t.mock.timers.tick(999)
	await nextTurn()
	assert.equal(calls.length, 2)
	t.mock.timers.tick(1)
	await nextTurn()
	assert.equal(calls.length, 3)
	t.mock.timers.tick(2999)
	await nextTurn()
	assert.equal(calls.length, 3)
	t.mock.timers.tick(1)
	const result = await running
	assert.equal(result.code, 1)
	assert.match(result.stderr, /Retrying in 1s.*\n.*Retrying in 3s/)
	assert.deepEqual(
		calls.map(({ params }) => params.after),
		[20, 21, 21, 21, 22],
	)
	assert.deepEqual(
		records(result.stdout).map(({ cursor, status }) => cursor ?? status),
		[21, 22, 401],
	)
})

test('an empty fast response cannot busy-poll, and SIGTERM interrupts the wait', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] })
	let notify!: () => void
	const empty = new Promise<void>((resolve) => {
		notify = resolve
	})
	const { run, calls } = chatApi(t, (_call, count) => {
		if (count === 1) {
			notify()
			return page([], 10)
		}
		return Response.json({ error: 'bad request' }, { status: 400 })
	})
	const running = run([...tail, '--after', '10'])
	await empty
	await nextTurn()
	t.mock.timers.tick(400)
	await nextTurn()
	assert.equal(calls.length, 1)
	process.emit('SIGTERM')
	const result = await running
	assert.equal(result.code, 130)
	assert.equal(result.stdout, '')
	assert.equal(result.stderr, '')
})

test('a stalled --once request reports its deadline without retrying', async (t) => {
	t.mock.method(AbortSignal, 'timeout', () =>
		AbortSignal.abort(
			new DOMException('The operation timed out', 'TimeoutError'),
		),
	)
	const { run, calls } = chatApi(t, ({ signal }) => signal.throwIfAborted())
	const result = await run([...tail, '--after', '8', '--once'])
	assert.equal(result.code, 1)
	assert.equal(calls.length, 1)
	assert.match(JSON.parse(result.stdout).message, /timed out.*--after/)
})

test('Unicode line breaks and bidirectional markers cannot split a JSON event', async (t) => {
	const event = message(42, 'First\u0085second\u2028third\u2029fourth\u202e')
	const { run } = chatApi(t, () => page([event], 42))
	const result = await run([...tail, '--once'])
	assert.equal(result.code, 0, result.stderr)
	assert.equal(
		result.stdout.trimEnd().split(/[\r\n\u0085\u2028\u2029]/u).length,
		1,
	)
	assert.deepEqual(JSON.parse(result.stdout).event, event)
})

test('a filtered tail throttles fast empty responses even when the room head advanced', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] })
	let notify!: () => void
	const skipped = new Promise<void>((resolve) => {
		notify = resolve
	})
	const { run, calls } = chatApi(t, (_call, count) => {
		if (count === 1) return page([message(12)], 15, true)
		if (count === 2) {
			notify()
			return page([], 30)
		}
		return Response.json({ error: 'Left the room' }, { status: 403 })
	})
	const running = run([...tail, '--notifications'])
	await skipped
	await nextTurn()
	t.mock.timers.tick(400)
	await nextTurn()
	assert.equal(calls.length, 2)
	t.mock.timers.tick(600)
	const result = await running
	assert.equal(result.code, 1)
	assert.deepEqual(
		calls.map(({ params }) => [params.after, params.wait_ms]),
		[
			[undefined, 0],
			[15, 15000],
			[30, 15000],
		],
	)
})
