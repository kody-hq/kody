import * as Effect from 'effect/Effect'
import * as Duration from 'effect/Duration'
import * as Result from 'effect/Result'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	applyPacedRestoreDrillSentryScope,
	classifyPacedRestoreDrillFailure,
	pacedRestoreDrillLane,
} from '@kody-internal/shared/backup-d1-paced-drill-alert.ts'
import { isRetryableD1LockError } from '@kody-internal/shared/d1-retry.ts'
import {
	getScheduledLaneCadence,
	isInlineScheduledLane,
	isJobsWorkerLocalLane,
	parseScheduledLaneMessage,
	resolveScheduledLaneQueueAction,
	type ScheduledLaneMessage,
} from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import type { JobsWorkerEnv } from './env.ts'
import { runJobScheduleWatchdogTick } from './watchdog.ts'

/**
 * Execute one scheduled lane. Lanes the jobs worker owns run locally against
 * the jobs database and JobManager namespace; every other lane (the platform
 * lanes welded to the main worker's subsystems) is forwarded to
 * `JobsHost.runScheduledLane`, which applies its own failure isolation.
 */
export const runScheduledLaneWithFailureIsolation = Effect.fn(
	'jobsSchedule.runScheduledLaneWithFailureIsolation',
)(function* (input: { env: JobsWorkerEnv; message: ScheduledLaneMessage }) {
	const scheduledAt = new Date(input.message.scheduledTime)
	const lane = isJobsWorkerLocalLane(input.message.lane)
		? runJobScheduleWatchdogTick({ env: input.env, now: scheduledAt }).pipe(
				Effect.as('completed' as const),
			)
		: outbound(
				'jobsSchedule.runHostLane',
				() => input.env.HOST.runScheduledLane(input.message),
				{
					// The host lane owns its own runtime budget, including workflows.
					timeout: Duration.infinity,
				},
			).pipe(Effect.mapError(outboundCause))
	const outcome = yield* Effect.exit(lane)
	if (Exit.isSuccess(outcome)) return outcome.value
	const error = Cause.squash(outcome.cause)
	if (isRetryableD1LockError(error)) {
		console.warn(
			`scheduled_lane_d1_lock_contention lane=${input.message.lane}`,
			error,
		)
		return 'd1_lock_contention' as const
	}
	console.error(`scheduled_lane_failed lane=${input.message.lane}`, error)
	// The main worker reports drill errors itself; anything reaching here is
	// a platform reset (OOM / CPU / wall) of the RPC, so look up where the
	// drill was and give it the drill fingerprint instead of the generic one.
	const drillCheckpoint =
		input.message.lane === pacedRestoreDrillLane
			? yield* readDrillCheckpoint(input.env)
			: undefined
	Sentry.withScope((scope) => {
		scope.setTag('scheduled.lane', input.message.lane)
		scope.setContext('scheduled', {
			lane: input.message.lane,
			scheduledTime: scheduledAt.toISOString(),
			cron: input.message.cron,
		})
		if (drillCheckpoint !== undefined) {
			applyPacedRestoreDrillSentryScope(scope, {
				kind: classifyPacedRestoreDrillFailure(error),
				checkpoint: drillCheckpoint,
			})
		}
		Sentry.captureException(error)
	})
	return 'failed' as const
})

const readDrillCheckpoint = Effect.fn('jobsSchedule.readDrillCheckpoint')(
	function* (env: JobsWorkerEnv) {
		return yield* outbound(
			'jobsSchedule.readDrillCheckpoint',
			() => env.HOST.readD1PacedRestoreDrillCheckpoint(),
			{ timeout: Duration.infinity },
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn(
						'dr_d1_paced_restore_drill_checkpoint_read_failed',
						outboundCause(error),
					)
					return null
				}),
			),
		)
	},
)

