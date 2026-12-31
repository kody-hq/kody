import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	decodeEnvelopePayload,
	ecpCommitGraceMs,
	ecpPingFrame,
	ecpPongFrame,
	ecpRunReadyWindowMs,
	parseEnvelope,
	signFrame,
	type EcpFramePayload,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	generateContextKey,
	importContextKey,
} from '../src/execution-context/client.js'
import {
	daemonConnection,
	runDaemon,
	type ContextRunExecutor,
} from '../src/execution-context/daemon.js'
import {
	daemonInput,
	ServerSocket,
	SilentSocket,
} from './execution-context-harness.js'

type Frame = Pick<EcpFramePayload, 't' | 'body'> & { ts?: number }

/**
 * Plays Kody's side of every connection: a signed welcome on open, an ack
 * for each run.result, and whatever frames a test pushes. Each connection
 * starts a fresh sequence, like a real session.
 */
async function fakeKody(maxConcurrent = 1) {
	const { privateKeyJwk } = await generateContextKey()
	const privateKey = await importContextKey(privateKeyJwk)
	const sockets: Array<KodySocket> = []
	let onConnect: (socket: KodySocket) => void = () => {}
	class KodySocket extends ServerSocket {
		seq = 0
		frames: Array<EcpFramePayload> = []
		onFrame: (frame: EcpFramePayload) => void = () => {}
		failSends = false
		stalledClosing = false
		constructor(url: string) {
			super(url)
			sockets.push(this)
			setTimeout(() => {
				void this.push({
					t: 'welcome',
					body: {
						sid: `sid_${sockets.length}`,
						grantVersion: 1,
						grant: { limits: { maxConcurrent } },
					},
				}).then(() => onConnect(this))
			}, 0)
		}
		pushed: Promise<void> = Promise.resolve()
		/** Deliver each signed batch in one turn, in sequence order. */
		push(...frames: Array<Frame>) {
			this.pushed = this.pushed.then(async () => {
				if (this.readyState !== this.OPEN) return
				const batch = await Promise.all(frames.map((frame) => this.sign(frame)))
				for (const data of batch)
					this.dispatchEvent(Object.assign(new Event('message'), { data }))
			})
			return this.pushed
		}
		sign(frame: Frame) {
			this.seq += 1
			return signFrame({
				privateKey,
				kid: 'srv_test',
				payload: {
					v: 1,
					t: frame.t,
					ec: 'ec_test',
					sid: `sid_${sockets.indexOf(this) + 1}`,
					seq: this.seq,
					ts: frame.ts ?? Date.now(),
					body: frame.body,
				},
			})
		}
		override send(data = '') {
			if (data === ecpPingFrame) {
				if (this.readyState !== this.OPEN) return
				queueMicrotask(() =>
					this.dispatchEvent(
						Object.assign(new Event('message'), { data: ecpPongFrame }),
					),
				)
				return
			}
			if (this.failSends) throw new Error('socket write failed')
			super.send(data)
			const frame = decodeEnvelopePayload(
				parseEnvelope(JSON.parse(data))!.p,
			) as EcpFramePayload
			this.frames.push(frame)
			this.onFrame(frame)
			if (frame.t === 'run.result') {
				void this.push({
					t: 'run.result.ack',
					body: { runId: frame.body.runId },
				})
			}
		}
		/**
		 * Kody's close frame arrived but the TCP teardown never did: Node
		 * leaves the socket CLOSING and never emits `close`.
		 */
		stallClosing() {
			this.stalledClosing = true
			this.readyState = 2
		}
		override close(code = 1000, reason = '') {
			if (this.stalledClosing) return
			super.close(code, reason)
		}
		/** The network dropped: no close handshake, code 1006. */
		drop() {
			SilentSocket.prototype.close.call(this, 1006, '')
		}
		sentTypes() {
			return this.frames.map((frame) => frame.t)
		}
	}
	return {
		Socket: KodySocket as unknown as typeof WebSocket,
		sockets,
		serverKeys: [{ kid: 'srv_test', x: privateKeyJwk.x, notAfter: 4e12 }],
		onConnect: (listener: (socket: KodySocket) => void) => {
			onConnect = listener
		},
	}
}

