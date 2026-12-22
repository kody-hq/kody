import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { JobRowsForUserOptions } from '@kody-internal/shared/jobs/repo.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	hydrateJobViewFromRunLog,
	hydrateJobViewsFromRunLog,
} from './job-run-observability-hydrate.ts'
import {
	getJobManagerDebugState,
	type JobManagerDebugState,
} from './manager-client.ts'
import { packageIdFromJobId } from './package-job-id.ts'
import { jobsData } from './jobs-data.ts'
import { toJobView } from './schedule.ts'
import type { JobSourceInspection, JobView } from './types.ts'

/**
 * Read-side job inspection helpers for capability/UI list+get paths.
 *
 * Kept separate from `service.ts` so `jobList` / `jobGet` do not lazy-load the
 * job execution graph (`run-kody-registry`, bundler, entitlements, …) on the
 * first cold-isolate capability dispatch.
 */
export async function listJobs(
	input: {
		env: Env
		userId: OwnerId
		/** Only these jobs count toward `limit`/`offset` and get hydrated. */
		visibleJobIds?: ReadonlySet<string>
	} & JobRowsForUserOptions,
) {
	const { env: _env, userId, visibleJobIds, ...options } = input
	const rows =
		visibleJobIds || options.packageId !== undefined
			? await listVisibleJobRows({
					env: input.env,
					userId,
					visibleJobIds,
					options,
				})
			: await jobsData(input.env).listJobsForUser({ userId, ...options })
	return hydrateJobViewsFromRunLog({
		env: input.env,
		userId: input.userId,
		jobs: rows.map((row) => toJobView(row.record)),
	})
}

async function listVisibleJobRows(input: {
	env: Env
	userId: OwnerId
	visibleJobIds?: ReadonlySet<string>
	options: JobRowsForUserOptions
}) {
	const { limit, offset = 0, ...options } = input.options
	const rows = await jobsData(input.env).listJobsForUser({
		userId: input.userId,
		...options,
	})
	// A Jobs worker from before the package filter will ignore packageId.
	// Apply both restrictions here before slicing or reading any run logs.
	const visible = rows.filter(
		({ record }) =>
			(options.packageId === undefined ||
				packageIdFromJobId(record.id) === options.packageId) &&
			(!input.visibleJobIds || input.visibleJobIds.has(record.id)),
	)
	return visible.slice(offset, limit === undefined ? undefined : offset + limit)
}

export async function getJob(input: {
	env: Env
	userId: OwnerId
	jobId: string
}) {
	const job = await findJob(input)
	if (!job) {
		// Caller-supplied ids can be stale or belong to a different organization.
		throw new McpCallerError(`Job "${input.jobId}" was not found.`)
	}
	return job
}

export async function inspectJobsForUser(
	input: {
		env: Env
		userId: OwnerId
		/** Also look up this job independently of the requested page. */
		includeJobId?: string | null
	} & JobRowsForUserOptions,
): Promise<{
	jobs: Array<JobView>
	alarm: JobManagerDebugState
	includedJob?: JobView | null
}> {
	const { includeJobId, ...listInput } = input
	const [jobs, alarm, includedJob] = await Promise.all([
		listJobs(listInput),
		getJobManagerDebugState({
			env: input.env,
			userId: input.userId,
		}),
		includeJobId ? findJob({ ...input, jobId: includeJobId }) : null,
	])
	return {
		jobs,
		alarm,
		includedJob,
	}
}

export async function findJob(input: {
	env: Env
	userId: OwnerId
	jobId: string
}) {
	const row = await jobsData(input.env).getJobById({
		userId: input.userId,
		jobId: input.jobId,
	})
	if (!row) return null
	return hydrateJobViewFromRunLog({
		env: input.env,
		userId: input.userId,
		job: toJobView(row.record),
	})
}

export async function getJobInspection(input: {
	env: Env
	userId: OwnerId
	jobId: string
	includeCode?: boolean
}): Promise<{
	job: JobView
	alarm: JobManagerDebugState
	source?: JobSourceInspection
}> {
	const [job, alarm] = await Promise.all([
		getJob(input),
		getJobManagerDebugState({
			env: input.env,
			userId: input.userId,
		}),
	])
	if (!input.includeCode) {
		return {
			job,
			alarm,
		}
	}
	// Rare path: pay for published-source resolution only when code is requested.
	const { inspectPublishedJobSource } =
		await import('./inspect-published-source.ts')
	const source = await inspectPublishedJobSource({
		env: input.env,
		userId: input.userId,
		job,
	})
	return {
		job,
		alarm,
		source,
	}
}
