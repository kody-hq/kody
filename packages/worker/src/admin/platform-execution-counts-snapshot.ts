/**
 * Hourly KV snapshot of platform-wide durable execution counts aggregated
 * across every live org's RunLog Durable Object.
 *
 * Strictly content-free: no org IDs, user IDs, or connected-machine IDs are
 * stored in the snapshot. Admin reads serve directly from KV without fanning
 * out across Durable Objects on every request.
 */

import { mapWithConcurrency } from '#worker/concurrency.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	addToExecutionCountTotals,
	durableExecutionCountSurfaces,
	emptyByLocationKind,
	emptyExecutionCountTotals,
	type DurableExecutionCountSurface,
	type ExecutionCountBucket,
	type ExecutionCountTotals,
	type ExecutionLocationKind,
	type PlatformOrgExecutionCountsSlice,
} from '#worker/run-records/execution-counts.ts'
import { loadPlatformOrgExecutionCountsSlice } from '#worker/run-records/service.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const platformExecutionCountsSnapshotKvKey =
	'admin-platform-execution-counts:v1'

const platformExecutionCountsConcurrency = 8
export const platformExecutionCountsMaxOrgsPerTick = 1_500

const dailyWindowDays = 90
const monthlyWindowMonths = 24

type PlatformExecutionCountsCompleteness = {
	orgsAttempted: number
	orgsLoaded: number
	complete: boolean
	snapshotUpdatedAt: string | null
}

export type PlatformExecutionCountsSnapshot = {
	version: 1
	completeness: PlatformExecutionCountsCompleteness
	lifetime: ExecutionCountTotals & {
		bySurface: Record<string, ExecutionCountTotals>
		byLocationKind: Record<ExecutionLocationKind, ExecutionCountTotals>
	}
	daily: Array<ExecutionCountBucket>
	monthly: Array<ExecutionCountBucket>
	countedSurfaces: ReadonlyArray<DurableExecutionCountSurface>
}

export type PlatformExecutionCountsFilter = {
	granularity?: 'day' | 'month'
	since?: string | null
	until?: string | null
}

export type PlatformExecutionCountsView = {
	completeness: PlatformExecutionCountsCompleteness
	lifetime: PlatformExecutionCountsSnapshot['lifetime']
	window: {
		granularity: 'day' | 'month'
		since: string | null
		until: string | null
		totals: ExecutionCountTotals
		buckets: Array<ExecutionCountBucket>
	}
	countedSurfaces: ReadonlyArray<DurableExecutionCountSurface>
}

type LiveOrgRow = {
	id: OwnerId
}

function utcDayOffset(now: Date, daysAgo: number): string {
	const d = new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
	)
	d.setUTCDate(d.getUTCDate() - daysAgo)
	return d.toISOString().slice(0, 10)
}

function utcMonthStartOffset(now: Date, monthsAgo: number): string {
	const d = new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, 1),
	)
	return d.toISOString().slice(0, 10)
}

export async function readPlatformExecutionCountsSnapshot(
	kv: KVNamespace | undefined,
): Promise<PlatformExecutionCountsSnapshot | null> {
	if (!kv) return null
	try {
		const snapshot = await kv.get<PlatformExecutionCountsSnapshot>(
			platformExecutionCountsSnapshotKvKey,
			'json',
		)
		if (!snapshot || snapshot.version !== 1) return null
		return snapshot
	} catch (error) {
		console.warn('platform-execution-counts-snapshot-read-failed', { error })
		return null
	}
}

async function listLiveOrgIds(
	db: D1Database,
): Promise<{ orgIds: Array<OwnerId>; truncated: boolean }> {
	const result = await db
		.prepare(
			`SELECT id FROM orgs
			WHERE deleting_at IS NULL${andLiveDeletedAtSql()}
			ORDER BY id ASC
			LIMIT ?`,
		)
		.bind(platformExecutionCountsMaxOrgsPerTick + 1)
		.all<LiveOrgRow>()
	const rows = result.results ?? []
	const truncated = rows.length > platformExecutionCountsMaxOrgsPerTick
	const orgIds = (
		truncated ? rows.slice(0, platformExecutionCountsMaxOrgsPerTick) : rows
	).map((row) => row.id)
	return { orgIds, truncated }
}

