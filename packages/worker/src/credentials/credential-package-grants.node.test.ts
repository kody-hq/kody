import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const mirrorMigration = '0433-credential-package-grants.sql'

/** The live package grants, as `org credential package`. */
function liveGrants(db: DatabaseSync) {
	return db
		.prepare(
			`SELECT g.org_id || ' ' || COALESCE(e.name, i.name, m.name) || ' ' || g.subject_id AS line
			FROM grants g
			LEFT JOIN secret_entries e ON e.id = g.resource_id
			LEFT JOIN user_integrations i ON i.id = g.resource_id
			LEFT JOIN mcp_server_settings m ON m.id = g.resource_id
			WHERE g.subject_type = 'package' AND g.resource_type = 'credential'
				AND g.preset = 'use' AND g.backfill_source = 'allowed_packages'
				AND g.deleted_at IS NULL
			ORDER BY line`,
		)
		.all()
		.map((row) => row['line'])
}

function seed(db: DatabaseSync) {
	// Owner, package and app rows are not under test.
	db.exec('PRAGMA foreign_keys = OFF')
	db.exec(`
		INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES
			('bucket-a', 'org-a', 'user', ''),
			('bucket-pkg', 'org-a', 'package', 'pkg-1');
		INSERT INTO secret_entries (bucket_id, name, encrypted_value, allowed_packages) VALUES
			('bucket-a', 'LOCKED', 'sealed', '["pkg-1","pkg-2","pkg-1"]'),
			('bucket-a', 'OPEN', 'sealed', '[]'),
			('bucket-a', 'BROKEN', 'sealed', 'not json'),
			('bucket-pkg', 'PACKAGE_SCOPED', 'sealed', '["pkg-1"]');
		INSERT INTO user_integrations (user_id, name, platform_app_slug, usage_mode, allowed_packages_json) VALUES
			('org-a', 'github', 'github', 'packages', '["pkg-1"]'),
			('org-a', 'slack', 'slack', 'any', '["pkg-1"]');
		INSERT INTO mcp_server_settings (id, user_id, name, url, usage_mode, allowed_packages_json)
			VALUES ('mcp-1', 'org-a', 'linear', 'https://mcp.example', 'packages', '["pkg-3"]');
	`)
}

const seeded = [
	'org-a LOCKED pkg-1',
	'org-a LOCKED pkg-2',
	'org-a github pkg-1',
	'org-a linear pkg-3',
]

test('the migration backfills a package grant per locked credential and package', () => {
	const db = new DatabaseSync(':memory:')
	// Seed a table first so applyAllMigrations takes its replay path.
	db.exec('CREATE TABLE replay_marker (id INTEGER)')
	applyAllMigrations(db, migrationsDirectory, { before: mirrorMigration })
	seed(db)
	expect(liveGrants(db)).toEqual([])

	db.exec(readFileSync(new URL(mirrorMigration, migrationsDirectory), 'utf8'))

	expect(liveGrants(db)).toEqual(seeded)
})

test('package grants follow every later change to a credential package list', () => {
	const db = new DatabaseSync(':memory:')
	applyAllMigrations(db, migrationsDirectory)
	seed(db)
	expect(liveGrants(db)).toEqual(seeded)

	db.exec(
		`UPDATE secret_entries SET allowed_packages = '["pkg-2","pkg-4","pkg-4"]' WHERE name = 'LOCKED'`,
	)
	db.exec(
		`UPDATE secret_entries SET allowed_packages = '["pkg-5"]' WHERE name = 'OPEN'`,
	)
	expect(liveGrants(db)).toEqual([
		'org-a LOCKED pkg-2',
		'org-a LOCKED pkg-4',
		'org-a OPEN pkg-5',
		'org-a github pkg-1',
		'org-a linear pkg-3',
	])

	// Unlocking a connection drops its grants; locking one adds them.
	db.exec(
		`UPDATE user_integrations SET usage_mode = 'any' WHERE name = 'github'`,
	)
	db.exec(
		`UPDATE user_integrations SET usage_mode = 'packages' WHERE name = 'slack'`,
	)
	db.exec(`UPDATE mcp_server_settings SET allowed_packages_json = '[]'`)
	expect(liveGrants(db)).toEqual([
		'org-a LOCKED pkg-2',
		'org-a LOCKED pkg-4',
		'org-a OPEN pkg-5',
		'org-a slack pkg-1',
	])

	// A credential that moves org takes its grants to the new org.
	db.exec(`UPDATE secret_buckets SET user_id = 'org-b' WHERE id = 'bucket-a'`)
	db.exec(`UPDATE user_integrations SET user_id = 'org-b' WHERE name = 'slack'`)
	expect(liveGrants(db)).toEqual([
		'org-b LOCKED pkg-2',
		'org-b LOCKED pkg-4',
		'org-b OPEN pkg-5',
		'org-b slack pkg-1',
	])

	// Soft and hard deletes revoke.
	db.exec(
		`UPDATE secret_entries SET deleted_at = '2026-01-01T00:00:00Z' WHERE name = 'LOCKED'`,
	)
	db.exec(`DELETE FROM user_integrations WHERE name = 'slack'`)
	expect(liveGrants(db)).toEqual(['org-b OPEN pkg-5'])

	db.exec(
		`UPDATE secret_buckets SET deleted_at = '2026-01-01T00:00:00Z' WHERE id = 'bucket-a'`,
	)
	expect(liveGrants(db)).toEqual([])

	// No change ever leaves two live grants for one credential and package.
	expect(
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM (
					SELECT 1 FROM grants WHERE deleted_at IS NULL
					GROUP BY org_id, resource_id, subject_id HAVING COUNT(*) > 1
				)`,
			)
			.get(),
	).toEqual({ n: 0 })
})
