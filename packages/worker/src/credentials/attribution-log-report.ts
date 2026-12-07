/**
 * Read-only counts and sandbox-reported provenance from the credential
 * attribution log. No credential names or values. Writes nothing.
 */
export const attributionLogReportDaysMax = 31
const attributionLogReportRowsMax = 200
const attributionGroup = `day, owner_id, credential_id, kind, surface, pattern,
	run_package_id, bound_package_id, changed_intrinsics`

export type AttributionLogReport = {
	sinceDay: string
	totals: Array<{
		kind: string
		surface: string
		pattern: string
		rows: number
		observations: number
		owners: number
		credentials: number
	}>
	/** Largest groups first, capped. */
	packages: Array<{
		kind: string
		surface: string
		pattern: string
		runPackageId: string
		boundPackageId: string
		changedIntrinsics: string
		reportedCallerModule: string | null
		reportedCallerRevision: string | null
		reportedCallerDeclaredKeyMatch: boolean | null
		observations: number
		owners: number
		credentials: number
		firstSeenAt: string
		lastSeenAt: string
	}>
	packagesTruncated: boolean
}

export async function readAttributionLogReport(input: {
	db: D1Database
	days: number
	packageIds?: ReadonlyArray<string>
	now?: Date
}): Promise<AttributionLogReport> {
	const days = Math.max(1, Math.min(input.days, attributionLogReportDaysMax))
	const sinceDay = new Date(
		(input.now ?? new Date()).getTime() - (days - 1) * 86_400_000,
	)
		.toISOString()
		.slice(0, 10)
	const ids = [...new Set(input.packageIds ?? [])]
	const marks = ids.map(() => '?').join(', ')
	const filter = ids.length
		? ` AND (run_package_id IN (${marks}) OR bound_package_id IN (${marks}))`
		: ''
	const binds = [sinceDay, ...ids, ...ids]
	const totals = await input.db
		.prepare(
			`SELECT kind, surface, pattern, COUNT(*) AS row_count,
				SUM(observations) AS observations,
				COUNT(DISTINCT owner_id) AS owners,
				COUNT(DISTINCT credential_id) AS credentials
			 FROM credential_attribution_log
			 WHERE day >= ?${filter}
			 GROUP BY kind, surface, pattern
			 ORDER BY kind, surface, pattern`,
		)
		.bind(...binds)
		.all<Record<string, string | number>>()
	const packages = await input.db
		.prepare(
			`WITH callers AS (
				SELECT * FROM credential_attribution_callers WHERE day >= ?${filter}
			), matched AS (
				SELECT ${attributionGroup}, SUM(observations) AS observations
				FROM callers GROUP BY ${attributionGroup}
			), breakdown AS (
				SELECT ${attributionGroup},
					NULLIF(reported_caller_module, '') AS reported_caller_module,
					NULLIF(reported_caller_revision, '') AS reported_caller_revision,
					NULLIF(reported_caller_declared_key_match, -1) AS reported_caller_declared_key_match,
					observations, first_seen_at, last_seen_at
				FROM callers
				UNION ALL
				SELECT ${attributionGroup}, NULL, NULL, NULL,
					log.observations - COALESCE(matched.observations, 0),
					log.first_seen_at, log.last_seen_at
				FROM (SELECT * FROM credential_attribution_log WHERE day >= ?${filter}) AS log
				LEFT JOIN matched USING (${attributionGroup})
				WHERE log.observations > COALESCE(matched.observations, 0)
			)
			 SELECT kind, surface, pattern, run_package_id, bound_package_id,
				changed_intrinsics, reported_caller_module, reported_caller_revision,
				reported_caller_declared_key_match, SUM(observations) AS observations,
				COUNT(DISTINCT owner_id) AS owners,
				COUNT(DISTINCT credential_id) AS credentials,
				MIN(first_seen_at) AS first_seen_at,
				MAX(last_seen_at) AS last_seen_at
			 FROM breakdown
			 GROUP BY kind, surface, pattern, run_package_id, bound_package_id, changed_intrinsics,
				reported_caller_module, reported_caller_revision, reported_caller_declared_key_match
			 ORDER BY observations DESC, kind, run_package_id, bound_package_id
			 LIMIT ?`,
		)
		.bind(...binds, ...binds, attributionLogReportRowsMax + 1)
		.all<Record<string, string | number | null>>()
	const packageRows = packages.results ?? []
	return {
		sinceDay,
		totals: (totals.results ?? []).map((row) => ({
			kind: String(row.kind),
			surface: String(row.surface),
			pattern: String(row.pattern),
			rows: Number(row.row_count),
			observations: Number(row.observations),
			owners: Number(row.owners),
			credentials: Number(row.credentials),
		})),
		packages: packageRows.slice(0, attributionLogReportRowsMax).map((row) => ({
			kind: String(row.kind),
			surface: String(row.surface),
			pattern: String(row.pattern),
			runPackageId: String(row.run_package_id),
			boundPackageId: String(row.bound_package_id),
			changedIntrinsics: String(row.changed_intrinsics),
			reportedCallerModule:
				row.reported_caller_module == null
					? null
					: String(row.reported_caller_module),
			reportedCallerRevision:
				row.reported_caller_revision == null
					? null
					: String(row.reported_caller_revision),
			reportedCallerDeclaredKeyMatch:
				row.reported_caller_declared_key_match == null
					? null
					: row.reported_caller_declared_key_match === 1,
			observations: Number(row.observations),
			owners: Number(row.owners),
			credentials: Number(row.credentials),
			firstSeenAt: String(row.first_seen_at),
			lastSeenAt: String(row.last_seen_at),
		})),
		packagesTruncated: packageRows.length > attributionLogReportRowsMax,
	}
}
