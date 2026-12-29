import { z } from 'zod'
import { freePlanMigrationPage } from '#worker/billing/free-plan-migration.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const totals = z.object({
	subscriptionRefundCents: z.number().int(),
	paidRefundCents: z.number().int(),
	houseMicroUsd: z.number().int(),
	ledgerEntries: z.number().int(),
})

export const adminFreePlanMigrationCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminFreePlanMigration',
		contextRuns: 'deny',
		destructive: true,
		description:
			'Preview one page of the paid to Free migration. Scan subscriptions first, then wallets, passing next as after until null for each phase. Dry run by default. Execution cancels subscriptions, refunds unused payments, clears wallets and moves orgs to Free. Requires execute and explicit confirmation.',
		keywords: ['admin', 'billing', 'migration', 'refund', 'free'],
		inputSchema: z.object({
			phase: z.enum(['subscriptions', 'wallets']),
			after: z.string().min(1).max(255).optional(),
			execute: z.boolean().default(false),
			confirm: z.literal('migrate-paid-to-free').optional(),
		}),
		outputSchema: z.object({
			execute: z.boolean(),
			next: z.string().nullable(),
			totals,
			rows: z.array(
				totals.extend({
					blocker: z.string().optional(),
					orgId: z.string().nullable(),
					customer: z.string().nullable(),
					subscription: z.string().nullable(),
					balanceMicroUsd: z.number().int(),
				}),
			),
		}),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminFreePlanMigration',
				() => freePlanMigrationPage(ctx.env, args),
				{
					successReason: (result) =>
						JSON.stringify({
							phase: args.phase,
							execute: result.execute,
							...result.totals,
						}),
				},
			)
		},
	},
)
