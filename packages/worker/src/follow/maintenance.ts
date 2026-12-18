import { flushPendingWindow } from './push-ingress.ts'
import {
	deleteFollowPushPendingIfUnchanged,
	deletePausedFollowsBefore,
	deleteStaleFollowRecentUpdates,
	hasAppDb,
	listDueFollowPushPending,
	loadFollowMaintenanceProgress,
	savePendingCursor,
} from './repo.ts'
import {
	followPauseRetentionMs,
	followPushWindowMs,
	followRecentUpdatesRetentionMs,
} from './types.ts'

// Limit both parsed commit payloads in memory and sequential deliveries.
// Persisting the last attempt prevents repeated failures starving later rows.
const pushPageSize = 20
const pushTickLimit = 100

/**
 * Every cron tick: flush push windows that have been open for five minutes,
 * delete follows paused longer than 30 days, then drop Recent updates older
 * than 30 days or whose follow is gone.
 */
export async function runFollowMaintenance(input: {
	env: Env
	now: Date
}): Promise<{
	flushed: number
	pausedDeleted: number
	recentUpdatesDeleted: number
}> {
	if (!hasAppDb(input.env.APP_DB))
		return { flushed: 0, pausedDeleted: 0, recentUpdatesDeleted: 0 }
	const cutoff = new Date(
		input.now.getTime() - followPushWindowMs,
	).toISOString()
	const db = input.env.APP_DB
	const progress = await loadFollowMaintenanceProgress(db)
	let after = {
		windowStartedAt: progress.pending_since,
		targetKind: progress.pending_kind,
		targetId: progress.pending_id,
	}
	let flushed = 0
	let attempted = 0
	while (attempted < pushTickLimit) {
		const page = await listDueFollowPushPending(db, cutoff, after, pushPageSize)
		for (const pending of page) {
			after = {
				windowStartedAt: pending.windowStartedAt,
				targetKind: pending.targetKind,
				targetId: pending.targetId,
			}
			attempted++
			if (!(await flushPendingWindow({ env: input.env, pending }))) continue
			if (await deleteFollowPushPendingIfUnchanged(db, pending)) flushed++
		}
		if (page.length < pushPageSize) break
	}
	if (attempted >= pushTickLimit || progress.pending_since)
		await savePendingCursor(db, attempted >= pushTickLimit ? after : null)
	const pauseCutoff = new Date(
		input.now.getTime() - followPauseRetentionMs,
	).toISOString()
	const pausedDeleted = await deletePausedFollowsBefore(
		input.env.APP_DB,
		pauseCutoff,
	)
	const recentUpdatesDeleted = await deleteStaleFollowRecentUpdates(
		input.env.APP_DB,
		new Date(
			input.now.getTime() - followRecentUpdatesRetentionMs,
		).toISOString(),
		progress,
		input.now,
	)
	return { flushed, pausedDeleted, recentUpdatesDeleted }
}