function runFrames(runId: string, deadlineMs = 60_000): Array<Frame> {
	const now = Date.now()
	return [
		{
			t: 'run.request',
			body: {
				runId,
				deadline: now + deadlineMs,
				acceptBy: now + 5_000,
				requestedBy: { userId: 'user_requester', handle: 'requester' },
				source: { kind: 'code', code: 'export default () => 1', sha256: 'x' },
				params: {},
				credentialPicks: {},
				limits: {
					timeoutMs: deadlineMs,
					maxResultBytes: 102_400,
					memoryMb: 512,
				},
				grantVersion: 1,
				apiUrl: 'https://api.kody.test',
			},
		},
		{ t: 'run.commit', body: { runId } },
	]
}

/** Reconnect backoff doubles from 1-2s, so the 4th connection takes up to 15s. */
let daemonLog: Array<string> = []

async function until(check: () => boolean, what: string, ms = 20_000) {
	const started = Date.now()
	while (!check()) {
		if (Date.now() - started > ms)
			throw new Error(`Timed out: ${what}\n${daemonLog.join('\n')}`)
		await new Promise((resolve) => setTimeout(resolve, 5))
	}
}

/** A run that ends when the test says so, or when it is aborted. */
function controlledRuns() {
	const started: Array<string> = []
	const aborted: Array<string> = []
	const finishers = new Map<string, (text: string) => void>()
	const execute: ContextRunExecutor = ({ request, signal }) =>
		new Promise((resolve) => {
			started.push(request.runId)
			finishers.set(request.runId, (text) =>
				resolve({ isError: false, content: [{ type: 'text', text }] }),
			)
			signal.addEventListener('abort', () => {
				aborted.push(request.runId)
				resolve({
					isError: true,
					content: [{ type: 'text', text: 'Local execute was cancelled.' }],
				})
			})
		})
	return {
		execute,
		started,
		aborted,
		finish: (runId: string, text = 'done') => finishers.get(runId)?.(text),
	}
}

function resultOf(
	socket: { frames: Array<EcpFramePayload> } | undefined,
	runId: string,
) {
	return socket?.frames.find(
		(frame) => frame.t === 'run.result' && frame.body.runId === runId,
	)
}

async function startDaemon(
	maxConcurrent = 1,
	overrides: Record<string, unknown> = {},
) {
	SilentSocket.instances = []
	const kody = await fakeKody(maxConcurrent)
	const runs = controlledRuns()
	const abort = new AbortController()
	const { input, lines } = await daemonInput({
		serverKeys: kody.serverKeys,
		closeSettleMs: 20,
		signal: abort.signal,
		WebSocketImpl: kody.Socket,
		execute: runs.execute,
		...overrides,
	})
	daemonLog = lines
	const stopped = runDaemon(input)
	const stop = async () => {
		abort.abort()
		return await stopped
	}
	return { kody, runs, lines, stop, stopped }
}

async function acceptedOffer(
	kody: Awaited<ReturnType<typeof fakeKody>>,
	runId: string,
	startAck = false,
) {
	await until(
		() => kody.sockets[0]?.sentTypes().includes('hello') === true,
		'connected',
	)
	const socket = kody.sockets[0]!
	await socket.push(runFrames(runId)[0]!)
	await until(() => socket.sentTypes().includes('run.accept'), 'accepted')
	if (startAck) {
		await socket.push({ t: 'run.commit', body: { runId, startAck } })
		await until(() => socket.sentTypes().includes('run.ready'), 'ready')
	}
	return socket
}

test('a graceful restart uploads the final run recording before closing', async () => {
	const drain = new AbortController()
	const { kody, runs, stop } = await startDaemon(1, {
		drainSignal: drain.signal,
	})
	const runId = 'run_recording_drain'
	const frames = runFrames(runId)
	const expiresAt = Date.now() + 60_000
	frames[0]!.body.hopRecordingExpiresAt = expiresAt
	try {
		kody.onConnect((socket) => {
			for (const frame of frames) void socket.push(frame)
		})
		await until(() => runs.started.includes(runId), 'run started')
		drain.abort()
		runs.finish(runId)
		const socket = kody.sockets[0]!
		await until(() => socket.closed !== null, 'drain closed')
		assert.deepEqual(socket.closed, { code: 1000, reason: 'shutdown' })
		assert.equal(resultOf(socket, runId)?.body.isError, false)
		assert.deepEqual(
			socket.frames.find((frame) => frame.t === 'run.hops')?.body,
			{ runId, expiresAt, offset: 0, samples: [], done: true },
		)
	} finally {
		await stop()
	}
})

