import { runD1WithRetry } from '#worker/d1-retry.ts'
import { recapCountColumns } from './recap-rollups-build.ts'

const recapShapeColumns = [
	'active_days',
	'busiest_day',
	'longest_streak_days',
	'top_json',
] as const

export type RecapRollupReport = {
	rows: number
	users: number
	orgs: number
	months: number
	firstMonth: string | null
	lastMonth: string | null
	bySource: Array<{ source: string; rows: number; users: number; orgs: number }>
	emptyFields: Array<{ field: string; nullRows: number }>
}

/** Aggregate counts only: no ids, names, or per-subject values. */
export async function buildRecapRollupReport(
	db: D1Database,
): Promise<RecapRollupReport> {
	const fields = [...recapCountColumns, ...recapShapeColumns]
	const totals = await runD1WithRetry(() =>
		db
			.prepare(
				`SELECT
					COUNT(*) AS rows,
					COUNT(DISTINCT CASE WHEN subject_kind = 'user' THEN user_id END) AS users,
					COUNT(DISTINCT CASE WHEN subject_kind = 'org' THEN user_id END) AS orgs,
					COUNT(DISTINCT month) AS months,
					MIN(month) AS first_month,
					MAX(month) AS last_month,
					${fields.map((field) => `SUM(CASE WHEN ${field} IS NULL THEN 1 ELSE 0 END) AS null_${field}`).join(',\n\t\t\t\t\t')}
				FROM recap_monthly_rollups`,
			)
			.first<Record<string, number | string | null>>(),
	)
	const bySource = await runD1WithRetry(() =>
		db
			.prepare(
				`SELECT source,
					COUNT(*) AS rows,
					COUNT(DISTINCT CASE WHEN subject_kind = 'user' THEN user_id END) AS users,
					COUNT(DISTINCT CASE WHEN subject_kind = 'org' THEN user_id END) AS orgs
				FROM recap_monthly_rollups
				GROUP BY source
				ORDER BY source`,
			)
			.all<{ source: string; rows: number; users: number; orgs: number }>(),
	)
	const number = (value: unknown) => Number(value ?? 0) || 0
	return {
		rows: number(totals?.rows),
		users: number(totals?.users),
		orgs: number(totals?.orgs),
		months: number(totals?.months),
		firstMonth: (totals?.first_month as string | null) ?? null,
		lastMonth: (totals?.last_month as string | null) ?? null,
		bySource: (bySource.results ?? []).map((row) => ({
			source: row.source,
			rows: number(row.rows),
			users: number(row.users),
			orgs: number(row.orgs),
		})),
		emptyFields: fields.map((field) => ({
			field,
			nullRows: number(totals?.[`null_${field}`]),
		})),
	}
}
