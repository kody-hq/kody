import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type {
	JobManagerDebugState,
	JobManagerDebugStatus,
} from '@kody-internal/shared/jobs/manager-debug.ts'
import {
	optionalOrgAuditWriter,
	orgAuditCauseFromCaller,
} from '#worker/orgs/org-audit.ts'
import { recordJobRunAudit } from './job-audit.ts'
import { jobsData, jobsService } from './jobs-data.ts'
import {
	logJobSchedulerError,
	logJobSchedulerEvent,
	schedulerErrorFields,
} from './scheduler-logging.ts'
import type { JobRepoCheckPolicy } from './types.ts'

export { type JobManagerDebugState, type JobManagerDebugStatus }

/**
 * JobManager scheduling operations, routed to the jobs worker's
 * `JobsService` (which owns the JobManager Durable Object namespace since
 * the ADR 0016 extraction). When the JOBS binding is absent (tests, local
 * single-worker dev) the operations degrade the same way the old missing
 * JOB_MANAGER binding did: syncs and purges no-op, debug state reports
 * `missing_binding`, and run-now fails loudly.
 */
export const purgeJobManagerForUser = Effect.fn(
	'manager-client.purgeJobManagerForUser',
)(function* (input: { env: Env; userId: OwnerId }) {
	const jobs = jobsService(input.env)
	if (!jobs) {
		// No jobs worker: still clear the fallback store's rows so account
		// deletion leaves no job data behind; only the DO purge is skipped.
		yield* legacy(
			'manager-client.purgeJobManagerForUser.purgeUserJobsData',
			() => jobsData(input.env).purgeUserJobsData({ userId: input.userId }),
		)
		return {
			ok: true as const,
			userId: input.userId,
			purged: false,
		}
	}
	return yield* durableObject(
		'manager-client.purgeJobManagerForUser.purgeUser',
		() => jobs.purgeUser({ userId: input.userId }),
	).pipe(Effect.mapError(outboundCause))
})

export const syncJobManagerAlarm = Effect.fn(
	'manager-client.syncJobManagerAlarm',
)(function* (input: { env: Env; userId: OwnerId }) {
	const jobs = jobsService(input.env)
	if (!jobs) {
		logJobSchedulerEvent({
			event: 'sync_alarm_skipped_missing_binding',
			userId: input.userId,
			reason: 'missing_jobs_binding',
		})
		return {
			ok: true as const,
			userId: input.userId,
			nextRunAt: null,
		}
	}
	logJobSchedulerEvent({
		event: 'sync_alarm_requested',
		userId: input.userId,
	})
	{
		const attempt1 = yield* Effect.exit(
			Effect.gen(function* () {
				const result = yield* durableObject(
					'manager-client.syncJobManagerAlarm.syncAlarm',
					() =>
						jobs.syncAlarm({
							userId: input.userId,
						}),
				).pipe(Effect.mapError(outboundCause))
				logJobSchedulerEvent({
					event: 'sync_alarm_completed',
					userId: result.userId,
					nextRunAt: result.nextRunAt,
					reason:
						result.nextRunAt == null
							? 'no_runnable_job_found'
							: 'alarm_state_updated',
				})
				return result
			}),
		)
		if (Exit.isFailure(attempt1)) {
			const error = Cause.squash(attempt1.cause)

			logJobSchedulerError({
				event: 'sync_alarm_request_failed',
				userId: input.userId,
				...schedulerErrorFields(error),
			})
			return yield* Effect.fail(error)
		}
		return attempt1.value
	}
})

const missingBindingDebugState: JobManagerDebugState = {
	bindingAvailable: false,
	status: 'missing_binding',
	storedUserId: null,
	alarmScheduledFor: null,
	nextRunnableJobId: null,
	nextRunnableRunAt: null,
	alarmInSync: null,
}

export const getJobManagerDebugState = Effect.fn(
	'manager-client.getJobManagerDebugState',
)(function* (input: { env: Env; userId: OwnerId }) {
	const jobs = jobsService(input.env)
	if (!jobs) {
		return missingBindingDebugState
	}
	return yield* durableObject(
		'manager-client.getJobManagerDebugState.getDebugState',
		() =>
			jobs.getDebugState({
				userId: input.userId,
			}),
	).pipe(Effect.mapError(outboundCause))
})

export const exportJobManagerForUser = Effect.fn(
	'manager-client.exportJobManagerForUser',
)(function* (input: { env: Env; userId: OwnerId }) {
	const jobs = jobsService(input.env)
	if (!jobs) {
		return missingBindingDebugState
	}
	return yield* durableObject(
		'manager-client.exportJobManagerForUser.exportUser',
		() =>
			jobs.exportUser({
				userId: input.userId,
			}),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Run one job now (trigger `manual`). Both manual lanes, the website Run now
 * button and the `jobRunNow` capability, come through here, so the `job.ran`
 * org audit row is recorded here once the run finishes, success or error.
 */
export const runJobNowViaManager = Effect.fn(
	'manager-client.runJobNowViaManager',
)(function* (input: {
	env: Env
	userId: OwnerId
	jobId: string
	callerContext?: McpCallerContext | null
	repoCheckPolicyOverride?: JobRepoCheckPolicy | null
}) {
	const jobs = jobsService(input.env)
	if (!jobs) {
		return yield* Effect.fail(
			new Error('Missing JOBS binding for jobs scheduling.'),
		)
	}
	const result = yield* durableObject(
		'manager-client.runJobNowViaManager.runJobNow',
		() =>
			jobs.runJobNow({
				userId: input.userId,
				jobId: input.jobId,
				callerContext: input.callerContext ?? null,
				repoCheckPolicyOverride: input.repoCheckPolicyOverride,
			}),
	).pipe(Effect.mapError(outboundCause))
	yield* recordJobRunAudit(
		optionalOrgAuditWriter(
			input.env,
			input.callerContext?.request ?? null,
			input.callerContext ? orgAuditCauseFromCaller(input.callerContext) : null,
		),
		{
			orgId: input.userId,
			jobId: result.job.id,
			name: result.job.name,
			ok: result.execution.ok,
		},
	)
	return result
})
