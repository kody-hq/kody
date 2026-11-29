/**
 * Every outbound call on a covered path (D1, KV, R2, Durable Object RPC,
 * fetch, routed context runs) goes through `withDeadline` so a hung call
 * fails with a typed `DeadlineExceededError` instead of stalling the caller.
 * There is no default deadline: each call site names its label and timeout.
 * `kody-custom/require-outbound-deadline` enforces this for the files listed
 * in `tools/oxlint/oxlint-rules.json`.
 */

import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from './effect/outbound.ts'

/** Per-call ceilings for outbound calls. */
export const outboundTimeoutMs = {
	d1: 30_000,
	kv: 15_000,
	r2: 30_000,
	durableObject: 150_000,
	http: 30_000,
	queueSend: 30_000,
	workflow: 150_000,
	webCrypto: 30_000,
} as const

export class DeadlineExceededError extends Error {
	readonly kind = 'deadline_exceeded'
	readonly label: string
	readonly timeoutMs: number
	constructor(label: string, timeoutMs: number) {
		super(`${label} exceeded its ${timeoutMs}ms deadline`)
		this.name = 'DeadlineExceededError'
		this.label = label
		this.timeoutMs = timeoutMs
	}
}

export function isDeadlineExceededError(
	error: unknown,
): error is DeadlineExceededError {
	return error instanceof DeadlineExceededError
}

export const withDeadline = <T>(
	deadline: { label: string; timeoutMs: number },
	call: (signal: AbortSignal) => PromiseLike<T> | T,
): Effect.Effect<T, unknown> => {
	const { label, timeoutMs } = deadline
	if (!(timeoutMs > 0)) {
		return Effect.fail(new DeadlineExceededError(label, timeoutMs))
	}
	return outbound(label, call, { timeout: Duration.millis(timeoutMs) }).pipe(
		Effect.mapError((error) =>
			error.reason === 'timeout'
				? new DeadlineExceededError(label, timeoutMs)
				: error.cause,
		),
	)
}
