import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'

export function emailD1<A>(
	operation: string,
	evaluate: (signal: AbortSignal) => PromiseLike<A>,
) {
	return outbound(operation, evaluate, { timeout: outboundTimeoutMs.d1 })
}
