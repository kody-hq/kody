import { expect, test } from 'vitest'
import { queuedSubscriptionResponse } from '#worker/test-support/queued-subscription.ts'
import { boundedResponseJson, parseStoredResponse } from './repo.ts'
import {
	buildSubscriptionInvocationRunMetadata,
	subscriptionDeliveryAccepted,
	stripUntrustedSubscriptionEnvelopeFields,
} from './subscription-envelope.ts'

test('subscription envelope strips forged markers and builds run metadata from trusted source', () => {
	expect(
		stripUntrustedSubscriptionEnvelopeFields({
			event: 'email.message.received',
			synthetic: true,
			replay_of: 'message-1',
			message: { id: 'message-1' },
		}),
	).toEqual({
		event: 'email.message.received',
		message: { id: 'message-1' },
	})
	expect(
		stripUntrustedSubscriptionEnvelopeFields({
			payload: { synthetic: true },
		}),
	).toEqual({
		payload: { synthetic: true },
	})

	expect(
		buildSubscriptionInvocationRunMetadata({
			exportName: 'subscription:email.message.received',
			isSubscription: true,
			source: 'synthetic',
			topic: 'email.message.received',
			params: {
				event: 'email.message.received',
				synthetic: true,
				replay_of: 'message-1',
			},
		}),
	).toEqual({
		exportName: 'subscription:email.message.received',
		source: 'synthetic',
		topic: 'email.message.received',
		synthetic: true,
		replay_of: 'message-1',
	})
	expect(
		buildSubscriptionInvocationRunMetadata({
			exportName: 'subscription:email.message.received',
			isSubscription: true,
			source: 'email',
			topic: 'email.message.received',
			params: {
				event: 'email.message.received',
				synthetic: true,
				replay_of: 'message-1',
			},
		}),
	).toEqual({
		exportName: 'subscription:email.message.received',
		source: 'email',
		topic: 'email.message.received',
	})
	expect(
		buildSubscriptionInvocationRunMetadata({
			exportName: '.',
			isSubscription: false,
			source: 'synthetic',
			topic: null,
			params: { synthetic: true },
		}),
	).toEqual({
		exportName: '.',
		source: 'synthetic',
		topic: null,
	})
})

test('queue state comes from routing and survives ledger replay, even when the handler returns the same status', () => {
	const queued = queuedSubscriptionResponse()
	const ran = {
		...queued,
		executionContext: {
			...queued.executionContext!,
			attempts: [{ target: 'device', outcome: 'ran' as const }],
		},
	}
	for (const response of [queued, ran, { status: 200, body: queued.body }]) {
		const replay = parseStoredResponse(boundedResponseJson(response))
		expect(replay).toEqual(response)
		expect(subscriptionDeliveryAccepted(response)).toBe(response !== queued)
		expect(subscriptionDeliveryAccepted(replay)).toBe(response !== queued)
	}
})
