import { z } from 'zod'
import {
	monthlySafetyCapMeters,
	monthlySafetyCapThresholds,
	type MonthlySafetyCapThreshold,
} from '#universal/monthly-safety-caps.ts'
import { resolveAdminOrgTarget } from '#worker/admin/org-limit-overrides.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	acknowledgeMonthlySafetyCapCrossings,
	listMonthlySafetyCapCrossings,
	listMonthlySafetyCapHeavyOrgs,
	readOrgMonthlySafetyCapUtilization,
	type OrgMonthlySafetyCapUtilization,
} from '#worker/usage/monthly-safety-cap-crossings.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminCapabilityAccess,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import { adminOrgTargetSchema } from './org-limit-override-shared.ts'

const meterSchema = z.enum(monthlySafetyCapMeters)

const thresholdSchema = z.union(
	monthlySafetyCapThresholds.map((threshold) => z.literal(threshold)) as [
		z.ZodLiteral<25>,
		z.ZodLiteral<50>,
		z.ZodLiteral<75>,
		z.ZodLiteral<100>,
	],
)

const monthSchema = z
	.string()
	.regex(/^\d{4}-(0[1-9]|1[0-2])$/)
	.describe('UTC month, for example "2026-12".')

const orgSchema = z.object({
	id: z.string(),
	slug: z.string().nullable().describe('Null when the org no longer exists.'),
})

const meterUtilizationSchema = z.object({
	meter: meterSchema,
	label: z.string(),
	unit: z.string(),
	current: z.number().nonnegative(),
	cap: z.number().nonnegative(),
	percentOfCap: z
		.number()
		.nonnegative()
		.describe('Percent of the cap used, to one decimal. Can pass 100.'),
	reached: z.boolean().describe('True when new compute is hard-stopped.'),
	crossedThresholds: z.array(thresholdSchema),
})

const orgUtilizationSchema = z.object({
	org: orgSchema,
	month: monthSchema,
	resetAt: z.string().describe('ISO instant every meter resets.'),
	highestPercentOfCap: z.number().nonnegative(),
	highestMeter: meterSchema,
	trackedCostCents: z.number().nonnegative(),
	meters: z.array(meterUtilizationSchema),
})

async function readOrgSlugs(
	db: D1Database,
	orgIds: ReadonlyArray<string>,
): Promise<Map<string, string>> {
	const slugs = new Map<string, string>()
	const unique = [...new Set(orgIds)]
	for (let index = 0; index < unique.length; index += 50) {
		const chunk = unique.slice(index, index + 50)
		const rows = await db
			.prepare(
				`SELECT id, slug FROM orgs
				 WHERE id IN (${chunk.map(() => '?').join(', ')})${andLiveDeletedAtSql()}`,
			)
			.bind(...chunk)
			.all<{ id: string; slug: string }>()
		for (const row of rows.results ?? []) slugs.set(row.id, row.slug)
	}
	return slugs
}

function nextMonthStart(month: string): string {
	const [year, monthNumber] = month.split('-').map(Number)
	return new Date(Date.UTC(year ?? 0, monthNumber ?? 1, 1)).toISOString()
}

function toOrgOutput(
	entry: OrgMonthlySafetyCapUtilization,
	slugs: Map<string, string>,
) {
	return {
		org: { id: entry.orgId, slug: slugs.get(entry.orgId) ?? null },
		month: entry.month,
		resetAt: nextMonthStart(entry.month),
		highestPercentOfCap: entry.highestPercentOfCap,
		highestMeter: entry.highestMeter,
		trackedCostCents: entry.trackedCostCents,
		meters: entry.meters,
	}
}

export const adminMonthlySafetyCapUtilizationCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminMonthlySafetyCapUtilization',
		contextRuns: 'deny',
		description:
			'Read one org\'s current-month usage against every monthly safety cap (tracked cost, worker-compute days, Dynamic Worker CPU, customer code CPU, Durable Object duration, rows read, platform rows read, executes, job runs, package exports, outbound fetches). Caps include any admin override. Usage comes from the hourly rollups. Raise a cap with adminOrgLimitOverridesSet and a "*_safety_cap_per_month" key. Admin-only; never returns user content.',
		keywords: [
			'admin',
			'safety cap',
			'monthly cap',
			'utilization',
			'usage',
			'hard stop',
			'org',
		],
		inputSchema: adminOrgTargetSchema,
		outputSchema: z.object({ utilization: orgUtilizationSchema }),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminMonthlySafetyCapUtilization',
				async () => {
					const org = await resolveAdminOrgTarget(ctx.env.APP_DB, {
						orgId: args.orgId,
						org: args.org,
					})
					const [entry] = await readOrgMonthlySafetyCapUtilization({
						db: ctx.env.APP_DB,
						orgIds: [org.id],
						now: new Date(),
					})
					if (!entry) throw new Error('Utilization was not resolved.')
					return {
						utilization: toOrgOutput(entry, new Map([[org.id, org.slug]])),
					}
				},
			)
		},
	})

