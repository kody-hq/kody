import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import {
	localExecuteRunBeginPath,
	localExecuteRunFinishPath,
	localExecuteRunHeartbeatIntervalMs,
	localExecuteRunHeartbeatPath,
	localExecuteRunReportTimeoutMs,
	withLocalExecuteRunRecord,
} from '../src/local-execute-run-record.js'
import type { ToolCallResult } from '../src/tool-result.js'

type Call = { url: string; auth: string | null; body: Record<string, unknown> }

function recordingFetch(
	respond: (url: URL) => Response = (url) =>
		Response.json(
			url.pathname.endsWith(localExecuteRunBeginPath)
				? { runId: 'run-1', startedAt: '2026-12-01T00:00:00.000Z' }
				: { runId: 'run-1', status: 'success' },
		),
) {
	const calls: Array<Call> = []
	const fetchFn = (async (
		input: URL | Request | string,
		init?: RequestInit,
	) => {
		const url = new URL(String(input))
		calls.push({
			url: url.toString(),
			auth: new Headers(init?.headers).get('authorization'),
			body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
		})
		return respond(url)
	}) as typeof fetch
	return { calls, fetchFn }
}

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason: unknown) => void
	const promise = new Promise<T>((onResolve, onReject) => {
		resolve = onResolve
		reject = onReject
	})
	return { promise, resolve, reject }
}

const ok: ToolCallResult = { content: [{ type: 'text', text: 'done' }] }

test('execute begins a run record, then finishes it as success', async () => {
	const { calls, fetchFn } = recordingFetch()
	const result = await withLocalExecuteRunRecord(
		{ apiUrl: 'https://kody.test/', token: 'tok', org: 'acme', fetchFn },
		async () => {
			assert.equal(calls.length, 1)
			return ok
		},
	)
	assert.equal(result, ok)
	assert.deepEqual(
		calls.map((call) => [call.url, call.auth, call.body]),
		[
			[
				`https://kody.test/${localExecuteRunBeginPath}?org=acme`,
				'Bearer tok',
				{},
			],
			[
				`https://kody.test/${localExecuteRunFinishPath}?org=acme`,
				'Bearer tok',
				{ runId: 'run-1', status: 'success' },
			],
		],
	)
})

test('the run starts while begin is unanswered, and finish waits for the run id', async () => {
	mock.timers.enable({ apis: ['setInterval'] })
	try {
		for (const outcome of ['success', 'error'] as const) {
			const paths: Array<string> = []
			const begin = deferred<Response>()
			const started = deferred<void>()
			const runResult = deferred<ToolCallResult>()
			const fetchFn = (async (
				input: URL | Request | string,
				init?: RequestInit,
			) => {
				const { pathname } = new URL(String(input))
				paths.push(pathname)
				if (pathname.endsWith(localExecuteRunBeginPath)) return begin.promise
				assert.deepEqual(
					JSON.parse(String(init?.body)),
					outcome === 'success'
						? { runId: 'run-slow', status: 'success' }
						: {
								runId: 'run-slow',
								status: 'error',
								errorName: 'TypeError',
								errorMessage: 'bad module',
							},
				)
				return Response.json({ runId: 'run-slow', status: outcome })
			}) as typeof fetch
			const reported = withLocalExecuteRunRecord(
				{
					apiUrl: 'https://kody.test',
					token: 'tok',
					fetchFn,
					onWarning: (message) => assert.fail(message),
				},
				() => {
					started.resolve(undefined)
					return runResult.promise
				},
			)
			const settled = Promise.allSettled([reported])
			await Promise.race([
				started.promise,
				new Promise((resolve) => setImmediate(resolve)).then(() =>
					assert.fail('the run waited for begin to answer'),
				),
			])
			// No run id yet, so there is nothing to renew.
			mock.timers.tick(localExecuteRunHeartbeatIntervalMs)
			if (outcome === 'success') runResult.resolve(ok)
			else runResult.reject(new TypeError('bad module'))
			await new Promise((resolve) => setImmediate(resolve))
			assert.deepEqual(paths, [`/${localExecuteRunBeginPath}`])

			begin.resolve(Response.json({ runId: 'run-slow' }))
			const [settledRun] = await settled
			if (outcome === 'success') {
				assert.equal(settledRun.status, 'fulfilled')
			} else {
				assert.equal(settledRun.status, 'rejected')
				assert.match(String(settledRun.reason), /bad module/)
			}
			// The heartbeat that began with the late answer is stopped again.
			mock.timers.tick(localExecuteRunHeartbeatIntervalMs * 2)
			assert.deepEqual(paths, [
				`/${localExecuteRunBeginPath}`,
				`/${localExecuteRunFinishPath}`,
			])
		}
	} finally {
		mock.timers.reset()
	}
})

