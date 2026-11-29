import * as Effect from 'effect/Effect'
import * as Duration from 'effect/Duration'
import * as Random from 'effect/Random'
import * as Schedule from 'effect/Schedule'
import {
	DeadlineExceededError,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import type { ErrorEvent } from '@sentry/core'
import {
	classifyRetryableD1Error,
	d1LockRetryBaseDelayMs,
	d1LockRetryMaxAttempts,
	isRetryableD1LockError,
	isBareRetryableD1LockSentryEvent,
} from '@kody-internal/shared/d1-retry.ts'

export * from '@kody-internal/shared/d1-retry.ts'

/**
 * Drop only when every reported Sentry message/exception value is a bare D1
 * platform blip (same semantics as the main worker helper). Anchored/exact
 * matching so wrappers that embed lock/export/reset text stay visible.
 */
export function isRetryableD1LockSentryEvent(event: ErrorEvent) {
	return isBareRetryableD1LockSentryEvent(event)
}

// Preserve runD1WithRetry's upper-half jitter when D1 asks clients to back off.
export const jobsD1RetrySchedule = Schedule.exponential(
	d1LockRetryBaseDelayMs,
).pipe(
	Schedule.modifyDelay(({ input, duration }) =>
		classifyRetryableD1Error(input) === 'overloaded'
			? Random.next.pipe(
					Effect.map(
						(random) => Duration.toMillis(duration) * (0.5 + random / 2),
					),
				)
			: Effect.succeed(duration),
	),
)

export function withJobsD1Retry<A, E, R>(
	label: string,
	effect: Effect.Effect<A, E, R>,
) {
	return effect.pipe(
		Effect.timeoutOrElse({
			duration: outboundTimeoutMs.d1,
			orElse: () =>
				Effect.fail(new DeadlineExceededError(label, outboundTimeoutMs.d1)),
		}),
		Effect.retry({
			schedule: jobsD1RetrySchedule,
			times: d1LockRetryMaxAttempts - 1,
			while: isRetryableD1LockError,
		}),
	)
}
