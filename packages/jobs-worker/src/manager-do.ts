import * as Sentry from '@sentry/cloudflare'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { JobManagerDebugState } from '@kody-internal/shared/jobs/manager-debug.ts'
import type {
	RunJobNowFollowInput,
	RunJobNowFollowResult,
} from '@kody-internal/shared/jobs/rpc.ts'
import { resolveJobManagerAlarmState } from '@kody-internal/shared/jobs/manager-state.ts'
import {
	logJobSchedulerError,
	logJobSchedulerEvent,
	schedulerErrorFields,
	summarizeSchedulerJobOutcomes,
} from '@kody-internal/shared/jobs/scheduler-logging.ts'
import type { JobRepoCheckPolicy } from '@kody-internal/shared/jobs/types.ts'
import { DurableObject } from 'cloudflare:workers'
import { observeDurableObjectWrites } from '@kody-internal/shared/observe-writes.ts'
import type { JobsWorkerEnv } from './env.ts'
import {
	jobAccountDeletionDeferralMs,
	tryRearmAlarmForRetryableD1Failure,
	trySettleHungRunDueJobsFailure,
} from './manager-alarm-deferral.ts'
import { buildSentryOptions } from './sentry-options.ts'
import { getNextRunnableJob } from './store.ts'

const userIdStorageKey = 'user-id'
const runNowWaitBudgetMs = 45_000

type AlarmSync = {
	userId: string
	source?: 'alarm' | 'rpc' | 'run_now'
}

/**
 * Atomically rearm while keeping any earlier wake already scheduled on this
 * DO (for example a nearer job armed via syncAlarm). `setAlarm` replaces the
 * single DO alarm; without a get-then-set under concurrency block we could
 * push a nearer schedule out to the D1 backoff.
 */
