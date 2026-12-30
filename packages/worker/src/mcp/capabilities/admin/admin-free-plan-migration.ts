import { z } from 'zod'
import { freePlanMigrationPage } from '#worker/billing/free-plan-migration.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const totals = z.object({
	subscriptionRefundCents: z.number().int(),
	paidRefundCents: z.number().int(),
	houseMicroUsd: z.number().int(),
	ledgerEntries: z.number().int(),
})

export const migrationPreviewInput = z.object({
	phase: z.enum(['subscriptions', 'wallets']),
	after: z.string().min(1).max(255).optional(),
	execute: z.literal(false).default(false),
	confirm: z.never().optional(),
})

export const adminFreePlanMigrationCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminFreePlanMigration',
		contextRuns: 'deny',
		description:
			'Dry run only. Preview subscription and wallet values one page at a time. Pass next as after until null for each phase. Only an organization owner can switch an individual subscription from billing settings.',
		keywords: ['admin', 'billing', 'migration', 'refund', 'free'],
		inputSchema: migrationPreviewInput,
		outputSchema: z.object({
			execute: z.literal(false),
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
