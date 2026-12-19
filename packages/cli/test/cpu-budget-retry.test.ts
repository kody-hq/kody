import assert from 'node:assert/strict'
import test from 'node:test'
import {
	callCapabilityProxy,
	CapabilityProxyError,
} from '../src/capability-proxy.js'
import {
	computeCpuBudgetBackoffMs,
	orgCpuBudgetExceededErrorCode,
	parseRetryAfterMs,
} from '../src/cpu-budget-retry.js'
import { OpenApiError, openApiRequest } from '../src/open-api-client.js'

const testToken = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`

function cpuBudget429Response(retryAfterSeconds: number): Response {
	return new Response(
		JSON.stringify({
			error: {
				code: orgCpuBudgetExceededErrorCode,
				message: `This organization's capability proxy CPU budget (5 CPU-seconds per minute) was temporarily exceeded. Retry after ${retryAfterSeconds} seconds.`,
			},
		}),
		{
			status: 429,
			headers: {
				'content-type': 'application/json',
				'retry-after': String(retryAfterSeconds),
			},
		},
	)
}

test('parseRetryAfterMs handles numeric seconds and HTTP-date values', () => {
	const now = Date.UTC(2026, 11, 18, 12, 0, 0)
	assert.equal(parseRetryAfterMs('4', now), 4_000)
	assert.equal(parseRetryAfterMs('0', now), 1_000)
	assert.equal(parseRetryAfterMs('Fri, 18 Dec 2026 12:00:07 GMT', now), 7_000)
	assert.equal(parseRetryAfterMs('not-a-date', now), null)
	assert.equal(parseRetryAfterMs(null, now), null)
})

test('computeCpuBudgetBackoffMs honors Retry-After and adds bounded positive jitter', () => {
	assert.equal(
		computeCpuBudgetBackoffMs({
			retryAfterHeader: '4',
			attempt: 0,
			random: () => 0,
		}),
		4_000,
	)
	assert.equal(
		computeCpuBudgetBackoffMs({
			retryAfterHeader: '4',
			attempt: 0,
			random: () => 0.5,
		}),
		4_500,
	)
	assert.equal(
		computeCpuBudgetBackoffMs({
			retryAfterHeader: null,
			attempt: 2,
			random: () => 0,
		}),
		4_000,
	)
})

test('callCapabilityProxy retries 429 org_cpu_budget_exceeded with jittered backoff and succeeds', async () => {
	const sleeps: Array<number> = []
	let attempts = 0
	const fetchFn: typeof fetch = async () => {
		attempts += 1
		if (attempts <= 2) {
			return cpuBudget429Response(2)
		}
		return new Response(JSON.stringify({ result: { ok: true } }), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		})
	}

	const result = await callCapabilityProxy({
		apiUrl: 'https://api.kody.codes',
		token: testToken,
		path: ['kody', 'emailSend'],
		args: [],
		fetchFn,
		cpuBudgetRetry: {
			maxTotalWaitMs: 10_000,
			random: () => 0.4,
			sleep: async (ms) => {
				sleeps.push(ms)
			},
		},
	})

	assert.deepEqual(result, { ok: true })
	assert.equal(attempts, 3)
	assert.deepEqual(sleeps, [2_200, 2_200])
})

test('callCapabilityProxy stops at bounded total wait and surfaces clear 429 error', async () => {
	const sleeps: Array<number> = []
	let attempts = 0
	const fetchFn: typeof fetch = async () => {
		attempts += 1
		return cpuBudget429Response(4)
	}

	let caught: unknown
	try {
		await callCapabilityProxy({
			apiUrl: 'https://api.kody.codes',
			token: testToken,
			path: ['kody', 'emailSend'],
			args: [],
			fetchFn,
			cpuBudgetRetry: {
				maxTotalWaitMs: 5_000,
				random: () => 0,
				sleep: async (ms) => {
					sleeps.push(ms)
				},
			},
		})
	} catch (error) {
		caught = error
	}

	assert.equal(attempts, 2)
	assert.deepEqual(sleeps, [4_000])
	assert.ok(caught instanceof CapabilityProxyError)
	assert.equal(caught.status, 429)
	assert.equal(caught.code, orgCpuBudgetExceededErrorCode)
	assert.match(caught.message, /5 CPU-seconds per minute/)
})

test('callCapabilityProxy does not retry other 429 error codes', async () => {
	let attempts = 0
	const fetchFn: typeof fetch = async () => {
		attempts += 1
		return new Response(
			JSON.stringify({
				error: { code: 'rate_limited', message: 'Too many requests.' },
			}),
			{
				status: 429,
				headers: {
					'content-type': 'application/json',
					'retry-after': '1',
				},
			},
		)
	}

	await assert.rejects(
		callCapabilityProxy({
			apiUrl: 'https://api.kody.codes',
			token: testToken,
			path: ['kody', 'emailSend'],
			args: [],
			fetchFn,
			cpuBudgetRetry: {
				sleep: async () => {
					throw new Error('should not sleep')
				},
			},
		}),
		CapabilityProxyError,
	)
	assert.equal(attempts, 1)
})

test('openApiRequest retries POST /v1/apps/fetch on 429 org_cpu_budget_exceeded and surfaces OpenApiError when exhausted', async () => {
	const sleeps: Array<number> = []
	let attempts = 0
	const fetchFn: typeof fetch = async () => {
		attempts += 1
		if (attempts === 1) return cpuBudget429Response(2)
		return new Response(JSON.stringify({ status: 200, body: 'ok' }), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		})
	}

	const recovered = await openApiRequest({
		apiUrl: 'https://api.kody.codes',
		token: testToken,
		method: 'POST',
		path: '/v1/apps/fetch',
		body: { app: 'demo' },
		fetchFn,
		cpuBudgetRetry: {
			maxTotalWaitMs: 10_000,
			random: () => 0.2,
			sleep: async (ms) => {
				sleeps.push(ms)
			},
		},
	})
	assert.deepEqual(recovered, { status: 200, body: 'ok' })
	assert.deepEqual(sleeps, [2_100])

	await assert.rejects(
		openApiRequest({
			apiUrl: 'https://api.kody.codes',
			token: testToken,
			method: 'POST',
			path: '/v1/apps/fetch',
			body: { app: 'demo' },
			fetchFn: async () => cpuBudget429Response(5),
			cpuBudgetRetry: {
				maxTotalWaitMs: 3_000,
				random: () => 0,
				sleep: async () => {},
			},
		}),
		OpenApiError,
	)
})

test('only the two POST operations gated before dispatch retry a CPU budget response', async () => {
	for (const [method, path, expected] of [
		['POST', '/v1/review-example', 1],
		['GET', '/v1/apps/fetch', 1],
		['POST', '/v1/apps/fetch', 2],
		['POST', 'v1/capability-proxy/call', 2],
	] as const) {
		let calls = 0
		const fetchFn: typeof fetch = async () => {
			calls++
			return cpuBudget429Response(1)
		}
		await assert.rejects(
			openApiRequest({
				apiUrl: 'https://api.kody.codes',
				method,
				path,
				token: testToken,
				fetchFn,
				cpuBudgetRetry: {
					maxTotalWaitMs: 1000,
					sleep: async () => {},
					random: () => 0,
				},
			}),
			OpenApiError,
		)
		assert.equal(calls, expected, method + ' ' + path)
	}
})
