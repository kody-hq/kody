/**
 * soft-delete-read-filter: opt-out
 *
 * Soft-delete stamps `deleted_at` before canceling Stripe. Customer id lookup
 * must still see the tombstoned org/user row.
 *
 * Cancel Kody Stripe subscriptions when an account/org is soft-deleted so the
 * restore window does not keep charging. Hard purge still runs the fuller
 * account-deletion billing path (refunds + customer delete).
 */
import * as Effect from 'effect/Effect'
import {
	d1,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { isKodySubscription } from './billing-config.ts'
import {
	cancelSubscription,
	listSubscriptions,
	type StripeSubscription,
} from './stripe-client.ts'

const billableStatuses = new Set([
	'active',
	'trialing',
	'past_due',
	'unpaid',
	'paused',
	'incomplete',
])

function isBillableSubscription(subscription: StripeSubscription) {
	return billableStatuses.has(subscription.status)
}

/** Org Stripe customer, including a soft-deleted org row. */
const readStripeCustomerIdIncludingSoftDeleted = Effect.fn(
	'soft-delete-billing.readStripeCustomerIdIncludingSoftDeleted',
)(function* (
	db: D1Database,
	ownerId: string,
): Effect.fn.Return<string | null, unknown> {
	const org = yield* d1(
		'soft-delete-billing.readStripeCustomerIdIncludingSoftDeleted.first',
		() =>
			db
				.prepare(`SELECT stripe_customer_id FROM orgs WHERE id = ?`)
				.bind(ownerId)
				.first<{ stripe_customer_id: string | null }>(),
	)
	return org?.stripe_customer_id?.trim() || null
})

export const cancelKodySubscriptionsForSoftDelete = Effect.fn(
	'soft-delete-billing.cancelKodySubscriptionsForSoftDelete',
)(function* (input: {
	env: Env
	/** Org id or personal stable user id that owns the Stripe customer. */
	ownerId: string
}): Effect.fn.Return<
	{
		canceled: number
		/** Billable subscriptions left active because Stripe refused, or 1 when listing failed. */
		failed: number
		customerId: string | null
	},
	unknown
> {
	const customerId = yield* readStripeCustomerIdIncludingSoftDeleted(
		input.env.APP_DB,
		input.ownerId,
	)
	if (!customerId) {
		return { canceled: 0, failed: 0, customerId: null }
	}
	const attempt = yield* Effect.result(listSubscriptions(input.env, customerId))
	if (attempt._tag === 'Failure') {
		const error =
			attempt.failure instanceof OutboundCallError
				? outboundCause(attempt.failure)
				: attempt.failure

		console.warn('soft-delete-stripe-list-failed', {
			ownerId: input.ownerId,
			error: getErrorMessage(error),
		})
		return { canceled: 0, failed: 1, customerId }
	}
	const billable = attempt.success.filter(
		(subscription) =>
			isBillableSubscription(subscription) &&
			isKodySubscription(input.env, subscription),
	)
	let canceled = 0
	let failed = 0
	for (const subscription of billable) {
		{
			const attempt = yield* Effect.result(
				Effect.gen(function* () {
					yield* cancelSubscription(input.env, subscription.id)
					canceled += 1
				}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
			)
			if (attempt._tag === 'Failure') {
				const error =
					attempt.failure instanceof OutboundCallError
						? outboundCause(attempt.failure)
						: attempt.failure

				failed += 1
				console.warn('soft-delete-stripe-cancel-failed', {
					ownerId: input.ownerId,
					subscriptionId: subscription.id,
					error: getErrorMessage(error),
				})
			}
		}
	}
	return { canceled, failed, customerId }
})
