// effect-edge: Cloudflare RPC and lifecycle callbacks
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
	runDueJobsForUser(input: { userId: OwnerId }): Promise<RunDueJobsResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				return yield* legacy(
					'jobs-host.runDueJobsForUser.runWithDynamicWorkerEvaluationBudget',
					() =>
						runWithDynamicWorkerEvaluationBudget(() =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									return yield* runDueJobsForUser({
										env: this.env,
										userId: input.userId,
										// Host lifecycle owns meter finalization (and other deferred
										// side effects). Claimed scheduled runs finish the run record
										// before this RPC returns; waitUntil only retains promises.
										waitUntil: (promise) => this.ctx.waitUntil(promise),
									})
								}),
							),
						),
				)
			}),
		)
	}

	settleHungDueJobsForUser(input: {
		userId: OwnerId
	}): Promise<SettleHungDueJobsResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				return yield* legacy(
					'jobs-host.settleHungDueJobsForUser.runWithDynamicWorkerEvaluationBudget',
					() =>
						runWithDynamicWorkerEvaluationBudget(() =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									return yield* settleHungDueJobsForUser({
										env: this.env,
										userId: input.userId,
									})
								}),
							),
						),
				)
			}),
		)
	}

	runJobNow(input: {
		userId: OwnerId
		jobId: string
		callerContext?: McpCallerContext | null
		repoCheckPolicyOverride?: JobRepoCheckPolicy | null
	}): Promise<RunJobNowResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				return yield* legacy(
					'jobs-host.runJobNow.runWithDynamicWorkerEvaluationBudget',
					() =>
						runWithDynamicWorkerEvaluationBudget(() =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									return yield* runJobNow({
										env: this.env,
										userId: input.userId,
										jobId: input.jobId,
										callerContext: input.callerContext ?? null,
										repoCheckPolicyOverride:
											input.repoCheckPolicyOverride ?? null,
										waitUntil: (promise) => this.ctx.waitUntil(promise),
									})
								}),
							),
						),
				)
			}),
		)
	}

	runScheduledLane(
		message: ScheduledLaneMessage,
	): Promise<'completed' | 'd1_lock_contention' | 'failed'> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				return yield* legacy(
					'jobs-host.runScheduledLane.runWithDynamicWorkerEvaluationBudget',
					() =>
						runWithDynamicWorkerEvaluationBudget(() =>
							runEdge(
								Effect.gen({ self: this }, function* () {
									return yield* runScheduledLaneWithFailureIsolation({
										env: this.env,
										message,
									})
								}),
							),
						),
				)
			}),
		)
	}

	readD1PacedRestoreDrillCheckpoint(): Promise<PacedRestoreDrillCheckpoint | null> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				return pacedRestoreDrillCheckpointFromProgress(
					yield* legacy(
						'jobs-host.readD1PacedRestoreDrillCheckpoint.readLatestD1PacedRestoreDrill',
						() => readLatestD1PacedRestoreDrill(this.env.APP_DB),
					),
				)
			}),
		)
	}
}

export const JobsHost = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	JobsHostEntrypoint,
)
export type JobsHost = JobsHostEntrypoint
