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
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { startWebsiteCheckout } =
			await import('../../src/app/handlers/org-billing.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await startWebsiteCheckout({
						...context,
						orgSlug: data.orgSlug,
						body: data,
					}),
				),
		)
	})
/**
 * The checkout link page's confirm button. Every check from the page runs
 * again here, as whoever is signed in now, before a Stripe Checkout Session
 * is created.
 */
export const startCheckoutFromLink = createServerFn({ method: 'POST' })
	.validator(orgInput.extend({ interval: z.enum(['month', 'year']) }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { startWebsiteCheckout } =
			await import('../../src/app/handlers/org-billing.ts')
		const { evaluateCheckoutLinkForSession } =
			await import('../../src/billing/checkout-link.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) => {
				const decision = await evaluateCheckoutLinkForSession({
					env: context.env,
					person: context.user.mcpUser,
					org: data.orgSlug,
					plan: 'pro',
					interval: data.interval,
					baseUrl: context.request.url,
					now: new Date(),
				})
				if (!decision.ok) throw new Error(decision.reason)
				const result = requireOperationResult(
					await startWebsiteCheckout({
						...context,
						orgSlug: data.orgSlug,
						body: { plan: 'pro', interval: data.interval },
						newSubscriptionOnly: true,
					}),
				)
				return { url: result.url }
			},
		)
	})
export const addReferrer = createServerFn({ method: 'POST' })
	.validator(orgInput.extend({ referrer: z.string().max(256) }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { attachWebsiteReferral } =
			await import('../../src/app/handlers/org-billing.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await attachWebsiteReferral({
						...context,
						orgSlug: data.orgSlug,
						body: data,
					}),
				),
		)
	})
export const startCreditTopUp = createServerFn({ method: 'POST' })
	.validator(
		orgInput.extend({
			amountCents: z.number(),
			checkoutVersion: z.number().int().nonnegative().optional(),
			cancel: z.boolean().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { startWebsiteCreditTopUp } =
			await import('../../src/app/handlers/account-credits.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await startWebsiteCreditTopUp({
						...context,
						orgSlug: data.orgSlug,
						body: data,
					}),
				),
		)
	})
export const saveCreditSettings = createServerFn({ method: 'POST' })
	.validator(creditSettingsInput)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { saveWebsiteCreditSettings } =
			await import('../../src/app/handlers/account-credits.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await saveWebsiteCreditSettings({
						...context,
						orgSlug: data.orgSlug,
						body: data,
					}),
				),
		)
	})
export const sendCancellationFeedback = createServerFn({ method: 'POST' })
	.validator(z.object({ details: z.string().trim().min(1).max(8000) }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { submitWebsiteCancellationFeedback } =
			await import('../../src/app/handlers/org-billing.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation({}, async (context) => {
			const result = await submitWebsiteCancellationFeedback({
				...context,
				body: data,
			})
			if (result.headers) {
				const headers = new Headers(result.headers)
				headers.set('Cache-Control', 'private, no-store')
				return Response.json(result.data, { status: result.status, headers })
			}
			return requireOperationResult(result)
		})
	})
export const openBillingPortal = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug: z.string().min(1) }))
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { openWebsiteBillingPortal } =
			await import('../../src/app/handlers/org-billing.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await openWebsiteBillingPortal({ ...context, ...data }),
				),
		)
	})
const planTransferInput = orgInput.extend({ transferId: z.string().max(64) })
export const startPlanTransfer = createServerFn({ method: 'POST' })
	.validator(
		planTransferInput.extend({
			targetSlug: z.string().min(1).max(64),
			interval: z.enum(['month', 'year']),
		}),
	)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { startWebsitePlanTransfer } =
			await import('../../src/app/handlers/plan-transfer.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await startWebsitePlanTransfer({
						...context,
						orgSlug: data.orgSlug,
						body: data,
					}),
				),
		)
	})
export const retryPlanTransfer = createServerFn({ method: 'POST' })
	.validator(planTransferInput)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { retryWebsitePlanTransfer } =
			await import('../../src/app/handlers/plan-transfer.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await retryWebsitePlanTransfer({
						...context,
						orgSlug: data.orgSlug,
						body: data,
					}),
				),
		)
	})
export const cancelPlanTransfer = createServerFn({ method: 'POST' })
	.validator(planTransferInput)
	.handler(async ({ data }) => {
		const { withWebsiteMutation } = await import('./mutation-context.ts')
		const { cancelWebsitePlanTransfer } =
			await import('../../src/app/handlers/plan-transfer.ts')
		const { requireOperationResult } =
			await import('../../src/app/operation-result.ts')
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug } },
			async (context) =>
				requireOperationResult(
					await cancelWebsitePlanTransfer({
						...context,
						orgSlug: data.orgSlug,
						body: data,
					}),
				),
		)
	})