test('a recording finishing during drain cannot close ahead of another run result', async () => {
	const drain = new AbortController()
	const { kody, runs, stop } = await startDaemon(2, {
		drainSignal: drain.signal,
	})
	const recording = runFrames('run_recording')
	recording[0]!.body.hopRecordingExpiresAt = Date.now() + 60_000
	try {
		kody.onConnect((socket) => {
			for (const frame of [...recording, ...runFrames('run_plain')])
				void socket.push(frame)
		})
		await until(() => runs.started.length === 2, 'both runs started')
		const socket = kody.sockets[0]!
		socket.onFrame = (frame) => {
			if (frame.t === 'run.hops' && frame.body.done) runs.finish('run_plain')
		}
		drain.abort()
		runs.finish('run_recording')
		await until(() => socket.closed !== null, 'drain closed')
		assert.deepEqual(socket.closed, { code: 1000, reason: 'shutdown' })
		assert.equal(resultOf(socket, 'run_plain')?.body.isError, false)
	} finally {
		await stop()
	}
})

test('an update drain keeps its background hold across a dropped socket', async () => {
	const drain = new AbortController()
	let holding = true
	const { kody, stop, stopped } = await startDaemon(1, {
		drainSignal: drain.signal,
		drainHold: () => holding,
		drainHoldPollMs: 20,
	})
	try {
		const welcomed = (index: number) =>
			kody.sockets[index]?.sentTypes().includes('hello') === true
		await until(() => welcomed(0), 'first connection')
		// The starting run has already finished. Only the command holds the drain.
		drain.abort()
		const first = kody.sockets[0]!
		await until(() => first.sentTypes().includes('status'), 'draining')
		first.drop()
		await until(() => welcomed(1), 'reconnected during the hold')
		const second = kody.sockets[1]!
		assert.equal(second.closed, null)
		assert.deepEqual(
			second.frames.find((frame) => frame.t === 'hello')?.body.status,
			{ running: 0, maxConcurrent: 1, acceptingRuns: false },
		)
		holding = false
		await until(() => second.closed !== null, 'hold released')
		assert.equal(await stopped, 'shutdown')
		assert.equal(kody.sockets.length, 2)
	} finally {
		await stop()
	}
})

test('a socket drop mid-run keeps the daemon up and reports the result over the next connection', async () => {
	const { kody, runs, lines, stop } = await startDaemon()
	kody.onConnect((socket) => {
		if (kody.sockets.length === 1) {
			for (const frame of runFrames('run_mid')) void socket.push(frame)
		}
	})
	await until(() => runs.started.includes('run_mid'), 'run started')
	kody.sockets[0]!.drop()
	await until(
		() => kody.sockets[1]?.sentTypes().includes('hello') === true,
		'reconnected',
	)
	const hello = kody.sockets[1]!.frames.find((frame) => frame.t === 'hello')
	assert.deepEqual(hello?.body.heldRuns, ['run_mid'])
	assert.deepEqual(runs.aborted, [], 'the drop did not abort the run')
	runs.finish('run_mid', 'survived')
	await until(
		() => resultOf(kody.sockets[1], 'run_mid') !== undefined,
		'result',
	)
	assert.deepEqual(resultOf(kody.sockets[1], 'run_mid')?.body.content, [
		{ type: 'text', text: 'survived' },
	])
	assert.equal(await stop(), 'shutdown')
	assert.match(lines.join('\n'), /Disconnected \(1006\)\. Reconnecting\./)
})

