import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Result from 'effect/Result'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { isRetryableD1LockError } from '@kody-internal/shared/d1-retry.ts'
import {
	logJobSchedulerEvent,
	schedulerErrorFields,
} from '@kody-internal/shared/jobs/scheduler-logging.ts'
import { isWorkersHungRequestCanceledError } from '@kody-internal/shared/workers-hung-request.ts'

/**
 * Backoff when JobManager alarm work hits a transient D1 platform lock/export
 * blip. Longer than the 1s backlog rearm so we do not hammer an in-progress
 * Cloudflare D1 REST/API export.
 */
export const jobD1UnavailableRearmDelayMs = 30_000

/**
 * Re-check interval while the owner account is fenced for deletion. A
 * completed deletion purges the JobManager; an aborted one resumes jobs on the
 * next wake without any abort path re-syncing this alarm.
 */
export const jobAccountDeletionDeferralMs = 15 * 60_000

/**
 * When `error` is a retryable D1 lock/export blip, arm a short-backoff alarm
 * and return true so the Durable Object alarm handler can return without
 * rethrowing (preserving CF alarm retries and ensuring a follow-up wake).
 * Non-retryable errors return false; the caller should rethrow.
 *
 * If an earlier alarm is already armed (for example a concurrent `syncAlarm`
 * that scheduled a nearer wake), keep that earlier time instead of pushing it
 * out to the D1 backoff.
 */
export const tryRearmAlarmForRetryableD1Failure = Effect.fn(
	'jobManager.tryRearmAlarmForRetryableD1Failure',
)(function* (input: {
	setAlarm: (atMs: number) => Promise<void>
	getAlarm?: () => Promise<number | null>
	userId: string
	error: unknown
	phase: 'run_due_jobs' | 'sync_alarm'
	retryCount?: number
	isRetry?: boolean
	nowMs?: number
}) {
	if (!isRetryableD1LockError(input.error)) {
		return false
	}
	const proposedAtMs =
		(input.nowMs ?? (yield* Clock.currentTimeMillis)) +
		jobD1UnavailableRearmDelayMs
	const getAlarm = input.getAlarm
	const currentAlarmAt = getAlarm
		? yield* outbound('jobManager.getAlarmForRearm', getAlarm, {
				timeout: Duration.infinity,
			})
		: null
	const alarmAtMs =
		currentAlarmAt != null && currentAlarmAt < proposedAtMs
			? currentAlarmAt
			: proposedAtMs
	yield* outbound(
		'jobManager.setAlarmForRearm',
		() => input.setAlarm(alarmAtMs),
		{ timeout: Duration.infinity },
	)
	logJobSchedulerEvent({
		event: 'alarm_deferred_d1_unavailable',
		userId: input.userId,
		reason: input.phase,
		retryCount: input.retryCount,
		isRetry: input.isRetry,
		nextRunAt: new Date(alarmAtMs).toISOString(),
		currentAlarmAt:
			currentAlarmAt == null ? null : new Date(currentAlarmAt).toISOString(),
		...schedulerErrorFields(input.error),
	})
	return true
})

/**
 * When HOST.runDueJobsForUser was canceled as a hung Workers request, settle
 * claimed jobs on a fresh HOST RPC and return true so the alarm can syncAlarm
 * and complete without rethrowing (CF alarm retries would re-hang).
 */
export const trySettleHungRunDueJobsFailure = Effect.fn(
	'jobManager.trySettleHungRunDueJobsFailure',
)(function* (input: {
	settleHungDueJobsForUser: (args: {
		userId: string
	}) => Promise<{ settledCount: number }>
	userId: string
	error: unknown
	retryCount?: number
	isRetry?: boolean
}) {
	if (!isWorkersHungRequestCanceledError(input.error)) {
		return false
	}
	const settled = yield* Effect.result(
		outbound(
			'jobManager.settleHungDueJobsForUser',
			() => input.settleHungDueJobsForUser({ userId: input.userId }),
			{ timeout: Duration.infinity },
		),
	)
	if (Result.isSuccess(settled)) {
		logJobSchedulerEvent({
			event: 'alarm_hung_request_settled',
			userId: input.userId,
			retryCount: input.retryCount,
			isRetry: input.isRetry,
			errorCount: settled.success.settledCount,
			reason: 'workers_hung_request',
			...schedulerErrorFields(input.error),
		})
	} else {
		logJobSchedulerEvent({
			event: 'alarm_hung_request_settle_failed',
			userId: input.userId,
			retryCount: input.retryCount,
			isRetry: input.isRetry,
			reason: 'workers_hung_request',
			...schedulerErrorFields(outboundCause(settled.failure)),
		})
	}
	return true
})
