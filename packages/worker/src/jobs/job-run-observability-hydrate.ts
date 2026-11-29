import * as Effect from 'effect/Effect'
/**
 * Overlay user-scoped RunLog job_run_observability onto D1 job scheduling rows
 * for user-facing readers (jobGet, jobList, account jobs).
 */

import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	getJobRunObservability,
	getJobRunObservabilityBatch,
	type JobRunObservabilityRecord,
} from '#worker/run-records/service.ts'
import type { JobView } from './types.ts'

export function applyJobRunObservabilityToJobView(
	job: JobView,
	observability: JobRunObservabilityRecord | null | undefined,
): JobView {
	return {
		...job,
		lastRunAt: observability?.lastRunAt ?? job.lastRunAt,
		lastRunStatus: observability?.lastRunStatus ?? job.lastRunStatus,
		lastRunError: observability?.lastRunError ?? undefined,
		lastDurationMs: observability?.lastDurationMs ?? undefined,
		runCount: observability?.runCount ?? 0,
		successCount: observability?.successCount ?? 0,
		errorCount: observability?.errorCount ?? 0,
	}
}

export const hydrateJobViewFromRunLog = Effect.fn(
	'job-run-observability-hydrate.hydrateJobViewFromRunLog',
)(function* (input: {
	env: Env
	userId: OwnerId
	job: JobView
}): Effect.fn.Return<JobView, unknown> {
	const observability = yield* getJobRunObservability({
		env: input.env,
		userId: input.userId,
		jobId: input.job.id,
	})
	return applyJobRunObservabilityToJobView(input.job, observability)
})

export const hydrateJobViewsFromRunLog = Effect.fn(
	'job-run-observability-hydrate.hydrateJobViewsFromRunLog',
)(function* (input: {
	env: Env
	userId: OwnerId
	jobs: Array<JobView>
}): Effect.fn.Return<Array<JobView>, unknown> {
	if (input.jobs.length === 0) return input.jobs
	const records = yield* getJobRunObservabilityBatch({
		env: input.env,
		userId: input.userId,
		jobIds: input.jobs.map((job) => job.id),
	})
	const byJobId = new Map(
		records.map((record) => [record.jobId, record] as const),
	)
	return input.jobs.map((job) =>
		applyJobRunObservabilityToJobView(job, byJobId.get(job.id)),
	)
})