for (const startAck of [false, true]) {
	const frameType = startAck ? 'run.start' : 'run.commit'
	test(`a delayed ${frameType} still starts a run the Worker committed in time`, async (t) => {
		const activity = { runs: 0 }
		const { kody, runs, stop } = await startDaemon(1, { activity })
		try {
			await until(
				() => kody.sockets[0]?.sentTypes().includes('hello') === true,
				'connected',
			)
			const socket = kody.sockets[0]!
			const runId = 'run_delayed'
			t.mock.timers.enable({ apis: ['setTimeout'] })
			const next = (type: string) =>
				new Promise<void>((resolve) => {
					socket.onFrame = (frame) => {
						if (frame.t === type) resolve()
					}
				})
			const accepted = next('run.accept')
			await socket.push(runFrames(runId)[0]!)
			await accepted
			if (startAck) {
				const ready = next('run.ready')
				await socket.push({ t: 'run.commit', body: { runId, startAck } })
				await ready
			}
			t.mock.timers.tick(
				(startAck ? ecpRunReadyWindowMs : 5_000) + ecpCommitGraceMs + 100,
			)
			t.mock.timers.reset()
			assert.equal(activity.runs, 1)
			await socket.push({ t: frameType, body: { runId } })
			await until(() => runs.started.includes(runId), 'late delivery')
			assert.deepEqual(runs.started, [runId])
		} finally {
			await stop()
		}
	})

	test(`an explicit abort releases capacity before ${frameType}`, async () => {
		const { kody, runs, stop } = await startDaemon(1)
		try {
			await until(
				() => kody.sockets[0]?.sentTypes().includes('hello') === true,
				'connected',
			)
			const socket = kody.sockets[0]!
			const runId = 'run_abandoned'
			await socket.push(runFrames(runId)[0]!)
			if (startAck)
				await socket.push({ t: 'run.commit', body: { runId, startAck } })
			await socket.push({ t: 'run.abort', body: { runId } })
			await socket.push({ t: frameType, body: { runId } })
			for (const frame of runFrames('next')) await socket.push(frame)
			await until(() => runs.started.includes('next'), 'next run')
			assert.deepEqual(runs.started, ['next'])
		} finally {
			await stop()
		}
	})

	test(`a ${frameType} being verified when the socket starts closing still starts the accepted run`, async (t) => {
		t.mock.timers.enable({ apis: ['setInterval'] })
		const { kody, runs, lines, stop } = await startDaemon(1, {
			pingMs: 100,
			closeSettleMs: 5_000,
		})
		try {
			const runId = 'run_in_flight'
			const socket = await acceptedOffer(kody, runId, startAck)
			// Queue the heartbeat after onMessage starts and before its first
			// awaited operation completes. The socket never emits close on its own.
			socket.addEventListener(
				'message',
				() =>
					queueMicrotask(() => {
						socket.stallClosing()
						t.mock.timers.tick(100)
					}),
				{ once: true },
			)
			await socket.push({ t: frameType, body: { runId } })
			await until(() => runs.started.length > 0, 'verified frame', 2_000)
			assert.ok(
				lines.some((line) => line.includes('stopped without a close event')),
			)
			assert.deepEqual(runs.started, [runId])
		} finally {
			kody.sockets[0]?.drop()
			await stop()
		}
	})

	test(`a replaced daemon stands down with a queued ${frameType}`, async () => {
		const { kody, runs, stop, stopped } = await startDaemon(2)
		try {
			const runId = 'run_queued'
			const socket = await acceptedOffer(kody, runId, startAck)
			await socket.push(...runFrames('run_active'))
			await until(() => runs.started.includes('run_active'), 'active run')

			// Kody replaces this connection while state.update is being
			// verified and the accepted offer's final frame is queued behind it.
			socket.addEventListener(
				'message',
				() =>
					queueMicrotask(() =>
						SilentSocket.prototype.close.call(socket, 1012, 'replaced'),
					),
				{ once: true },
			)
			await socket.push(
				{ t: 'state.update', body: {} },
				{ t: frameType, body: { runId } },
			)
			// Observe the daemon's own exit before requesting any test shutdown.
			assert.equal(await stopped, 'replaced')
			assert.deepEqual(runs.started, ['run_active'])
			assert.deepEqual(runs.aborted, ['run_active'])
			assert.equal(kody.sockets.length, 1)
		} finally {
			await stop()
		}
	})

	for (const close of ['heartbeat', 'drop']) {
		test(`a ${frameType} queued behind another frame survives a ${close} during verification`, async (t) => {
			t.mock.timers.enable({ apis: ['setInterval'] })
			let pauseUpdates = 0
			const { kody, runs, lines, stop } = await startDaemon(1, {
				pingMs: 100,
				closeSettleMs: 5_000,
				onPaused: () => pauseUpdates++,
			})
			try {
				const runId = 'run_queued'
				const socket = await acceptedOffer(kody, runId, startAck)
				pauseUpdates = 0
				// The first frame is awaiting verification, the second has not
				// begun processing, and both arrived before the socket closed.
				socket.addEventListener(
					'message',
					() => {
						queueMicrotask(() => {
							if (close === 'drop') return socket.drop()
							socket.stallClosing()
							t.mock.timers.tick(100)
						})
					},
					{ once: true },
				)
				await socket.push(
					{ t: 'state.update', body: { paused: true } },
					{ t: frameType, body: { runId } },
				)
				await until(
					() =>
						close === 'drop'
							? lines.some((line) => line.includes('Disconnected (1006)'))
							: runs.started.length > 0,
					'queued verification',
					2_000,
				)
				assert.equal(pauseUpdates, 0, 'skip state updates during close')
				assert.deepEqual(runs.started, [runId])
				assert.deepEqual(runs.aborted, [])
			} finally {
				kody.sockets[0]?.drop()
				await stop()
			}
		})
	}
}

