import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	hydrateJobViewFromRunLog,
	hydrateJobViewsFromRunLog,
} from './job-run-observability-hydrate.ts'
import {
	getJobManagerDebugState,
	type JobManagerDebugState,
} from './manager-client.ts'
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
export const listJobs = Effect.fn('inspect.listJobs')(function* (input: {
	env: Env
	userId: OwnerId
}) {
	const rows = yield* legacy('inspect.listJobs.listJobsForUser', () =>
		jobsData(input.env).listJobsForUser({
			userId: input.userId,
		}),
	)
	return yield* hydrateJobViewsFromRunLog({
		env: input.env,
		userId: input.userId,
		jobs: rows.map((row) => toJobView(row.record)),
	})
})

export const getJob = Effect.fn('inspect.getJob')(function* (input: {
	env: Env
	userId: OwnerId
	jobId: string
}) {
	const row = yield* legacy('inspect.getJob.getJobById', () =>
		jobsData(input.env).getJobById({
			userId: input.userId,
			jobId: input.jobId,
		}),
	)
	if (!row) {
		// Caller-supplied job id that does not resolve for this user — keep it
		// off Sentry via McpCallerError (agent typos / stale ids are routine).
		return yield* Effect.fail(
			new McpCallerError(`Job "${input.jobId}" was not found.`),
		)
	}
	return yield* hydrateJobViewFromRunLog({
		env: input.env,
		userId: input.userId,
		job: toJobView(row.record),
	})
})

export const inspectJobsForUser = Effect.fn('inspect.inspectJobsForUser')(
	function* (input: { env: Env; userId: OwnerId }): Effect.fn.Return<
		{
			jobs: Array<JobView>
			alarm: JobManagerDebugState
		},
		unknown
	> {
		const [jobs, alarm] = yield* Effect.all(
			[
				listJobs(input),
				getJobManagerDebugState({
					env: input.env,
					userId: input.userId,
				}),
			],
			{ concurrency: 'unbounded' },
		)
		return {
			jobs,
			alarm,
		}
	},
)

export const getJobInspection = Effect.fn('inspect.getJobInspection')(
	function* (input: {
		env: Env
		userId: OwnerId
		jobId: string
		includeCode?: boolean
	}): Effect.fn.Return<
		{
			job: JobView
			alarm: JobManagerDebugState
			source?: JobSourceInspection
		},
		unknown
	> {
		const [job, alarm] = yield* Effect.all(
			[
				getJob(input),
				getJobManagerDebugState({
					env: input.env,
					userId: input.userId,
				}),
			],
			{ concurrency: 'unbounded' },
		)
		if (!input.includeCode) {
			return {
				job,
				alarm,
			}
		}
		// Rare path: pay for published-source resolution only when code is requested.
		const { inspectPublishedJobSource } = yield* outbound(
			'inspect.getJobInspection.loadModule',
			() => import('./inspect-published-source.ts'),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
		const source = yield* inspectPublishedJobSource({
			env: input.env,
			userId: input.userId,
			job,
		})
		return {
			job,
			alarm,
			source,
		}
	},
)
