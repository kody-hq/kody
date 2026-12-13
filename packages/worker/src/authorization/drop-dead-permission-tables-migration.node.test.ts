import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'

test('retiring the permission cutover preserves grants and restores live grant uniqueness per org', () => {
	using db = new DatabaseSync(':memory:')
	const directory = new URL('../../migrations/', import.meta.url)
	const migration = '0415-drop-dead-permission-tables.sql'
	applyAllMigrations(db, directory, { before: migration })
	db.exec(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at
		) VALUES ('existing', 'org', 'credential', 'resource', 'user', 'person', 'use', 'person', 'now', 'now');
		INSERT INTO grant_permissions (grant_id, permission) VALUES ('existing', 'secret:read_local');
	`)

	db.exec(readFileSync(new URL(migration, directory), 'utf8'))

	expect(db.prepare('SELECT id FROM grants').all()).toEqual([
		{ id: 'existing' },
	])
	expect(db.prepare('SELECT * FROM grant_permissions').all()).toEqual([
		{ grant_id: 'existing', permission: 'secret:read_local' },
	])
	expect(
		db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'grants' AND name GLOB 'grants_live_*'",
			)
			.all(),
	).toEqual([{ name: 'grants_live_subject' }])
	expect(
		db
			.prepare(
				"SELECT name FROM pragma_table_info('grants') WHERE name = 'backfill_source'",
			)
			.all(),
	).toEqual([])

	const insert = db.prepare(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, deleted_at
		) VALUES (?, ?, 'credential', 'resource', 'user', 'person', 'use', 'person', 'now', 'now', ?)
	`)
	expect(() => insert.run('duplicate', 'org', null)).toThrow(
		'UNIQUE constraint failed',
	)
	expect(() => insert.run('other-org', 'other-org', null)).not.toThrow()
	expect(() => insert.run('deleted', 'org', 'now')).not.toThrow()
})
