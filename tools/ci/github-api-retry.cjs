'use strict'

/**
 * Bounded retries for transient GitHub API 5xx responses and short secondary
 * rate limits in preview workflow github-script steps. Kept as CommonJS so `actions/github-script` can
 * `require` it without a TypeScript loader.
 */

const defaultMaxAttempts = 4
const defaultBaseDelayMs = 1_000
const maxRateLimitWaitMs = 60_000

function isRetryableGithubApiStatus(status) {
	return Number.isInteger(status) && status >= 500 && status < 600
}

function githubApiErrorStatus(error) {
	if (error == null || typeof error !== 'object') return undefined
	if (typeof error.status === 'number') return error.status
	const response = error.response
	if (
		response != null &&
		typeof response === 'object' &&
		typeof response.status === 'number'
	) {
		return response.status
	}
	return undefined
}

function githubApiErrorHeader(error, name) {
	const headers = error?.response?.headers
	if (headers == null || typeof headers !== 'object') return undefined
	const value = headers[name]
	return value == null ? undefined : String(value)
}

/**
 * How long a GitHub rate limit asks callers to wait, from `retry-after` or
 * `x-ratelimit-reset`. Infinite when a rate limit names no wait, undefined when
 * the error is not a rate limit.
 */
function githubRateLimitWaitMs(error, nowMs = Date.now()) {
	const status = githubApiErrorStatus(error)
	if (status !== 403 && status !== 429) return undefined
	const message =
		error instanceof Error ? error.message : String(error?.message ?? '')
	const retryAfter = Number(githubApiErrorHeader(error, 'retry-after'))
	const remaining = githubApiErrorHeader(error, 'x-ratelimit-remaining')
	const reset = Number(githubApiErrorHeader(error, 'x-ratelimit-reset'))
	if (Number.isFinite(retryAfter) && retryAfter >= 0) return retryAfter * 1_000
	if (remaining === '0' && Number.isFinite(reset)) {
		return Math.max(0, reset * 1_000 - nowMs)
	}
	// No named wait: GitHub wants a growing backoff of a minute or more, which
	// outlasts the preview job budgets, so fail now with the rate-limit error.
	if (status === 429 || /rate limit/i.test(message)) {
		return Number.POSITIVE_INFINITY
	}
	return undefined
}

function isRetryableGithubNetworkError(error) {
	if (error == null || typeof error !== 'object') return false
	const code = 'code' in error ? error.code : undefined
	if (
		code === 'ECONNRESET' ||
		code === 'ETIMEDOUT' ||
		code === 'ECONNREFUSED' ||
		code === 'ENOTFOUND' ||
		code === 'EAI_AGAIN'
	) {
		return true
	}
	const message =
		error instanceof Error
			? error.message
			: typeof error.message === 'string'
				? error.message
				: ''
	return /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|upstream connect error/i.test(
		message,
	)
}

function isGithubRateLimitError(error) {
	return githubRateLimitWaitMs(error) !== undefined
}

function isRetryableGithubApiError(error, options = {}) {
	const limitWaitMs = options.maxRateLimitWaitMs ?? maxRateLimitWaitMs
	const rateLimitWaitMs = githubRateLimitWaitMs(error, options.nowMs)
	if (rateLimitWaitMs !== undefined) {
		return rateLimitWaitMs <= limitWaitMs
	}
	const status = githubApiErrorStatus(error)
	if (status !== undefined) return isRetryableGithubApiStatus(status)
	return isRetryableGithubNetworkError(error)
}

/**
 * @template T
 * @param {() => Promise<T>} run
 * @param {{
 *   maxAttempts?: number
 *   baseDelayMs?: number
 *   maxRateLimitWaitMs?: number
 *   deadlineAtMs?: number
 *   now?: () => number
 *   sleep?: (ms: number) => Promise<void>
 *   isRetryable?: (error: unknown) => boolean
 *   onRetry?: (input: {
 *     attempt: number
 *     maxAttempts: number
 *     delayMs: number
 *     error: unknown
 *   }) => void
 * }} [options]
 * @returns {Promise<T>}
 */
async function withGithubApiRetry(run, options = {}) {
	const maxAttempts = options.maxAttempts ?? defaultMaxAttempts
	const baseDelayMs = options.baseDelayMs ?? defaultBaseDelayMs
	const limitWaitMs = options.maxRateLimitWaitMs ?? maxRateLimitWaitMs
	const deadlineAtMs = options.deadlineAtMs
	const now = options.now ?? Date.now
	const sleep =
		options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
	const isRetryable =
		options.isRetryable ??
		((error) =>
			isRetryableGithubApiError(error, {
				maxRateLimitWaitMs: limitWaitMs,
				nowMs: now(),
			}))
	const onRetry = options.onRetry

	/** @type {unknown} */
	let lastError
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		try {
			return await run()
		} catch (error) {
			lastError = error
			if (attempt === maxAttempts || !isRetryable(error)) {
				throw error
			}
			const delayMs = Math.max(
				baseDelayMs * 2 ** (attempt - 1),
				githubRateLimitWaitMs(error, now()) ?? 0,
			)
			if (deadlineAtMs !== undefined && now() + delayMs > deadlineAtMs) {
				throw error
			}
			onRetry?.({ attempt, maxAttempts, delayMs, error })
			await sleep(delayMs)
		}
	}
	throw lastError
}

module.exports = {
	defaultMaxAttempts,
	defaultBaseDelayMs,
	maxRateLimitWaitMs,
	githubRateLimitWaitMs,
	isGithubRateLimitError,
	isRetryableGithubApiStatus,
	githubApiErrorStatus,
	isRetryableGithubNetworkError,
	isRetryableGithubApiError,
	withGithubApiRetry,
}
