import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const require = createRequire(import.meta.url)
const {
	githubApiErrorStatus,
	githubRateLimitWaitMs,
	isGithubRateLimitError,
	isRetryableGithubApiError,
	isRetryableGithubNetworkError,
	withGithubApiRetry,
} = require(
	join(dirname(fileURLToPath(import.meta.url)), 'github-api-retry.cjs'),
) as {
	githubApiErrorStatus: (error: unknown) => number | undefined
	githubRateLimitWaitMs: (error: unknown, nowMs?: number) => number | undefined
	isGithubRateLimitError: (error: unknown) => boolean
	isRetryableGithubApiError: (
		error: unknown,
		options?: { maxRateLimitWaitMs?: number },
	) => boolean
	isRetryableGithubNetworkError: (error: unknown) => boolean
	withGithubApiRetry: <T>(
		run: () => Promise<T>,
		options?: {
			maxAttempts?: number
			baseDelayMs?: number
			maxRateLimitWaitMs?: number
			deadlineAtMs?: number
			now?: () => number
			sleep?: (ms: number) => Promise<void>
			isRetryable?: (error: unknown) => boolean
			onRetry?: (input: {
				attempt: number
				maxAttempts: number
				delayMs: number
				error: unknown
			}) => void
		},
	) => Promise<T>
}

function httpError(status: number, message = 'Server Error') {
	const error = new Error(message) as Error & {
		status: number
		response: { status: number }
	}
	error.name = 'HttpError'
	error.status = status
	error.response = { status }
	return error
}

test('isRetryableGithubApiError reads Octokit status and response.status', () => {
	expect(isRetryableGithubApiError(httpError(502))).toBe(true)
	expect(isRetryableGithubApiError(httpError(404))).toBe(false)
	expect(isRetryableGithubApiError(new Error('no status'))).toBe(false)
	expect(isRetryableGithubApiError({ response: { status: 503 } })).toBe(true)
	expect(githubApiErrorStatus(httpError(502))).toBe(502)
	expect(githubApiErrorStatus(null)).toBeUndefined()
})

test('isRetryableGithubApiError treats transport failures without status as retryable', () => {
	const reset = new Error(
		'upstream connect error or disconnect/reset before headers',
	) as Error & { code?: string }
	reset.code = 'ECONNRESET'
	expect(isRetryableGithubNetworkError(reset)).toBe(true)
	expect(isRetryableGithubApiError(reset)).toBe(true)
	expect(
		isRetryableGithubApiError(
			new Error(
				'upstream connect error or disconnect/reset before headers. retried and the latest reset reason: connection termination',
			),
		),
	).toBe(true)
	expect(isRetryableGithubApiError(new Error('permission denied'))).toBe(false)
	expect(isRetryableGithubApiError(httpError(403, 'Forbidden'))).toBe(false)
})

test('CLA record soft-exit path: exhausted 5xx stays retryable; 403 does not', async () => {
	await expect(
		withGithubApiRetry(
			async () => {
				throw httpError(
					503,
					'upstream connect error or disconnect/reset before headers',
				)
			},
			{ maxAttempts: 5, baseDelayMs: 8_000, sleep: async () => {} },
		),
	).rejects.toMatchObject({ status: 503 })

	let forbiddenAttempts = 0
	await expect(
		withGithubApiRetry(async () => {
			forbiddenAttempts += 1
			throw httpError(403, 'Resource not accessible by integration')
		}),
	).rejects.toMatchObject({ status: 403 })
	expect(forbiddenAttempts).toBe(1)
	expect(
		isRetryableGithubApiError(
			httpError(
				503,
				'upstream connect error or disconnect/reset before headers',
			),
		),
	).toBe(true)
	expect(
		isRetryableGithubApiError(
			httpError(403, 'Resource not accessible by integration'),
		),
	).toBe(false)
})

test('withGithubApiRetry retries 5xx with exponential backoff then succeeds', async () => {
	const sleeps: Array<number> = []
	const retries: Array<number> = []
	let attempts = 0
	const result = await withGithubApiRetry(
		async () => {
			attempts += 1
			if (attempts < 3) throw httpError(502)
			return 'ok'
		},
		{
			baseDelayMs: 10,
			sleep: async (ms) => {
				sleeps.push(ms)
			},
			onRetry: ({ attempt }) => {
				retries.push(attempt)
			},
		},
	)
	expect(result).toBe('ok')
	expect(attempts).toBe(3)
	expect(retries).toEqual([1, 2])
	expect(sleeps).toEqual([10, 20])
})

