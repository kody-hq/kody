import { authorizeOrgWide } from '#worker/authorization/authorize.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { durableExecutionCountSurfaces } from '#worker/run-records/execution-counts.ts'
import { loadExecutionCounts } from '#worker/run-records/service.ts'

const utcDatePattern = /^\d{4}-\d{2}-\d{2}$/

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
	since: z
		.string()
		.regex(utcDatePattern, 'Expected YYYY-MM-DD UTC date.')
		.optional()
		.describe(
			'Optional inclusive UTC lower bound (YYYY-MM-DD) for time-bucketed counts. Defaults to the last 30 days for daily granularity or last 12 months for monthly granularity.',
		),
	until: z
		.string()
		.regex(utcDatePattern, 'Expected YYYY-MM-DD UTC date.')
		.optional()
		.describe(
			'Optional inclusive UTC upper bound (YYYY-MM-DD) for time-bucketed counts. Defaults to today (UTC).',
		),
	granularity: z
		.enum(['day', 'month'])
		.optional()
		.describe(
			'Bucket granularity for the time window ("day" or "month"). Defaults to "day".',
		),
	surface: z
		.enum(durableExecutionCountSurfaces)
		.optional()
		.describe(
			'Optional runtime surface filter (execute, job, workflow, webhook, subscription, app_fetch, or app_realtime).',
		),
	ranOn: z
		.string()
		.min(1)
		.optional()
		.describe(
			'Optional execution location filter: "cloud", "local", "context" (all connected machines), or a specific "context:<id>".',
		),
})

const outputSchema = z.object({
	lifetime: executionCountTotalsSchema.extend({
		bySurface: z.record(z.string(), executionCountTotalsSchema),
		byLocationKind: locationKindBreakdownSchema,
		byRanOn: z.array(
			executionCountTotalsSchema.extend({
				ranOn: z.string(),
				kind: z.enum(['cloud', 'context', 'local']),
			}),
		),
	}),
	window: z.object({
		since: z.string(),
		until: z.string(),
		granularity: z.enum(['day', 'month']),
		totals: executionCountTotalsSchema,
		buckets: z.array(executionCountBucketSchema),
	}),
	countsSince: z
		.string()
		.nullable()
		.describe(
			'Earliest UTC day covered if this org was migrated from an earlier RunLog schema; null when full lifetime history is covered from day one.',
		),
	countedSurfaces: z.array(z.enum(durableExecutionCountSurfaces)),
})

export const runExecutionCountsCapability = defineDomainCapability(
	capabilityDomainNames.runs,
	{
		name: 'runExecutionCounts',
		walletGuard: 'run_read',
		contextRuns: 'allow',
		orgPermission: 'job:read',
		description:
			'Read durable lifetime and time-bucketed execution counts for the current org across cloud, connected machines (execution contexts), and CLI local runs, without scanning execution history. Counts each finished top-level execution (execute, job, workflow, webhook, subscription, app_fetch, app_realtime) once, excluding nested child runs and package exports to avoid double counting, and survives the 30-day run history retention cap.',
		keywords: [
			'executions',
			'execution counts',
			'lifetime',
			'totals',
			'counter',
			'connected machine',
			'local',
			'cloud',
			'daily',
			'monthly',
			'metrics',
			'runs',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			const startedAtMs = Date.now()
			requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			await authorizeOrgWide({ env: ctx.env, request }, 'job:read')
			const result = await loadExecutionCounts({
				env: ctx.env,
				userId: request.org.id,
				query: {
					since: args.since ?? null,
					until: args.until ?? null,
					granularity: args.granularity,
					surface: args.surface ?? null,
					ranOn: args.ranOn ?? null,
				},
			})
			console.info('execution_counts_query', {
				scope: 'org',
				granularity: result.window.granularity,
				bucketCount: result.window.buckets.length,
				lifetimeTotal: result.lifetime.total,
				durationMs: Date.now() - startedAtMs,
			})
			return {
				...result,
				countedSurfaces: [...result.countedSurfaces],
			}
		},
	},
)
