import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'

export type AppStarterRow = {
	packageId: string
	rank: number
	enabled: boolean
	note: string | null
}

function mapAppStarterRow(row: Record<string, unknown>): AppStarterRow {
	return {
		packageId: String(row['package_id']),
		rank: Number(row['rank']),
		enabled: Number(row['enabled']) === 1,
		note: row['note'] == null ? null : String(row['note']),
	}
}

export const listAppStarterRows = Effect.fn(
	'app-starters.repo.listAppStarterRows',
)(function* (db: D1Database, input: { enabledOnly?: boolean } = {}) {
	const rows = yield* d1('app-starters.list', () =>
		db
			.prepare(
				`SELECT package_id, rank, enabled, note
			FROM app_starters${input.enabledOnly ? ' WHERE enabled = 1' : ''}
			ORDER BY rank ASC, package_id ASC`,
			)
			.all<Record<string, unknown>>(),
	)
	return (rows.results ?? []).map(mapAppStarterRow)
})

/** Whether the package is on the recommended starters list, enabled or not. */
export const isAppStarterPackage = Effect.fn(
	'app-starters.repo.isAppStarterPackage',
)(function* (db: D1Database, packageId: string) {
	const row = yield* d1('app-starters.exists', () =>
		db
			.prepare(
				`SELECT 1 AS found FROM app_starters WHERE package_id = ? LIMIT 1`,
			)
			.bind(packageId)
			.first<{ found: number }>(),
	)
	return row !== null
})

export const insertAppStarterRow = Effect.fn(
	'app-starters.repo.insertAppStarterRow',
)(function* (db: D1Database, row: AppStarterRow) {
	yield* d1('app-starters.insert', () =>
		db
			.prepare(
				`INSERT INTO app_starters (package_id, rank, enabled, note)
			VALUES (?, ?, ?, ?)`,
			)
			.bind(row.packageId, row.rank, row.enabled ? 1 : 0, row.note)
			.run(),
	)
})

/** Writes every row's rank, enabled flag, and note in one batch. */
export const saveAppStarterRows = Effect.fn(
	'app-starters.repo.saveAppStarterRows',
)(function* (db: D1Database, rows: Array<AppStarterRow>) {
	if (rows.length === 0) return
	yield* d1('app-starters.save-batch', () =>
		db.batch(
			rows.map((row) =>
				db
					.prepare(
						`UPDATE app_starters SET rank = ?, enabled = ?, note = ?
					WHERE package_id = ?`,
					)
					.bind(row.rank, row.enabled ? 1 : 0, row.note, row.packageId),
			),
		),
	)
})

export const deleteAppStarterRow = Effect.fn(
	'app-starters.repo.deleteAppStarterRow',
)(function* (db: D1Database, packageId: string) {
	yield* d1('app-starters.delete', () =>
		db
			.prepare(`DELETE FROM app_starters WHERE package_id = ?`)
			.bind(packageId)
			.run(),
	)
})
