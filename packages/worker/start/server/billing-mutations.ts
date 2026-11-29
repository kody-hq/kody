// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
const orgInput = z.object({ orgSlug: z.string().min(1) })
const creditSettingsInput = orgInput.extend({
	autoRefill: z.object({
		enabled: z.boolean(),
		thresholdCents: z.number().nullable(),
		amountCents: z.number().nullable(),
		monthlyCapCents: z.number().nullable(),
	}),
	notify: z.object({
		autoRefilled: z.boolean(),
		monthlyCap: z.boolean(),
		lowBalance: z.boolean(),
	}),
})
export const startCheckout = createServerFn({ method: 'POST' })
	.validator(
		orgInput.extend({
			plan: z.literal('pro'),
			interval: z.enum(['month', 'year']),
			promoCode: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { startWebsiteCheckout } = yield* loadServerModule(
					'../../src/app/handlers/org-billing.ts',
					() => import('../../src/app/handlers/org-billing.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('startWebsiteCheckout', () =>
									startWebsiteCheckout({
										...context,
										orgSlug: data.orgSlug,
										body: data,
									}),
								),
							)
						}),
				)
			}),
		),
	)
/**
 * The checkout link page's confirm button. Every check from the page runs
 * again here, as whoever is signed in now, before a Stripe Checkout Session
 * is created.
 */
export const startCheckoutFromLink = createServerFn({ method: 'POST' })
	.validator(orgInput.extend({ interval: z.enum(['month', 'year']) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { startWebsiteCheckout } = yield* loadServerModule(
					'../../src/app/handlers/org-billing.ts',
					() => import('../../src/app/handlers/org-billing.ts'),
				)
				const { evaluateCheckoutLinkForSession } = yield* loadServerModule(
					'../../src/billing/checkout-link.ts',
					() => import('../../src/billing/checkout-link.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							const decision = yield* Effect.gen(function* () {
								const effectValue1 = yield* Clock.currentTimeMillis
								return yield* legacy('evaluateCheckoutLinkForSession', () =>
									evaluateCheckoutLinkForSession({
										env: context.env,
										person: context.user.mcpUser,
										org: data.orgSlug,
										plan: 'pro',
										interval: data.interval,
										baseUrl: context.request.url,
										now: new Date(effectValue1),
									}),
								)
							})
							if (!decision.ok)
								return yield* Effect.fail(new Error(decision.reason))
							const result = requireOperationResult(
								yield* legacy('startWebsiteCheckout', () =>
									startWebsiteCheckout({
										...context,
										orgSlug: data.orgSlug,
										body: { plan: 'pro', interval: data.interval },
										newSubscriptionOnly: true,
									}),
								),
							)
							return { url: result.url }
						}),
				)
			}),
		),
	)
export const addReferrer = createServerFn({ method: 'POST' })
	.validator(orgInput.extend({ referrer: z.string().max(256) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { attachWebsiteReferral } = yield* loadServerModule(
					'../../src/app/handlers/org-billing.ts',
					() => import('../../src/app/handlers/org-billing.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('attachWebsiteReferral', () =>
									attachWebsiteReferral({
										...context,
										orgSlug: data.orgSlug,
										body: data,
									}),
								),
							)
						}),
				)
			}),
		),
	)
export const startCreditTopUp = createServerFn({ method: 'POST' })
	.validator(orgInput.extend({ amountCents: z.number() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { startWebsiteCreditTopUp } = yield* loadServerModule(
					'../../src/app/handlers/account-credits.ts',
					() => import('../../src/app/handlers/account-credits.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('startWebsiteCreditTopUp', () =>
									startWebsiteCreditTopUp({
										...context,
										orgSlug: data.orgSlug,
										body: data,
									}),
								),
							)
						}),
				)
			}),
		),
	)
export const saveCreditSettings = createServerFn({ method: 'POST' })
	.validator(creditSettingsInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { saveWebsiteCreditSettings } = yield* loadServerModule(
					'../../src/app/handlers/account-credits.ts',
					() => import('../../src/app/handlers/account-credits.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('saveWebsiteCreditSettings', () =>
									saveWebsiteCreditSettings({
										...context,
										orgSlug: data.orgSlug,
										body: data,
									}),
								),
							)
						}),
				)
			}),
		),
	)
export const sendCancellationFeedback = createServerFn({ method: 'POST' })
	.validator(z.object({ details: z.string().trim().min(1).max(8000) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { submitWebsiteCancellationFeedback } = yield* loadServerModule(
					'../../src/app/handlers/org-billing.ts',
					() => import('../../src/app/handlers/org-billing.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('submitWebsiteCancellationFeedback', () =>
								submitWebsiteCancellationFeedback({ ...context, body: data }),
							),
						)
					}),
				)
			}),
		),
	)
export const openBillingPortal = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { openWebsiteBillingPortal } = yield* loadServerModule(
					'../../src/app/handlers/org-billing.ts',
					() => import('../../src/app/handlers/org-billing.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('openWebsiteBillingPortal', () =>
									openWebsiteBillingPortal({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
const planTransferInput = orgInput.extend({ transferId: z.string().max(64) })
export const startPlanTransfer = createServerFn({ method: 'POST' })
	.validator(
		planTransferInput.extend({
			targetSlug: z.string().min(1).max(64),
			interval: z.enum(['month', 'year']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { startWebsitePlanTransfer } = yield* loadServerModule(
					'../../src/app/handlers/plan-transfer.ts',
					() => import('../../src/app/handlers/plan-transfer.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('startWebsitePlanTransfer', () =>
									startWebsitePlanTransfer({
										...context,
										orgSlug: data.orgSlug,
										body: data,
									}),
								),
							)
						}),
				)
			}),
		),
	)
export const retryPlanTransfer = createServerFn({ method: 'POST' })
	.validator(planTransferInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { retryWebsitePlanTransfer } = yield* loadServerModule(
					'../../src/app/handlers/plan-transfer.ts',
					() => import('../../src/app/handlers/plan-transfer.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('retryWebsitePlanTransfer', () =>
									retryWebsitePlanTransfer({
										...context,
										orgSlug: data.orgSlug,
										body: data,
									}),
								),
							)
						}),
				)
			}),
		),
	)
export const cancelPlanTransfer = createServerFn({ method: 'POST' })
	.validator(planTransferInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { cancelWebsitePlanTransfer } = yield* loadServerModule(
					'../../src/app/handlers/plan-transfer.ts',
					() => import('../../src/app/handlers/plan-transfer.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('cancelWebsitePlanTransfer', () =>
									cancelWebsitePlanTransfer({
										...context,
										orgSlug: data.orgSlug,
										body: data,
									}),
								),
							)
						}),
				)
			}),
		),
	)
