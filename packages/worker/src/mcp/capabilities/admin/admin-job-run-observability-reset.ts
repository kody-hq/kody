import {
	clearJobRowLastRunStatus,
	getJobRowById,
} from '@kody-internal/shared/jobs/repo.ts'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	deleteJobRunObservability,
	getJobRunObservability,
	type JobRunObservabilityRecord,
} from '#worker/run-records/service.ts'
import {
	adminMutationCapabilityAccess,
	adminStableOwnerId,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
	stableUserIdSchema,
} from './admin-shared.ts'

const runLogObservabilitySchema = z.object({
	last_run_at: z.string().nullable(),
	last_run_status: z.enum(['success', 'error']).nullable(),
	last_run_error: z.string().nullable(),
	last_duration_ms: z.number().nullable(),
	run_count: z.number().int().nonnegative(),
	success_count: z.number().int().nonnegative(),
	error_count: z.number().int().nonnegative(),
	updated_at: z.string(),
})

function serializeRunLogObservability(
	record: JobRunObservabilityRecord | null,
) {
	if (!record) return null
	return {
		last_run_at: record.lastRunAt,
		last_run_status: record.lastRunStatus,
		last_run_error: record.lastRunError,
		last_duration_ms: record.lastDurationMs,
		run_count: record.runCount,
		success_count: record.successCount,
		error_count: record.errorCount,
		updated_at: record.updatedAt,
	}
}

export const adminJobRunObservabilityResetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminJobRunObservabilityReset',
		contextRuns: 'deny',
		description:
			'Inspect, then optionally reset, one scheduled job’s run observability (`last_run_*`, `last_duration_ms`, and `run_count`/`success_count`/`error_count` in RunLog plus `last_run_at`/`last_run_status` on the D1 job row) without touching the job schedule, params, enablements, or other jobs. Defaults to a dry run. Admin-only and audit-logged.',
		keywords: [
			'admin',
			'job',
			'run',
			'observability',
			'error_count',
			'last_run_status',
			'reset',
			'clear',
		],
		inputSchema: z.object({
			stable_user_id: stableUserIdSchema.describe(
				'Org (job owner) stable user id.',
			),
			job_id: z
				.string()
				.min(1)
				.max(200)
				.describe('Scheduled job id to inspect or reset.'),
			dry_run: z
				.boolean()
				.default(true)
				.describe(
					'true returns current observability without writing; false clears RunLog job_run_observability and D1 last_run_at/last_run_status.',
				),
			reason: z
				.string()
				.min(10)
				.describe('Audit reason for resetting this job run observability.'),
		}),
		outputSchema: z.object({
			job_id: z.string(),
			dry_run: z.boolean(),
			before: z.object({
				d1_last_run_at: z.string().nullable(),
				d1_last_run_status: z.enum(['success', 'error']).nullable(),
				run_log: runLogObservabilitySchema.nullable(),
			}),
			run_log_deleted: z.boolean(),
			d1_cleared: z.boolean(),
		}),
		async handler(args, ctx) {
			await resolveActingAdminPerson(ctx)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminJobRunObservabilityReset',
				async () => {
					const userId = adminStableOwnerId(args.stable_user_id)
					const job = await getJobRowById(ctx.env.APP_DB, userId, args.job_id)
					if (!job) {
						throw new McpCallerError(
							`Job not found: stable_user_id=${args.stable_user_id};job_id=${args.job_id}.`,
						)
					}
					const observability = await getJobRunObservability({
						env: ctx.env,
						userId,
						jobId: job.id,
						strict: true,
					})
					const before = {
						d1_last_run_at: job.last_run_at,
						d1_last_run_status:
							job.last_run_status === 'success' ||
							job.last_run_status === 'error'
								? job.last_run_status
								: null,
						run_log: serializeRunLogObservability(observability),
					}
					if (args.dry_run) {
						return {
							job_id: job.id,
							dry_run: true,
							before,
							run_log_deleted: false,
							d1_cleared: false,
						}
					}
					if (job.claim_token != null) {
						throw new McpCallerError(
							`Job is currently claimed/running; retry after it finishes: stable_user_id=${args.stable_user_id};job_id=${job.id}.`,
						)
					}
					const hasD1LastRun =
						job.last_run_at !== null || job.last_run_status !== null
					const d1Cleared = hasD1LastRun
						? await clearJobRowLastRunStatus({
								db: ctx.env.APP_DB,
								userId,
								jobId: job.id,
								updatedAt: new Date().toISOString(),
								expectedLastRunAt: job.last_run_at,
								expectedLastRunStatus: job.last_run_status,
							})
						: false
					if (hasD1LastRun && !d1Cleared) {
						throw new McpCallerError(
							`Job run state changed concurrently while resetting; re-inspect and retry: stable_user_id=${args.stable_user_id};job_id=${job.id}.`,
						)
					}
					const runLogDeleted = observability
						? (
								await deleteJobRunObservability({
									env: ctx.env,
									userId,
									jobId: job.id,
									expectedUpdatedAt: observability.updatedAt,
									expectedRunCount: observability.runCount,
								})
							).deleted
						: false
					if (observability && !runLogDeleted) {
						throw new McpCallerError(
							`Job run observability changed concurrently while resetting; re-inspect and retry: stable_user_id=${args.stable_user_id};job_id=${job.id}.`,
						)
					}
					return {
						job_id: job.id,
						dry_run: false,
						before,
						run_log_deleted: runLogDeleted,
						d1_cleared: d1Cleared,
					}
				},
				{
					successReason: (result) =>
						`target=${args.stable_user_id};job_id=${result.job_id};dry_run=${result.dry_run};run_log_deleted=${result.run_log_deleted};d1_cleared=${result.d1_cleared};reason=${args.reason}`,
				},
			)
		},
	},
)
