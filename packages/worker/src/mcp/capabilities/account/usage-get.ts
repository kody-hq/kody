import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpUser,
	requireMcpRequest,
} from '#mcp/capabilities/meta/require-user.ts'
import { emptyCapabilityInputSchema } from '#mcp/capabilities/types.ts'
import { isUnlimitedLimit, planNames } from '#universal/plans.ts'
import {
	computeOverageUsageWarningRows,
	readAccountComputeOverage,
	toComputeOverageUsageRows,
} from '#worker/billing/compute-overage-account.ts'
import { getUserEntitlement } from '#worker/entitlements/service.ts'
import { readEntitlementUsageSnapshot } from '#worker/entitlements/usage-snapshot.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'

const usageWeekWindowSchema = z.object({
	current: z.number().int().nonnegative(),
	limit: z.number().int().nonnegative(),
	percent: z.number().nullable(),
	overEightyPercent: z.boolean(),
})

const usageStorageByKindSchema = z.object({
	kind: z.enum(['package', 'job', 'execute', 'repo_session', 'unknown']),
	label: z.string(),
	bytes: z.number().int().nonnegative(),
	count: z.number().int().nonnegative(),
})

const usageResourceSchema = z.object({
	resource: z.string(),
	label: z.string(),
	group: z.enum(['monthly', 'daily', 'counts', 'storage', 'limits']),
	kind: z.enum(['counter', 'per_unit_max']),
	whatCounts: z.string(),
	howToReduce: z.string(),
	current: z.number().int().nonnegative(),
	limit: z.number().int().nonnegative().nullable(),
	percent: z.number().nullable(),
	overEightyPercent: z.boolean(),
	mechanic: z.string().optional(),
	week: usageWeekWindowSchema.optional(),
	/** Inventoried durable buckets by kind (no raw storage ids). */
	storageByKind: z.array(usageStorageByKindSchema).optional(),
})

export const usageGetCapability = defineDomainCapability(
	capabilityDomainNames.account,
	{
		name: 'usageGet',
		contextRuns: 'allow',
		orgPermission: 'billing:read',
		description:
			'Read usage for the connected org. Activity counters with no quota have null limit and percent. Includes applicable weekly windows, current consumption and guidance for reducing usage.',
		keywords: [
			'account',
			'usage',
			'quota',
			'limits',
			'entitlements',
			'plan',
			'execute',
			'unique worker-days',
			'rows read',
			'cpu time',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: emptyCapabilityInputSchema,
		outputSchema: z.object({
			plan: z.enum(planNames),
			/** UTC day for daily-rate counters (YYYY-MM-DD). */
			day: z.string(),
			/** UTC Monday that starts the week for execute/outbound weekly windows. */
			weekStart: z.string(),
			resources: z.array(usageResourceSchema),
			warnings: z.array(usageResourceSchema),
		}),
		async handler(_args, ctx) {
			requireMcpUser(ctx.callerContext)
			const db = ctx.env.APP_DB
			const ownerId = requireMcpRequest(ctx.callerContext).org.id
			const entitlement = await getUserEntitlement(db, {
				userId: ownerId,
				email: entitlementEmailForOwner(ctx.callerContext, ownerId),
			})
			const [snapshot, computeOverage] = await Promise.all([
				readEntitlementUsageSnapshot({
					db,
					env: ctx.env,
					usageUserId: ownerId,
					entitlement,
				}),
				readAccountComputeOverage({
					db,
					stableUserId: ownerId,
					plan: entitlement.plan,
					ladder: entitlement.ladder,
					creditWallet: entitlement.creditWallet,
					limitOverrides: entitlement.limitOverrides,
					now: new Date(),
				}),
			])
			const mapRow = (row: {
				resource: string
				label: string
				group: 'monthly' | 'daily' | 'counts' | 'storage' | 'limits'
				kind: 'counter' | 'per_unit_max'
				whatCounts: string
				howToReduce: string
				current: number
				limit: number
				percentOfLimit: number | null
				overEightyPercent: boolean
				week?: {
					current: number
					limit: number
					percentOfLimit: number | null
					overEightyPercent: boolean
				}
				storageByKind?: Array<{
					kind: 'package' | 'job' | 'execute' | 'repo_session' | 'unknown'
					label: string
					bytes: number
					count: number
				}>
			}) => ({
				resource: row.resource,
				label: row.label,
				group: row.group,
				kind: row.kind,
				whatCounts: row.whatCounts,
				howToReduce: row.howToReduce,
				current: row.current,
				limit: isUnlimitedLimit(row.limit) ? null : row.limit,
				percent: row.percentOfLimit,
				overEightyPercent: row.overEightyPercent,
				...(row.week
					? {
							week: {
								current: row.week.current,
								limit: row.week.limit,
								percent: row.week.percentOfLimit,
								overEightyPercent: row.week.overEightyPercent,
							},
						}
					: {}),
				...(row.storageByKind ? { storageByKind: row.storageByKind } : {}),
			})
			const computeRows = toComputeOverageUsageRows(computeOverage)
			return {
				plan: snapshot.plan,
				day: snapshot.today,
				weekStart: snapshot.weekStart,
				resources: [
					...computeRows.map(mapRow),
					...snapshot.resources.map(mapRow),
				],
				warnings: [
					...computeOverageUsageWarningRows(computeOverage).map(mapRow),
					...snapshot.warnings.map(mapRow),
				],
			}
		},
	},
)
