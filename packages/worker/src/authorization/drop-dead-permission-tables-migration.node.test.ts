import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'

const directory = new URL('../../migrations/', import.meta.url)
const migration = '0431-drop-dead-permission-tables.sql'

test('retiring the permission cutover preserves grants and restores live grant uniqueness per org', () => {
	using db = new DatabaseSync(':memory:')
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
	expect(
		db
			.prepare(
				"SELECT name FROM sqlite_schema WHERE type = 'table' AND (name GLOB 'unified_permission_*' OR name = 'access_write_guard')",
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

test('grant deduplication keeps survivor expiries and never extends permissions or the lock exception', () => {
	using db = new DatabaseSync(':memory:')
	applyAllMigrations(db, directory, { before: migration })
	const past = '2000-01-01T00:00:00.000Z'
	const laterPast = '2001-01-01T00:00:00.000Z'
	const future = '2999-01-01T00:00:00.000Z'
	const laterFuture = '2999-02-01T00:00:00.000Z'
	const addGrant = db.prepare(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, backfill_source, expires_at, allow_unmappable_credential_changes
		) VALUES (?, 'org', 'credential', ?, 'user', 'person', 'use', 'person', 'now', 'now', ?, ?, ?)
	`)
	addGrant.run('expired-manual', 'finite', null, past, 1)
	addGrant.run('finite', 'finite', 'first', future, 1)
	addGrant.run('longer', 'finite', 'second', laterFuture, 0)
	addGrant.run('expired', 'expired', null, past, 1)
	addGrant.run('later-expired', 'expired', 'first', laterPast, 0)
	addGrant.run('indefinite', 'indefinite', null, null, 0)
	addGrant.run('never-expires', 'indefinite', 'first', null, 0)
	addGrant.run('finite-for-indefinite', 'indefinite', 'second', future, 1)
	addGrant.run('manual', 'manual', null, laterFuture, 0)
	addGrant.run('shorter', 'manual', 'first', future, 1)
	addGrant.run('expired-duplicate', 'manual', 'second', past, 1)
	addGrant.run('equal-expiry', 'manual', 'third', laterFuture, 1)
	db.exec(`
		INSERT INTO grant_permissions (grant_id, permission) VALUES
			('expired-manual', 'secret:delete'),
			('finite', 'secret:use'),
			('longer', 'secret:read_local'),
			('expired', 'secret:use'),
			('later-expired', 'secret:write'),
			('indefinite', 'secret:use'),
			('never-expires', 'secret:read_local'),
			('finite-for-indefinite', 'secret:delete'),
			('manual', 'secret:use'),
			('shorter', 'secret:delete'),
			('expired-duplicate', 'secret:edit'),
			('equal-expiry', 'secret:read_local');
	`)

	db.exec(readFileSync(new URL(migration, directory), 'utf8'))

	expect(
		db
			.prepare(
				'SELECT id, expires_at, allow_unmappable_credential_changes AS lock_exception FROM grants WHERE deleted_at IS NULL ORDER BY id',
			)
			.all(),
	).toEqual([
		{ id: 'indefinite', expires_at: null, lock_exception: 0 },
		{ id: 'later-expired', expires_at: laterPast, lock_exception: 0 },
		{ id: 'longer', expires_at: laterFuture, lock_exception: 0 },
		{ id: 'manual', expires_at: laterFuture, lock_exception: 1 },
	])
	expect(
		db
			.prepare(`
			SELECT gp.grant_id, gp.permission
			FROM grant_permissions gp JOIN grants g ON g.id = gp.grant_id
			WHERE g.deleted_at IS NULL ORDER BY gp.grant_id, gp.permission
		`)
			.all(),
	).toEqual([
		{ grant_id: 'indefinite', permission: 'secret:read_local' },
		{ grant_id: 'indefinite', permission: 'secret:use' },
		{ grant_id: 'later-expired', permission: 'secret:write' },
		{ grant_id: 'longer', permission: 'secret:read_local' },
		{ grant_id: 'manual', permission: 'secret:read_local' },
		{ grant_id: 'manual', permission: 'secret:use' },
	])
})

test('a permanent backfilled grant survives a temporary manual grant', () => {
	using db = new DatabaseSync(':memory:')
	applyAllMigrations(db, directory, { before: migration })
	db.exec(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, backfill_source, expires_at,
			allow_unmappable_credential_changes
		) VALUES
			('manual', 'org', 'credential', 'resource', 'user', 'person', 'use', 'person', '2026-01-01', '2026-01-01', NULL, '2999-01-01T00:00:00.000Z', 1),
			('backfilled', 'org', 'credential', 'resource', 'user', 'person', 'use', 'person', '2026-02-01', '2026-02-01', 'first', NULL, 0);
		INSERT INTO grant_permissions (grant_id, permission) VALUES
			('manual', 'secret:use'),
			('backfilled', 'secret:write');
	`)

	db.exec(readFileSync(new URL(migration, directory), 'utf8'))

	expect(
		db
			.prepare(
				'SELECT id, expires_at, allow_unmappable_credential_changes AS lock_exception FROM grants WHERE deleted_at IS NULL',
			)
			.all(),
	).toEqual([{ id: 'backfilled', expires_at: null, lock_exception: 0 }])
	expect(
		db
			.prepare(
				"SELECT permission FROM grant_permissions WHERE grant_id = 'backfilled'",
			)
			.all(),
	).toEqual([{ permission: 'secret:write' }])
})

test('only contributing manual grants change a creator survivor to manual origin', () => {
	using db = new DatabaseSync(':memory:')
	applyAllMigrations(db, directory, { before: migration })
	db.exec(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, origin, backfill_source, expires_at
		) VALUES
			('creator-mixed', 'org', 'package', 'mixed', 'user', 'person', 'manage', 'person', 'now', 'now', 'created', NULL, NULL),
			('manual-mixed', 'org', 'package', 'mixed', 'user', 'person', NULL, 'person', 'now', 'now', 'manual', 'first', NULL),
			('creator-only', 'org', 'package', 'creator-only', 'user', 'person', 'manage', 'person', 'now', 'now', 'created', NULL, NULL),
			('manual-shorter', 'org', 'package', 'creator-only', 'user', 'person', NULL, 'person', 'now', 'now', 'manual', 'first', '2999-01-01T00:00:00.000Z');
		INSERT INTO grant_permissions (grant_id, permission) VALUES
			('creator-mixed', 'package:read'),
			('manual-mixed', 'package:execute'),
			('creator-only', 'package:read'),
			('manual-shorter', 'package:execute');
	`)

	db.exec(readFileSync(new URL(migration, directory), 'utf8'))

	expect(
		db
			.prepare(`
				SELECT g.id, g.origin, gp.permission
				FROM grants g JOIN grant_permissions gp ON gp.grant_id = g.id
				WHERE g.deleted_at IS NULL ORDER BY g.id, gp.permission
			`)
			.all(),
	).toEqual([
		{ id: 'creator-mixed', origin: 'manual', permission: 'package:execute' },
		{ id: 'creator-mixed', origin: 'manual', permission: 'package:read' },
		{ id: 'creator-only', origin: 'created', permission: 'package:read' },
	])
})

test('retiring the permission cutover soft-deletes duplicate live grants and invalidates affected org access', () => {
	using db = new DatabaseSync(':memory:')
	applyAllMigrations(db, directory, { before: migration })
	const oldest = '2026-01-01T00:00:00.000Z'
	const newest = '2026-02-01T00:00:00.000Z'
	db.prepare(`
		INSERT INTO orgs (id, slug, access_epoch, created_at, updated_at)
		VALUES ('org', 'org', 5, ?, ?), ('other-org', 'other-org', 5, ?, ?)
	`).run(oldest, oldest, oldest, oldest)
	const insert = db.prepare(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, deleted_at, backfill_source
		) VALUES (?, ?, 'credential', ?, 'user', 'person', 'use', 'person', ?, ?, ?, ?)
	`)
	insert.run('backfilled', 'org', 'mixed', oldest, oldest, null, 'first')
	insert.run('manual', 'org', 'mixed', newest, newest, null, null)
	insert.run('old-deleted', 'org', 'mixed', oldest, oldest, oldest, null)
	insert.run('other-org', 'other-org', 'mixed', oldest, oldest, null, null)
	insert.run('newer', 'org', 'backfill-only', newest, newest, null, 'first')
	insert.run(
		'older-tied',
		'org',
		'backfill-only',
		oldest,
		oldest,
		null,
		'second',
	)
	insert.run(
		'older-first-id',
		'org',
		'backfill-only',
		oldest,
		oldest,
		null,
		'third',
	)
	db.exec(`
		INSERT INTO grant_permissions (grant_id, permission) VALUES
			('manual', 'secret:use'),
			('backfilled', 'secret:use'),
			('backfilled', 'secret:read_local'),
			('old-deleted', 'secret:delete'),
			('other-org', 'secret:write'),
			('newer', 'secret:write'),
			('older-tied', 'secret:read_local'),
			('older-first-id', 'secret:use');
	`)

	db.exec(readFileSync(new URL(migration, directory), 'utf8'))

	expect(
		db
			.prepare(
				'SELECT id, updated_at FROM grants WHERE deleted_at IS NULL ORDER BY id',
			)
			.all(),
	).toEqual([
		{ id: 'manual', updated_at: newest },
		{ id: 'older-first-id', updated_at: oldest },
		{ id: 'other-org', updated_at: oldest },
	])
	expect(
		db
			.prepare(
				`SELECT gp.grant_id, gp.permission
				 FROM grant_permissions gp JOIN grants g ON g.id = gp.grant_id
				 WHERE g.deleted_at IS NULL ORDER BY gp.grant_id, gp.permission`,
			)
			.all(),
	).toEqual([
		{ grant_id: 'manual', permission: 'secret:read_local' },
		{ grant_id: 'manual', permission: 'secret:use' },
		{ grant_id: 'older-first-id', permission: 'secret:read_local' },
		{ grant_id: 'older-first-id', permission: 'secret:use' },
		{ grant_id: 'older-first-id', permission: 'secret:write' },
		{ grant_id: 'other-org', permission: 'secret:write' },
	])
	const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u
	const deletedAt = db
		.prepare("SELECT deleted_at FROM grants WHERE id = 'backfilled'")
		.get()?.deleted_at
	expect(deletedAt).toMatch(isoTimestamp)
	expect(
		db
			.prepare(
				'SELECT id, deleted_at, updated_at FROM grants WHERE deleted_at IS NOT NULL ORDER BY id',
			)
			.all(),
	).toEqual([
		{ id: 'backfilled', deleted_at: deletedAt, updated_at: deletedAt },
		{ id: 'newer', deleted_at: deletedAt, updated_at: deletedAt },
		{ id: 'old-deleted', deleted_at: oldest, updated_at: oldest },
		{ id: 'older-tied', deleted_at: deletedAt, updated_at: deletedAt },
	])
	expect(
		db
			.prepare(
				"SELECT id, access_epoch, updated_at FROM orgs WHERE id IN ('org', 'other-org') ORDER BY id",
			)
			.all(),
	).toEqual([
		{
			id: 'org',
			access_epoch: 6,
			updated_at: expect.stringMatching(isoTimestamp),
		},
		{ id: 'other-org', access_epoch: 5, updated_at: oldest },
	])
})
