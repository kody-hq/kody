import * as Sentry from '@sentry/cloudflare'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { runD1WithRetry } from '@kody-internal/shared/d1-retry.ts'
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
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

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

async function syncUserAlarms(input: {
	env: JobsWorkerEnv
	userIds: ReadonlyArray<OwnerId>
}): Promise<{ synced: number; failed: number; skippedBudget: number }> {
	const startedAt = Date.now()
	let synced = 0
	let failed = 0
	let next = 0
	const lane = async () => {
		while (
			next < input.userIds.length &&
			Date.now() - startedAt < jobManagerSyncBudgetMs
		) {
			const userId = input.userIds[next]!
			next += 1
			try {
				await withDeadline(
					{
						label: 'job watchdog: JobManager syncAlarm',
						timeoutMs: jobManagerSyncTimeoutMs,
					},
					() => jobManagerStub(input.env, userId).syncAlarm({ userId }),
				)
				synced += 1
				logJobSchedulerEvent({
					event: 'watchdog_sync_alarm',
					userId,
					reason: 'silently_overdue_or_stuck_skipped',
				})
			} catch (error) {
				failed += 1
				reportConsumerWarning('job-schedule-watchdog-sync-failed', {
					userId,
					error: error instanceof Error ? error.message : String(error),
				})
			}
		}
	}
	const lanes = Math.min(jobManagerSyncConcurrency, input.userIds.length)
	await Promise.all(Array.from({ length: lanes }, lane))
	return { synced, failed, skippedBudget: input.userIds.length - next }
}

const d1Deadline = (label: string) => ({
	label: `job watchdog: ${label}`,
	timeoutMs: outboundTimeoutMs.d1,
})

async function readAlertCooldownActive(input: {
	env: JobsWorkerEnv
	now: Date
}): Promise<boolean> {
	try {
		const lastSentRaw = await runD1WithRetry(() =>
			withDeadline(d1Deadline('read alert cooldown'), () =>
				getWorkerStateValue(
					input.env.JOBS_DB,
					jobScheduleWatchdogAlertStateKey,
				),
			),
		)
		const lastSentMs = lastSentRaw ? Number(lastSentRaw) : NaN
		return (
			Number.isFinite(lastSentMs) &&
			input.now.getTime() - lastSentMs <
				jobScheduleWatchdogAlertCooldownMinutes * 60_000
		)
	} catch (error) {
		// Fail open: a missed cooldown costs a duplicate alert, a thrown one
		// costs the alert.
		reportConsumerWarning('job-schedule-watchdog-cooldown-read-failed', {
			error: error instanceof Error ? error.message : String(error),
		})
		return false
	}
}

async function collectPagedJobRows(input: {
	page: (after: JobRow | null) => Promise<Array<JobRow>>
}): Promise<{ rows: Array<JobRow>; truncated: boolean }> {
	const rows: Array<JobRow> = []
	let after: JobRow | null = null
	while (true) {
		const page = await runD1WithRetry(() =>
			withDeadline(d1Deadline('scan page'), () => input.page(after)),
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
		after = page[page.length - 1]!
	}
	return { rows, truncated: false }
}

async function maybeCaptureWatchdogAlert(input: {
	env: JobsWorkerEnv
	now: Date
	result: Omit<JobScheduleWatchdogResult, 'alerted'>
	overdueSample: Array<JobRow>
	stuckSample: Array<JobRow>
}): Promise<boolean> {
	if (
		input.result.overdueJobCount === 0 &&
		input.result.stuckSkippedJobCount === 0
	) {
		return false
	}

	// Cooldown lives in the jobs D1 (jobs_worker_state), replacing the main
	// worker's BUNDLE_ARTIFACTS_KV cooldown key from before the extraction.
	const alerted = !(await readAlertCooldownActive(input))
	if (alerted) {
		try {
			await runD1WithRetry(() =>
				withDeadline(d1Deadline('write alert cooldown'), () =>
					putWorkerStateValue(
						input.env.JOBS_DB,
						jobScheduleWatchdogAlertStateKey,
						String(input.now.getTime()),
					),
				),
			)
		} catch (error) {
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
}

/**
 * Scan silently overdue and stuck-skipped jobs, repair stuck fences, and
 * best-effort re-arm each affected user's JobManager alarm (at most 50 users
 * per tick; individual syncs may fail; scans may be truncated). Caps page
 * accumulation and Sentry cooldown live in this module; cadence is
 * `shouldRunJobScheduleWatchdogCron` (every 15 minutes).
 */
export async function runJobScheduleWatchdogTick(input: {
	env: JobsWorkerEnv
	now?: Date
}): Promise<JobScheduleWatchdogResult> {
	const now = input.now ?? new Date()
	const nowIso = now.toISOString()
	const overdueBeforeIso = new Date(
		now.getTime() - jobScheduleWatchdogGraceMs,
	).toISOString()

	const overduePage = await collectPagedJobRows({
		page: (after) =>
			listSilentlyOverdueJobRowsPage(input.env.JOBS_DB, {
				overdueBeforeIso,
				nowIso,
				after,
				limit: jobScheduleWatchdogPageSize,
			}),
	})
	const stuckPage = await collectPagedJobRows({
		page: (after) =>
			listStuckSkippedJobRowsPage(input.env.JOBS_DB, {
				nowIso,
				afterId: after?.id ?? null,
				limit: jobScheduleWatchdogPageSize,
			}),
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
		try {
			// Advance from the stuck occurrence, not wall clock, so late repair
			// cannot skip intermediate firings (at-most-one catch-up per pass).
			const nextRunAt = computeNextRunAt({
				schedule: row.record.schedule,
				timezone: row.record.timezone,
				from: row.next_run_at,
			})
			// The pre-extraction watchdog wrapped this in the main worker's
			// account write lease. Account deletion now serializes through
			// JobsService.purgeUser (which deletes every row for the user), so a
			// stuck-fence advance racing a purge at worst repairs a row that is
			// deleted moments later.
			const repaired = await runD1WithRetry(() =>
				withDeadline(d1Deadline('advance stuck job'), () =>
					advanceStuckSkippedJobNextRunAt({
						db: input.env.JOBS_DB,
						userId: row.user_id,
						jobId: row.id,
						nextRunAt,
						updatedAt: nowIso,
					}),
				),
			)
			if (repaired) {
				repairedStuckJobCount += 1
				logJobSchedulerEvent({
					event: 'watchdog_repaired_stuck_skipped_job',
					userId: row.user_id,
					jobId: row.id,
					scheduleType: row.record.schedule.type,
					nextRunAt,
					reason: 'last_completed_equals_occurrence',
				})
			}
		} catch (error) {
			reportConsumerWarning('job-schedule-watchdog-repair-failed', {
				jobId: row.id,
				userId: row.user_id,
				error: error instanceof Error ? error.message : String(error),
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
	const syncOutcome = await syncUserAlarms({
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
	const alerted = await maybeCaptureWatchdogAlert({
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
}
