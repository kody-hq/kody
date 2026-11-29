import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'

import type { ScheduledLaneName } from '@kody-internal/shared/jobs/scheduled-lanes.ts'

/**
 * Lanes that must not overlap. A tick whose predecessor still holds the lease
 * skips; the lease outlives the lane budget only briefly so a killed consumer
 * frees the lane before the next cadence tick.
 */
export const scheduledLaneLeaseMs: Partial<Record<ScheduledLaneName, number>> =
	{
		// Lane budget (60s) plus one source deadline (45s), with headroom.
		reconcile_artifacts_pushes: 3 * 60_000,
		// One tick at a time: 40s budget plus one slow scan or mail page.
		package_app_host_migration_reminder: 4 * 60_000,
	}

export const acquireScheduledLaneLease = Effect.fn(
	'scheduled-lane-lease.acquireScheduledLaneLease',
)(function* (
	db: D1Database,
	input: {
		lane: ScheduledLaneName
		holder: string
		leaseMs: number
		now: Date
	},
): Effect.fn.Return<boolean, unknown> {
	const nowIso = input.now.toISOString()
	const expiresAt = new Date(input.now.getTime() + input.leaseMs).toISOString()
	const result = yield* legacy(
		'scheduled-lane-lease.acquireScheduledLaneLease.runD1WithRetry',
		() =>
			runD1WithRetry(() =>
				db
					.prepare(
						`INSERT INTO scheduled_lane_leases (lane, holder, expires_at)
				VALUES (?, ?, ?)
				ON CONFLICT(lane) DO UPDATE SET
					holder = excluded.holder,
					expires_at = excluded.expires_at
				WHERE scheduled_lane_leases.expires_at <= ?`,
					)
					.bind(input.lane, input.holder, expiresAt, nowIso)
					.run(),
			),
	)
	return (result.meta.changes ?? 0) > 0
})

/**
 * Extend a lease this holder still owns. False means another holder took the
 * lane after this one expired, so the caller is stale and must stop writing.
 */
export const renewScheduledLaneLease = Effect.fn(
	'scheduled-lane-lease.renewScheduledLaneLease',
)(function* (
	db: D1Database,
	input: {
		lane: ScheduledLaneName
		holder: string
		leaseMs: number
		now: Date
	},
): Effect.fn.Return<boolean, unknown> {
	const expiresAt = new Date(input.now.getTime() + input.leaseMs).toISOString()
	const result = yield* legacy(
		'scheduled-lane-lease.renewScheduledLaneLease.runD1WithRetry',
		() =>
			runD1WithRetry(() =>
				db
					.prepare(
						`UPDATE scheduled_lane_leases SET expires_at = ?
				WHERE lane = ? AND holder = ?`,
					)
					.bind(expiresAt, input.lane, input.holder)
					.run(),
			),
	)
	return (result.meta.changes ?? 0) > 0
})

export const releaseScheduledLaneLease = Effect.fn(
	'scheduled-lane-lease.releaseScheduledLaneLease',
)(function* (
	db: D1Database,
	input: { lane: ScheduledLaneName; holder: string },
) {
	yield* legacy(
		'scheduled-lane-lease.releaseScheduledLaneLease.runD1WithRetry',
		() =>
			runD1WithRetry(() =>
				db
					.prepare(
						`DELETE FROM scheduled_lane_leases WHERE lane = ? AND holder = ?`,
					)
					.bind(input.lane, input.holder)
					.run(),
			),
	)
})
