import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'

test('retiring cutover member rows empties the table without dropping it', () => {
	using db = new DatabaseSync(':memory:')
	const directory = new URL('../../migrations/', import.meta.url)
	const migration = '0424-retire-cutover-members-rows.sql'
	applyAllMigrations(db, directory, { before: migration })
	db.exec(`
		INSERT INTO unified_permission_cutover_members (org_id, user_id, role)
		VALUES ('org-1', 'person-1', 'owner'), ('org-2', 'person-2', 'admin');
	`)

	db.exec(readFileSync(new URL(migration, directory), 'utf8'))

	expect(
		db.prepare('SELECT * FROM unified_permission_cutover_members').all(),
	).toEqual([])
})
