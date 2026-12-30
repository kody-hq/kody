import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const requestSubscriptionSwitch = createServerFn({ method: 'POST' })
	.validator(
		z.discriminatedUnion('action', [
			z.object({ orgSlug: z.string().min(1), action: z.literal('preview') }),
			z.object({
				orgSlug: z.string().min(1),
				action: z.literal('confirm'),
				quoteId: z.string().uuid(),
			}),
		]),
	)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteMutation },
			{ resolveOrgBillingAccess },
			{ switchSubscription },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('../../src/app/handlers/org-billing.ts'),
			import('../../src/billing/subscription-switch.ts'),
		])
		return withWebsiteMutation(
			{ scope: { orgSlug: data.orgSlug, requireMembership: true } },
			async (context) => {
				const access = await resolveOrgBillingAccess({
					...context,
					orgSlug: data.orgSlug,
					permission: 'billing:write',
				})
				if (!access.ok) throw new Error(access.error)
				return switchSubscription(
					{
						env: context.env,
						orgId: access.org.id,
						actorUserId: context.user.mcpUser.userId,
					},
					data.action === 'confirm' ? data.quoteId : undefined,
				)
			},
		)
	})