async function rearmAlarmPreservingEarlier(
	ctx: DurableObjectState,
	atMs: number,
): Promise<boolean> {
	return ctx.blockConcurrencyWhile(async () => {
		const currentAlarmAt = await ctx.storage.getAlarm()
		if (currentAlarmAt != null && currentAlarmAt <= atMs) return false
		await ctx.storage.setAlarm(atMs)
		return true
	})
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
	constructor(ctx: DurableObjectState, env: JobsWorkerEnv) {
		const userId = ctx.id?.name
		super(
			userId && env.SENTRY_ENVIRONMENT === 'production'
				? observeDurableObjectWrites(ctx, (rowsWritten) => {
						ctx.waitUntil(
							env.HOST.recordJobManagerWrites({ userId, rowsWritten }).catch(
								(error: unknown) => {
									console.debug('job-manager-write-meter-failed', error)
									return { ok: false as const }
								},
							),
						)
					})
				: ctx,
			env,
		)
	}
	#alarmUpdates = Promise.resolve()
	#purgeGeneration = 0

	// D1 reads yield to incoming events. Serialize the read and alarm write
	// together so a slow, older result cannot erase a newer wake. Keep the
	// rest of the DO responsive while D1 is busy, including HOST callbacks.
	#updateAlarm<T>(update: () => Promise<T>): Promise<T> {
		const result = this.#alarmUpdates.then(update)
		this.#alarmUpdates = result
			.then(() => undefined)
			// The caller receives the rejection via result. Let the next sync retry.
			.catch(() => {})
		return result
	}

	async purgeUser(input: { userId: string }) {
		const userId = input.userId.trim()
		if (!userId) {
			throw new Error('Job manager requires a non-empty userId.')
		}
		this.#purgeGeneration++
		await this.#updateAlarm(async () => {
			await this.ctx.storage.deleteAlarm().catch(() => {
				// Best effort: deleteAll below still removes persisted scheduler state.
			})
			await this.ctx.storage.deleteAll()
		})
		logJobSchedulerEvent({
			event: 'purge_user',
			userId,
			reason: 'account_deletion',
		})
		return {
			ok: true as const,
			userId,
		}
	}

	async syncAlarm(input: AlarmSync) {
		return this.#updateAlarm(() => this.#syncAlarm(input))
	}

	async #syncAlarm(input: AlarmSync) {
		const userId = input.userId.trim()
		if (!userId) {
			throw new Error('Job manager requires a non-empty userId.')
		}
		try {
			await this.ctx.storage.put(userIdStorageKey, userId)
			const currentAlarmAt = await this.ctx.storage.getAlarm()
			const nextJob = await getNextRunnableJob({
				env: this.env,
				userId,
			})
			if (!nextJob) {
				await this.ctx.storage.deleteAlarm()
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
			const now = Date.now()
			let reason = 'alarm_unchanged'
			if (nextRunAtMs <= now) {
				// Repeated syncs must not keep pushing a due job out another
				// second. The previous alarm may have fired during the D1 read.
				if (
					await rearmAlarmPreservingEarlier(
						this.ctx,
						now + jobBacklogRearmDelayMs,
					)
				) {
					reason = 'backlog_rearmed'
				}
			} else {
				await this.ctx.storage.setAlarm(nextRunAtMs)
				if (currentAlarmAt !== nextRunAtMs) reason = 'alarm_armed'
			}
			logJobSchedulerEvent({
				event: 'sync_alarm',
				userId,
				currentAlarmAt:
					currentAlarmAt == null
						? null
						: new Date(currentAlarmAt).toISOString(),
				nextJobId: nextJob.id,
				nextRunAt: nextJob.nextRunAt,
				reason,
			})
			return {
				ok: true as const,
				userId,
				nextRunAt: nextJob.nextRunAt,
			}
		} catch (error) {
			logJobSchedulerError({
				event: 'sync_alarm_failed',
				userId,
				source: input.source ?? 'rpc',
				...schedulerErrorFields(error),
			})
			throw error
		}
	}

	async getDebugState(input: {
		userId: string
	}): Promise<JobManagerDebugState> {
		const userId = input.userId.trim()
		if (!userId) {
			throw new Error('Job manager requires a non-empty userId.')
		}
		const [storedUserId, alarmTimestamp, nextJob] = await Promise.all([
			this.ctx.storage.get<string>(userIdStorageKey),
			this.ctx.storage.getAlarm(),
			getNextRunnableJob({
				env: this.env,
				userId,
			}),
		])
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
	}

	async exportUser(input: { userId: string }): Promise<JobManagerDebugState> {
		return this.getDebugState(input)
	}

	async alarm(alarmInfo?: {
		retryCount?: number
		isRetry?: boolean
	}): Promise<void> {
		const generation = this.#purgeGeneration
		const purged = () => generation !== this.#purgeGeneration
		const userId = await this.#updateAlarm(async () => {
			const id = await this.ctx.storage.get<string>(userIdStorageKey)
			if (!id) await this.ctx.storage.deleteAlarm()
			return id
		})
		if (purged()) return
		if (!userId) {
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
		const rearm = (atMs: number) =>
			this.#updateAlarm(async () => {
				if (!purged()) {
					await rearmAlarmPreservingEarlier(this.ctx, atMs)
				}
			})
		try {
			const result = await this.env.HOST.runDueJobsForUser({ userId })
			if (purged()) return
			if (result.skippedReason === 'account_deleted') {
				const deferUntilMs = Date.now() + jobAccountDeletionDeferralMs
				await rearm(deferUntilMs)
				logJobSchedulerEvent({
					event: 'alarm_deferred',
					userId,
					reason: 'account_deleted',
					retryCount: alarmInfo?.retryCount,
					isRetry: alarmInfo?.isRetry,
					nextRunAt: new Date(deferUntilMs).toISOString(),
				})
				return
			}
			logJobSchedulerEvent({
				event: 'run_due_jobs_completed',
				userId,
				dueJobCount: result.dueJobCount,
				successCount: result.successCount,
				errorCount: result.errorCount,
				reason:
					result.dueJobCount === 0 ? 'no_due_jobs_found' : 'processed_due_jobs',
				...summarizeSchedulerJobOutcomes(result.jobOutcomes),
			})
		} catch (error) {
			if (purged()) return
			logJobSchedulerError({
				event: 'alarm_run_due_jobs_failed',
				userId,
				retryCount: alarmInfo?.retryCount,
				isRetry: alarmInfo?.isRetry,
				...schedulerErrorFields(error),
			})
			if (
				await tryRearmAlarmForRetryableD1Failure({
					setAlarm: rearm,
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
			if (purged()) return
			if (
				await trySettleHungRunDueJobsFailure({
					settleHungDueJobsForUser: (args) =>
						this.env.HOST.settleHungDueJobsForUser(args),
					userId,
					error,
					retryCount: alarmInfo?.retryCount,
					isRetry: alarmInfo?.isRetry,
				})
			) {
				// Fall through to syncAlarm so the next wake is armed; do not
				// rethrow or Cloudflare will retry the same hung alarm.
			} else {
				throw error
			}
		}
		if (purged()) return
		try {
			await this.syncAlarm({ userId, source: 'alarm' })
		} catch (error) {
			if (purged()) return
			logJobSchedulerError({
				event: 'alarm_resync_failed',
				userId,
				retryCount: alarmInfo?.retryCount,
				isRetry: alarmInfo?.isRetry,
				...schedulerErrorFields(error),
			})
			if (
				await tryRearmAlarmForRetryableD1Failure({
					setAlarm: rearm,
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
			throw error
		}
	}

	async runNowFollow(
		input: RunJobNowFollowInput,
	): Promise<RunJobNowFollowResult> {
		const deadline = Date.now() + runNowWaitBudgetMs
		const started = Promise.withResolvers<string>()
		const work = this.runNow({
			...input,
			onStarted: async (runId) => started.resolve(runId),
		})
		const settled = work.then(
			(result) => {
				started.reject(new Error('Job run did not acknowledge its start.'))
				return { ok: true, result } as const
			},
			(error: unknown) => {
				started.reject(error)
				return { ok: false, error } as const
			},
		)
		this.ctx.waitUntil(settled)
		const run_id = await started.promise
		const pending = { status: 'in_progress', run_id } as const
		if (!input.wait) return pending
		if (input.waitForCompletion) {
			const outcome = await settled
			if (!outcome.ok) throw outcome.error
			const { result } = outcome
			if (result.execution.ok && result.execution.deferred) return pending
			return { status: 'completed', run_id, ...result }
		}
		if (Date.now() >= deadline) return pending
		let timer: ReturnType<typeof setTimeout> | undefined
		try {
			return await Promise.race([
				settled.then((outcome) => {
					if (!outcome.ok) return pending
					const { result } = outcome
					return result.execution.ok && result.execution.deferred
						? pending
						: { status: 'completed' as const, run_id, ...result }
				}),
				new Promise<typeof pending>((resolve) => {
					timer = setTimeout(
						() => resolve(pending),
						Math.max(0, deadline - Date.now()),
					)
				}),
			])
		} finally {
			clearTimeout(timer)
		}
	}

	async runNow(input: {
		userId: string
		jobId: string
		callerContext?: McpCallerContext | null
		repoCheckPolicyOverride?: JobRepoCheckPolicy | null
		onStarted?: (runId: string) => Promise<void>
	}) {
		const generation = this.#purgeGeneration
		const run = await this.env.HOST.runJobNow({
			userId: input.userId,
			jobId: input.jobId,
			callerContext: input.callerContext ?? null,
			repoCheckPolicyOverride: input.repoCheckPolicyOverride ?? null,
			...(input.onStarted ? { onStarted: input.onStarted } : {}),
		}).then(
			(result) => ({ ok: true as const, result }),
			(error: unknown) => ({ ok: false as const, error }),
		)
		try {
			if (generation === this.#purgeGeneration) {
				await this.syncAlarm({ userId: input.userId, source: 'run_now' })
			}
		} catch (syncError) {
			console.error('[JobManager.runNow] failed to sync job alarm', {
				userId: input.userId,
				jobId: input.jobId,
				syncError,
			})
		}
		if (!run.ok) throw run.error
		return run.result
	}
}

export const JobManager = Sentry.instrumentDurableObjectWithSentry(
	(env: JobsWorkerEnv) => buildSentryOptions(env),
	JobManagerBase,
)
