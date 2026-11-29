// effect-edge: JobsService WorkerEntrypoint RPC methods
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { JobManagerDebugState } from '@kody-internal/shared/jobs/manager-debug.ts'
import type {
	JobsServiceContract,
	JobsHostContract,
} from '@kody-internal/shared/jobs/rpc.ts'
import type {
	JobCountBySourceId,
	JobRow,
} from '@kody-internal/shared/jobs/repo.ts'
import type {
	JobRecord,
	JobRepoCheckPolicy,
} from '@kody-internal/shared/jobs/types.ts'
import { parseScheduledLaneMessage } from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import { WorkerEntrypoint } from 'cloudflare:workers'
import type { JobsWorkerEnv } from './env.ts'
import { jobManagerStub } from './manager.ts'
import { jobsStore } from './store.ts'

/**
 * `JobsService` — the coarse-grained RPC surface the main worker reaches
 * through its JOBS service binding (ADR 0016). Implements
 * {@link JobsServiceContract}: the jobs-data store over the dedicated jobs D1
 * plus the JobManager Durable Object scheduling operations. Every operation
 * is user-scoped; userId always comes from the caller (the main worker
 * resolves it from the authenticated session/caller context).
 */
export class JobsService
	extends WorkerEntrypoint<JobsWorkerEnv>
	implements JobsServiceContract
{
	insertJob(input: {
		userId: string
		job: JobRecord
		callerContextJson: string
	}): Promise<void> {
		return runEdge(
			legacy('jobsStore.insertJob', () => jobsStore(this.env).insertJob(input)),
		)
	}

	updateJob(input: {
		userId: string
		job: JobRecord
		callerContextJson: string
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.updateJob', () => jobsStore(this.env).updateJob(input)),
		)
	}

	getJobById(input: { userId: string; jobId: string }): Promise<JobRow | null> {
		return runEdge(
			legacy('jobsStore.getJobById', () =>
				jobsStore(this.env).getJobById(input),
			),
		)
	}

	listJobsForUser(input: { userId: string }): Promise<Array<JobRow>> {
		return runEdge(
			legacy('jobsStore.listJobsForUser', () =>
				jobsStore(this.env).listJobsForUser(input),
			),
		)
	}

	listJobsPage(input: {
		afterId: string | null
		limit: number
	}): Promise<Array<JobRow>> {
		return runEdge(
			legacy('jobsStore.listJobsPage', () =>
				jobsStore(this.env).listJobsPage(input),
			),
		)
	}

	listDueJobs(input: {
		userId: string
		nowIso: string
	}): Promise<Array<JobRow>> {
		return runEdge(
			legacy('jobsStore.listDueJobs', () =>
				jobsStore(this.env).listDueJobs(input),
			),
		)
	}

	getNextRunnableJob(input: {
		userId: string
		nowIso: string
	}): Promise<JobRow | null> {
		return runEdge(
			legacy('jobsStore.getNextRunnableJob', () =>
				jobsStore(this.env).getNextRunnableJob(input),
			),
		)
	}

	claimJob(input: {
		userId: string
		jobId: string
		nowMs: number
		claimToken: string
	}): Promise<JobRow | null> {
		return runEdge(
			legacy('jobsStore.claimJob', () => jobsStore(this.env).claimJob(input)),
		)
	}

	renewClaimedJob(input: {
		userId: string
		jobId: string
		claimToken: string
		nowMs: number
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.renewClaimedJob', () =>
				jobsStore(this.env).renewClaimedJob(input),
			),
		)
	}

	finalizeClaimedJob(input: {
		userId: string
		job: JobRecord
		claimToken: string
		scheduledFor: string
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.finalizeClaimedJob', () =>
				jobsStore(this.env).finalizeClaimedJob(input),
			),
		)
	}

	retryClaimedJob(input: {
		userId: string
		jobId: string
		claimToken: string
		nextRunAt: string
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.retryClaimedJob', () =>
				jobsStore(this.env).retryClaimedJob(input),
			),
		)
	}

	refreshPackageJobIdentity(input: {
		userId: string
		jobId: string
		sourceId: string
		publishedCommit: string | null
		callerContextJson: string
		updatedAt: string
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.refreshPackageJobIdentity', () =>
				jobsStore(this.env).refreshPackageJobIdentity(input),
			),
		)
	}

	recordJobRunNowOutcome(input: {
		userId: string
		jobId: string
		lastRunAt: string
		lastRunStatus: JobRecord['lastRunStatus']
		updatedAt: string
		nextRunAt: string
		scheduleJson: string
		timezone: string
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.recordJobRunNowOutcome', () =>
				jobsStore(this.env).recordJobRunNowOutcome(input),
			),
		)
	}

	repairPackageJobPublishedCommit(input: {
		userId: string
		jobId: string
		sourceId: string
		expectedPublishedCommit: string
		publishedCommit: string
		updatedAt: string
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.repairPackageJobPublishedCommit', () =>
				jobsStore(this.env).repairPackageJobPublishedCommit(input),
			),
		)
	}

	updateJobCallerContextJson(input: {
		userId: string
		jobId: string
		expectedCallerContextJson: string
		callerContextJson: string
		updatedAt: string
	}): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.updateJobCallerContextJson', () =>
				jobsStore(this.env).updateJobCallerContextJson(input),
			),
		)
	}

	deleteJob(input: { userId: string; jobId: string }): Promise<boolean> {
		return runEdge(
			legacy('jobsStore.deleteJob', () => jobsStore(this.env).deleteJob(input)),
		)
	}

	disableExpiredJobsForUser(input: {
		userId: string
		nowIso: string
	}): Promise<number> {
		return runEdge(
			legacy('jobsStore.disableExpiredJobsForUser', () =>
				jobsStore(this.env).disableExpiredJobsForUser(input),
			),
		)
	}

	countJobsForUser(input: { userId: string }): Promise<number> {
		return runEdge(
			legacy('jobsStore.countJobsForUser', () =>
				jobsStore(this.env).countJobsForUser(input),
			),
		)
	}

	countJobsBySourceId(input: {
		userId: string
	}): Promise<Array<JobCountBySourceId>> {
		return runEdge(
			legacy('jobsStore.countJobsBySourceId', () =>
				jobsStore(this.env).countJobsBySourceId(input),
			),
		)
	}

	sumJobsStorageBytesForUser(input: { userId: string }): Promise<number> {
		return runEdge(
			legacy('jobsStore.sumJobsStorageBytesForUser', () =>
				jobsStore(this.env).sumJobsStorageBytesForUser(input),
			),
		)
	}

	listJobIdsForUser(input: { userId: string }): Promise<Array<string>> {
		return runEdge(
			legacy('jobsStore.listJobIdsForUser', () =>
				jobsStore(this.env).listJobIdsForUser(input),
			),
		)
	}

	listJobStorageIdsForUser(input: { userId: string }): Promise<Array<string>> {
		return runEdge(
			legacy('jobsStore.listJobStorageIdsForUser', () =>
				jobsStore(this.env).listJobStorageIdsForUser(input),
			),
		)
	}

	listAllJobStorageOwners(): Promise<
		Array<{ userId: string; storageId: string }>
	> {
		return runEdge(
			legacy('jobsStore.listAllJobStorageOwners', () =>
				jobsStore(this.env).listAllJobStorageOwners(),
			),
		)
	}

	getJobInsights(): Promise<{ total: number; enabled: number }> {
		return runEdge(
			legacy('jobsStore.getJobInsights', () =>
				jobsStore(this.env).getJobInsights(),
			),
		)
	}

	purgeUserJobsData(input: { userId: string }): Promise<void> {
		return runEdge(
			legacy('jobsStore.purgeUserJobsData', () =>
				jobsStore(this.env).purgeUserJobsData(input),
			),
		)
	}

	softDeleteJobsForUser(input: {
		userId: string
		deletedAt: string
	}): Promise<number> {
		return runEdge(
			legacy('jobsStore.softDeleteJobsForUser', () =>
				jobsStore(this.env).softDeleteJobsForUser(input),
			),
		)
	}

	restoreJobsForUser(input: {
		userId: string
		deletedAt: string
		restoredAt: string
	}): Promise<number> {
		return runEdge(
			legacy('jobsStore.restoreJobsForUser', () =>
				jobsStore(this.env).restoreJobsForUser(input),
			),
		)
	}

	transferJobsOwner(input: {
		fromUserId: string
		toUserId: string
		jobs: Array<{ jobId: string; callerContextJson: string }>
		updatedAt: string
	}): Promise<{ transferred: number }> {
		return runEdge(
			legacy('jobsStore.transferJobsOwner', () =>
				jobsStore(this.env).transferJobsOwner(input),
			),
		)
	}

	syncAlarm(input: {
		userId: OwnerId
	}): Promise<{ ok: true; userId: string; nextRunAt: string | null }> {
		return runEdge(
			outbound(
				'jobsService.syncAlarm',
				() =>
					jobManagerStub(this.env, input.userId).syncAlarm({
						userId: input.userId,
						source: 'rpc',
					}),
				{ timeout: Duration.infinity },
			),
		)
	}

	getDebugState(input: { userId: OwnerId }): Promise<JobManagerDebugState> {
		return runEdge(
			outbound(
				'jobsService.getDebugState',
				() => jobManagerStub(this.env, input.userId).getDebugState(input),
				{ timeout: Duration.infinity },
			),
		)
	}

	exportUser(input: { userId: OwnerId }): Promise<JobManagerDebugState> {
		return runEdge(
			outbound(
				'jobsService.exportUser',
				() => jobManagerStub(this.env, input.userId).exportUser(input),
				{ timeout: Duration.infinity },
			),
		)
	}

	/**
	 * Account-deletion hook: removes every jobs-database row for the user and
	 * purges the JobManager Durable Object storage (including its alarm).
	 */
	purgeUser(input: {
		userId: OwnerId
	}): Promise<{ ok: true; userId: string; purged: boolean }> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const trimmed = input.userId.trim()
				if (!trimmed) {
					return yield* Effect.fail(
						new Error('Jobs purge requires a non-empty userId.'),
					)
				}
				// Purge has always named the JobManager with the trimmed id. An
				// OwnerId from the caller is already trimmed; keep the trimmed bytes
				// when a stored id has surrounding spaces.
				const userId =
					trimmed === input.userId ? input.userId : (trimmed as OwnerId)
				yield* legacy('jobsStore.purgeUserJobsData', () =>
					jobsStore(this.env).purgeUserJobsData({ userId }),
				)
				yield* outbound(
					'jobsService.purgeUser',
					() => jobManagerStub(this.env, userId).purgeUser({ userId }),
					{ timeout: Duration.infinity },
				)
				return { ok: true as const, userId, purged: true }
			}),
		)
	}

	runJobNow(input: {
		userId: OwnerId
		jobId: string
		callerContext?: McpCallerContext | null
		repoCheckPolicyOverride?: JobRepoCheckPolicy | null
	}): Promise<Awaited<ReturnType<JobsHostContract['runJobNow']>>> {
		return runEdge(
			outbound(
				'jobsService.runNow',
				() =>
					jobManagerStub(this.env, input.userId).runNow({
						userId: input.userId,
						jobId: input.jobId,
						callerContext: input.callerContext ?? null,
						repoCheckPolicyOverride: input.repoCheckPolicyOverride ?? null,
					}),
				{ timeout: Duration.infinity },
			),
		)
	}

	replayScheduledDispatchMessage(input: {
		body: unknown
	}): Promise<{ ok: true; lane: string }> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const message = parseScheduledLaneMessage(input.body)
				if (!message) {
					return yield* Effect.fail(
						new Error('The parked body is not a scheduled lane message.'),
					)
				}
				const queue = this.env.SCHEDULED_DISPATCH_QUEUE
				if (!queue) {
					return yield* Effect.fail(
						new Error(
							'SCHEDULED_DISPATCH_QUEUE is not bound in this environment.',
						),
					)
				}
				yield* outbound(
					'jobsService.replayScheduledDispatchMessage',
					() => queue.send(message),
					{ timeout: Duration.infinity },
				)
				return { ok: true as const, lane: message.lane }
			}),
		)
	}
}
