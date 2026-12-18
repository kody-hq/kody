import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import {
	localExecuteRunBeginPath,
	localExecuteRunFinishPath,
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