test('begin failing while the module still runs warns once and leaves the run alone', async () => {
	const warned = deferred<string>()
	const paths: Array<string> = []
	const result = await withLocalExecuteRunRecord(
		{
			apiUrl: 'https://kody.test',
			token: 'tok',
			fetchFn: (async (input: URL | Request | string) => {
				paths.push(new URL(String(input)).pathname)
				throw new TypeError('fetch failed')
			}) as typeof fetch,
			onWarning: warned.resolve,
		},
		async () => {
			assert.match(await warned.promise, /fetch failed.*The run is unaffected/)
			return ok
		},
	)
	assert.equal(result, ok)
	assert.deepEqual(paths, [`/${localExecuteRunBeginPath}`])
})

test('execute rejects insecure API URLs before reporting or running', async () => {
	const { calls, fetchFn } = recordingFetch()
	const run = mock.fn(async () => ok)
	await assert.rejects(
		withLocalExecuteRunRecord(
			{ apiUrl: 'http://kody.test', token: 'tok', org: 'acme', fetchFn },
			run,
		),
		/Refusing to send the API token.*use https/,
	)
	assert.deepEqual(calls, [])
	assert.equal(run.mock.callCount(), 0)
})

test('an error result or a thrown error finishes the run record as error', async () => {
	const failing = recordingFetch()
	await withLocalExecuteRunRecord(
		{ apiUrl: 'https://kody.test', token: 'tok', fetchFn: failing.fetchFn },
		async () => ({ content: [{ type: 'text', text: 'Boom' }], isError: true }),
	)
	assert.deepEqual(failing.calls[1]?.body, {
		runId: 'run-1',
		status: 'error',
		errorMessage: 'Boom',
	})

	const thrown = recordingFetch()
	await assert.rejects(
		withLocalExecuteRunRecord(
			{ apiUrl: 'https://kody.test', token: 'tok', fetchFn: thrown.fetchFn },
			async () => {
				throw new TypeError('bad module')
			},
		),
		/bad module/,
	)
	assert.deepEqual(thrown.calls[1]?.body, {
		runId: 'run-1',
		status: 'error',
		errorName: 'TypeError',
		errorMessage: 'bad module',
	})
})

test('reporting failures warn once and never change the run result', async () => {
	const warnings: Array<string> = []
	const { calls, fetchFn } = recordingFetch(
		() => new Response('nope', { status: 404 }),
	)
	const result = await withLocalExecuteRunRecord(
		{
			apiUrl: 'https://kody.test',
			token: 'tok',
			fetchFn,
			onWarning: (message) => warnings.push(message),
		},
		async () => ok,
	)
	assert.equal(result, ok)
	assert.equal(calls.length, 1)
	assert.equal(warnings.length, 1)
	assert.match(warnings[0]!, /The run is unaffected/)
})

test('a stalled reporting call times out and the run still goes on', async () => {
	mock.timers.enable({ apis: ['setTimeout'] })
	try {
		const warnings: Array<string> = []
		const fetchFn = ((_input: URL | Request | string, init?: RequestInit) =>
			new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener('abort', () =>
					reject(init.signal?.reason),
				)
				mock.timers.tick(localExecuteRunReportTimeoutMs)
			})) as typeof fetch
		let ran = false
		const result = await withLocalExecuteRunRecord(
			{
				apiUrl: 'https://api.example.test',
				token: 'token-1',
				fetchFn,
				onWarning: (message) => warnings.push(message),
			},
			async () => {
				ran = true
				return ok
			},
		)
		assert.equal(ran, true)
		assert.equal(result, ok)
		assert.equal(warnings.length, 1)
		assert.match(warnings[0]!, /timed out/)
	} finally {
		mock.timers.reset()
	}
})