export const adminMonthlySafetyCapHeavyOrgsCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminMonthlySafetyCapHeavyOrgs',
		contextRuns: 'deny',
		description:
			'List the orgs using the most of their monthly safety caps this month, ranked by highest percent of any cap or by tracked cost, with every meter for each. Only orgs at 25% or more of some cap are ranked. Use it to reach out before an org is hard-stopped at 100%. Admin-only; never returns user content.',
		keywords: [
			'admin',
			'safety cap',
			'heavy users',
			'top orgs',
			'tracked cost',
			'utilization',
			'digest',
		],
		inputSchema: z.object({
			rankBy: z
				.enum(['cap_percent', 'tracked_cost'])
				.default('cap_percent')
				.describe('Sort by highest percent of any cap, or by tracked cost.'),
			limit: z.number().int().min(1).max(100).default(5),
		}),
		outputSchema: z.object({
			month: monthSchema,
			orgs: z.array(orgUtilizationSchema),
		}),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminMonthlySafetyCapHeavyOrgs',
				async () => {
					const now = new Date()
					const orgs = await listMonthlySafetyCapHeavyOrgs({
						db: ctx.env.APP_DB,
						now,
						rankBy: args.rankBy,
						limit: args.limit,
					})
					const slugs = await readOrgSlugs(
						ctx.env.APP_DB,
						orgs.map((entry) => entry.orgId),
					)
					return {
						month: now.toISOString().slice(0, 7),
						orgs: orgs.map((entry) => toOrgOutput(entry, slugs)),
					}
				},
			)
		},
	},
)

const crossingSchema = z.object({
	id: z
		.number()
		.int()
		.describe('Increasing id. Pass the last one back as afterId.'),
	org: orgSchema,
	meter: meterSchema,
	label: z.string(),
	threshold: thresholdSchema,
	month: monthSchema,
	usage: z.number().nonnegative().describe('Usage when first recorded.'),
	cap: z.number().nonnegative(),
	crossedAt: z.string(),
	acknowledgedAt: z.string().nullable(),
})

export const adminMonthlySafetyCapCrossingsListCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminMonthlySafetyCapCrossingsList',
		contextRuns: 'deny',
		description:
			'List monthly safety cap threshold crossings: the first time an org passed 25, 50, 75, or 100 percent of a meter in a UTC month. Each (org, meter, threshold, month) is recorded once, after the hourly usage rollup. To alert without repeats, either page with afterId (ids only increase) or read unacknowledged rows and call adminMonthlySafetyCapCrossingsAcknowledge. Admin-only; never returns user content.',
		keywords: [
			'admin',
			'safety cap',
			'threshold',
			'crossing',
			'alert',
			'cursor',
			'acknowledge',
		],
		inputSchema: z.object({
			month: monthSchema.optional().describe('Omit for every month.'),
			minThreshold: thresholdSchema
				.default(25)
				.describe('Lowest threshold to return, for example 75.'),
			afterId: z
				.number()
				.int()
				.min(0)
				.default(0)
				.describe('Return crossings with a larger id.'),
			includeAcknowledged: z.boolean().default(false),
			limit: z.number().int().min(1).max(500).default(100),
		}),
		outputSchema: z.object({
			crossings: z.array(crossingSchema),
			nextAfterId: z
				.number()
				.int()
				.nullable()
				.describe('Cursor for the next page. Null when this page is the end.'),
		}),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminMonthlySafetyCapCrossingsList',
				async () => {
					const crossings = await listMonthlySafetyCapCrossings({
						db: ctx.env.APP_DB,
						month: args.month,
						minThreshold: args.minThreshold as MonthlySafetyCapThreshold,
						afterId: args.afterId,
						includeAcknowledged: args.includeAcknowledged,
						limit: args.limit,
					})
					const slugs = await readOrgSlugs(
						ctx.env.APP_DB,
						crossings.map((crossing) => crossing.orgId),
					)
					return {
						crossings: crossings.map(({ orgId, ...crossing }) => ({
							...crossing,
							org: { id: orgId, slug: slugs.get(orgId) ?? null },
						})),
						nextAfterId:
							crossings.length === args.limit
								? (crossings.at(-1)?.id ?? null)
								: null,
					}
				},
			)
		},
	})

export const adminMonthlySafetyCapCrossingsAcknowledgeCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		idempotent: true,
		name: 'adminMonthlySafetyCapCrossingsAcknowledge',
		contextRuns: 'deny',
		description:
			'Mark monthly safety cap threshold crossings as handled so adminMonthlySafetyCapCrossingsList stops returning them by default. Safe to repeat: an already acknowledged crossing keeps its first time. Changes no cap and no usage.',
		keywords: ['admin', 'safety cap', 'crossing', 'acknowledge', 'alert'],
		inputSchema: z.object({
			ids: z
				.array(z.number().int().min(1))
				.min(1)
				.max(500)
				.describe('Crossing ids from adminMonthlySafetyCapCrossingsList.'),
		}),
		outputSchema: z.object({
			acknowledged: z
				.number()
				.int()
				.describe('Crossings newly acknowledged by this call.'),
		}),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminMonthlySafetyCapCrossingsAcknowledge',
				async () =>
					await acknowledgeMonthlySafetyCapCrossings({
						db: ctx.env.APP_DB,
						ids: args.ids,
						now: new Date(),
					}),
				{ successReason: (result) => `acknowledged=${result.acknowledged}` },
			)
		},
	})
