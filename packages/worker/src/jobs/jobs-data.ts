import type { JobsServiceContract } from '@kody-internal/shared/jobs/rpc.ts'
import * as Effect from 'effect/Effect'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	createD1JobsStore,
	type JobsStore,
} from '@kody-internal/shared/jobs/store.ts'

/** The bindings {@link jobsData} needs; narrower than the full worker Env. */
export type JobsDataEnv = Pick<Env, 'JOBS' | 'APP_DB'>

/**
 * The jobs worker's `JobsService` entrypoint, reached through the JOBS
 * service binding (ADR 0016). Wrangler types the binding as a plain
 * `Fetcher`; the RPC surface is pinned by {@link JobsServiceContract}, which
 * `JobsService` in `packages/jobs-worker` implements.
 */
export function jobsService(env: JobsDataEnv): JobsServiceContract | null {
	const jobs = env.JOBS
	if (!jobs) return null
	return jobs as unknown as JobsServiceContract
}

/**
 * Jobs-data access for the main worker. In deployed environments the JOBS
 * service binding reaches the jobs worker, which owns the `jobs` table in
 * the dedicated jobs D1 database. In tests (and local setups without the
 * jobs worker running) the binding is absent and jobs data falls back to
 * the same table in APP_DB (created by test fixtures; the production APP_DB
 * copy was dropped after the migration).
 */
export function jobsData(env: JobsDataEnv): JobsStore {
	const service = jobsService(env)
	if (!service) return createD1JobsStore(env.APP_DB)
	const rpc =
		<Args extends Array<unknown>, Output>(
			operation: keyof JobsStore,
			call: (...args: Args) => Promise<Output>,
		) =>
		(...args: Args) =>
			durableObject(`jobs-data.${operation}`, () => call(...args)).pipe(
				Effect.mapError(outboundCause),
			)
	return {
		insertJob: rpc('insertJob', (input) => service.insertJob(input)),
		updateJob: rpc('updateJob', (input) => service.updateJob(input)),
		getJobById: rpc('getJobById', (input) => service.getJobById(input)),
		listJobsForUser: rpc('listJobsForUser', (input) =>
			service.listJobsForUser(input),
		),
		listJobsPage: rpc('listJobsPage', (input) => service.listJobsPage(input)),
		listDueJobs: rpc('listDueJobs', (input) => service.listDueJobs(input)),
		getNextRunnableJob: rpc('getNextRunnableJob', (input) =>
			service.getNextRunnableJob(input),
		),
		claimJob: rpc('claimJob', (input) => service.claimJob(input)),
		renewClaimedJob: rpc('renewClaimedJob', (input) =>
			service.renewClaimedJob(input),
		),
		finalizeClaimedJob: rpc('finalizeClaimedJob', (input) =>
			service.finalizeClaimedJob(input),
		),
		retryClaimedJob: rpc('retryClaimedJob', (input) =>
			service.retryClaimedJob(input),
		),
		refreshPackageJobIdentity: rpc('refreshPackageJobIdentity', (input) =>
			service.refreshPackageJobIdentity(input),
		),
		recordJobRunNowOutcome: rpc('recordJobRunNowOutcome', (input) =>
			service.recordJobRunNowOutcome(input),
		),
		repairPackageJobPublishedCommit: rpc(
			'repairPackageJobPublishedCommit',
			(input) => service.repairPackageJobPublishedCommit(input),
		),
		updateJobCallerContextJson: rpc('updateJobCallerContextJson', (input) =>
			service.updateJobCallerContextJson(input),
		),
		deleteJob: rpc('deleteJob', (input) => service.deleteJob(input)),
		disableExpiredJobsForUser: rpc('disableExpiredJobsForUser', (input) =>
			service.disableExpiredJobsForUser(input),
		),
		countJobsForUser: rpc('countJobsForUser', (input) =>
			service.countJobsForUser(input),
		),
		countJobsBySourceId: rpc('countJobsBySourceId', (input) =>
			service.countJobsBySourceId(input),
		),
		sumJobsStorageBytesForUser: rpc('sumJobsStorageBytesForUser', (input) =>
			service.sumJobsStorageBytesForUser(input),
		),
		listJobIdsForUser: rpc('listJobIdsForUser', (input) =>
			service.listJobIdsForUser(input),
		),
		listJobStorageIdsForUser: rpc('listJobStorageIdsForUser', (input) =>
			service.listJobStorageIdsForUser(input),
		),
		listAllJobStorageOwners: rpc('listAllJobStorageOwners', () =>
			service.listAllJobStorageOwners(),
		),
		getJobInsights: rpc('getJobInsights', () => service.getJobInsights()),
		purgeUserJobsData: rpc('purgeUserJobsData', (input) =>
			service.purgeUserJobsData(input),
		),
		softDeleteJobsForUser: rpc('softDeleteJobsForUser', (input) =>
			service.softDeleteJobsForUser(input),
		),
		restoreJobsForUser: rpc('restoreJobsForUser', (input) =>
			service.restoreJobsForUser(input),
		),
		transferJobsOwner: rpc('transferJobsOwner', (input) =>
			service.transferJobsOwner(input),
		),
	}
}