test('withGithubApiRetry does not retry 4xx and surfaces the error', async () => {
	let attempts = 0
	await expect(
		withGithubApiRetry(async () => {
			attempts += 1
			throw httpError(403, 'Forbidden')
		}),
	).rejects.toMatchObject({ status: 403 })
	expect(attempts).toBe(1)
})

test('withGithubApiRetry exhausts attempts on persistent 5xx', async () => {
	let attempts = 0
	await expect(
		withGithubApiRetry(
			async () => {
				attempts += 1
				throw httpError(504)
			},
			{ maxAttempts: 3, baseDelayMs: 1, sleep: async () => {} },
		),
	).rejects.toMatchObject({ status: 504 })
	expect(attempts).toBe(3)
})

function rateLimitError(status: number, headers: Record<string, string>) {
	const error = new Error(
		'API rate limit exceeded for installation.',
	) as Error & {
		status: number
		response: { status: number; headers: Record<string, string> }
	}
	error.name = 'HttpError'
	error.status = status
	error.response = { status, headers }
	return error
}

test('a GitHub rate limit waits for the time it names, then succeeds', async () => {
	const delays: Array<number> = []
	let calls = 0
	await expect(
		withGithubApiRetry(
			async () => {
				calls += 1
				if (calls === 1) throw rateLimitError(403, { 'retry-after': '7' })
				return 'ok'
			},
			{ sleep: async (ms) => void delays.push(ms) },
		),
	).resolves.toBe('ok')
	expect(delays).toEqual([7_000])
})

test('a GitHub rate limit reads x-ratelimit-reset when retry-after is missing', () => {
	const error = rateLimitError(403, {
		'x-ratelimit-remaining': '0',
		'x-ratelimit-reset': '1030',
	})
	expect(githubRateLimitWaitMs(error, 1_000_000)).toBe(30_000)
})

test('a GitHub rate limit that resets too far away fails right away', () => {
	const error = rateLimitError(403, {
		'x-ratelimit-remaining': '0',
		'x-ratelimit-reset': String(Math.floor(Date.now() / 1_000) + 3_600),
	})
	expect(isRetryableGithubApiError(error)).toBe(false)
})

test('a rate-limit message without wait headers fails at once', () => {
	const error = rateLimitError(403, {})
	expect(githubRateLimitWaitMs(error)).toBe(Number.POSITIVE_INFINITY)
	expect(isGithubRateLimitError(error)).toBe(true)
	expect(isRetryableGithubApiError(error)).toBe(false)
	expect(githubRateLimitWaitMs(httpError(403, 'Forbidden'))).toBeUndefined()
	expect(isGithubRateLimitError(httpError(403, 'Forbidden'))).toBe(false)
})

test('withGithubApiRetry honors a custom maxRateLimitWaitMs budget', async () => {
	const delays: Array<number> = []
	let calls = 0
	await expect(
		withGithubApiRetry(
			async () => {
				calls += 1
				if (calls === 1) throw rateLimitError(403, { 'retry-after': '120' })
				return 'ok'
			},
			{
				maxRateLimitWaitMs: 180_000,
				sleep: async (ms) => void delays.push(ms),
			},
		),
	).resolves.toBe('ok')
	expect(delays).toEqual([120_000])
})

test('withGithubApiRetry stops before sleeping past deadlineAtMs', async () => {
	let clock = 1_000_000
	const deadlineAtMs = clock + 120_000
	const delays: Array<number> = []
	let calls = 0
	await expect(
		withGithubApiRetry(
			async () => {
				calls += 1
				throw rateLimitError(403, { 'retry-after': '70' })
			},
			{
				maxRateLimitWaitMs: 120_000,
				deadlineAtMs,
				now: () => clock,
				sleep: async (ms) => {
					delays.push(ms)
					clock += ms
				},
			},
		),
	).rejects.toMatchObject({ status: 403 })
	expect(calls).toBe(2)
	expect(delays).toEqual([70_000])
})

test('withGithubApiRetry uses injected now() for x-ratelimit-reset classification', async () => {
	let clock = 2_000_000_000_000
	const delays: Array<number> = []
	let calls = 0
	await expect(
		withGithubApiRetry(
			async () => {
				calls += 1
				if (calls === 1) {
					throw rateLimitError(403, {
						'x-ratelimit-remaining': '0',
						'x-ratelimit-reset': String(Math.floor(clock / 1_000) + 30),
					})
				}
				return 'ok'
			},
			{
				maxRateLimitWaitMs: 60_000,
				now: () => clock,
				sleep: async (ms) => {
					delays.push(ms)
					clock += ms
				},
			},
		),
	).resolves.toBe('ok')
	expect(calls).toBe(2)
	expect(delays).toEqual([30_000])
})
