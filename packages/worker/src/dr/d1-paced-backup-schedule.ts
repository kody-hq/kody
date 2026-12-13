import { readDrBackupS3Config } from '#worker/dr/backup-s3.ts'

/**
 * Paced D1 backup shares the nightly DR export window so both lanes
 * drain during the same low-traffic hours. Roughly 00:30–06:10 UTC on the
 * every-5-minute cron (~68 ticks × 45 s). Outside the window, catch-up resumes
 * incomplete nights under the same budget.
 */
export function shouldRunD1PacedBackupCron(now: Date) {
	const minutes = now.getUTCHours() * 60 + now.getUTCMinutes()
	return minutes >= 30 && minutes <= 6 * 60 + 10
}

/** How many prior UTC days catch-up / watchdog scan for unfinished nights. */
export const d1PacedBackupCatchUpLookbackDays = 14

/**
 * Daytime catch-up: every worker cron tick outside the nightly window resumes
 * the oldest incomplete paced night in the lookback.
 */
export function shouldRunD1PacedBackupCatchUpCron(now: Date) {
	if (shouldRunD1PacedBackupCron(now)) return false
	return now.getUTCMinutes() % 5 === 0
}

/**
 * One cron tick after the window closes (06:15–06:19 UTC). Fails loudly when
 * tonight's paced staging is still missing or yesterday never sealed.
 */
export function shouldRunD1PacedBackupWatchdogCron(now: Date) {
	const minutes = now.getUTCHours() * 60 + now.getUTCMinutes()
	return minutes >= 6 * 60 + 15 && minutes < 6 * 60 + 20
}

/**
 * From this UTC hour, hourly freshness also requires today's staged sources to
 * be sealed. Seals that run past 06:15 finish in daytime catch-up first.
 */
export const d1PacedTodaySealGraceUtcHour = 12

/**
 * Hourly freshness (xx:45 UTC, outside the nightly window): every staged bound
 * source must have a sealed paced night for yesterday, and for today from
 * `d1PacedTodaySealGraceUtcHour`.
 */
export function shouldRunD1PacedFreshnessCron(now: Date) {
	if (shouldRunD1PacedBackupCron(now)) return false
	if (shouldRunD1PacedBackupWatchdogCron(now)) return false
	return now.getUTCMinutes() === 45
}

export {
	isPastD1PacedRestoreDrillDeadline,
	shouldRunD1PacedRestoreDrillCron,
} from '@kody-internal/shared/jobs/scheduled-lanes.ts'

/**
 * Paced D1 backup runs wherever the DR S3 credentials (shared with
 * `DR_EXPORT`) are set. Source list (`DR_D1_PACED_SOURCES`) is validated at
 * tick time.
 */
export function isD1PacedBackupConfigured(
	env: Pick<
		Env,
		| 'DR_BACKUP_ACCOUNT_ID'
		| 'DR_BACKUP_BUCKET_NAME'
		| 'DR_BACKUP_ACCESS_KEY_ID'
		| 'DR_BACKUP_SECRET_ACCESS_KEY'
	>,
) {
	return readDrBackupS3Config(env) !== null
}

/**
 * Weekly restore drill is separately gated so it can be paused without
 * disabling the paced backup lane. Jobs still dispatch the lane on Sunday
 * cadence; the tick exits cheaply when this is not literal `"true"`.
 */
export function isD1PacedRestoreDrillConfigured(
	env: Pick<Env, 'DR_D1_PACED_RESTORE_DRILL_ENABLED'> &
		Parameters<typeof isD1PacedBackupConfigured>[0],
) {
	return (
		env.DR_D1_PACED_RESTORE_DRILL_ENABLED?.trim() === 'true' &&
		isD1PacedBackupConfigured(env)
	)
}