test('the final limit update precedes a queued commit on a dropped connection', async () => {
	const { kody, runs, lines, stop } = await startDaemon(1, {
		closeSettleMs: 5000,
	})
	try {
		const runId = 'run_updated'
		const socket = await acceptedOffer(kody, runId)
		socket.addEventListener(
			'message',
			() => queueMicrotask(() => socket.drop()),
			{ once: true },
		)
		await socket.push(
			{
				t: 'grant.update',
				body: { grantVersion: 2, grant: { limits: { maxConcurrent: 2 } } },
			},
			{ t: 'run.commit', body: { runId } },
		)
		await until(
			() => lines.some((line) => line.includes('Disconnected (1006)')),
			'drain queued update',
			2000,
		)
		const updated = lines.findIndex((line) =>
			line.includes('changed max-concurrent from 1 to 2'),
		)
		assert.ok(updated >= 0)
		assert.ok(
			updated < lines.findIndex((line) => line.includes('Running run_updated')),
		)
		assert.deepEqual(runs.started, [runId])
		assert.equal(socket.sentTypes().includes('grant.ack'), false)
		assert.equal(
			lines.some((line) => line.includes('Frame error:')),
			false,
		)
	} finally {
		await stop()
	}
})

test('a verified revoke during close stops the daemon before reconnecting', async () => {
	const { kody, runs, lines, stop, stopped } = await startDaemon(1, {
		closeSettleMs: 5000,
	})
	try {
		const runId = 'run_revoked'
		const socket = await acceptedOffer(kody, runId)
		socket.addEventListener(
			'message',
			() => queueMicrotask(() => socket.drop()),
			{ once: true },
		)
		await socket.push(
			{ t: 'revoke', body: {} },
			{ t: 'run.commit', body: { runId } },
		)
		await until(
			() => lines.some((line) => line.includes('This context was revoked')),
			'handle revoke',
			2000,
		)
		// A transport close can arrive before the revoke is verified.
		assert.equal(await stopped, 'revoked')
		assert.equal(
			lines.some((line) => line.includes('Reconnecting.')),
			false,
		)
		assert.deepEqual(runs.started, [])
		assert.equal(kody.sockets.length, 1)
	} finally {
		await stop()
	}
})

test('a commit first received after close begins cannot join the queue', async (t) => {
	t.mock.timers.enable({ apis: ['setInterval'] })
	const { kody, runs, lines, stop } = await startDaemon(1, {
		pingMs: 100,
		closeSettleMs: 5_000,
	})
	try {
		const runId = 'run_too_late'
		const socket = await acceptedOffer(kody, runId)
		const data = await socket.sign({ t: 'run.commit', body: { runId } })
		socket.stallClosing()
		t.mock.timers.tick(100)
		socket.dispatchEvent(Object.assign(new Event('message'), { data }))
		socket.drop()
		await until(
			() => lines.some((line) => line.includes('Disconnected (1006)')),
			'close settled',
			2_000,
		)
		assert.deepEqual(runs.started, [])
	} finally {
		await stop()
	}
})

for (const interruption of [
	'shutdown',
	'a rejected frame',
	'an offer abort',
	'the close timeout',
]) {
	test(`a queued commit cannot start after ${interruption} during close`, async (t) => {
		const { kody, runs, lines, stop } = await startDaemon(1, {
			closeSettleMs: 5_000,
		})
		try {
			const runId = 'run_skipped'
			const socket = await acceptedOffer(kody, runId)
			if (interruption === 'the close timeout') {
				t.mock.timers.enable({ apis: ['setTimeout'] })
				// Expire the close budget before the first verification resolves.
				socket.addEventListener(
					'close',
					() => {
						t.mock.timers.tick(5_000)
						t.mock.timers.reset()
					},
					{ once: true },
				)
			}
			socket.addEventListener(
				'message',
				() => {
					if (interruption === 'shutdown') void stop()
					else socket.drop()
				},
				{ once: true },
			)
			await socket.push(
				interruption === 'an offer abort'
					? { t: 'run.abort', body: { runId } }
					: {
							t: 'state.update',
							body: {},
							...(interruption === 'a rejected frame' ? { ts: 0 } : {}),
						},
				{ t: 'run.commit', body: { runId } },
			)
			if (interruption === 'shutdown') await stop()
			else {
				await until(
					() => lines.some((line) => line.includes('Disconnected (1006)')),
					'close settled',
					2_000,
				)
			}
			if (interruption === 'a rejected frame')
				assert.ok(lines.some((line) => line.includes('clock_skew')))
			assert.deepEqual(runs.started, [])
		} finally {
			await stop()
		}
	})
}

