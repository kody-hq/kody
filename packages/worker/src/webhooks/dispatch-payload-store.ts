import * as Effect from 'effect/Effect'
import { kv } from '@kody-internal/shared/effect/outbound.ts'
import {
	type WebhookDispatchQueueMessage,
	webhookDispatchPayloadKvKey,
	webhookDispatchPayloadTtlSeconds,
} from './dispatch-queue-producer.ts'
import { parseWebhookJsonBody } from './params.ts'

export {
	webhookDispatchPayloadKvKey,
	webhookDispatchPayloadKvPrefix,
	webhookDispatchPayloadTtlSeconds,
} from './dispatch-queue-producer.ts'

export const storeWebhookDispatchPayload = Effect.fn(
	'webhooks.dispatch-payload-store.storeWebhookDispatchPayload',
)(function* (input: {
	kv: Pick<KVNamespace, 'put'>
	userId: string
	deliveryId: string
	body: string
}) {
	const key = webhookDispatchPayloadKvKey(input.userId, input.deliveryId)
	yield* kv('webhooks.dispatch-payload-store.put', () =>
		input.kv.put(key, input.body, {
			expirationTtl: webhookDispatchPayloadTtlSeconds,
		}),
	)
	return key
})

export const loadWebhookDispatchPayload = Effect.fn(
	'webhooks.dispatch-payload-store.loadWebhookDispatchPayload',
)(function* (input: {
	kv: Pick<KVNamespace, 'get'>
	key: string
	expectedUserId: string
	expectedDeliveryId: string
}) {
	const expected = webhookDispatchPayloadKvKey(
		input.expectedUserId,
		input.expectedDeliveryId,
	)
	if (input.key !== expected) return null
	return yield* kv('webhooks.dispatch-payload-store.get', () =>
		input.kv.get(input.key),
	)
})

export const deleteWebhookDispatchPayload = Effect.fn(
	'webhooks.dispatch-payload-store.deleteWebhookDispatchPayload',
)(function* (input: { kv: Pick<KVNamespace, 'delete'>; key: string }) {
	yield* kv('webhooks.dispatch-payload-store.delete', () =>
		input.kv.delete(input.key),
	)
})

export const hydrateWebhookDispatchQueueMessage = Effect.fn(
	'webhooks.dispatch-payload-store.hydrateWebhookDispatchQueueMessage',
)(function* (input: {
	message: WebhookDispatchQueueMessage
	kv: Pick<KVNamespace, 'get'>
}): Effect.fn.Return<WebhookDispatchQueueMessage | null, unknown> {
	let body = input.message.params.request.body
	if (input.message.payloadKvKey) {
		const stored = yield* loadWebhookDispatchPayload({
			kv: input.kv,
			key: input.message.payloadKvKey,
			expectedUserId: input.message.endpoint.userId,
			expectedDeliveryId: input.message.deliveryId,
		})
		if (stored == null) return null
		body = stored
	}
	return {
		...input.message,
		params: {
			...input.message.params,
			request: {
				...input.message.params.request,
				body,
				json: parseWebhookJsonBody(body),
			},
		},
	}
})
