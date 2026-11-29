import * as Data from 'effect/Data'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import {
	d1LockRetryBaseDelayMs,
	d1LockRetryMaxAttempts,
	isRetryableD1LockError,
} from '../d1-retry.ts'
import { outboundTimeoutMs } from '../with-deadline.ts'

export class OutboundCallError extends Data.TaggedError('OutboundCallError')<{
	readonly operation: string
	readonly reason: 'failed' | 'timeout'
	readonly message: string
	readonly cause: unknown
}> {}

const messageOf = (cause: unknown) =>
	cause instanceof Error ? cause.message : String(cause)

export const outbound = <A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
	options: { readonly timeout: Duration.Input },
): Effect.Effect<A, OutboundCallError> =>
	Effect.tryPromise({
		try: (signal) => Promise.resolve(evaluate(signal)),
		catch: (cause) =>
			new OutboundCallError({
				operation,
				reason: 'failed',
				message: messageOf(cause),
				cause,
			}),
	}).pipe(
		Effect.timeoutOrElse({
			duration: options.timeout,
			orElse: () =>
				Effect.fail(
					new OutboundCallError({
						operation,
						reason: 'timeout',
						message: `${operation} timed out after ${Duration.format(Duration.fromInputUnsafe(options.timeout))}.`,
						cause: null,
					}),
				),
		}),
		Effect.withSpan(operation, { attributes: { 'kody.outbound': true } }),
	)

export const outboundCause = (error: OutboundCallError) =>
	error.reason === 'failed' ? error.cause : error

const withDeadline = <A>(
	kind: keyof typeof outboundTimeoutMs,
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
) =>
	outbound(operation, evaluate, {
		timeout: Duration.millis(outboundTimeoutMs[kind]),
	})

export const d1 = <A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
): Effect.Effect<A, OutboundCallError> =>
	withDeadline('d1', operation, evaluate).pipe(
		Effect.retry({
			schedule: Schedule.exponential(Duration.millis(d1LockRetryBaseDelayMs)),
			times: d1LockRetryMaxAttempts - 1,
			while: (error) =>
				error.reason === 'failed' && isRetryableD1LockError(error.cause),
		}),
	)

export const kv = <A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
): Effect.Effect<A, OutboundCallError> =>
	withDeadline('kv', operation, evaluate)

export const r2 = <A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
): Effect.Effect<A, OutboundCallError> =>
	withDeadline('r2', operation, evaluate)

export const durableObject = <A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
): Effect.Effect<A, OutboundCallError> =>
	withDeadline('durableObject', operation, evaluate)

export const http = (
	operation: string,
	input: Request | string | URL,
	init?: RequestInit,
): Effect.Effect<Response, OutboundCallError> =>
	withDeadline('http', operation, (signal) => fetch(input, { ...init, signal }))

export const queueSend = <A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
): Effect.Effect<A, OutboundCallError> =>
	withDeadline('queueSend', operation, evaluate)

export const workflowCall = <A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A> | A,
): Effect.Effect<A, unknown> =>
	withDeadline('workflow', operation, evaluate).pipe(
		Effect.mapError(outboundCause),
	)
