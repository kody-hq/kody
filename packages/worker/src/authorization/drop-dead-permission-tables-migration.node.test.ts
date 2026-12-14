import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'

const directory = new URL('../../migrations/', import.meta.url)
const migration = '0435-drop-dead-permission-tables.sql'

test('retiring the permission cutover drops only the five retired tables and leaves grant schema and indexes untouched', () => {
	using db = new DatabaseSync(':memory:')
	applyAllMigrations(db, directory, { before: migration })
	const retiredTables = db.prepare(`
		SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN (
			'access_write_guard',
			'unified_permission_cutover',
			'unified_permission_backfill_progress',
			'unified_permission_backfill_snapshots',
			'unified_permission_cutover_members'
		)
	`)
	const grantSchema = db.prepare(`
		SELECT type, name, sql FROM sqlite_schema
		WHERE tbl_name IN ('grants', 'grant_permissions')
		ORDER BY type, name
	`)
	expect(retiredTables.all()).toHaveLength(5)
	const grantSchemaBefore = grantSchema.all()

	db.exec(readFileSync(new URL(migration, directory), 'utf8'))

	expect(retiredTables.all()).toEqual([])
	expect(grantSchema.all()).toEqual(grantSchemaBefore)
})