function foldOrgSlices(
	slices: Array<PlatformOrgExecutionCountsSlice | null>,
	completeness: PlatformExecutionCountsCompleteness,
): PlatformExecutionCountsSnapshot {
	const lifetimeTotals = emptyExecutionCountTotals()
	const lifetimeBySurface: Record<string, ExecutionCountTotals> = {}
	const lifetimeByLocationKind = emptyByLocationKind()
	const dailyMap = new Map<string, ExecutionCountBucket>()
	const monthlyMap = new Map<string, ExecutionCountBucket>()

	function ensureBucket(
		map: Map<string, ExecutionCountBucket>,
		bucketKey: string,
	): ExecutionCountBucket {
		let bucket = map.get(bucketKey)
		if (!bucket) {
			bucket = {
				bucket: bucketKey,
				...emptyExecutionCountTotals(),
				bySurface: {},
				byLocationKind: emptyByLocationKind(),
			}
			map.set(bucketKey, bucket)
		}
		return bucket
	}

	for (const slice of slices) {
		if (!slice) continue
		for (const row of slice.lifetime) {
			addToExecutionCountTotals(
				lifetimeTotals,
				row.status,
				row.count,
				row.totalDurationMs,
			)
			const surfaceTotals = (lifetimeBySurface[row.surface] ??=
				emptyExecutionCountTotals())
			addToExecutionCountTotals(
				surfaceTotals,
				row.status,
				row.count,
				row.totalDurationMs,
			)
			addToExecutionCountTotals(
				lifetimeByLocationKind[row.locationKind],
				row.status,
				row.count,
				row.totalDurationMs,
			)
		}
		for (const row of slice.daily) {
			const bucket = ensureBucket(dailyMap, row.day)
			addToExecutionCountTotals(
				bucket,
				row.status,
				row.count,
				row.totalDurationMs,
			)
			const bucketSurfaceTotals = (bucket.bySurface[row.surface] ??=
				emptyExecutionCountTotals())
			addToExecutionCountTotals(
				bucketSurfaceTotals,
				row.status,
				row.count,
				row.totalDurationMs,
			)
			addToExecutionCountTotals(
				bucket.byLocationKind[row.locationKind],
				row.status,
				row.count,
				row.totalDurationMs,
			)
		}
		for (const row of slice.monthly) {
			const bucket = ensureBucket(monthlyMap, row.month)
			addToExecutionCountTotals(
				bucket,
				row.status,
				row.count,
				row.totalDurationMs,
			)
			const bucketSurfaceTotals = (bucket.bySurface[row.surface] ??=
				emptyExecutionCountTotals())
			addToExecutionCountTotals(
				bucketSurfaceTotals,
				row.status,
				row.count,
				row.totalDurationMs,
			)
			addToExecutionCountTotals(
				bucket.byLocationKind[row.locationKind],
				row.status,
				row.count,
				row.totalDurationMs,
			)
		}
	}

	return {
		version: 1,
		completeness,
		lifetime: {
			...lifetimeTotals,
			bySurface: lifetimeBySurface,
			byLocationKind: lifetimeByLocationKind,
		},
		daily: [...dailyMap.values()].sort((a, b) =>
			a.bucket.localeCompare(b.bucket),
		),
		monthly: [...monthlyMap.values()].sort((a, b) =>
			a.bucket.localeCompare(b.bucket),
		),
		countedSurfaces: durableExecutionCountSurfaces,
	}
}

export async function refreshPlatformExecutionCountsSnapshot(input: {
	env: Env
	now?: Date
	persistToKv?: boolean
}): Promise<PlatformExecutionCountsSnapshot> {
	const startedAtMs = Date.now()
	const now = input.now ?? new Date()
	const sinceDay = utcDayOffset(now, dailyWindowDays - 1)
	const sinceMonthDay = utcMonthStartOffset(now, monthlyWindowMonths - 1)
	const { orgIds, truncated } = await listLiveOrgIds(input.env.APP_DB)

	let orgsLoaded = 0
	const slices = await mapWithConcurrency(
		orgIds,
		platformExecutionCountsConcurrency,
		async (orgId) => {
			try {
				const slice = await loadPlatformOrgExecutionCountsSlice({
					env: input.env,
					userId: orgId,
					sinceDay,
					sinceMonthDay,
				})
				if (slice) orgsLoaded += 1
				return slice
			} catch (error) {
				console.warn('platform-execution-counts-org-read-failed', { error })
				return null
			}
		},
	)

	const complete = !truncated && orgsLoaded === orgIds.length
	const snapshot = foldOrgSlices(slices, {
		orgsAttempted: orgIds.length,
		orgsLoaded,
		complete,
		snapshotUpdatedAt: now.toISOString(),
	})

	if (input.persistToKv !== false) {
		if (!input.env.BUNDLE_ARTIFACTS_KV) {
			throw new Error(
				'BUNDLE_ARTIFACTS_KV is required for platform execution count snapshots.',
			)
		}
		await input.env.BUNDLE_ARTIFACTS_KV.put(
			platformExecutionCountsSnapshotKvKey,
			JSON.stringify(snapshot),
		)
	}

	console.info('platform_execution_counts_snapshot_refreshed', {
		orgsAttempted: snapshot.completeness.orgsAttempted,
		orgsLoaded: snapshot.completeness.orgsLoaded,
		complete: snapshot.completeness.complete,
		totalLifetime: snapshot.lifetime.total,
		cloudTotal: snapshot.lifetime.byLocationKind.cloud.total,
		contextTotal: snapshot.lifetime.byLocationKind.context.total,
		localTotal: snapshot.lifetime.byLocationKind.local.total,
		durationMs: Date.now() - startedAtMs,
	})

	return snapshot
}

export function viewPlatformExecutionCountsSnapshot(
	snapshot: PlatformExecutionCountsSnapshot,
	filter: PlatformExecutionCountsFilter = {},
): PlatformExecutionCountsView {
	const granularity = filter.granularity === 'month' ? 'month' : 'day'
	const sourceBuckets =
		granularity === 'month' ? snapshot.monthly : snapshot.daily
	const sinceKey = filter.since
		? granularity === 'month'
			? filter.since.slice(0, 7)
			: filter.since.length === 7
				? `${filter.since}-01`
				: filter.since.slice(0, 10)
		: null
	const untilKey = filter.until
		? granularity === 'month'
			? filter.until.slice(0, 7)
			: filter.until.length === 7
				? `${filter.until}-31`
				: filter.until.slice(0, 10)
		: null

	const buckets = sourceBuckets.filter((bucket) => {
		if (sinceKey && bucket.bucket < sinceKey) return false
		if (untilKey && bucket.bucket > untilKey) return false
		return true
	})

	const totals = emptyExecutionCountTotals()
	for (const bucket of buckets) {
		totals.total += bucket.total
		totals.success += bucket.success
		totals.error += bucket.error
		totals.totalDurationMs += bucket.totalDurationMs
	}

	return {
		completeness: snapshot.completeness,
		lifetime: snapshot.lifetime,
		window: {
			granularity,
			since: sinceKey,
			until: untilKey,
			totals,
			buckets,
		},
		countedSurfaces: snapshot.countedSurfaces,
	}
}
