import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { packageCredentialSuppliersFlagKey } from '#universal/feature-flags/registry.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	installPackageAppAdmissionWrites,
	withPackageAppAdmissionWrites,
} from './package-app-admission-writes.ts'
import {
	flushPackageAppAdmissionInvalidations,
	registerPackageAppAdmissionSnapshot,
} from './package-app-admission-invalidation.ts'

const migration = readFileSync(
	new URL(
		'../../migrations/0422-package-app-admission-cache-invalidation.sql',
		import.meta.url,
	),
	'utf8',
)

const mutations = [
	[
		'owner handle reassignment',
		"UPDATE handles SET handle = 'new' WHERE handle = 'old'",
	],
	['org suspension', "UPDATE orgs SET suspended_at = 'now' WHERE id = 'host'"],
	['org restoration', "UPDATE orgs SET deleted_at = NULL WHERE id = 'target'"],
	[
		'org display name',
		"UPDATE orgs SET display_name = 'New' WHERE id = 'host'",
	],
	['org deletion', "DELETE FROM orgs WHERE id = 'target'"],
	[
		'package transfer',
		"UPDATE saved_packages SET user_id = 'other' WHERE id = 'app'",
	],
	[
		'reclaimed slug',
		"INSERT INTO saved_packages VALUES ('replacement', 'host', 'old-slug', NULL, 1, 1)",
	],
	['package delete', "DELETE FROM saved_packages WHERE id = 'app'"],
	['app disability', "UPDATE saved_packages SET has_app = 0 WHERE id = 'app'"],
	[
		'app visibility',
		"UPDATE saved_packages SET is_internet_visible = 0 WHERE id = 'app'",
	],
	[
		'publish',
		"UPDATE entity_sources SET published_commit = 'new' WHERE id = 'source'",
	],
	[
		'serve newer commit',
		"UPDATE entity_sources SET serving_commit = 'new' WHERE id = 'source'",
	],
	[
		'unpublish',
		"UPDATE entity_sources SET published_commit = NULL WHERE id = 'source'",
	],
	['source delete', "DELETE FROM entity_sources WHERE id = 'source'"],
	[
		'capability approval',
		"INSERT INTO package_capability_approvals VALUES ('app')",
	],
	['capability revoke', 'DELETE FROM package_capability_approvals'],
	[
		'old slug retired',
		"INSERT INTO package_slug_redirects VALUES ('host', 'old-slug', 'app')",
	],
	['retired slug reclaimed', 'DELETE FROM package_slug_redirects'],
	['legacy Kody ID release', 'DELETE FROM package_kody_id_redirects'],
	[
		'owner transfer redirect',
		"INSERT INTO package_owner_redirects VALUES ('host', 'old-slug', 'app')",
	],
	['owner transfer redirect release', 'DELETE FROM package_owner_redirects'],
	[
		'owner membership reassignment',
		"UPDATE org_memberships SET role = 'member' WHERE org_id = 'target'",
	],
	['experiment opt-in', 'UPDATE users SET experiments_opt_in = 1'],
	['owner deleted', "UPDATE users SET deleted_at = 'now'"],
	[
		'global supplier flag',
		"INSERT INTO feature_flags VALUES ('package-credential-suppliers')",
	],
	[
		'user supplier override',
		"INSERT INTO feature_flag_user_overrides VALUES ('package-credential-suppliers')",
	],
	[
		'org supplier override',
		"INSERT INTO feature_flag_org_overrides VALUES ('package-credential-suppliers', 'target')",
	],
] as const

function openDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE handles (handle TEXT, org_id TEXT);
		CREATE TABLE orgs (id TEXT, slug TEXT, display_name TEXT, deleted_at TEXT, suspended_at TEXT);
		CREATE TABLE saved_packages (id TEXT, user_id TEXT, name TEXT, deleted_at TEXT, has_app INTEGER, is_internet_visible INTEGER);
		CREATE TABLE entity_sources (id TEXT, entity_kind TEXT, published_commit TEXT, serving_commit TEXT);
		CREATE TABLE package_capability_approvals (package_id TEXT);
		CREATE TABLE package_slug_redirects (user_id TEXT, old_slug TEXT, package_id TEXT);
		CREATE TABLE package_kody_id_redirects (user_id TEXT, old_kody_id TEXT, package_id TEXT);
		CREATE TABLE package_owner_redirects (old_owner_id TEXT, old_slug TEXT, package_id TEXT);
		CREATE TABLE org_memberships (user_id TEXT, org_id TEXT, role TEXT, deleted_at TEXT);
		CREATE TABLE users (id INTEGER, stable_user_id TEXT, experiments_opt_in INTEGER, deleted_at TEXT);
		CREATE TABLE feature_flags (key TEXT);
		CREATE TABLE feature_flag_user_overrides (flag_key TEXT);
		CREATE TABLE feature_flag_org_overrides (flag_key TEXT, org_id TEXT);
		INSERT INTO handles VALUES ('old', 'host');
		INSERT INTO orgs VALUES ('host', 'old', 'Host', NULL, NULL), ('target', 'target', 'Target', 'deleted', NULL);
		INSERT INTO saved_packages VALUES ('app', 'target', 'app', NULL, 1, 1);
		INSERT INTO entity_sources VALUES ('source', 'package', 'original', 'original');
		INSERT INTO package_capability_approvals VALUES ('app');
		INSERT INTO package_slug_redirects VALUES ('host', 'old-slug', 'app');
		INSERT INTO package_kody_id_redirects VALUES ('host', 'old-slug', 'app');
		INSERT INTO package_owner_redirects VALUES ('host', 'old-slug', 'app');
		INSERT INTO org_memberships VALUES ('person', 'target', 'owner', NULL);
		INSERT INTO users VALUES (1, 'person', 0, NULL);
	`)
	sqlite.exec(migration)
	const db = createD1FromSqlite(sqlite)
	const register = (revision = 0) =>
		registerPackageAppAdmissionSnapshot({
			db,
			key: 'cached',
			handle: 'old',
			slug: 'old-slug',
			hostOrgId: 'host',
			packageOrgId: 'target',
			packageId: 'app',
			sourceId: 'source',
			includeSupplierFlag: true,
			readStartedAt: Date.now(),
			revision,
		})
	return { db, sqlite, register }
}

test('supplier policy invalidation can find active snapshots using its partial index', () => {
	const { sqlite } = openDb()
	try {
		const plan = sqlite
			.prepare(`EXPLAIN QUERY PLAN
				UPDATE package_app_admission_cache_keys SET invalidated = 1
				WHERE invalidated = 0 AND include_supplier_flag = 1`)
			.all()
		expect(plan).toEqual([
			expect.objectContaining({
				detail: expect.stringContaining(
					'USING INDEX package_app_admission_cache_supplier_flag',
				),
			}),
		])
	} finally {
		sqlite.close()
	}
})

test('does not advertise D1 prepare when the underlying binding lacks it', () => {
	const env = {
		APP_DB: {},
		BUNDLE_ARTIFACTS_KV: { delete: vi.fn() },
	} as unknown as Env
	expect(withPackageAppAdmissionWrites(env, vi.fn())).toBe(env)
})

test('does not wrap writes when the KV binding cannot delete snapshots', () => {
	const env = {
		APP_DB: { prepare: vi.fn() },
		BUNDLE_ARTIFACTS_KV: {},
	} as unknown as Env
	expect(withPackageAppAdmissionWrites(env, vi.fn())).toBe(env)
})

test('wraps a read-only D1 binding without dropping other bindings', () => {
	const base = { BUNDLE_ARTIFACTS_KV: { delete: vi.fn() } }
	const db = { prepare: vi.fn() }
	const env = Object.create(base, { APP_DB: { value: db } }) as Env
	const wrapped = installPackageAppAdmissionWrites(env)
	expect(env.APP_DB).toBe(db)
	expect(wrapped.APP_DB).not.toBe(db)
	expect(wrapped.BUNDLE_ARTIFACTS_KV).toBe(base.BUNDLE_ARTIFACTS_KV)
	expect(installPackageAppAdmissionWrites(wrapped)).toBe(wrapped)
})

test('there is nothing to purge before the invalidation migration', async () => {
	const sqlite = new DatabaseSync(':memory:')
	try {
		const deleteKey = vi.fn()
		await flushPackageAppAdmissionInvalidations({
			db: createD1FromSqlite(sqlite),
			kv: { delete: deleteKey } as unknown as KVNamespace,
		})
		expect(deleteKey).not.toHaveBeenCalled()
	} finally {
		sqlite.close()
	}
})

test.each(mutations)(
	'%s queues the old snapshot and fences a late registration',
	async (_name, sql) => {
		const { sqlite, db, register } = openDb()
		vi.useFakeTimers()
		try {
			const deleteKey = vi.fn(async () => undefined)
			const kv = { delete: deleteKey } as unknown as KVNamespace
			expect(await register()).toBe(true)
			const work: Array<Promise<unknown>> = []
			const env = withPackageAppAdmissionWrites(
				{ APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env,
				(promise) => work.push(promise),
			)
			await env.APP_DB.prepare(
				sql.replaceAll(
					'package-credential-suppliers',
					packageCredentialSuppliersFlagKey,
				),
			).run()
			expect(await register()).toBe(false)
			await work[0]
			expect(deleteKey).toHaveBeenCalledExactlyOnceWith('cached')
			await vi.advanceTimersByTimeAsync(5_000)
			await Promise.all(work)
			expect(deleteKey).toHaveBeenCalledTimes(2)
			expect(await register(1)).toBe(true)
		} finally {
			vi.useRealTimers()
			sqlite.close()
		}
	},
)

test('a transfer batch purges only after the full transaction commits', async () => {
	const { sqlite, db, register } = openDb()
	vi.useFakeTimers()
	try {
		const committedOwnerAtDelete: Array<unknown> = []
		const deleteKey = vi.fn(async () => {
			committedOwnerAtDelete.push(
				sqlite
					.prepare("SELECT user_id FROM saved_packages WHERE id = 'app'")
					.get()?.['user_id'],
			)
		})
		const kv = { delete: deleteKey } as unknown as KVNamespace
		const work: Array<Promise<unknown>> = []
		const env = withPackageAppAdmissionWrites(
			{ APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env,
			(promise) => work.push(promise),
		)
		expect(await register()).toBe(true)
		await env.APP_DB.batch([
			env.APP_DB.prepare(
				"UPDATE saved_packages SET user_id = ? WHERE id = 'app'",
			).bind('replacement'),
			env.APP_DB.prepare(
				"DELETE FROM package_owner_redirects WHERE old_owner_id = 'host'",
			),
		])
		await work[0]
		expect(committedOwnerAtDelete).toEqual(['replacement'])
		await vi.advanceTimersByTimeAsync(5_000)
		await Promise.all(work)
		expect(committedOwnerAtDelete).toEqual(['replacement', 'replacement'])
	} finally {
		vi.useRealTimers()
		sqlite.close()
	}
})

test('the complete migration ledger accepts the admission trigger migration', () => {
	const db = new DatabaseSync(':memory:')
	try {
		applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
		expect(
			db
				.prepare('SELECT revision FROM package_app_admission_cache_revision')
				.get(),
		).toEqual({ revision: 0 })
	} finally {
		db.close()
	}
})

test('rolling back an authoritative write also rolls back its invalidation', async () => {
	const { sqlite, db, register } = openDb()
	try {
		expect(await register()).toBe(true)
		sqlite.exec(
			"BEGIN; UPDATE orgs SET suspended_at = 'now' WHERE id = 'host'; ROLLBACK;",
		)
		const deleteKey = vi.fn(async () => undefined)
		await flushPackageAppAdmissionInvalidations({
			db,
			kv: { delete: deleteKey } as unknown as KVNamespace,
		})
		expect(deleteKey).not.toHaveBeenCalled()
		expect(await register()).toBe(true)
	} finally {
		sqlite.close()
	}
})
