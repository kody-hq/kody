import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Result from 'effect/Result'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	D1AttemptTimeoutError,
	isRetryableD1LockError,
} from '@kody-internal/shared/d1-retry.ts'
import { jobsD1RetrySchedule } from './d1-retry.ts'

/**
 * Liveness and JOBS_DB checks for the jobs worker. The public status page
 * probes these over a service binding (no public jobs hostname). JOBS_DB
 * rides on the same Jobs component — there is no separate storage card.
 */

const componentCheckTimeoutMs = 5_000
const d1CheckRetryOptions = {
	maxAttempts: 3,
	attemptTimeoutMs: 900,
} as const
const noStoreHeaders = { 'Cache-Control': 'no-store' } as const

type JobsHealthComponentId = 'jobs_db'

type JobsHealthComponentResult = {
	id: JobsHealthComponentId
	ok: boolean
	latencyMs: number
	error?: 'timeout' | 'unavailable' | 'error'
}

export type JobsHealthComponentsReport = {
	ok: boolean
	commit: string | null
	checkedAt: string
	components: Array<JobsHealthComponentResult>
}

type JobsHealthEnv = {
	JOBS_DB?: D1Database
	APP_COMMIT_SHA?: string
}

const checkJobsDb = Effect.fn('jobsHealth.checkJobsDb')(function* (
	db: D1Database | undefined,
): Effect.fn.Return<JobsHealthComponentResult> {
	const startedAt = yield* Clock.currentTimeMillis
	if (!db) {
		return { id: 'jobs_db', ok: false, latencyMs: 0, error: 'unavailable' }
	}
	const outcome = yield* Effect.result(
		outbound('jobsHealth.probeD1', () => db.prepare('SELECT 1').first(), {
			timeout: d1CheckRetryOptions.attemptTimeoutMs,
		}).pipe(
			Effect.mapError((error) =>
				error.reason === 'timeout'
					? new D1AttemptTimeoutError(d1CheckRetryOptions.attemptTimeoutMs)
					: outboundCause(error),
			),
			Effect.retry({
				schedule: jobsD1RetrySchedule,
				times: d1CheckRetryOptions.maxAttempts - 1,
				while: (error) =>
					error instanceof D1AttemptTimeoutError ||
					isRetryableD1LockError(error),
			}),
			Effect.as('ok' as const),
			Effect.timeoutOrElse({
				duration: componentCheckTimeoutMs,
				orElse: () => Effect.succeed('timeout' as const),
			}),
		),
	)
	const latencyMs = (yield* Clock.currentTimeMillis) - startedAt
	if (Result.isFailure(outcome)) {
		const error = outcome.failure
		console.warn(
			'jobs-health-component-failed',
			JSON.stringify({
				id: 'jobs_db',
				message: error instanceof Error ? error.message : String(error),
			}),
		)
		return { id: 'jobs_db', ok: false, latencyMs, error: 'error' }
	}
	if (outcome.success === 'timeout') {
		console.warn(
			'jobs-health-component-timeout',
			JSON.stringify({ id: 'jobs_db' }),
		)
		return { id: 'jobs_db', ok: false, latencyMs, error: 'timeout' }
	}
	return { id: 'jobs_db', ok: true, latencyMs }
})

export const collectJobsHealthComponents = Effect.fn(
	'jobsHealth.collectJobsHealthComponents',
)(function* (env: JobsHealthEnv): Effect.fn.Return<JobsHealthComponentsReport> {
	const jobsDb = yield* checkJobsDb(env.JOBS_DB)
	return {
		ok: jobsDb.ok,
		commit: env.APP_COMMIT_SHA ?? null,
		checkedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
		components: [jobsDb],
	}
})

export const handleJobsHealthRequest = Effect.fn(
	'jobsHealth.handleJobsHealthRequest',
)(function* (request: Request, env: JobsHealthEnv) {
	const url = new URL(request.url)
	if (url.pathname === '/health') {
		return Response.json(
			{ ok: true, commit: env.APP_COMMIT_SHA ?? null },
			{ headers: noStoreHeaders },
		)
	}
	if (url.pathname === '/health/components') {
		const report = yield* collectJobsHealthComponents(env)
		return Response.json(report, {
			status: report.ok ? 200 : 503,
			headers: noStoreHeaders,
		})
	}
	return null
})
