import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireInteractiveMcpCaller } from '#mcp/capabilities/meta/require-interactive-caller.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import {
	checkoutLinkPath,
	evaluateCheckoutLink,
} from '#worker/billing/checkout-link.ts'

const runtimeCallerErrorMessage =
	'billingCheckoutLink runs for a person or their agent. Call it from an interactive MCP session, execute, the Open API, or the kody CLI. Package app and job code cannot call it.'

export const billingCheckoutLinkCapability = defineDomainCapability(
	capabilityDomainNames.account,
	{
		name: 'billingCheckoutLink',
		contextRuns: 'deny',
		// The handler checks `billing:write` itself so a caller without it gets
		// a plain reason in the result instead of a permission error.
		orgPermission: 'none',
		description:
			'Hand the person a kody.codes link to start Pro checkout; never pay for them. Kody checks sign-in and billing access, then redirects to Stripe. No charge until the person finishes. Trials without subscriptions can check out. To enter a promo code, start checkout from the billing page. Paid orgs use billingManageLink. Connect to a new orgCreate org first. Invalid org, access, plan or interval returns ok: false with a reason.',
		keywords: [
			'billing',
			'checkout',
			'checkout link',
			'upgrade',
			'subscribe',
			'pro',
			'plan',
			'coupon',
			'promo',
			'discount',
			'sale',
			'pay',
			'purchase',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			org: z
				.string()
				.optional()
				.describe(
					'Handle of the organization to upgrade, with or without @. Defaults to the organization this connection works for, and must be that organization.',
				),
			plan: z
				.string()
				.optional()
				.describe('The plan to buy. Only "pro" is sold at checkout (default).'),
			interval: z
				.string()
				.optional()
				.describe(
					'"month" (default) or "year". Legacy links that pass a promo code as the interval use "month".',
				),
			promoCode: z
				.string()
				.optional()
				.describe(
					'Legacy input. Codes are left out with a note and the link still works. Enter a promo code on the billing page instead.',
				),
		}),
		outputSchema: z.discriminatedUnion('ok', [
			z.object({
				ok: z.literal(true),
				url: z
					.string()
					.describe(
						'The kody.codes link to give the person. It does not expire and is safe to forward: every check runs again for whoever opens it.',
					),
				org: z.string(),
				plan: z.literal('pro'),
				interval: z.enum(['month', 'year']),
				offer: z
					.object({
						applies: z.boolean(),
						message: z
							.string()
							.describe(
								'The sale price the person will get, or why the sale price will not apply to them.',
							),
					})
					.nullable()
					.describe('Retained for compatibility. Always null.'),
				note: z
					.string()
					.optional()
					.describe(
						'Present when the promo code you passed could not be applied. The link still works.',
					),
				message: z.string().describe('What to tell the person.'),
			}),
			z.object({
				ok: z.literal(false),
				reason: z
					.string()
					.describe('Why checkout does not apply, in plain words.'),
			}),
		]),
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			requireInteractiveMcpCaller(ctx.callerContext, runtimeCallerErrorMessage)
			const decision = await evaluateCheckoutLink({
				env: ctx.env,
				userId: user.userId,
				requestForOrg: (binding) =>
					binding.org.id === request.org.id ? request : null,
				org: args.org ?? request.org.slug,
				plan: args.plan ?? 'pro',
				interval: args.interval ?? 'month',
				promoCode: args.promoCode,
				baseUrl: ctx.callerContext.baseUrl,
				now: new Date(),
			})
			if (!decision.ok) {
				return {
					ok: false as const,
					reason: decision.paidPlan
						? `${decision.reason} Use billingManageLink when the person needs that page.`
						: decision.reason,
				}
			}
			const url = new URL(
				checkoutLinkPath({
					orgSlug: decision.org.slug,
					interval: decision.interval,
				}),
				ctx.callerContext.baseUrl,
			).toString()
			return {
				ok: true as const,
				url,
				org: decision.org.slug,
				plan: decision.plan,
				interval: decision.interval,
				offer: null,
				...(decision.codeNote ? { note: decision.codeNote } : {}),
				message: [
					`Open this link to check out Pro for @${decision.org.slug}. You sign in, confirm, and pay on Stripe.`,
					decision.codeNote,
				]
					.filter(Boolean)
					.join(' '),
			}
		},
	},
)
