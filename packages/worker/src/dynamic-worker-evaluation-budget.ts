// effect-edge: AsyncLocalStorage scope for Worker Loader evaluations
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import * as Effect from 'effect/Effect'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Duration from 'effect/Duration'
import { executorSandboxTimeoutMessage } from '#worker/sentry-options.ts'

/**
 * Cloudflare caps Worker Loader evaluations at four for one incoming request.
 * Async-local state shares that budget with nested evaluations while keeping
 * unrelated requests out of the same queue.
 */
export const maxConcurrentDynamicWorkerEvaluationsPerRequest = 4

export const dynamicWorkerCapacityErrorMessages = [
	'Too many concurrent dynamic workers',
	'Dynamic worker concurrency limit exceeded: each request may have up to 4 concurrent dynamic worker invocations.',
] as const

type DynamicWorkerPermitWaiter = {
	resolve: () => void
	reject: (error: Error) => void
}

type DynamicWorkerEvaluationGate = {
	active: number
	queue: Array<DynamicWorkerPermitWaiter>
}

export type DynamicWorkerEvaluationContext = {
	gate: DynamicWorkerEvaluationGate
	depth: number
}

const dynamicWorkerEvaluationGateStorage =
	new AsyncLocalStorage<DynamicWorkerEvaluationContext>()

export function getDynamicWorkerEvaluationContext() {
	return dynamicWorkerEvaluationGateStorage.getStore()
}

export function isDynamicWorkerCapacityErrorMessage(message: string) {
	return dynamicWorkerCapacityErrorMessages.some((candidate) =>
		message.includes(candidate),
	)
}

/**
 * Open the per-request Worker Loader budget if the caller is not already
 * inside one. Nested callers inherit the same gate so sibling evaluations
 * share Cloudflare's four-slot cap.
 */
export function runWithDynamicWorkerEvaluationBudget<T>(
	callback: () => Effect.Effect<T, unknown>,
): Effect.Effect<T, unknown>
export function runWithDynamicWorkerEvaluationBudget<T>(
	callback: () => Promise<T>,
): Effect.Effect<T, unknown>
export function runWithDynamicWorkerEvaluationBudget<T>(
	callback: () => Promise<T> | Effect.Effect<T, unknown>,
) {
	return outbound(
		'dynamicWorkerEvaluationBudget.callback',
		() => {
			const run = () => {
				const work = callback()
				return Effect.isEffect(work) ? runEdge(work) : work
			}
			if (dynamicWorkerEvaluationGateStorage.getStore()) return run()
			return dynamicWorkerEvaluationGateStorage.run(
				{ gate: { active: 0, queue: [] }, depth: 0 },
				run,
			)
		},
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
}

/**
 * Run work against the current request gate as a queueable root (depth 0).
 * Fire-and-forget subscription handlers must use this so extras wait for a
 * free slot instead of fail-fast (depth > 0) or opening a second gate.
 */
export function runQueueableDynamicWorkerWork<T>(callback: () => Promise<T>) {
	return Effect.suspend(() => {
		const inheritedContext = dynamicWorkerEvaluationGateStorage.getStore()
		if (!inheritedContext) return runWithDynamicWorkerEvaluationBudget(callback)
		return runWithCapturedDynamicWorkerEvaluationContext(
			{ gate: inheritedContext.gate, depth: 0 },
			callback,
		)
	})
}

/**
 * Re-enter a gate captured when host dispatchers were created. Sandbox → host
 * capability RPC often loses AsyncLocalStorage; without this, each refresh
 * opens an isolated 4-slot budget and Cloudflare rejects the extras.
 */
export function runWithCapturedDynamicWorkerEvaluationContext<T>(
	context: DynamicWorkerEvaluationContext | undefined,
	callback: () => Promise<T>,
) {
	return withDeadline(
		{
			label: 'capturedDynamicWorkerEvaluationContext.callback',
			timeoutMs: Number.POSITIVE_INFINITY,
		},
		() =>
			context
				? dynamicWorkerEvaluationGateStorage.run(context, callback)
				: callback(),
	)
}

function evaluationDeadlineError(signal?: AbortSignal) {
	return signal?.reason instanceof Error
		? signal.reason
		: new Error(executorSandboxTimeoutMessage)
}

/**
 * Acquire one of the four Worker Loader slots, queueing at depth 0 and
 * failing fast at nested depth so a saturated ancestor cannot deadlock.
 */
export function withDynamicWorkerEvaluationPermit<T>(
	evaluate: () => Promise<T>,
	signal?: AbortSignal,
) {
	return Effect.suspend(() => {
		const context = dynamicWorkerEvaluationGateStorage.getStore() ?? {
			gate: { active: 0, queue: [] },
			depth: 0,
		}
		return runWithDynamicWorkerEvaluationPermit(context, evaluate, signal)
	})
}

function runWithDynamicWorkerEvaluationPermit<T>(
	context: DynamicWorkerEvaluationContext,
	evaluate: () => Promise<T>,
	signal?: AbortSignal,
) {
	const { gate } = context
	const acquire = Effect.suspend(() => {
		if (signal?.aborted) return Effect.fail(evaluationDeadlineError(signal))
		if (gate.active < maxConcurrentDynamicWorkerEvaluationsPerRequest) {
			gate.active += 1
			return Effect.void
		}
		if (context.depth > 0) {
			// A nested evaluation cannot wait safely once the request is saturated:
			// every active permit may belong to an ancestor/sibling that is itself
			// awaiting a descendant. Only independent roots in an explicit request
			// budget (depth 0) may queue because another root can finish without
			// waiting for the queued evaluation.
			return Effect.fail(new Error(dynamicWorkerCapacityErrorMessages[1]))
		}
		return Effect.callback<void, Error>((resume) => {
			const waiter: DynamicWorkerPermitWaiter = {
				resolve: () => {
					cleanup()
					resume(Effect.void)
				},
				reject: (error) => {
					cleanup()
					resume(Effect.fail(error))
				},
			}
			const onAbort = () => {
				const index = gate.queue.indexOf(waiter)
				if (index >= 0) {
					gate.queue.splice(index, 1)
				}
				waiter.reject(evaluationDeadlineError(signal))
			}
			const cleanup = () => {
				if (signal) {
					signal.removeEventListener('abort', onAbort)
				}
			}
			if (signal) {
				signal.addEventListener('abort', onAbort, { once: true })
				if (signal.aborted) {
					onAbort()
					return
				}
			}
			gate.queue.push(waiter)
		})
	})
	return Effect.acquireUseRelease(
		acquire,
		() =>
			Effect.suspend(() =>
				signal?.aborted
					? Effect.fail(evaluationDeadlineError(signal))
					: runWithCapturedDynamicWorkerEvaluationContext(
							{ gate, depth: context.depth + 1 },
							evaluate,
						).pipe(Effect.uninterruptible),
			),
		() =>
			Effect.sync(() => {
				const next = gate.queue.shift()
				if (next) {
					next.resolve()
				} else {
					gate.active -= 1
				}
			}),
	)
}
