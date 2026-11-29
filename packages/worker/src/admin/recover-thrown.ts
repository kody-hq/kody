import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

/**
 * Recover from anything the wrapped effect raised, failure or defect, the way
 * a `catch` block saw it: outbound failures are unwrapped to the original
 * error. Interruption is never recovered.
 */
export const recoverThrown =
	<B, E2, R2>(handler: (error: unknown) => Effect.Effect<B, E2, R2>) =>
	<A, E, R>(
		self: Effect.Effect<A, E, R>,
	): Effect.Effect<A | B, E | E2, R | R2> =>
		self.pipe(
			Effect.catchCause((cause): Effect.Effect<B, E | E2, R2> => {
				if (Cause.hasInterrupts(cause)) return Effect.failCause(cause)
				const error = Cause.squash(cause)
				return handler(
					error instanceof OutboundCallError ? outboundCause(error) : error,
				)
			}),
		)
