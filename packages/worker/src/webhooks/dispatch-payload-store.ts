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

export async function storeWebhookDispatchPayload(input: {
	kv: Pick<KVNamespace, 'put'>
	userId: string
	deliveryId: string
	body: string
}) {
	const key = webhookDispatchPayloadKvKey(input.userId, input.deliveryId)
	await input.kv.put(key, input.body, {
		expirationTtl: webhookDispatchPayloadTtlSeconds,
	})
	return key
}

export async function loadWebhookDispatchPayload(input: {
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
	return await input.kv.get(input.key)
}

/**
 * A parked delivery keeps its body as long as its dead-letter row is likely
 * to be triaged, instead of the queue-lifetime TTL. Returns false when the
 * body is already gone.
 */
export const webhookDispatchParkedPayloadTtlSeconds = 14 * 24 * 60 * 60

export async function retainParkedWebhookDispatchPayload(input: {
	kv: Pick<KVNamespace, 'get' | 'put'>
	key: string
}) {
	const body = await input.kv.get(input.key)
	if (body == null) return false
	await input.kv.put(input.key, body, {
		expirationTtl: webhookDispatchParkedPayloadTtlSeconds,
	})
	return true
}

const webhookDispatchParkPendingTtlSeconds = 60 * 60

function webhookDispatchParkPendingKvKey(userId: string, deliveryId: string) {
	return `webhook-dispatch-park-pending:v1:${userId}:${deliveryId}`
}

/** Set when parking failed, so the retried message parks instead of rerunning. */
export async function markWebhookDispatchParkPending(input: {
	kv: Pick<KVNamespace, 'put'>
	userId: string
	deliveryId: string
}) {
	await input.kv.put(
		webhookDispatchParkPendingKvKey(input.userId, input.deliveryId),
		'1',
		{ expirationTtl: webhookDispatchParkPendingTtlSeconds },
	)
}

export async function readWebhookDispatchParkPending(input: {
	kv: Pick<KVNamespace, 'get'>
	userId: string
	deliveryId: string
}) {
	return (
		(await input.kv.get(
			webhookDispatchParkPendingKvKey(input.userId, input.deliveryId),
		)) != null
	)
}

export async function clearWebhookDispatchParkPending(input: {
	kv: Pick<KVNamespace, 'delete'>
	userId: string
	deliveryId: string
}) {
	await input.kv.delete(
		webhookDispatchParkPendingKvKey(input.userId, input.deliveryId),
	)
}

export async function deleteWebhookDispatchPayload(input: {
	kv: Pick<KVNamespace, 'delete'>
	key: string
}) {
	await input.kv.delete(input.key)
}

export async function hydrateWebhookDispatchQueueMessage(input: {
	message: WebhookDispatchQueueMessage
	kv: Pick<KVNamespace, 'get'>
}): Promise<WebhookDispatchQueueMessage | null> {
	let body = input.message.params.request.body
	if (input.message.payloadKvKey) {
		const stored = await loadWebhookDispatchPayload({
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
}
