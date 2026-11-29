// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { handleWebhookIngressRequest } from '#worker/webhooks/http.ts'

/**
 * App-router registration for inbound webhook ingress. The Worker fetch
 * handler also intercepts this path early for subscription challenges and
 * ack-mode enqueue (before Remix routing). Ack work itself is durable via
 * `kody-webhook-dispatch` — not `ctx.waitUntil`.
 */
export function createWebhookIngressHandler(env: Env) {
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				return yield* legacy(
					'webhook-ingress.createWebhookIngressHandler.handleWebhookIngressRequest',
					() => handleWebhookIngressRequest(request, env),
				)
			}),
		)
}
