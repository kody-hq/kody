// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { jsonResponse } from '#worker/json-response.ts'
import { handleStripeWebhookRequest } from '#worker/billing/stripe-webhooks.ts'

/**
 * Unauthenticated Stripe platform-billing webhook ingress.
 * Signature verification requires the raw request body.
 */
export function createStripeWebhookHandler(env: Env) {
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				if (request.method !== 'POST') {
					return jsonResponse(
						{ ok: false as const, error: 'Method not allowed.' as const },
						405,
					)
				}
				const result = yield* legacy(
					'stripe-webhook.createStripeWebhookHandler.handleStripeWebhookRequest',
					() => handleStripeWebhookRequest({ env, request }),
				)
				return jsonResponse(result.body, result.status)
			}),
		)
}