test('a run Kody asks to confirm starts only on run.start, and a drop before that discards it', async () => {
	const { kody, runs, stop } = await startDaemon(2)
	const confirmFrames = (runId: string) =>
		runFrames(runId).map((frame) =>
			frame.t === 'run.commit'
				? { t: frame.t, body: { runId, startAck: true } }
				: frame,
		)
	const readyFor = (runId: string) =>
		kody.sockets[0]?.frames.some(
			(frame) => frame.t === 'run.ready' && frame.body.runId === runId,
		)
	kody.onConnect((socket) => {
		if (kody.sockets.length === 1) {
			for (const frame of confirmFrames('run_confirmed'))
				void socket.push(frame)
			for (const frame of confirmFrames('run_unconfirmed'))
				void socket.push(frame)
		}
	})
	await until(
		() => readyFor('run_confirmed') && readyFor('run_unconfirmed'),
		'both runs ready',
	)
	const hello = kody.sockets[0]!.frames.find((frame) => frame.t === 'hello')
	assert.ok(hello)
	assert.ok(
		(hello.body.capabilities as { features: Array<string> }).features.includes(
			'run-start-ack',
		),
	)
	assert.deepEqual(runs.started, [], 'nothing starts on run.commit')
	void kody.sockets[0]!.push({
		t: 'run.start',
		body: { runId: 'run_confirmed' },
	})
	await until(() => runs.started.includes('run_confirmed'), 'run started')
	kody.sockets[0]!.drop()
	await until(
		() => kody.sockets[1]?.sentTypes().includes('hello') === true,
		'reconnected',
	)
	const next = kody.sockets[1]!.frames.find((frame) => frame.t === 'hello')
	assert.deepEqual(next?.body.heldRuns, ['run_confirmed'])
	// A run.start that arrives for the discarded run starts nothing.
	void kody.sockets[1]!.push({
		t: 'run.start',
		body: { runId: 'run_unconfirmed' },
	})
	runs.finish('run_confirmed', 'done')
	await until(
		() => resultOf(kody.sockets[1], 'run_confirmed') !== undefined,
		'result',
	)
	assert.deepEqual(runs.started, ['run_confirmed'])
	assert.equal(await stop(), 'shutdown')
})

test('a drop while the run.result is being sent queues it for the next connection', async () => {
	const { kody, runs, stop } = await startDaemon()
	kody.onConnect((socket) => {
		if (kody.sockets.length === 1) {
			for (const frame of runFrames('run_send')) void socket.push(frame)
		}
	})
	await until(() => runs.started.includes('run_send'), 'run started')
	// The write fails and the socket is gone by the time the result is ready.
	kody.sockets[0]!.failSends = true
	runs.finish('run_send', 'finished while offline')
	kody.sockets[0]!.drop()
	await until(
		() => resultOf(kody.sockets[1], 'run_send') !== undefined,
		'result',
	)
	const hello = kody.sockets[1]!.frames.find((frame) => frame.t === 'hello')
	assert.deepEqual(hello?.body.heldRuns, ['run_send'])
	assert.deepEqual(resultOf(kody.sockets[1], 'run_send')?.body.content, [
		{ type: 'text', text: 'finished while offline' },
	])
	assert.equal(await stop(), 'shutdown')
})

test('a socket that closes while the result write is in flight never kills the daemon', async () => {
	const { kody, runs, stop } = await startDaemon()
	kody.onConnect((socket) => {
		if (kody.sockets.length === 1) {
			for (const frame of runFrames('run_race')) void socket.push(frame)
		}
	})
	await until(() => runs.started.includes('run_race'), 'run started')
	// Finish and drop in the same tick: the send sees a closed socket.
	runs.finish('run_race', 'raced')
	kody.sockets[0]!.drop()
	await until(
		() => resultOf(kody.sockets[1], 'run_race') !== undefined,
		'result',
	)
	assert.equal(await stop(), 'shutdown')
})

