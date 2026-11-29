import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	advanceStuckSkippedJobNextRunAt,
	listSilentlyOverdueJobRowsPage,
	listStuckSkippedJobRowsPage,
	type JobRow,
} from '@kody-internal/shared/jobs/repo.ts'
import { computeNextRunAt } from '@kody-internal/shared/jobs/schedule.ts'
import { logJobSchedulerEvent } from '@kody-internal/shared/jobs/scheduler-logging.ts'
import type { JobsWorkerEnv } from './env.ts'
import { jobManagerStub } from './manager.ts'
import { getWorkerStateValue, putWorkerStateValue } from './store.ts'
import { reportConsumerWarning } from './consumer-errors.ts'
import { DeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import { withJobsD1Retry } from './d1-retry.ts'

/**
 * Platform cron that detects enabled recurring jobs that should already have
 * run (or are permanently skipped by a stuck occurrence fence) and
 * best-effort re-arms each affected user's JobManager alarm (at most 50 users
 * per tick, stalest first, 5 at a time inside a 5 minute budget; individual syncs may fail; scans may be truncated). Complements
 * at-least-once claim safety: leases recover overlapping runs, but nothing
 * else notices when a per-user Durable Object alarm is lost or a fence leaves
 * next_run_at stuck.
 */

/** Due jobs older than this are treated as silently overdue. */
const jobScheduleWatchdogGraceMs = 5 * 60 * 1_000
const jobScheduleWatchdogPageSize = 100
/** Cap cross-user page accumulation so a large backlog cannot OOM the cron. */
const jobScheduleWatchdogMaxRowsPerTick = 5_000
const jobScheduleWatchdogMaxUsersPerTick = 50
const jobScheduleWatchdogMaxJobsLogged = 20
/** Avoid re-paging Sentry on the same sustained overdue set every tick. */
const jobScheduleWatchdogAlertCooldownMinutes = 6 * 60
const jobScheduleWatchdogAlertStateKey = 'ops-alert:job-schedule-watchdog:v1'

export type JobScheduleWatchdogResult = {
	overdueJobCount: number
	stuckSkippedJobCount: number
	repairedStuckJobCount: number
	usersSynced: number
	usersFailedSync: number
	usersSkippedCap: number
	scanTruncated: boolean
	alerted: boolean
}

function summarizeJobs(rows: Array<JobRow>) {
	// Omit user-authored job names from ops/Sentry payloads; job ids are enough.
	// Detection uses scheduling fences (next_run_at / claim / completed-for);
	// last_run_at is retention/observability and not needed in the sample.
	return rows.slice(0, jobScheduleWatchdogMaxJobsLogged).map((row) => ({
		jobId: row.id,
		userId: row.user_id,
		nextRunAt: row.next_run_at,
		lastCompletedScheduledFor: row.last_completed_scheduled_for,
	}))
}

/** One hung JobManager must not stall the tick for every later user. */
const jobManagerSyncTimeoutMs = 30_000
const jobManagerSyncConcurrency = 5
/**
 * No new sync starts after this, so the alert lane runs well inside the
 * 15 minute cron limit. In-flight syncs finish within their own deadline.
 */
const jobManagerSyncBudgetMs = 5 * 60 * 1_000

const syncUserAlarms = Effect.fn('jobsWatchdog.syncUserAlarms')(
	function* (input: { env: JobsWorkerEnv; userIds: ReadonlyArray<OwnerId> }) {
		const startedAt = yield* Clock.currentTimeMillis
		let synced = 0
		let failed = 0
		let next = 0
		const lane = Effect.fn('jobsWatchdog.syncLane')(function* () {
			while (
				next < input.userIds.length &&
				(yield* Clock.currentTimeMillis) - startedAt < jobManagerSyncBudgetMs
			) {
				const userId = input.userIds[next]!
				next += 1
				const label = 'job watchdog: JobManager syncAlarm'
				const result = yield* Effect.result(
					outbound(
						label,
						// oxlint-disable-next-line kody-custom/require-outbound-deadline -- outbound applies jobManagerSyncTimeoutMs.
						() => jobManagerStub(input.env, userId).syncAlarm({ userId }),
						{ timeout: jobManagerSyncTimeoutMs },
					),
				)
				if (Result.isSuccess(result)) {
					synced += 1
					logJobSchedulerEvent({
						event: 'watchdog_sync_alarm',
						userId,
						reason: 'silently_overdue_or_stuck_skipped',
					})
				} else {
					const error =
						result.failure.reason === 'timeout'
							? new DeadlineExceededError(label, jobManagerSyncTimeoutMs)
							: outboundCause(result.failure)
					failed += 1
					reportConsumerWarning('job-schedule-watchdog-sync-failed', {
						userId,
						error: error instanceof Error ? error.message : String(error),
					})
				}
			}
		})
		const lanes = Math.min(jobManagerSyncConcurrency, input.userIds.length)
		yield* Effect.forEach(Array.from({ length: lanes }), () => lane(), {
			concurrency: jobManagerSyncConcurrency,
			discard: true,
		})
		return { synced, failed, skippedBudget: input.userIds.length - next }
	},
)

const readAlertCooldownActive = Effect.fn(
	'jobsWatchdog.readAlertCooldownActive',
)(function* (input: { env: JobsWorkerEnv; now: Date }) {
	const result = yield* Effect.result(
		// oxlint-disable-next-line kody-custom/require-outbound-deadline -- The store applies the D1 deadline and retry schedule.
		getWorkerStateValue(input.env.JOBS_DB, jobScheduleWatchdogAlertStateKey),
	)
	if (Result.isFailure(result)) {
		const error = result.failure
		// Fail open: a missed cooldown costs a duplicate alert, a thrown one
		// costs the alert.
		reportConsumerWarning('job-schedule-watchdog-cooldown-read-failed', {
			error: error instanceof Error ? error.message : String(error),
		})
		return false
	}
	const lastSentMs = result.success ? Number(result.success) : NaN
	return (
		Number.isFinite(lastSentMs) &&
		input.now.getTime() - lastSentMs <
			jobScheduleWatchdogAlertCooldownMinutes * 60_000
	)
})

const collectPagedJobRows = Effect.fn('jobsWatchdog.collectPagedJobRows')(
	function* (input: {
		page: (afterId: string | null) => Effect.Effect<Array<JobRow>, unknown>
	}) {
		const rows: Array<JobRow> = []
		let afterId: string | null = null
		while (true) {
			const page: Array<JobRow> = yield* withJobsD1Retry(
				'job watchdog: scan page',
				input.page(afterId),
			)
			if (page.length === 0) break
			rows.push(...page)
			if (page.length < jobScheduleWatchdogPageSize) {
				return { rows, truncated: false }
			}
			if (rows.length >= jobScheduleWatchdogMaxRowsPerTick) {
				return {
					rows: rows.slice(0, jobScheduleWatchdogMaxRowsPerTick),
					truncated: true,
				}
			}
			afterId = page[page.length - 1]!.id
		}
		return { rows, truncated: false }
	},
)

const maybeCaptureWatchdogAlert = Effect.fn(
	'jobsWatchdog.maybeCaptureWatchdogAlert',
)(function* (input: {
	env: JobsWorkerEnv
	now: Date
	result: Omit<JobScheduleWatchdogResult, 'alerted'>
	overdueSample: Array<JobRow>
	stuckSample: Array<JobRow>
}) {
	if (
		input.result.overdueJobCount === 0 &&
		input.result.stuckSkippedJobCount === 0
	) {
		return false
	}

	// Cooldown lives in the jobs D1 (jobs_worker_state), replacing the main
	// worker's BUNDLE_ARTIFACTS_KV cooldown key from before the extraction.
	const alerted = !(yield* readAlertCooldownActive(input))
	if (alerted) {
		const written = yield* Effect.result(
			// oxlint-disable-next-line kody-custom/require-outbound-deadline -- The store applies the D1 deadline and retry schedule.
			putWorkerStateValue(
				input.env.JOBS_DB,
				jobScheduleWatchdogAlertStateKey,
				String(input.now.getTime()),
			),
		)
		if (Result.isFailure(written)) {
			const error = written.failure
			reportConsumerWarning('job-schedule-watchdog-cooldown-write-failed', {
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}

	const payload = {
		...input.result,
		overdueSample: summarizeJobs(input.overdueSample),
		stuckSample: summarizeJobs(input.stuckSample),
	}
	reportConsumerWarning('job-schedule-watchdog-overdue', payload)
	if (alerted) {
		Sentry.withScope((scope) => {
			scope.setTag('scheduled.lane', 'job_schedule_watchdog')
			scope.setContext('job_schedule_watchdog', payload)
			Sentry.captureMessage(
				'Enabled jobs were silently overdue or stuck-skipped; JobManager alarms were re-synced.',
				'warning',
			)
		})
	}
	return alerted
})

/**
 * Scan silently overdue and stuck-skipped jobs, repair stuck fences, and
 * best-effort re-arm each affected user's JobManager alarm (at most 50 users
 * per tick; individual syncs may fail; scans may be truncated). Caps page
 * accumulation and Sentry cooldown live in this module; cadence is
 * `shouldRunJobScheduleWatchdogCron` (every 15 minutes).
 */
export const runJobScheduleWatchdogTick = Effect.fn(
	'jobsWatchdog.runJobScheduleWatchdogTick',
)(function* (input: {
	env: JobsWorkerEnv
	now?: Date
}): Effect.fn.Return<JobScheduleWatchdogResult, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const nowIso = now.toISOString()
	const overdueBeforeIso = new Date(
		now.getTime() - jobScheduleWatchdogGraceMs,
	).toISOString()

	const overduePage = yield* collectPagedJobRows({
		page: (afterId) =>
			legacy('listSilentlyOverdueJobRowsPage', () =>
				listSilentlyOverdueJobRowsPage(input.env.JOBS_DB, {
					overdueBeforeIso,
					nowIso,
					afterId,
					limit: jobScheduleWatchdogPageSize,
				}),
			),
	})
	const stuckPage = yield* collectPagedJobRows({
		page: (afterId) =>
			legacy('listStuckSkippedJobRowsPage', () =>
				listStuckSkippedJobRowsPage(input.env.JOBS_DB, {
					nowIso,
					afterId,
					limit: jobScheduleWatchdogPageSize,
				}),
			),
	})
	const overdueRows = overduePage.rows
	const stuckRows = stuckPage.rows
	const scanTruncated = overduePage.truncated || stuckPage.truncated

	let repairedStuckJobCount = 0
	const oldestDueByUser = new Map<OwnerId, string>()
	for (const row of [...overdueRows, ...stuckRows]) {
		const known = oldestDueByUser.get(row.user_id)
		if (known === undefined || row.next_run_at < known) {
			oldestDueByUser.set(row.user_id, row.next_run_at)
		}
	}

	for (const row of stuckRows) {
		const repair = yield* Effect.result(
			Effect.gen(function* () {
				// Advance from the stuck occurrence, so late repair cannot skip
				// intermediate firings (at-most-one catch-up per pass).
				const nextRunAt = yield* Effect.try({
					try: () =>
						computeNextRunAt({
							schedule: row.record.schedule,
							timezone: row.record.timezone,
							from: row.next_run_at,
						}),
					catch: (error) => error,
				})
				// JobsService.purgeUser deletes every row for the user. A stuck-fence
				// advance racing a purge at worst repairs a row deleted moments later.
				const repaired = yield* withJobsD1Retry(
					'job watchdog: advance stuck job',
					legacy('advanceStuckSkippedJobNextRunAt', () =>
						advanceStuckSkippedJobNextRunAt({
							db: input.env.JOBS_DB,
							userId: row.user_id,
							jobId: row.id,
							nextRunAt,
							updatedAt: nowIso,
						}),
					),
				)
				return { repaired, nextRunAt }
			}),
		)
		if (Result.isFailure(repair)) {
			const error = repair.failure
			reportConsumerWarning('job-schedule-watchdog-repair-failed', {
				jobId: row.id,
				userId: row.user_id,
				error: error instanceof Error ? error.message : String(error),
			})
		} else if (repair.success.repaired) {
			repairedStuckJobCount += 1
			logJobSchedulerEvent({
				event: 'watchdog_repaired_stuck_skipped_job',
				userId: row.user_id,
				jobId: row.id,
				scheduleType: row.record.schedule.type,
				nextRunAt: repair.success.nextRunAt,
				reason: 'last_completed_equals_occurrence',
			})
		}
	}

	// Stalest owner first, so the per-tick cap defers the freshest backlog
	// instead of always dropping the same owners late in id order.
	const userIds = [...oldestDueByUser.keys()].sort(
		(a, b) =>
			oldestDueByUser.get(a)!.localeCompare(oldestDueByUser.get(b)!) ||
			a.localeCompare(b),
	)
	const usersToSync = userIds.slice(0, jobScheduleWatchdogMaxUsersPerTick)
	const syncOutcome = yield* syncUserAlarms({
		env: input.env,
		userIds: usersToSync,
	})
	const usersSynced = syncOutcome.synced
	const usersFailedSync = syncOutcome.failed
	const usersSkippedCap =
		userIds.length - usersToSync.length + syncOutcome.skippedBudget

	const baseResult = {
		overdueJobCount: overdueRows.length,
		stuckSkippedJobCount: stuckRows.length,
		repairedStuckJobCount,
		usersSynced,
		usersFailedSync,
		usersSkippedCap,
		scanTruncated,
	}
	const alerted = yield* maybeCaptureWatchdogAlert({
		env: input.env,
		now,
		result: baseResult,
		overdueSample: overdueRows,
		stuckSample: stuckRows,
	})

	return {
		...baseResult,
		alerted,
	}
})
