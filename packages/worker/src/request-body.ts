import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

/**
 * Finish the unused side of a `request.clone()` tee. workerd treats an unread
 * cloned original as a leaked stream branch and can terminate the isolate;
 * wrangler 4.114+ then exits `wrangler dev` instead of recovering
 * (workers-sdk#14926, "Network connection lost").
 *
 * Use this on early-return paths after reading only the clone. Prefer reading
 * the original Request once when you do not need to forward it.
 */
export const discardUnreadRequestBody = Effect.fn('requestBody.discard')(
	function* (request: Request) {
		if (request.body === null || request.bodyUsed) return
		yield* outbound('requestBody.discard', () => request.arrayBuffer(), {
			timeout: Duration.infinity,
		}).pipe(Effect.mapError(outboundCause))
	},
)
