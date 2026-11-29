// effect-edge: Billing callbacks and waitUntil require Promises
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { decideCreditAutoRefill } from '#universal/credits.ts'
import { isBillingConfigured } from './billing-config.ts'
import {
	applyCreditPayment,
	countCreditAutoRefills,
	markCreditAutoRefillFailed,
	readCreditWallet,
	sumCreditAutoRefillCents,
} from './credit-wallet.ts'
import {
	sendCreditAutoRefilledEmail,
	sendCreditMonthlyCapEmail,
} from '#app/user-account-emails.ts'
import { sendToOrgBillingRecipients } from './org-billing-emails.ts'
import {
	buildOrgBillingMetadata,
	resolveOrgIdFromStripeMetadata,
} from './org-stripe-metadata.ts'
import {
	createOffSessionPaymentIntent,
	isStripeIdempotencyParameterMismatchError,
	listPaymentIntentsForCustomer,
	StripeApiError,
	type StripePaymentIntent,
	type StripePaymentIntentListItem,
} from './stripe-client.ts'

export const creditAutoRefillMetadataKey = 'kody_credit_auto_refill'

export type CreditAutoRefillOutcome =
	| 'charged'
	| 'skipped'
	| 'cap_reached'
	| 'failed'

/**
 * Stable Stripe idempotency key for one auto-refill slot. Keep the shape
 * unchanged across metadata dual-write so Stripe can return a cached intent
 * when parameters are replayed for a deploy-boundary retry (#3679).
 */
export function buildCreditAutoRefillIdempotencyKey(input: {
	userId: string
	month: string
	refillNumber: number
}): string {
	return `kody-credit-auto-refill:${input.userId}:${input.month}:${input.refillNumber}`
}

const creditLedgerHasStripeReference = Effect.fn(
	'credit-auto-refill.creditLedgerHasStripeReference',
)(function* (
	db: D1Database,
	stripeReference: string,
): Effect.fn.Return<boolean, unknown> {
	const row = yield* d1(
		'credit-auto-refill.creditLedgerHasStripeReference.first',
		() =>
			db
				.prepare(
					`SELECT 1 AS ok FROM credit_ledger_entries WHERE stripe_reference = ? LIMIT 1`,
				)
				.bind(stripeReference)
				.first(),
	)
	return row != null
})

function isSucceededAutoRefillPaymentIntentForOrg(
	intent: Pick<StripePaymentIntentListItem, 'status' | 'currency' | 'metadata'>,
	orgId: string,
): boolean {
	if (intent.status !== 'succeeded' || intent.currency !== 'usd') return false
	const metadata = intent.metadata ?? {}
	if (metadata[creditAutoRefillMetadataKey] !== '1') return false
	return resolveOrgIdFromStripeMetadata(metadata) === orgId
}

/**
 * Newest-first Stripe list may include auto-refills from a prior UTC month.
 * applyCreditPayment still stamps the ledger with the caller `now` month
 * (pre-existing wallet behavior); prefer healing the paid intent over leaving
 * it uncredited.
 */
const findUnledgeredSucceededAutoRefillPaymentIntent = Effect.fn(
	'credit-auto-refill.findUnledgeredSucceededAutoRefillPaymentIntent',
)(function* (input: {
	env: Env
	db: D1Database
	customerId: string
	orgId: string
}): Effect.fn.Return<StripePaymentIntent | null, unknown> {
	const intents = yield* listPaymentIntentsForCustomer(
		input.env,
		input.customerId,
	)
	for (const intent of intents) {
		if (!isSucceededAutoRefillPaymentIntentForOrg(intent, input.orgId)) {
			continue
		}
		if (yield* creditLedgerHasStripeReference(input.db, intent.id)) continue
		return intent
	}
	return null
})

