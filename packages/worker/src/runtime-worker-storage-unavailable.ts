import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	classifyRetryableD1Error,
	isRetryableD1StorageUnavailabilityError,
	readD1RetryAttempts,
	transientDatabaseUnavailableMessage,
} from '#worker/d1-retry.ts'
import { reportInfraHiccup } from '#worker/infra-hiccup-sentry.ts'

const retryAfterSeconds = '5'

/**
 * Runs a `kody-runtime` request and answers a D1 storage blip (overload,
 * lock, export, network drop) with a retryable 503 instead of an uncaught
 * exception, which Cloudflare renders as a 1101 page through the origin
 * forward. Every other error still throws.
 */
export function respondToRuntimeStorageUnavailable(
	run: () => Effect.Effect<Response, unknown>,
): Effect.Effect<Response, unknown>
export function respondToRuntimeStorageUnavailable(
	run: () => Promise<Response>,
): Effect.Effect<Response, unknown>
export function respondToRuntimeStorageUnavailable(
	run: () => Promise<Response> | Effect.Effect<Response, unknown>,
) {
	return Effect.try({ try: run, catch: toEffectError }).pipe(
		Effect.flatMap((response) =>
			Effect.isEffect(response)
				? response
				: withDeadline(
						{
							label: 'runtimeStorageResponse.callback',
							timeoutMs: Number.POSITIVE_INFINITY,
						},
						() => response,
					),
		),

		Effect.catch(
			Effect.fnUntraced(function* (error) {
				if (!isRetryableD1StorageUnavailabilityError(error))
					return yield* Effect.fail(error)
				yield* reportInfraHiccup({
					kind: 'd1_transient',
					operation: 'runtime_worker_fetch',
					attempts: readD1RetryAttempts(error),
					errorClass: classifyRetryableD1Error(error) ?? 'unknown',
				})
				return new Response(transientDatabaseUnavailableMessage, {
					status: 503,
					headers: {
						'Cache-Control': 'no-store',
						'Content-Type': 'text/plain; charset=utf-8',
						'Retry-After': retryAfterSeconds,
					},
				})
			}),
		),
	)
}
