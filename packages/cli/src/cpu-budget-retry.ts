/**
 * Automatic jittered retry for HTTP 429 `org_cpu_budget_exceeded` responses
 * from `POST /v1/capability-proxy/call` and `POST /v1/apps/fetch`.
 *
 * Honors the server's `Retry-After` header, adds bounded positive jitter so
 * concurrent callers do not collide when the cooldown ends, and caps total
 * wait time before surfacing the 429 error to the caller.
 */

export const orgCpuBudgetExceededErrorCode = 'org_cpu_budget_exceeded'
export const defaultCpuBudgetMaxTotalWaitMs = 30_000
const fallbackInitialDelayMs = 1_000
const fallbackMaxDelayMs = 10_000
const jitterFraction = 0.25

export type CpuBudgetRetryOptions = {
	maxTotalWaitMs?: number
	signal?: AbortSignal
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
	random?: () => number
	now?: () => number
}

export function parseRetryAfterMs(
	headerValue: string | null | undefined,
	nowMs = Date.now(),
): number | null {
	if (!headerValue) return null
	const trimmed = headerValue.trim()
	if (!trimmed) return null
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const seconds = Number(trimmed)
		if (Number.isFinite(seconds) && seconds >= 0) {
			return Math.max(1_000, Math.ceil(seconds * 1_000))
		}
	}
	const parsedDate = Date.parse(trimmed)
	if (!Number.isNaN(parsedDate)) {
		return Math.max(1_000, parsedDate - nowMs)
	}
	return null
}

export function computeCpuBudgetBackoffMs(input: {
	retryAfterHeader: string | null | undefined
	attempt: number
	random?: () => number
	nowMs?: number
}): number {
	const baseMs =
		parseRetryAfterMs(input.retryAfterHeader, input.nowMs) ??
		Math.min(fallbackMaxDelayMs, fallbackInitialDelayMs * 2 ** input.attempt)
	const rand = Math.min(1, Math.max(0, (input.random ?? Math.random)()))
	return baseMs + Math.round(baseMs * jitterFraction * rand)
}

export function sleepWithAbort(
	ms: number,
	signal?: AbortSignal,
): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(
			signal.reason instanceof Error
				? signal.reason
				: new DOMException('This operation was aborted', 'AbortError'),
		)
	}
	return new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort)
			resolve()
		}, ms)
		const onAbort = () => {
			clearTimeout(timer)
			reject(
				signal?.reason instanceof Error
					? signal.reason
					: new DOMException('This operation was aborted', 'AbortError'),
			)
		}
		signal?.addEventListener('abort', onAbort, { once: true })
	})
}

export async function withCpuBudgetRetry<T>(input: {
	execute: () => Promise<T>
	readRetryAfterHeader: (result: T) => string | null | undefined
	isOrgCpuBudgetExceeded: (result: T) => boolean
	options?: CpuBudgetRetryOptions
}): Promise<T> {
	const maxTotalWaitMs =
		input.options?.maxTotalWaitMs ?? defaultCpuBudgetMaxTotalWaitMs
	const sleep = input.options?.sleep ?? sleepWithAbort
	const random = input.options?.random ?? Math.random
	const now = input.options?.now ?? Date.now
	const signal = input.options?.signal

	let totalWaitedMs = 0
	let attempt = 0

	for (;;) {
		const result = await input.execute()
		if (!input.isOrgCpuBudgetExceeded(result)) {
			return result
		}
		const waitMs = computeCpuBudgetBackoffMs({
			retryAfterHeader: input.readRetryAfterHeader(result),
			attempt,
			random,
			nowMs: now(),
		})
		if (totalWaitedMs + waitMs > maxTotalWaitMs) {
			return result
		}
		await sleep(waitMs, signal)
		totalWaitedMs += waitMs
		attempt += 1
	}
}
