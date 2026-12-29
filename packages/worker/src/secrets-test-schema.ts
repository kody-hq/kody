/**
 * Workers-unit D1 does not apply migrations. Suites that call packageGet
 * (which lists package-scoped secret metadata) need these tables. Keep this
 * helper aligned with `packages/worker/migrations` (including
 * `secret_entries.kind` from 0117) so tests do not hand-copy DDL (#3523).
 * Production assigns credential ids with an insert trigger (migration 0110); a
 * column default gives inserts and upserts the same ids here.
 */
import { isDuplicateColumnError } from '#worker/users-test-schema.ts'

export async function ensureSecretBucketsTestSchema(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS secret_buckets (
				id TEXT PRIMARY KEY NOT NULL,
				user_id TEXT NOT NULL,
				scope TEXT NOT NULL CHECK (scope IN ('session', 'package', 'user')),
				binding_key TEXT NOT NULL,
				expires_at TEXT,
				deleted_at TEXT,
				created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				UNIQUE(user_id, scope, binding_key)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS secret_entries (
				id TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
				bucket_id TEXT NOT NULL,
				name TEXT NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				encrypted_value TEXT NOT NULL,
				kind TEXT NOT NULL DEFAULT 'secret',
				inject_json TEXT NOT NULL DEFAULT '{"kind":"header","name":"Authorization","format":"Bearer {value}"}',
				config_json TEXT,
				allowed_hosts TEXT NOT NULL DEFAULT '[]',
				allowed_packages TEXT NOT NULL DEFAULT '[]',
				lookup_hash TEXT,
				expires_at TEXT,
				deleted_at TEXT,
				created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				placement_json TEXT,
				placement_origin TEXT,
				PRIMARY KEY (bucket_id, name)
			)`,
		)
		.run()
	// Suites that created secret_entries before placement_origin: add the column.
	try {
		await db
			.prepare(`ALTER TABLE secret_entries ADD COLUMN placement_origin TEXT`)
			.run()
	} catch (error) {
		// Column already present; anything else is a real schema failure.
		if (!isDuplicateColumnError(error)) throw error
	}
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS login_credential_sessions (
				credential_id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL,
				revision TEXT,
				session_id TEXT,
				session_encrypted TEXT,
				expires_at INTEGER,
				lease_id TEXT,
				lease_expires_at INTEGER,
				failure_revision TEXT,
				failure_kind TEXT,
				failure_count INTEGER,
				retry_after INTEGER,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_fill_placement_observations (
				credential_id TEXT PRIMARY KEY NOT NULL,
				filled_last_seen_json TEXT NOT NULL,
				would_block_last_seen_json TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_fill_placement_opt_ins (
				credential_id TEXT PRIMARY KEY NOT NULL,
				query INTEGER NOT NULL DEFAULT 0,
				path INTEGER NOT NULL DEFAULT 0,
				body INTEGER NOT NULL DEFAULT 0,
				source TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_temporary_grants (
				id TEXT PRIMARY KEY NOT NULL,
				credential_id TEXT NOT NULL,
				dimension TEXT NOT NULL,
				value TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				created_at TEXT NOT NULL,
				previous_placement_json TEXT,
				previous_placement_origin TEXT,
				previous_usage_mode TEXT,
				ended_at TEXT,
				end_reason TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_allowed_packages_would_block (
				day TEXT NOT NULL,
				owner_id TEXT NOT NULL,
				credential_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				access_kind TEXT NOT NULL,
				first_seen_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL,
				observations INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (day, owner_id, credential_id, package_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_attribution_log (
				day TEXT NOT NULL,
				owner_id TEXT NOT NULL,
				credential_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				surface TEXT NOT NULL,
				pattern TEXT NOT NULL,
				run_package_id TEXT NOT NULL DEFAULT '',
				bound_package_id TEXT NOT NULL DEFAULT '',
				changed_intrinsics TEXT NOT NULL DEFAULT '',
				credential_name TEXT NOT NULL,
				first_seen_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL,
				observations INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (day, owner_id, credential_id, kind, surface, pattern,
					run_package_id, bound_package_id, changed_intrinsics)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS credential_attribution_callers (
				day TEXT NOT NULL,
				owner_id TEXT NOT NULL,
				credential_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				surface TEXT NOT NULL,
				pattern TEXT NOT NULL,
				run_package_id TEXT NOT NULL,
				bound_package_id TEXT NOT NULL,
				changed_intrinsics TEXT NOT NULL,
				reported_caller_module TEXT NOT NULL,
				reported_caller_revision TEXT NOT NULL,
				reported_caller_declared_key_match INTEGER NOT NULL CHECK (reported_caller_declared_key_match IN (-1, 0, 1)),
				first_seen_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL,
				observations INTEGER NOT NULL CHECK (observations >= 0),
				PRIMARY KEY (day, owner_id, credential_id, kind, surface, pattern,
					run_package_id, bound_package_id, changed_intrinsics, reported_caller_module,
					reported_caller_revision, reported_caller_declared_key_match),
				FOREIGN KEY (day, owner_id, credential_id, kind, surface, pattern,
					run_package_id, bound_package_id, changed_intrinsics) REFERENCES credential_attribution_log (
					day, owner_id, credential_id, kind, surface, pattern, run_package_id,
					bound_package_id, changed_intrinsics) ON DELETE CASCADE
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS secret_provider_bindings (
				id TEXT UNIQUE DEFAULT (lower(hex(randomblob(16)))),
				user_id TEXT NOT NULL,
				provider_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				door_secret_name TEXT NOT NULL,
				door_credential_id TEXT,
				config_json TEXT NOT NULL DEFAULT '{}',
				deleted_at TEXT,
				created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				placement_json TEXT,
				PRIMARY KEY (user_id, provider_id)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS secret_provider_grants (
				user_id TEXT NOT NULL,
				provider_id TEXT NOT NULL,
				canonical_ref TEXT NOT NULL,
				package_id TEXT NOT NULL,
				created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				PRIMARY KEY (user_id, provider_id, canonical_ref, package_id)
			)`,
		)
		.run()
	// Package app bridge calls resolve the runs-as person and profile (0178, 0308-0311).
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS package_app_authority (
				package_id TEXT PRIMARY KEY NOT NULL,
				owner_id TEXT NOT NULL,
				published_by_person_id TEXT,
				publisher_unknown INTEGER NOT NULL DEFAULT 0,
				updated_at TEXT NOT NULL,
				profile_id TEXT,
				profile_grants_commit TEXT,
				profile_grants_json TEXT,
				profile_site_role TEXT,
				profile_grants_applied_at TEXT
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS package_app_publish_requests (
				package_id TEXT NOT NULL,
				commit_sha TEXT NOT NULL,
				owner_id TEXT NOT NULL,
				person_id TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (package_id, commit_sha)
			)`,
		)
		.run()
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS package_app_authority_rejections (
				day TEXT NOT NULL,
				owner_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				call_name TEXT NOT NULL,
				difference_kind TEXT NOT NULL,
				visitor_hash TEXT NOT NULL,
				first_seen_at TEXT NOT NULL,
				last_seen_at TEXT NOT NULL,
				observations INTEGER NOT NULL DEFAULT 0,
				PRIMARY KEY (day, package_id, call_name, difference_kind, visitor_hash)
			)`,
		)
		.run()
}