const tryFindUnledgeredSucceededAutoRefillPaymentIntent = Effect.fn(
	'credit-auto-refill.tryFindUnledgeredSucceededAutoRefillPaymentIntent',
)(function* (input: {
	env: Env
	db: D1Database
	customerId: string
	orgId: string
}): Effect.fn.Return<StripePaymentIntent | null, unknown> {
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				return yield* findUnledgeredSucceededAutoRefillPaymentIntent(input)
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			if (!(error instanceof StripeApiError)) return yield* Effect.fail(error)
			console.warn('credit_auto_refill_list_reconcile_failed', {
				status: error.status,
				code: error.code,
			})
			return null
		} else {
			return attempt.success
		}
	}
})

const applySucceededAutoRefillPaymentIntent = Effect.fn(
	'credit-auto-refill.applySucceededAutoRefillPaymentIntent',
)(function* (input: {
	env: Env
	db: D1Database
	userId: string
	intent: StripePaymentIntent
	notifyAutoRefilled: boolean
	now: Date
}): Effect.fn.Return<CreditAutoRefillOutcome, unknown> {
	if (input.intent.status !== 'succeeded' || input.intent.currency !== 'usd') {
		yield* markCreditAutoRefillFailed({
			db: input.db,
			userId: input.userId,
			now: input.now,
		})
		return 'failed'
	}
	const result = yield* applyCreditPayment({
		db: input.db,
		userId: input.userId,
		kind: 'auto_refill',
		amountCents: input.intent.amount,
		stripeReference: input.intent.id,
		now: input.now,
	})
	if (result.applied && input.notifyAutoRefilled) {
		yield* sendToOrgBillingRecipients({
			db: input.db,
			orgId: input.userId,
			sendOne: (target) =>
				runEdge(
					Effect.fn('credit-auto-refill.sendOne')(function* (
						recipient: typeof target,
					) {
						yield* legacy(
							'credit-auto-refill.sendOne.sendCreditAutoRefilledEmail',
							() =>
								sendCreditAutoRefilledEmail({
									env: input.env,
									email: recipient.email,
									userId: recipient.userId,
									paymentIntentId: input.intent.id,
									amountCents: input.intent.amount,
									balanceMicroUsd: result.balanceMicroUsd,
								}),
						)
					})(target),
				),
		}).pipe(
			Effect.catch((failure) =>
				Effect.gen(function* () {
					yield* Effect.void
					const error =
						failure instanceof OutboundCallError
							? outboundCause(failure)
							: failure

					console.warn('credit-auto-refilled-email-failed', error)
				}),
			),
		)
	}
	return 'charged'
})

const createAutoRefillPaymentIntent = Effect.fn(
	'credit-auto-refill.createAutoRefillPaymentIntent',
)(function* (input: {
	env: Env
	db: D1Database
	customerId: string
	paymentMethodId: string
	userId: string
	month: string
	refillNumber: number
	amountCents: number
}): Effect.fn.Return<StripePaymentIntent, unknown> {
	const idempotencyKey = buildCreditAutoRefillIdempotencyKey({
		userId: input.userId,
		month: input.month,
		refillNumber: input.refillNumber,
	})
	const chargeInput = {
		customerId: input.customerId,
		paymentMethodId: input.paymentMethodId,
		amountCents: input.amountCents,
		description: 'Kody credits auto-refill',
	}
	const reconciled = yield* tryFindUnledgeredSucceededAutoRefillPaymentIntent({
		env: input.env,
		db: input.db,
		customerId: input.customerId,
		orgId: input.userId,
	})
	if (reconciled) return reconciled

	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				return yield* createOffSessionPaymentIntent(input.env, {
					...chargeInput,
					idempotencyKey,
					metadata: {
						[creditAutoRefillMetadataKey]: '1',
						...buildOrgBillingMetadata(input.userId),
					},
				})
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			if (!(error instanceof StripeApiError)) return yield* Effect.fail(error)
			if (!isStripeIdempotencyParameterMismatchError(error))
				return yield* Effect.fail(error)
			// The key is already bound to an intent created with other parameters
			// (e.g. different metadata before a deploy). Heal from the list instead.
			const fromList = yield* tryFindUnledgeredSucceededAutoRefillPaymentIntent(
				{
					env: input.env,
					db: input.db,
					customerId: input.customerId,
					orgId: input.userId,
				},
			)
			if (fromList) return fromList
			return yield* Effect.fail(error)
		} else {
			return attempt.success
		}
	}
})

