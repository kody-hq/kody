import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import * as Result from 'effect/Result'
import {
	errorCauseChainIncludes,
	getErrorCauseChain,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import {
	isDurableObjectIsolateResetMessage,
	isDurableObjectIsolateResourceLimitResetMessage,
} from '#worker/sentry-options.ts'

/**
 * Bounded backoff for sandbox execution. The final delay gives deploy drains
 * time to finish before the last attempt reaches a fresh isolate.
 */
export const durableObjectResetRetryDelaysMs = [100, 500, 1_500] as const

/**
 * Memory/CPU isolate resets and DO SQLite SQLITE_NOMEM. Deterministic for the
 * same work on a fresh isolate — callers should fail closed with an
 * actionable message instead of burning the transient-reset retry budget.
 */
export function getDurableObjectIsolateResourceLimitResetMessage(
	error: unknown,
) {
	return getErrorCauseChain(error)
		.map(getErrorMessage)
		.find(isDurableObjectIsolateResourceLimitResetMessage)
}

export function isDurableObjectIsolateResourceLimitResetError(error: unknown) {
	return getDurableObjectIsolateResourceLimitResetMessage(error) !== undefined
}

/**
 * Platform resets that are safe to retry on a fresh isolate: deploy
 * "code was updated", storage timeouts/faults, blockConcurrencyWhile, and
 * inactive-instance closes. Excludes memory/CPU / SQLITE_NOMEM resource
 * limits — those repeat for the same package tip.
 */
export function isTransientDurableObjectResetError(error: unknown) {
	if (isDurableObjectIsolateResourceLimitResetError(error)) {
		return false
	}
	if (typeof error === 'string') {
		return isDurableObjectIsolateResetMessage(error)
	}
	return errorCauseChainIncludes(error, isDurableObjectIsolateResetMessage)
}

function abortError() {
	return new DOMException('The operation was aborted.', 'AbortError')
}

function delay(ms: number, signal?: AbortSignal) {
	if (!signal) return Effect.sleep(ms)
	const aborted = Effect.suspend(() => {
		let onAbort: (() => void) | undefined
		return Effect.callback<never, DOMException>((resume) => {
			onAbort = () => resume(Effect.fail(abortError()))
			if (signal.aborted) onAbort()
			else signal.addEventListener('abort', onAbort, { once: true })
		}).pipe(
			Effect.onExit(() =>
				Effect.sync(() => {
					if (onAbort) signal.removeEventListener('abort', onAbort)
				}),
			),
		)
	})
	return Effect.raceFirst(Effect.sleep(ms), aborted)
}

/**
 * Retry an operation when Cloudflare resets a Durable Object isolate
 * (deploy "code was updated", memory/CPU, storage timeout, etc.).
 *
 * Thrown resets retry until the delay list is exhausted, then rethrow.
 * Resolved values can opt in via `retryableResultError` (sandbox execute
 * returns the platform string on `result.error` instead of throwing).
 * Exhausted result-errors return the last value so callers can record it.
 */
export const runWithTransientDurableObjectResetRetry = Effect.fn(
	'durableObjectResetRetry.runWithTransientDurableObjectResetRetry',
)(function* <T>(input: {
	operation: () => Promise<T>
	retryableResultError?: (result: T) => unknown | null
	/**
	 * Extra gate after a reset is recognized. Return false to keep the
	 * result or rethrow instead of retrying (for example, this evaluate
	 * already started a host-mediated side effect). Omitted means retry.
	 */
	shouldRetry?: (input: { error: unknown; result?: T }) => boolean
	onRetry?: (input: {
		attempt: number
		nextDelayMs: number
		error: unknown
	}) => void
	signal?: AbortSignal
}): Effect.fn.Return<T, unknown> {
	const delays = durableObjectResetRetryDelaysMs
	const maxAttempts = delays.length + 1
	let lastResult: T | undefined
	let hasLastResult = false
	let lastError: unknown
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		if (input.signal?.aborted) return yield* Effect.fail(abortError())
		const attemptResult = yield* withDeadline(
			{
				label: 'durableObjectResetRetry.operation',
				timeoutMs: Number.POSITIVE_INFINITY,
			},
			input.operation,
		).pipe(
			Effect.flatMap((result) =>
				Effect.try({
					try: () => {
						lastResult = result
						hasLastResult = true
						const error = input.retryableResultError?.(result) ?? null
						const retry =
							error != null &&
							isTransientDurableObjectResetError(error) &&
							input.shouldRetry?.({ error, result }) !== false
						return { result, error, retry }
					},
					catch: toEffectError,
				}),
			),
			Effect.result,
		)
		if (Result.isSuccess(attemptResult)) {
			const { result, error, retry } = attemptResult.success
			if (!retry) return result
			lastError = error
		} else {
			const error = attemptResult.failure
			lastError = error
			if (
				!isTransientDurableObjectResetError(error) ||
				attempt === maxAttempts ||
				input.shouldRetry?.({ error }) === false
			) {
				return yield* Effect.fail(error)
			}
		}
		if (attempt === maxAttempts) {
			break
		}
		const nextDelayMs = delays[attempt - 1] ?? 0
		input.onRetry?.({
			attempt,
			nextDelayMs,
			error: lastError,
		})
		yield* delay(nextDelayMs, input.signal)
	}
	if (hasLastResult) {
		return lastResult as T
	}
	return yield* Effect.fail(
		lastError instanceof Error
			? lastError
			: new Error(getErrorMessage(lastError)),
	)
})
