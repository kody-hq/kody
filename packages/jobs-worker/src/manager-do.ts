// effect-edge: JobManager Durable Object RPC, alarm, and concurrency callbacks
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Result from 'effect/Result'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	outbound,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { JobManagerDebugState } from '@kody-internal/shared/jobs/manager-debug.ts'
import { resolveJobManagerAlarmState } from '@kody-internal/shared/jobs/manager-state.ts'
import {
	logJobSchedulerError,
	logJobSchedulerEvent,
	schedulerErrorFields,
	summarizeSchedulerJobOutcomes,
} from '@kody-internal/shared/jobs/scheduler-logging.ts'
import type { JobRepoCheckPolicy } from '@kody-internal/shared/jobs/types.ts'
import { DurableObject } from 'cloudflare:workers'
import type { JobsWorkerEnv } from './env.ts'
import {
	jobAccountDeletionDeferralMs,
	tryRearmAlarmForRetryableD1Failure,
	trySettleHungRunDueJobsFailure,
} from './manager-alarm-deferral.ts'
import { buildSentryOptions } from './sentry-options.ts'
import { getNextRunnableJob } from './store.ts'

function unwrapJobManagerError(error: unknown) {
	return error instanceof OutboundCallError ? outboundCause(error) : error
}

const userIdStorageKey = 'user-id'

/**
 * Atomically rearm while keeping any earlier wake already scheduled on this
 * DO (for example a nearer job armed via syncAlarm). `setAlarm` replaces the
 * single DO alarm; without a get-then-set under concurrency block we could
 * push a nearer schedule out to the D1 backoff.
 */
function rearmAlarmPreservingEarlier(
	ctx: DurableObjectState,
	atMs: number,
): Promise<void> {
	return ctx.blockConcurrencyWhile(() =>
		runEdge(
			Effect.gen(function* () {
				const currentAlarmAt = yield* outbound(
					'jobManager.getAlarm',
					() => ctx.storage.getAlarm(),
					{ timeout: Duration.infinity },
				)
				if (currentAlarmAt == null || currentAlarmAt > atMs) {
					yield* outbound(
						'jobManager.setAlarm',
						() => ctx.storage.setAlarm(atMs),
						{ timeout: Duration.infinity },
					)
				}
			}),
		),
	)
}

/**
 * When more due jobs remain after an alarm run (each run processes at most
 * `maxDueJobsPerAlarm` jobs), the resync arms a near-immediate follow-up
 * alarm instead of one at the (already past) next_run_at so backlogs drain
 * across multiple short invocations.
 */
const jobBacklogRearmDelayMs = 1_000

/**
 * Per-user job scheduler Durable Object. Moved from the main worker script
 * (`kody`) via a script-transfer migration (ADR 0016) so each user's existing
 * storage (stored user id, alarm) carried over. Owns alarm arming against the
 * jobs D1 database; actual job execution happens in the main worker through
 * the HOST service binding (`JobsHost`).
 */