test('repeated drops keep reconnecting, and every new connection still accepts runs', async () => {
	const { kody, runs, stop } = await startDaemon(4)
	kody.onConnect((socket) => {
		const index = kody.sockets.length
		for (const frame of runFrames(`run_${index}`)) void socket.push(frame)
	})
	for (let index = 1; index <= 3; index += 1) {
		await until(() => runs.started.includes(`run_${index}`), `run_${index}`)
		kody.sockets[index - 1]!.drop()
	}
	await until(
		() => runs.started.includes('run_4'),
		'run_4 on the 4th connection',
	)
	const hello = kody.sockets[3]!.frames.find((frame) => frame.t === 'hello')
	assert.deepEqual(runs.started, ['run_1', 'run_2', 'run_3', 'run_4'])
	assert.deepEqual(hello?.body.heldRuns, ['run_1', 'run_2', 'run_3'])
	for (const runId of ['run_1', 'run_2', 'run_3', 'run_4']) runs.finish(runId)
	for (const runId of ['run_1', 'run_2', 'run_3', 'run_4']) {
		await until(
			() => resultOf(kody.sockets[3], runId) !== undefined,
			`${runId} result`,
		)
	}
	assert.equal(await stop(), 'shutdown')
})

test('a host folder removed while the socket is down is gone from runs that outlived the drop', async () => {
	const mounts = [{ path: '/work', mode: 'rw' as const }]
	const listeners = new Set<() => void>()
	let hostFs: (() => { mounts: Array<unknown> }) | undefined
	const runs = controlledRuns()
	const { kody, stop } = await startDaemon(1, {
		fs: {
			effective: async () => ({
				mounts: [...mounts],
				refused: [],
				grantRoots: [],
				denied: [],
			}),
			onChange: (listener: () => void) => {
				listeners.add(listener)
				return () => listeners.delete(listener)
			},
		},
		execute: ((options) => {
			hostFs = options.hostFs
			return runs.execute(options)
		}) satisfies ContextRunExecutor,
	})
	kody.onConnect((socket) => {
		if (kody.sockets.length === 1) {
			for (const frame of runFrames('run_fs')) void socket.push(frame)
		}
	})
	await until(() => runs.started.includes('run_fs'), 'run started')
	assert.deepEqual(hostFs?.().mounts, mounts)
	kody.sockets[0]!.drop()
	await until(() => listeners.size === 1, 'connection watcher removed')
	mounts.length = 0
	for (const listener of listeners) listener()
	await until(() => hostFs?.().mounts.length === 0, 'folder removed')
	assert.equal(kody.sockets.length, 1, 'still between sockets')
	assert.deepEqual(runs.aborted, [])
	runs.finish('run_fs')
	await until(() => resultOf(kody.sockets[1], 'run_fs') !== undefined, 'result')
	assert.equal(await stop(), 'shutdown')
})

test('a socket left closing with no close event after a reconnect is replaced by a working one', async () => {
	const { kody, runs, lines, stop } = await startDaemon(1, {
		pingMs: 20,
		pongTimeoutMs: 5_000,
	})
	const welcomed = (index: number) =>
		kody.sockets[index]?.sentTypes().includes('hello') === true
	await until(() => welcomed(0), 'first connection')
	kody.sockets[0]!.drop()
	await until(() => welcomed(1), 'reconnect after the 1006 drop')
	// Let a ping and its pong go by, so the heartbeat is between pings.
	await new Promise((resolve) => setTimeout(resolve, 60))
	kody.sockets[1]!.stallClosing()
	kody.onConnect((socket) => {
		for (const frame of runFrames('run_after')) void socket.push(frame)
	})
	await until(
		() => runs.started.includes('run_after'),
		'a run on the connection that replaced the stalled socket',
	)
	assert.equal(kody.sockets.length, 3)
	assert.ok(
		lines.some((line) => line.includes('stopped without a close event')),
		lines.join('\n'),
	)
	runs.finish('run_after')
	await until(
		() => resultOf(kody.sockets[2], 'run_after') !== undefined,
		'run_after result',
	)
	assert.equal(await stop(), 'shutdown')
})

test('the daemon reports its connection and when Kody was last heard', async () => {
	const connection = daemonConnection()
	const { kody, stop } = await startDaemon(1, { connection, pingMs: 20 })
	await until(() => connection.connected, 'connected')
	const heardAtWelcome = connection.lastHeardAt!
	await until(
		() => connection.lastHeardAt! > heardAtWelcome,
		'a pong moves lastHeardAt',
	)
	kody.sockets[0]!.drop()
	await until(() => !connection.connected, 'disconnected after the drop')
	await until(() => connection.connected, 'connected again')
	assert.equal(await stop(), 'shutdown')
	assert.equal(connection.connected, false)
})

test('a daemon that cannot reach Kody for too long stops as unreachable', async () => {
	const { input, lines } = await daemonInput({
		maxOfflineMs: 1,
		fetchFn: (async () => {
			throw new TypeError('fetch failed')
		}) as typeof fetch,
	})
	assert.equal(await runDaemon(input), 'unreachable')
	assert.ok(
		lines.some((line) => line.includes('No working connection to Kody')),
		lines.join('\n'),
	)
})

