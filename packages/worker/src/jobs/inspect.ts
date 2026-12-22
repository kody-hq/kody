import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type {
	JobRow,
	JobRowsForUserOptions,
} from '@kody-internal/shared/jobs/repo.ts'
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
export async function listJobs(input: JobListInput) {
	const rows = await listJobRows(input)
	return hydrateJobViewsFromRunLog({
		env: input.env,
		userId: input.userId,
		jobs: rows.map((row) => toJobView(row.record)),
	})
}

type JobListInput = JobRowsForUserOptions & {
	env: Env
	userId: OwnerId
	packageId?: string
	/** Only these jobs count toward limit/offset and get hydrated. */
	visibleJobIds?: ReadonlySet<string>
}

async function listJobRows(input: JobListInput) {
	const { env, userId, packageId, visibleJobIds, ...options } = input
	const store = jobsData(env)
	if (!visibleJobIds && packageId === undefined)
		return store.listJobsForUser({ userId, ...options })
	const { limit, offset = 0, ...filters } = options
	if (limit === 0 || (visibleJobIds && offset >= visibleJobIds.size)) return []
	const visible = ({ record }: JobRow) =>
		(packageId === undefined || packageIdFromJobId(record.id) === packageId) &&
		(!visibleJobIds || visibleJobIds.has(record.id))
	try {
		const rows = await store.listScopedJobsForUser({
			userId,
			...options,
			packageId,
			visibleJobIds: visibleJobIds && [...visibleJobIds],
		})
		return rows.filter(visible)
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!error.message.includes('RPC receiver does not implement') ||
			!error.message.includes('"listScopedJobsForUser"')
		)
			throw error
	}

	// During a Jobs-only rollback, page through the older API and count
	// only matching rows. Stop as soon as the requested page is full.
	const batchSize = 101
	const result: Array<JobRow> = []
	let matched = 0
	for (let start = 0; ; start += batchSize) {
		const rows = await store.listJobsForUser({
			userId,
			...filters,
			limit: batchSize,
			offset: start,
		})
		for (const row of rows) {
			if (!visible(row)) continue
			if (matched >= offset) result.push(row)
			matched++
			if (result.length === limit || matched === visibleJobIds?.size)
				return result
		}
		if (rows.length < batchSize) return result
	}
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
