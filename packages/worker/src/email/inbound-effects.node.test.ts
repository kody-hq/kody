import { expect, test } from 'vitest'
import {
	inboundEffectRetryMs,
	inboundPreExecutionFastEffectRetryMs,
} from './inbound-delivery-transitions.ts'
import { resolveSubscriptionEffectFailure } from './inbound-effects.ts'

test('subscription effects retry transient failures twice then dead-letter', () => {
	expect(resolveSubscriptionEffectFailure(0)).toEqual({
		attemptCount: 1,
		deadLettered: false,
		fastRetry: false,
		retryDelayMs: inboundEffectRetryMs,
	})
	expect(resolveSubscriptionEffectFailure(1)).toEqual({
		attemptCount: 2,
		deadLettered: false,
		fastRetry: false,
		retryDelayMs: inboundEffectRetryMs,
	})
	expect(resolveSubscriptionEffectFailure(2)).toEqual({
		attemptCount: 3,
		deadLettered: true,
		fastRetry: false,
		retryDelayMs: inboundEffectRetryMs,
	})
})

test('first pre-execution failure gets one uncounted fast retry then normal 15-min backoff and DLQ', () => {
	const first = resolveSubscriptionEffectFailure(0, {
		preExecutionFailure: true,
		fastRetryUsed: false,
	})
	expect(first).toEqual({
		attemptCount: 0,
		deadLettered: false,
		fastRetry: true,
		retryDelayMs: inboundPreExecutionFastEffectRetryMs,
	})
	expect(first.retryDelayMs).toBeLessThan(30 * 1000)

	// Once the fast retry is spent, a second pre-execution failure counts as
	// attempt 1 with the normal 15-minute backoff.
	const second = resolveSubscriptionEffectFailure(first.attemptCount, {
		preExecutionFailure: true,
		fastRetryUsed: true,
	})
	expect(second).toEqual({
		attemptCount: 1,
		deadLettered: false,
		fastRetry: false,
		retryDelayMs: inboundEffectRetryMs,
	})

	const third = resolveSubscriptionEffectFailure(second.attemptCount, {
		preExecutionFailure: true,
		fastRetryUsed: true,
	})
	expect(third).toEqual({
		attemptCount: 2,
		deadLettered: false,
		fastRetry: false,
		retryDelayMs: inboundEffectRetryMs,
	})

	const fourth = resolveSubscriptionEffectFailure(third.attemptCount, {
		preExecutionFailure: true,
		fastRetryUsed: true,
	})
	expect(fourth).toEqual({
		attemptCount: 3,
		deadLettered: true,
		fastRetry: false,
		retryDelayMs: inboundEffectRetryMs,
	})
})

test('pre-execution failure after a prior counted attempt does not trigger a fast retry', () => {
	expect(
		resolveSubscriptionEffectFailure(1, {
			preExecutionFailure: true,
			fastRetryUsed: false,
		}),
	).toEqual({
		attemptCount: 2,
		deadLettered: false,
		fastRetry: false,
		retryDelayMs: inboundEffectRetryMs,
	})
})