test('a grant.update resizes the run limit live and keeps runs in flight', async () => {
	const { kody, runs, lines, stop } = await startDaemon(1)
	const rejected = (runId: string) =>
		kody.sockets[0]?.frames.some(
			(frame) =>
				frame.t === 'run.reject' &&
				frame.body.runId === runId &&
				frame.body.code === 'busy',
		) === true
	const push = (frames: Array<Frame>) => {
		for (const frame of frames) void kody.sockets[0]!.push(frame)
	}
	const statuses = () =>
		kody.sockets[0]!.frames.filter((frame) => frame.t === 'status')
	await until(
		() => kody.sockets[0]?.sentTypes().includes('hello') === true,
		'hello',
	)
	push(runFrames('run_a'))
	await until(() => runs.started.includes('run_a'), 'run_a started')
	push(runFrames('run_b'))
	await until(() => rejected('run_b'), 'run_b busy at 1')
	push([
		{
			t: 'grant.update',
			body: { grantVersion: 2, grant: { limits: { maxConcurrent: 3 } } },
		},
	])
	await until(
		() => statuses().some((frame) => frame.body.maxConcurrent === 3),
		'status reports 3',
	)
	const update = kody.sockets[0]!.frames.find(
		(frame) => frame.t === 'capabilities.update',
	)
	assert.ok(update)
	assert.equal(
		(update.body.capabilities as { maxConcurrent?: unknown }).maxConcurrent,
		3,
	)
	push([...runFrames('run_c'), ...runFrames('run_d')])
	await until(
		() => runs.started.includes('run_c') && runs.started.includes('run_d'),
		'run_c and run_d started at 3',
	)
	push([
		{
			t: 'grant.update',
			body: { grantVersion: 3, grant: { limits: { maxConcurrent: 1 } } },
		},
	])
	await until(
		() => statuses().some((frame) => frame.body.maxConcurrent === 1),
		'status reports 1',
	)
	push(runFrames('run_e'))
	await until(() => rejected('run_e'), 'run_e busy after lowering to 1')
	for (const runId of ['run_a', 'run_c', 'run_d']) runs.finish(runId)
	await until(
		() =>
			['run_a', 'run_c', 'run_d'].every(
				(runId) => resultOf(kody.sockets[0], runId) !== undefined,
			),
		'runs in flight finished',
	)
	assert.deepEqual(runs.aborted, [])
	assert.equal(kody.sockets.length, 1, 'no reconnect or restart')
	assert.match(lines.join('\n'), /Kody changed max-concurrent from 1 to 3/)
	assert.equal(await stop(), 'shutdown')
})

test('a context publish streams redacted output before completion and replays it on a replacement socket', async () => {
	let release!: () => void
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	const execute: ContextRunExecutor = async ({ onBuildLog }) => {
		onBuildLog?.('compiling')
		onBuildLog?.('upload test-upload-ticket and test-read-only-token')
		await gate
		onBuildLog?.('finished', { done: 2, total: 2 })
		return { isError: false, content: [] }
	}
	const { kody, stop } = await startDaemon(1, { execute })
	try {
		const runId = 'run_build'
		kody.onConnect((socket) => {
			if (kody.sockets.length !== 1) return
			const frames = runFrames(runId)
			frames[0]!.body.source = {
				kind: 'publish-build',
				streamOutput: true,
				clone: { token: 'test-read-only-token?expires=123' },
				upload: { ticket: 'test-upload-ticket' },
			}
			for (const frame of frames) void socket.push(frame)
		})
		const logs = (n: number) =>
			kody.sockets[n]?.frames
				.filter((f) => f.t === 'run.log')
				.map((f) => f.body)
		await until(() => logs(0)?.length === 1, 'output on initial socket')
		assert.equal(resultOf(kody.sockets[0], runId), undefined)
		const first = {
			runId,
			offset: 0,
			lines: ['compiling', 'upload [redacted] and [redacted]'],
		}
		assert.deepEqual(logs(0), [first])
		kody.sockets[0]!.drop()
		await until(() => logs(1)?.length === 1, 'replayed output')
		release()
		await until(() => !!resultOf(kody.sockets[1], runId), 'result after output')
		assert.deepEqual(logs(1), [
			first,
			{ runId, offset: 2, lines: ['finished'], upload: { done: 2, total: 2 } },
		])
	} finally {
		release()
		await stop()
	}
})
