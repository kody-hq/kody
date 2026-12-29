import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type {
	JobsHostContract,
	RunDueJobsResult,
	RunJobNowResult,
	SettleHungDueJobsResult,
} from '@kody-internal/shared/jobs/rpc.ts'
import type { ScheduledLaneMessage } from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import type { PacedRestoreDrillCheckpoint } from '@kody-internal/shared/backup-d1-paced-drill-alert.ts'
import * as Sentry from '@sentry/cloudflare'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { withPackageAppAdmissionWrites } from '#worker/package-runtime/package-app-admission-writes.ts'
import {
	flushPackageAppAdmissionInvalidations,
	prunePackageAppAdmissionCacheKeys,
} from '#worker/package-runtime/package-app-admission-invalidation.ts'
import { deferWork, runWithDeferredWork } from '#worker/deferred-work.ts'
import { getWorkerEntrypointSentryOptions } from '#worker/sentry-options.ts'
import { runScheduledLaneWithFailureIsolation } from '#worker/scheduled/scheduled-lanes.ts'
import { runWithDynamicWorkerEvaluationBudget } from '#worker/dynamic-worker-evaluation-budget.ts'
import {
	pacedRestoreDrillCheckpointFromProgress,
	readLatestD1PacedRestoreDrill,
} from '#worker/dr/d1-paced-restore-drill-progress.ts'
import {
	runDueJobsForUser,
	runJobNow,
	settleHungDueJobsForUser,
} from './service.ts'
import type { JobRepoCheckPolicy } from './types.ts'

/**
 * `JobsHost` — the main worker's callback entrypoint for the jobs worker
 * (ADR 0016). The jobs worker owns the cron trigger, the scheduled dispatch
 * queue, and the JobManager Durable Object; when a JobManager alarm fires or
 * a run-now request arrives it calls back here for the actual job execution
 * (package invocation, email, storage, entitlements, run records — all of
 * which live in the main worker). Platform scheduled lanes the jobs worker
 * does not own are forwarded through `runScheduledLane`.
 */
class JobsHostEntrypoint
	extends WorkerEntrypoint<Env>
	implements JobsHostContract
{
	constructor(ctx: ExecutionContext, env: Env) {
		super(
			ctx,
			withPackageAppAdmissionWrites(env, (work) => ctx.waitUntil(work)),
		)
	}

	async recordJobManagerWrites(input: { userId: string; rowsWritten: number }) {
		if (this.env.SENTRY_ENVIRONMENT !== 'production') return
		const { recordDurableObjectRowsWritten } =
			await import('#worker/usage/durable-object-rows.ts')
		recordDurableObjectRowsWritten({
			...input,
			env: this.env,
			doClass: 'JobManager',
		})
	}

	async runDueJobsForUser(input: {
		userId: OwnerId
	}): Promise<RunDueJobsResult> {
		return runWithDynamicWorkerEvaluationBudget(
			async () =>
				await runDueJobsForUser({
					env: this.env,
					userId: input.userId,
					// Host lifecycle owns meter finalization (and other deferred
					// side effects). Claimed scheduled runs finish the run record
					// before this RPC returns; waitUntil only retains promises.
					waitUntil: (promise) => this.ctx.waitUntil(promise),
				}),
		)
	}

	async settleHungDueJobsForUser(input: {
		userId: OwnerId
	}): Promise<SettleHungDueJobsResult> {
		return runWithDynamicWorkerEvaluationBudget(
			async () =>
				await settleHungDueJobsForUser({
					env: this.env,
					userId: input.userId,
				}),
		)
	}

	async runJobNow(input: {
		userId: OwnerId
		jobId: string
		callerContext?: McpCallerContext | null
		repoCheckPolicyOverride?: JobRepoCheckPolicy | null
		onStarted?: (runId: string) => Promise<void>
	}): Promise<RunJobNowResult> {
		return runWithDynamicWorkerEvaluationBudget(
			async () =>
				await runJobNow({
					env: this.env,
					userId: input.userId,
					jobId: input.jobId,
					callerContext: input.callerContext ?? null,
					repoCheckPolicyOverride: input.repoCheckPolicyOverride ?? null,
					onStarted: input.onStarted,
					waitUntil: (promise) => this.ctx.waitUntil(promise),
				}),
		)
	}

	async runScheduledLane(
		message: ScheduledLaneMessage,
	): Promise<'completed' | 'd1_lock_contention' | 'failed'> {
		if (message.lane === 'data_backfills' && this.env.BUNDLE_ARTIFACTS_KV) {
			runWithDeferredWork(
				(promise) => this.ctx.waitUntil(promise),
				() =>
					deferWork('package-app-admission-sweep-failed', async () => {
						await flushPackageAppAdmissionInvalidations({
							db: this.env.APP_DB,
							kv: this.env.BUNDLE_ARTIFACTS_KV,
						})
						await prunePackageAppAdmissionCacheKeys(this.env.APP_DB)
					}),
			)
		}
		return runWithDynamicWorkerEvaluationBudget(
			async () =>
				await runScheduledLaneWithFailureIsolation({
					env: this.env,
					message,
				}),
		)
	}

	async readD1PacedRestoreDrillCheckpoint(): Promise<PacedRestoreDrillCheckpoint | null> {
		return pacedRestoreDrillCheckpointFromProgress(
			await readLatestD1PacedRestoreDrill(this.env.APP_DB),
		)
	}
}

export const JobsHost = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	JobsHostEntrypoint,
)
export type JobsHost = JobsHostEntrypoint
