import * as Duration from 'effect/Duration'
import type * as Effect from 'effect/Effect'
import { outbound, type OutboundCallError } from './effect/outbound.ts'
import { outboundTimeoutMs } from './with-deadline.ts'

/** Runs a Web Crypto (`crypto.subtle`) call under its named deadline. */
export const webCrypto = <A>(
	operation: string,
	evaluate: () => PromiseLike<A>,
): Effect.Effect<A, OutboundCallError> =>
	outbound(operation, evaluate, {
		timeout: Duration.millis(outboundTimeoutMs.webCrypto),
	})
