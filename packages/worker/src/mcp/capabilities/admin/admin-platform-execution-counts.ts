import { z } from 'zod'
import {
	readPlatformExecutionCountsSnapshot,
	refreshPlatformExecutionCountsSnapshot,
	viewPlatformExecutionCountsSnapshot,
} from '#worker/admin/platform-execution-counts-snapshot.ts'
import { durableExecutionCountSurfaces } from '#worker/run-records/execution-counts.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const utcDateOrMonthPattern = /^\d{4}-\d{2}(-\d{2})?$/

const executionCountTotalsSchema = z.object({
	total: z.number().int().nonnegative(),
	success: z.number().int().nonnegative(),
	error: z.number().int().nonnegative(),
	totalDurationMs: z.number().int().nonnegative(),
})

const locationKindBreakdownSchema = z.object({
	cloud: executionCountTotalsSchema,
	context: executionCountTotalsSchema,
	local: executionCountTotalsSchema,
})

const executionCountBucketSchema = executionCountTotalsSchema.extend({
	bucket: z.string(),
	bySurface: z.record(z.string(), executionCountTotalsSchema),
	byLocationKind: locationKindBreakdownSchema,
})

const inputSchema = z.object({
	granularity: z
		.enum(['day', 'month'])
		.optional()
		.describe(
			'Bucket granularity ("day" covers up to 90 days; "month" covers up to 24 months). Defaults to "day".',
		),
	since: z
		.string()
		.regex(utcDateOrMonthPattern, 'Expected YYYY-MM-DD or YYYY-MM.')
		.optional()
		.describe('Optional inclusive UTC lower bound (YYYY-MM-DD or YYYY-MM).'),
	until: z
		.string()
		.regex(utcDateOrMonthPattern, 'Expected YYYY-MM-DD or YYYY-MM.')
		.optional()
		.describe('Optional inclusive UTC upper bound (YYYY-MM-DD or YYYY-MM).'),
	refresh: z
		.boolean()
		.optional()
		.describe(
			'When true, recomputes the platform snapshot live across orgs and updates the cached KV snapshot.',
		),
})

const outputSchema = z.object({
	completeness: z.object({
		orgsAttempted: z.number().int().nonnegative(),
		orgsLoaded: z.number().int().nonnegative(),
		complete: z.boolean(),
		snapshotUpdatedAt: z.string().nullable(),
	}),
	lifetime: executionCountTotalsSchema.extend({
		bySurface: z.record(z.string(), executionCountTotalsSchema),
		byLocationKind: locationKindBreakdownSchema,
	}),
	window: z.object({
		granularity: z.enum(['day', 'month']),
		since: z.string().nullable(),
		until: z.string().nullable(),
		totals: executionCountTotalsSchema,
		buckets: z.array(executionCountBucketSchema),
	}),
	countedSurfaces: z.array(z.enum(durableExecutionCountSurfaces)),
})

export const adminPlatformExecutionCountsCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPlatformExecutionCounts',
		contextRuns: 'deny',
		description:
			'Read content-free platform-wide durable execution totals (lifetime and daily/monthly buckets across cloud, connected machines, and CLI local runs) from the hourly KV snapshot. Exposes only aggregate counts and durations with no per-org, per-user, or machine identifiers. Admin only.',
		keywords: [
			'admin',
			'platform',
			'executions',
			'execution counts',
			'lifetime',
			'totals',
			'connected machine',
			'local',
			'cloud',
			'metrics',
			'counter',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPlatformExecutionCounts',
				async () => {
					const startedAtMs = Date.now()
					let snapshot = args.refresh
						? null
						: await readPlatformExecutionCountsSnapshot(
								ctx.env.BUNDLE_ARTIFACTS_KV,
							)
					if (!snapshot) {
						snapshot = await refreshPlatformExecutionCountsSnapshot({
							env: ctx.env,
							persistToKv: Boolean(ctx.env.BUNDLE_ARTIFACTS_KV),
						})
					}
					const view = viewPlatformExecutionCountsSnapshot(snapshot, {
						granularity: args.granularity,
						since: args.since ?? null,
						until: args.until ?? null,
					})
					console.info('execution_counts_query', {
						scope: 'platform',
						refreshed: Boolean(args.refresh),
						granularity: view.window.granularity,
						bucketCount: view.window.buckets.length,
						lifetimeTotal: view.lifetime.total,
						durationMs: Date.now() - startedAtMs,
					})
					return {
						...view,
						countedSurfaces: [...view.countedSurfaces],
					}
				},
			)
		},
	},
)