export class JobManagerBase extends DurableObject<JobsWorkerEnv> {
	purgeUser(input: { userId: string }) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const userId = input.userId.trim()
				if (!userId) {
					return yield* Effect.fail(
						new Error('Job manager requires a non-empty userId.'),
					)
				}
				// Best effort: deleteAll below still removes persisted scheduler state.
				yield* outbound(
					'jobManager.deleteAlarm',
					() => this.ctx.storage.deleteAlarm(),
					{ timeout: Duration.infinity },
				).pipe(Effect.catch(() => Effect.void))
				yield* outbound(
					'jobManager.deleteAll',
					() => this.ctx.storage.deleteAll(),
					{ timeout: Duration.infinity },
				)
				logJobSchedulerEvent({
					event: 'purge_user',
					userId,
					reason: 'account_deletion',
				})
				return {
					ok: true as const,
					userId,
				}
			}),
		)
	}

	syncAlarm(input: { userId: string; source?: 'alarm' | 'rpc' | 'run_now' }) {
		return runEdge(this.#syncAlarm(input))
	}

	#syncAlarm(input: Parameters<JobManagerBase['syncAlarm']>[0]) {
		return Effect.gen({ self: this }, function* () {
			const userId = input.userId.trim()
			if (!userId) {
				return yield* Effect.fail(
					new Error('Job manager requires a non-empty userId.'),
				)
			}
			return yield* Effect.gen({ self: this }, function* () {
				yield* outbound(
					'jobManager.put',
					() => this.ctx.storage.put(userIdStorageKey, userId),
					{ timeout: Duration.infinity },
				)
				const currentAlarmAt = yield* outbound(
					'jobManager.getAlarm',
					() => this.ctx.storage.getAlarm(),
					{ timeout: Duration.infinity },
				)
				const nextJob = yield* getNextRunnableJob({
					env: this.env,
					userId,
				})
				if (!nextJob) {
					yield* outbound(
						'jobManager.deleteAlarm',
						() => this.ctx.storage.deleteAlarm(),
						{ timeout: Duration.infinity },
					)
					logJobSchedulerEvent({
						event: 'sync_alarm',
						userId,
						currentAlarmAt:
							currentAlarmAt == null
								? null
								: new Date(currentAlarmAt).toISOString(),
						nextJobId: null,
						nextRunAt: null,
						reason: 'no_runnable_job',
					})
					return {
						ok: true as const,
						userId,
						nextRunAt: null,
					}
				}
				const nextRunAtMs = new Date(nextJob.nextRunAt).valueOf()
				const backlogRemains = nextRunAtMs <= (yield* Clock.currentTimeMillis)
				const alarmAtMs = backlogRemains
					? (yield* Clock.currentTimeMillis) + jobBacklogRearmDelayMs
					: nextRunAtMs
				yield* outbound(
					'jobManager.setAlarm',
					() => this.ctx.storage.setAlarm(alarmAtMs),
					{ timeout: Duration.infinity },
				)
				logJobSchedulerEvent({
					event: 'sync_alarm',
					userId,
					currentAlarmAt:
						currentAlarmAt == null
							? null
							: new Date(currentAlarmAt).toISOString(),
					nextJobId: nextJob.id,
					nextRunAt: nextJob.nextRunAt,
					reason: backlogRemains
						? 'backlog_rearmed'
						: currentAlarmAt === nextRunAtMs
							? 'alarm_unchanged'
							: 'alarm_armed',
				})
				return {
					ok: true as const,
					userId,
					nextRunAt: nextJob.nextRunAt,
				}
			}).pipe(
				Effect.tapCause((cause) =>
					Effect.sync(() => {
						const error = unwrapJobManagerError(Cause.squash(cause))
						logJobSchedulerError({
							event: 'sync_alarm_failed',
							userId,
							source: input.source ?? 'rpc',
							...schedulerErrorFields(error),
						})
					}),
				),
			)
		})
	}

	getDebugState(input: { userId: string }): Promise<JobManagerDebugState> {
		return runEdge(this.#getDebugState(input))
	}

	#getDebugState(input: { userId: string }) {
		return Effect.gen({ self: this }, function* () {
			const userId = input.userId.trim()
			if (!userId) {
				return yield* Effect.fail(
					new Error('Job manager requires a non-empty userId.'),
				)
			}
			const [storedUserId, alarmTimestamp, nextJob] = yield* Effect.all(
				[
					outbound(
						'jobManager.get',
						() => this.ctx.storage.get<string>(userIdStorageKey),
						{ timeout: Duration.infinity },
					),
					outbound('jobManager.getAlarm', () => this.ctx.storage.getAlarm(), {
						timeout: Duration.infinity,
					}),
					getNextRunnableJob({
						env: this.env,
						userId,
					}),
				],
				{ concurrency: 'unbounded' },
			)
			const nextRunnableRunAt = nextJob?.nextRunAt ?? null
			const { alarmScheduledFor, alarmInSync, status } =
				resolveJobManagerAlarmState({
					alarmTimestamp,
					nextRunnableRunAt,
				})
			return {
				bindingAvailable: true,
				status,
				storedUserId: storedUserId ?? null,
				alarmScheduledFor,
				nextRunnableJobId: nextJob?.id ?? null,
				nextRunnableRunAt,
				alarmInSync,
			}
		})
	}

	exportUser(input: { userId: string }): Promise<JobManagerDebugState> {
		return runEdge(this.#getDebugState(input))
	}

	alarm(alarmInfo?: { retryCount?: number; isRetry?: boolean }): Promise<void> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const userId = yield* outbound(
					'jobManager.get',
					() => this.ctx.storage.get<string>(userIdStorageKey),
					{ timeout: Duration.infinity },
				)
				if (!userId) {
					yield* outbound(
						'jobManager.deleteAlarm',
						() => this.ctx.storage.deleteAlarm(),
						{ timeout: Duration.infinity },
					)
					logJobSchedulerEvent({
						event: 'alarm_fired',
						reason: 'missing_user_id',
						retryCount: alarmInfo?.retryCount,
						isRetry: alarmInfo?.isRetry,
					})
					return
				}
				logJobSchedulerEvent({
					event: 'alarm_fired',
					userId,
					retryCount: alarmInfo?.retryCount,
					isRetry: alarmInfo?.isRetry,
				})
				const dueJobs = yield* Effect.exit(
					Effect.gen({ self: this }, function* () {
						const result = yield* outbound(
							'jobManager.runDueJobsForUser',
							() => this.env.HOST.runDueJobsForUser({ userId }),
							{
								// The host owns the due-jobs execution budget.
								timeout: Duration.infinity,
							},
						).pipe(Effect.mapError(outboundCause))
						if (result.skippedReason === 'account_deleted') {
							const deferUntilMs =
								(yield* Clock.currentTimeMillis) + jobAccountDeletionDeferralMs
							yield* outbound(
								'jobManager.deferAccountDeletionAlarm',
								() => rearmAlarmPreservingEarlier(this.ctx, deferUntilMs),
								{ timeout: Duration.infinity },
							).pipe(Effect.mapError(outboundCause))
							logJobSchedulerEvent({
								event: 'alarm_deferred',
								userId,
								reason: 'account_deleted',
								retryCount: alarmInfo?.retryCount,
								isRetry: alarmInfo?.isRetry,
								nextRunAt: new Date(deferUntilMs).toISOString(),
							})
							return 'deferred' as const
						}
						logJobSchedulerEvent({
							event: 'run_due_jobs_completed',
							userId,
							dueJobCount: result.dueJobCount,
							successCount: result.successCount,
							errorCount: result.errorCount,
							reason:
								result.dueJobCount === 0
									? 'no_due_jobs_found'
									: 'processed_due_jobs',
							...summarizeSchedulerJobOutcomes(result.jobOutcomes),
						})
					}),
				)
				if (Exit.isSuccess(dueJobs) && dueJobs.value === 'deferred') return
				if (Exit.isFailure(dueJobs)) {
					const error = Cause.squash(dueJobs.cause)
					logJobSchedulerError({
						event: 'alarm_run_due_jobs_failed',
						userId,
						retryCount: alarmInfo?.retryCount,
						isRetry: alarmInfo?.isRetry,
						...schedulerErrorFields(error),
					})
					if (
						yield* tryRearmAlarmForRetryableD1Failure({
							setAlarm: (atMs) => rearmAlarmPreservingEarlier(this.ctx, atMs),
							getAlarm: () => this.ctx.storage.getAlarm(),
							userId,
							error,
							phase: 'run_due_jobs',
							retryCount: alarmInfo?.retryCount,
							isRetry: alarmInfo?.isRetry,
						})
					) {
						return
					}
					const settled = yield* trySettleHungRunDueJobsFailure({
						settleHungDueJobsForUser: (args) =>
							this.env.HOST.settleHungDueJobsForUser(args),
						userId,
						error,
						retryCount: alarmInfo?.retryCount,
						isRetry: alarmInfo?.isRetry,
					})
					// After settlement, sync the next wake to avoid retrying a hung alarm.
					if (!settled) return yield* Effect.fail(error)
				}
				const synced = yield* Effect.exit(
					this.#syncAlarm({ userId, source: 'alarm' }),
				)
				if (Exit.isFailure(synced)) {
					const error = unwrapJobManagerError(Cause.squash(synced.cause))
					logJobSchedulerError({
						event: 'alarm_resync_failed',
						userId,
						retryCount: alarmInfo?.retryCount,
						isRetry: alarmInfo?.isRetry,
						...schedulerErrorFields(error),
					})
					if (
						yield* tryRearmAlarmForRetryableD1Failure({
							setAlarm: (atMs) => rearmAlarmPreservingEarlier(this.ctx, atMs),
							getAlarm: () => this.ctx.storage.getAlarm(),
							userId,
							error,
							phase: 'sync_alarm',
							retryCount: alarmInfo?.retryCount,
							isRetry: alarmInfo?.isRetry,
						})
					) {
						return
					}
					return yield* Effect.fail(error)
				}
			}),
		)
	}

	runNow(input: {
		userId: string
		jobId: string
		callerContext?: McpCallerContext | null
		repoCheckPolicyOverride?: JobRepoCheckPolicy | null
	}) {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const result = yield* Effect.result(
					outbound(
						'jobManager.runJobNow',
						() =>
							this.env.HOST.runJobNow({
								userId: input.userId,
								jobId: input.jobId,
								callerContext: input.callerContext ?? null,
								repoCheckPolicyOverride: input.repoCheckPolicyOverride ?? null,
							}),
						{
							// The host owns the run-now execution budget.
							timeout: Duration.infinity,
						},
					),
				)
				yield* this.#syncAlarm({
					userId: input.userId,
					source: 'run_now',
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.sync(() => {
							console.error('[JobManager.runNow] failed to sync job alarm', {
								userId: input.userId,
								jobId: input.jobId,
								syncError: unwrapJobManagerError(Cause.squash(cause)),
							})
						}),
					),
				)
				if (Result.isFailure(result))
					return yield* Effect.fail(outboundCause(result.failure))
				return result.success
			}),
		)
	}
}

export const JobManager = Sentry.instrumentDurableObjectWithSentry(
	(env: JobsWorkerEnv) => buildSentryOptions(env),
	JobManagerBase,
)
