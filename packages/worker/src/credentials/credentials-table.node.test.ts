import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { listOrgCredentialsByIds } from './credential-ids.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const credentialsMigration = '0416-credentials-table.sql'

function credentialRows(db: DatabaseSync) {
	return db
		.prepare(
			`SELECT org_id, kind, name, placement, created_by, deleted_at
			FROM credentials ORDER BY kind, org_id, name`,
		)
		.all()
}

/** What the detail tables say the identity rows should be. */
function expectedRows(db: DatabaseSync) {
	return db
		.prepare(
			`SELECT * FROM (
				SELECT e.id, b.user_id AS org_id, 'secret' AS kind, e.name,
					e.placement_json AS placement, NULL AS created_by,
					COALESCE(e.deleted_at, b.deleted_at) AS deleted_at
				FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
				UNION ALL
				SELECT id, user_id, 'integration', name, placement_json,
					connected_by_user_id, deleted_at FROM user_integrations
				UNION ALL
				SELECT id, user_id, 'mcp-server', name, NULL, connected_by_user_id,
					deleted_at FROM mcp_server_settings
				UNION ALL
				SELECT id, user_id, 'vault', provider_id, placement_json, NULL,
					deleted_at FROM secret_provider_bindings
			) ORDER BY id`,
		)
		.all()
}

function actualRows(db: DatabaseSync) {
	return db.prepare(`SELECT * FROM credentials ORDER BY id`).all()
}

function seed(db: DatabaseSync) {
	// Owner and app rows are not under test.
	db.exec('PRAGMA foreign_keys = OFF')
	db.exec(`
		INSERT INTO secret_buckets (id, user_id, scope, binding_key)
			VALUES ('bucket-a', 'org-a', 'user', '');
		INSERT INTO secret_entries (bucket_id, name, encrypted_value, placement_json)
			VALUES ('bucket-a', 'API_KEY', 'sealed', '{"headers":true}');
		INSERT INTO user_integrations (user_id, name, platform_app_slug, connected_by_user_id)
			VALUES ('org-a', 'github', 'github', 'person-1');
		INSERT INTO mcp_server_settings (id, user_id, name, url, connected_by_user_id)
			VALUES ('mcp-1', 'org-a', 'linear', 'https://mcp.example', 'person-1');
		INSERT INTO secret_provider_bindings
			(user_id, provider_id, package_id, door_secret_name)
			VALUES ('org-a', 'onepassword', 'pkg-1', 'DOOR');
	`)
}

test('the migration backfills one identity row per existing credential', () => {
	const db = new DatabaseSync(':memory:')
	// Seed a table first so applyAllMigrations takes its replay path.
	db.exec('CREATE TABLE replay_marker (id INTEGER)')
	applyAllMigrations(db, migrationsDirectory, { before: credentialsMigration })
	seed(db)
	db.exec(
		readFileSync(new URL(credentialsMigration, migrationsDirectory), 'utf8'),
	)

	expect(credentialRows(db)).toEqual([
		{
			org_id: 'org-a',
			kind: 'integration',
			name: 'github',
			placement: null,
			created_by: 'person-1',
			deleted_at: null,
		},
		{
			org_id: 'org-a',
			kind: 'mcp-server',
			name: 'linear',
			placement: null,
			created_by: 'person-1',
			deleted_at: null,
		},
		{
			org_id: 'org-a',
			kind: 'secret',
			name: 'API_KEY',
			placement: '{"headers":true}',
			created_by: null,
			deleted_at: null,
		},
		{
			org_id: 'org-a',
			kind: 'vault',
			name: 'onepassword',
			placement: null,
			created_by: null,
			deleted_at: null,
		},
	])
	expect(actualRows(db)).toEqual(expectedRows(db))
})

test('writes to the detail tables keep the identity rows in step', () => {
	const db = new DatabaseSync(':memory:')
	applyAllMigrations(db, migrationsDirectory)
	seed(db)
	// Ids come from the database on insert, and the identity row follows.
	expect(actualRows(db)).toHaveLength(4)
	expect(actualRows(db)).toEqual(expectedRows(db))

	// Rename, placement change, soft delete, and an upsert that hits a row.
	db.exec(`
		UPDATE secret_entries SET name = 'API_TOKEN', placement_json = NULL
			WHERE name = 'API_KEY';
		UPDATE user_integrations SET deleted_at = '2026-01-01T00:00:00Z'
			WHERE name = 'github';
		UPDATE mcp_server_settings SET name = 'linear-2' WHERE id = 'mcp-1';
		INSERT INTO secret_provider_bindings
			(user_id, provider_id, package_id, door_secret_name, placement_json)
			VALUES ('org-a', 'onepassword', 'pkg-2', 'DOOR', '{"headers":true}')
			ON CONFLICT(user_id, provider_id) DO UPDATE SET
				package_id = excluded.package_id,
				placement_json = excluded.placement_json;
	`)
	expect(actualRows(db)).toHaveLength(4)
	expect(actualRows(db)).toEqual(expectedRows(db))

	// A bucket's owner and soft-delete state reach every secret in it.
	db.exec(`
		UPDATE secret_buckets
			SET user_id = 'org-b', deleted_at = '2026-01-02T00:00:00Z'
			WHERE id = 'bucket-a';
		UPDATE user_integrations SET user_id = 'org-b' WHERE name = 'github';
	`)
	expect(actualRows(db)).toEqual(expectedRows(db))
	expect(
		db
			.prepare(
				`SELECT org_id, deleted_at FROM credentials WHERE kind = 'secret'`,
			)
			.get(),
	).toEqual({ org_id: 'org-b', deleted_at: '2026-01-02T00:00:00Z' })

	db.exec(`
		DELETE FROM secret_entries;
		DELETE FROM user_integrations;
		DELETE FROM mcp_server_settings;
		DELETE FROM secret_provider_bindings;
	`)
	expect(actualRows(db)).toEqual([])
})

test('credentials are read by id from the identity table, within their org', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	seed(sqlite)
	sqlite.exec(`
		INSERT INTO mcp_server_settings (id, user_id, name, url)
			VALUES ('mcp-other', 'org-b', 'notion', 'https://mcp.example');
		UPDATE user_integrations SET deleted_at = '2026-01-01T00:00:00Z'
			WHERE name = 'github';
	`)
	const ids = actualRows(sqlite).map((row) => String(row['id']))

	const credentials = await listOrgCredentialsByIds(
		createD1FromSqlite(sqlite),
		'org-a',
		[...ids, 'missing'],
	)

	expect(
		[...credentials.values()]
			.map(({ kind, name, live }) => ({ kind, name, live }))
			.toSorted((left, right) => left.kind.localeCompare(right.kind)),
	).toEqual([
		{ kind: 'integration', name: 'github', live: false },
		{ kind: 'mcp-server', name: 'linear', live: true },
		{ kind: 'secret', name: 'API_KEY', live: true },
		{ kind: 'vault', name: 'onepassword', live: true },
	])
	expect([...credentials.keys()].toSorted()).toEqual(
		ids.filter((id) => id !== 'mcp-other').toSorted(),
	)
})