/**
 * Charge one auto-refill when the wallet is at or under its threshold.
 * Callers only invoke this for wallet-eligible Pro accounts. The Stripe
 * idempotency key is per (user, month, refill number), so a retried lane
 * cannot charge the same refill twice.
 */
export const runCreditAutoRefill = Effect.fn(
	'credit-auto-refill.runCreditAutoRefill',
)(function* (input: {
	env: Env
	userId: string
	email: string
	stripeCustomerId: string | null
	now: Date
}): Effect.fn.Return<CreditAutoRefillOutcome, unknown> {
	const db = input.env.APP_DB
	const month = utcMonthKey(input.now)
	const wallet = yield* readCreditWallet(db, input.userId)
	if (!wallet.autoRefill.enabled) return 'skipped'
	const refilledThisMonthCents = yield* sumCreditAutoRefillCents({
		db,
		userId: input.userId,
		month,
	})
	const customerId = input.stripeCustomerId?.trim() || null
	const decision = decideCreditAutoRefill({
		settings: wallet.autoRefill,
		balanceMicroUsd: wallet.balanceMicroUsd,
		refilledThisMonthCents,
		hasPaymentMethod: Boolean(wallet.autoRefillPaymentMethodId && customerId),
		lastFailedAt: wallet.autoRefillFailedAt,
		now: input.now,
	})
	switch (decision.action) {
		case 'skip':
			return 'skipped'
		case 'cap_reached':
			if (wallet.notify.monthlyCap) {
				yield* sendToOrgBillingRecipients({
					db,
					orgId: input.userId,
					sendOne: (target) =>
						runEdge(
							Effect.fn('credit-auto-refill.sendOne')(function* (
								recipient: typeof target,
							) {
								yield* legacy(
									'credit-auto-refill.sendOne.sendCreditMonthlyCapEmail',
									() =>
										sendCreditMonthlyCapEmail({
											env: input.env,
											email: recipient.email,
											userId: recipient.userId,
											month,
										}),
								)
							})(target),
						),
				}).pipe(
					Effect.catch((failure) =>
						Effect.gen(function* () {
							yield* Effect.void
							const error =
								failure instanceof OutboundCallError
									? outboundCause(failure)
									: failure

							console.warn('credit-monthly-cap-email-failed', error)
						}),
					),
				)
			}
			return 'cap_reached'
		case 'charge':
			break
		default: {
			const exhaustive: never = decision
			return yield* Effect.fail(
				new Error(`Unknown auto-refill decision: ${String(exhaustive)}`),
			)
		}
	}
	if (!isBillingConfigured(input.env) || !customerId) return 'skipped'
	const paymentMethodId = wallet.autoRefillPaymentMethodId
	if (!paymentMethodId) return 'skipped'
	const refillNumber =
		(yield* countCreditAutoRefills({ db, userId: input.userId, month })) + 1
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				const intent = yield* createAutoRefillPaymentIntent({
					env: input.env,
					db,
					customerId,
					paymentMethodId,
					userId: input.userId,
					month,
					refillNumber,
					amountCents: decision.amountCents,
				})
				return yield* applySucceededAutoRefillPaymentIntent({
					env: input.env,
					db,
					userId: input.userId,
					intent,
					notifyAutoRefilled: wallet.notify.autoRefilled,
					now: input.now,
				})
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			if (!(error instanceof StripeApiError)) return yield* Effect.fail(error)
			console.error('credit_auto_refill_failed', {
				status: error.status,
				code: error.code,
			})
			yield* markCreditAutoRefillFailed({
				db,
				userId: input.userId,
				now: input.now,
			})
			return 'failed'
		} else {
			return attempt.success
		}
	}
})