test('a long local run heartbeats while running and stops after finishing', async () => {
	mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
	try {
		const warnings: Array<string> = []
		const { calls, fetchFn } = recordingFetch((url) =>
			Response.json(
				url.pathname.endsWith(localExecuteRunBeginPath)
					? { runId: 'run-long', startedAt: '2026-12-01T00:00:00.000Z' }
					: url.pathname.endsWith(localExecuteRunHeartbeatPath)
						? {
								runId: 'run-long',
								staleAfter: '2026-12-01T00:04:00.000Z',
							}
						: { runId: 'run-long', status: 'success' },
			),
		)
		let resolveStarted!: () => void
		const started = new Promise<void>((resolve) => {
			resolveStarted = resolve
		})
		let resolveRun!: () => void
		const runPromise = withLocalExecuteRunRecord(
			{
				apiUrl: 'https://kody.test',
				token: 'tok',
				org: 'acme',
				fetchFn,
				onWarning: (message) => warnings.push(message),
			},
			() => {
				resolveStarted()
				return new Promise<ToolCallResult>((resolve) => {
					resolveRun = () => resolve(ok)
				})
			},
		)
		await started
		// Heartbeats start once begin has answered.
		await new Promise((resolve) => setImmediate(resolve))
		assert.equal(calls.length, 1)
		mock.timers.tick(localExecuteRunHeartbeatIntervalMs)
		await new Promise((resolve) => setImmediate(resolve))
		mock.timers.tick(localExecuteRunHeartbeatIntervalMs)
		await new Promise((resolve) => setImmediate(resolve))
		resolveRun()
		const result = await runPromise
		assert.equal(result, ok)
		assert.deepEqual(warnings, [])

		// No more heartbeats fire after finish.
		const countAtFinish = calls.length
		mock.timers.tick(localExecuteRunHeartbeatIntervalMs * 2)
		await Promise.resolve()
		assert.equal(calls.length, countAtFinish)

		assert.deepEqual(
			calls.map((call) => [new URL(call.url).pathname, call.body]),
			[
				[`/${localExecuteRunBeginPath}`, {}],
				[`/${localExecuteRunHeartbeatPath}`, { runId: 'run-long' }],
				[`/${localExecuteRunHeartbeatPath}`, { runId: 'run-long' }],
				[
					`/${localExecuteRunFinishPath}`,
					{ runId: 'run-long', status: 'success' },
				],
			],
		)
	} finally {
		mock.timers.reset()
	}
})

test('a 404 heartbeat on an older server stops heartbeating silently and still finishes', async () => {
	mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
	try {
		const warnings: Array<string> = []
		const { calls, fetchFn } = recordingFetch((url) => {
			if (url.pathname.endsWith(localExecuteRunHeartbeatPath)) {
				return new Response('not found', { status: 404 })
			}
			return Response.json(
				url.pathname.endsWith(localExecuteRunBeginPath)
					? { runId: 'run-old', startedAt: '2026-12-01T00:00:00.000Z' }
					: { runId: 'run-old', status: 'success' },
			)
		})
		let resolveStarted!: () => void
		const started = new Promise<void>((resolve) => {
			resolveStarted = resolve
		})
		let resolveRun!: () => void
		const runPromise = withLocalExecuteRunRecord(
			{
				apiUrl: 'https://kody.test',
				token: 'tok',
				fetchFn,
				onWarning: (message) => warnings.push(message),
			},
			() => {
				resolveStarted()
				return new Promise<ToolCallResult>((resolve) => {
					resolveRun = () => resolve(ok)
				})
			},
		)
		await started
		// Heartbeats start once begin has answered.
		await new Promise((resolve) => setImmediate(resolve))
		mock.timers.tick(localExecuteRunHeartbeatIntervalMs)
		await new Promise((resolve) => setImmediate(resolve))
		// A second interval tick does not send another heartbeat after 404.
		mock.timers.tick(localExecuteRunHeartbeatIntervalMs)
		await new Promise((resolve) => setImmediate(resolve))
		resolveRun()
		await runPromise
		assert.deepEqual(warnings, [])
		assert.deepEqual(
			calls.map((call) => new URL(call.url).pathname),
			[
				`/${localExecuteRunBeginPath}`,
				`/${localExecuteRunHeartbeatPath}`,
				`/${localExecuteRunFinishPath}`,
			],
		)
	} finally {
		mock.timers.reset()
	}
})
