/**
 * The hourly `recap_rollups` scheduled lane: keep `recap_monthly_rollups`
 * current, fill older months once, copy finished days into the raw-year
 * archive, and drop finished raw years. Every step is idempotent and
 * resumable, so a failed or skipped run is repaired by the next one.
 */

import * as Sentry from '@sentry/cloudflare'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	archiveRecapDays,
	pruneRecapArchive,
	type RecapArchiveBucket,
	type RecapArchivePruneResult,
	type RecapArchiveRunResult,
	recapStatePrefix,
} from './recap-archive.ts'
import {
	addMonths,
	backfillRecapMonthFromUsageRollups,
	isRecapMonthAnalyticsComplete,
	rebuildRecapMonthFromEvents,
	type RecapMonthResult,
	type RecapRollupsEnv,
} from './recap-rollups.ts'

/** Months of billing `usage_rollups` history (its retention) to backfill. */
export const recapBackfillMonths = 24

/** Older months one run fills. */
export const recapBackfillMonthsPerRun = 4

/** Days into a month the previous month is still rebuilt from events. */
export const recapPreviousMonthRebuildDays = 7

const backfillMarkerPrefix = `${recapStatePrefix}backfill/`

export type RecapRollupsLaneEnv = RecapRollupsEnv & {
	RECAP_ARCHIVE?: RecapArchiveBucket
}

export type RecapRollupsLaneResult = {
	rebuilt: Array<RecapMonthResult>
	backfilled: Array<RecapMonthResult>
	archive: RecapArchiveRunResult | null
	prune: RecapArchivePruneResult | null
	errors: Array<string>
}

/** Months the live rebuild owns this run, newest first. */
export function recapLiveMonths(now: Date) {
	const current = now.toISOString().slice(0, 7)
	return now.getUTCDate() <= recapPreviousMonthRebuildDays
		? [current, addMonths(current, -1)]
		: [current]
}

/** Months the one-time backfill owns, newest first. */
export function recapBackfillCandidateMonths(now: Date) {
	const live = recapLiveMonths(now)
	const newest = addMonths(live[live.length - 1]!, -1)
	const months: Array<string> = []
	for (let back = 0; back < recapBackfillMonths - live.length + 1; back++) {
		months.push(addMonths(newest, -back))
	}
	return months
}

async function runStep<T>(
	name: string,
	errors: Array<string>,
	run: () => Promise<T>,
): Promise<T | null> {
	try {
		return await run()
	} catch (error) {
		console.warn(`recap-rollups-${name}-failed`, error)
		Sentry.captureException(error, {
			tags: { context: `recap-rollups-${name}` },
		})
		errors.push(
			`${name}: ${error instanceof Error ? error.message : String(error)}`,
		)
		return null
	}
}

async function backfillMonths(input: {
	env: RecapRollupsLaneEnv
	bucket: RecapArchiveBucket
	now: Date
}) {
	const results: Array<RecapMonthResult> = []
	for (const month of recapBackfillCandidateMonths(input.now)) {
		if (results.length >= recapBackfillMonthsPerRun) break
		const markerKey = `${backfillMarkerPrefix}${month}.json`
		if (
			await withDeadline(
				{ label: 'bucket.get', timeoutMs: outboundTimeoutMs.r2 },
				() => input.bucket.get(markerKey),
			)
		)
			continue
		const result = isRecapMonthAnalyticsComplete(month, input.now)
			? await rebuildRecapMonthFromEvents({
					env: input.env,
					month,
					now: input.now,
				})
			: await backfillRecapMonthFromUsageRollups({
					db: input.env.APP_DB,
					month,
					now: input.now,
				})
		if (!result) continue
		await withDeadline(
			{ label: 'bucket.put', timeoutMs: outboundTimeoutMs.r2 },
			() => input.bucket.put(markerKey, JSON.stringify(result)),
		)
		results.push(result)
	}
	return results
}

export async function runRecapRollupsLane(input: {
	env: RecapRollupsLaneEnv
	now: Date
}): Promise<RecapRollupsLaneResult> {
	const errors: Array<string> = []
	const rebuilt: Array<RecapMonthResult> = []
	for (const month of recapLiveMonths(input.now)) {
		const result = await runStep('rebuild', errors, () =>
			rebuildRecapMonthFromEvents({ env: input.env, month, now: input.now }),
		)
		if (result) rebuilt.push(result)
	}
	const bucket = input.env.RECAP_ARCHIVE
	const backfilled = bucket
		? ((await runStep('backfill', errors, () =>
				backfillMonths({ env: input.env, bucket, now: input.now }),
			)) ?? [])
		: []
	const archive = bucket
		? await runStep('archive', errors, () =>
				archiveRecapDays({ env: input.env, bucket, now: input.now }),
			)
		: null
	const prune = bucket
		? await runStep('prune', errors, () =>
				pruneRecapArchive({ bucket, now: input.now }),
			)
		: null
	return { rebuilt, backfilled, archive, prune, errors }
}