export const dispatchScheduledLanes = Effect.fn(
	'jobsSchedule.dispatchScheduledLanes',
)(function* (input: { controller: ScheduledController; env: JobsWorkerEnv }) {
	const scheduledAt = new Date(input.controller.scheduledTime)
	const lanes = getScheduledLaneCadence(scheduledAt)
	const queue = input.env.SCHEDULED_DISPATCH_QUEUE
	// The DLQ depth alert watches this queue's dead-letter queue, so it always
	// runs inline. Every other lane stays on the queue when the binding exists.
	const queuedLanes = queue
		? lanes.filter((lane) => !isInlineScheduledLane(lane))
		: []
	const inlineLanes = queue ? lanes.filter(isInlineScheduledLane) : lanes
	// Page before queue sends. A failed send falls back to a lane that can
	// run for a minute, and that wait must not postpone the dead-letter check
	// during the outage the check exists to see.
	for (const lane of inlineLanes) {
		yield* runInlineScheduledLane({
			env: input.env,
			message: {
				lane,
				scheduledTime: input.controller.scheduledTime,
				cron: input.controller.cron,
			},
		})
	}
	if (queue) {
		const failedMessages = yield* Effect.forEach(
			queuedLanes,
			(lane) =>
				Effect.gen(function* () {
					const message = {
						lane,
						scheduledTime: input.controller.scheduledTime,
						cron: input.controller.cron,
					} satisfies ScheduledLaneMessage
					const sent = yield* Effect.result(
						outbound('jobsSchedule.dispatchLane', () => queue.send(message), {
							timeout: Duration.infinity,
						}),
					)
					if (Result.isSuccess(sent)) return null
					const error = outboundCause(sent.failure)
					console.error(`scheduled_lane_dispatch_failed lane=${lane}`, error)
					Sentry.withScope((scope) => {
						scope.setTag('scheduled.lane', lane)
						scope.setContext('scheduled_dispatch', {
							lane,
							scheduledTime: scheduledAt.toISOString(),
							cron: input.controller.cron,
						})
						Sentry.captureException(error)
					})
					return message
				}),
			{ concurrency: 'unbounded' },
		)
		for (const message of failedMessages) {
			if (!message) continue
			yield* runInlineScheduledLane({
				env: input.env,
				message,
			})
		}
	}
})

const runInlineScheduledLane = Effect.fn('jobsSchedule.runInlineScheduledLane')(
	function* (input: { env: JobsWorkerEnv; message: ScheduledLaneMessage }) {
		const outcome = yield* runScheduledLaneWithFailureIsolation(input)
		if (outcome === 'completed') return
		console.error(`scheduled_lane_inline_${outcome}`, {
			lane: input.message.lane,
			scheduledTime: input.message.scheduledTime,
			cron: input.message.cron,
			outcome,
		})
	},
)

export const handleScheduledDispatchQueue = Effect.fn(
	'jobsSchedule.handleScheduledDispatchQueue',
)(function* (batch: MessageBatch<unknown>, env: JobsWorkerEnv) {
	for (const queueMessage of batch.messages) {
		const message = parseScheduledLaneMessage(queueMessage.body)
		if (!message) {
			console.error('scheduled_lane_message_invalid', {
				queueMessageId: queueMessage.id,
			})
			queueMessage.ack()
			continue
		}
		const outcome = yield* runScheduledLaneWithFailureIsolation({
			env,
			message,
		})
		const decision = resolveScheduledLaneQueueAction({
			outcome,
			attempts: queueMessage.attempts,
		})
		if (decision.action === 'retry') {
			if (decision.reason === 'retry_exhausted') {
				console.error('scheduled_lane_retry_exhausted', {
					lane: message.lane,
					scheduledTime: message.scheduledTime,
					cron: message.cron,
					attempts: queueMessage.attempts,
					outcome,
				})
				Sentry.withScope((scope) => {
					scope.setTag('scheduled.lane', message.lane)
					scope.setTag('scheduled.queue_action', 'retry_exhausted')
					scope.setContext('scheduled', {
						lane: message.lane,
						scheduledTime: new Date(message.scheduledTime).toISOString(),
						cron: message.cron,
						attempts: queueMessage.attempts,
						outcome,
					})
					Sentry.captureMessage(
						`scheduled_lane_retry_exhausted lane=${message.lane}`,
					)
				})
			}
			queueMessage.retry({ delaySeconds: decision.delaySeconds })
			continue
		}
		if (decision.reason === 'terminal_failure') {
			console.error('scheduled_lane_terminal_not_retried', {
				lane: message.lane,
				scheduledTime: message.scheduledTime,
				cron: message.cron,
				attempts: queueMessage.attempts,
				outcome,
			})
		}
		queueMessage.ack()
	}
})
