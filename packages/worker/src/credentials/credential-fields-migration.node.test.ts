import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	getIntegrationFillPlacement,
	upsertIntegrationConnection,
} from '#worker/integrations/repo.ts'
import { upsertSecretProviderBinding } from '#worker/secrets/secret-providers/repo.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const migrationFileName = '0111-credential-provider-inject-source.sql'
const bearerInject = {
	kind: 'header',
	name: 'Authorization',
	format: 'Bearer {value}',
}

function databaseBeforeMigration() {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	for (const name of readdirSync(migrationsDirectory)
		.filter((name) => name.endsWith('.sql') && name < migrationFileName)
		.sort()) {
		sqlite.exec(readFileSync(new URL(name, migrationsDirectory), 'utf8'))
	}
	sqlite.exec(`
		INSERT INTO platform_oauth_apps (
			slug, provider, client_id, token_url, authorize_url, flow
		) VALUES (
			'kody-google', 'google', 'client', 'https://oauth2.googleapis.com/token',
			'https://accounts.google.com/o/oauth2/auth', 'pkce'
		);
		INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, flow)
		VALUES ('org-a', 'my-github', 'github', 'client', 'https://github.com/token', 'confidential');
		INSERT INTO user_integrations (user_id, name, app_slug, platform_app_slug, access_token_encrypted)
		VALUES
			('org-a', 'github', 'my-github', NULL, 'ct'),
			('org-a', 'calendar', NULL, 'kody-google', 'ct'),
			('org-a', 'orphan', 'gone-app', NULL, 'ct');
		INSERT INTO user_integrations (user_id, name, app_slug, access_token_encrypted, deleted_at)
		VALUES ('org-a', 'old-github', 'my-github', 'ct', '2026-10-01T00:00:00Z');
		INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		VALUES ('bucket-a', 'org-a', 'user', '');
		INSERT INTO secret_entries (bucket_id, name, encrypted_value)
		VALUES ('bucket-a', 'OPENAI_KEY', 'ct');
		INSERT INTO mcp_server_settings (id, user_id, name, url)
		VALUES ('mcp-linear', 'org-a', 'linear', 'https://mcp.linear.app');
		INSERT INTO secret_provider_bindings (user_id, provider_id, package_id, door_secret_name)
		VALUES ('org-a', '1password', 'pkg-op', 'VAULT_DOOR');
	`)
	return sqlite
}

function runMigration(sqlite: DatabaseSync) {
	sqlite.exec(
		readFileSync(new URL(migrationFileName, migrationsDirectory), 'utf8'),
	)
}

function fieldsOf(sqlite: DatabaseSync, table: string) {
	return (
		sqlite
			.prepare(
				`SELECT provider, inject_json, source_json FROM ${table} ORDER BY rowid`,
			)
			.all() as Array<{
			provider: string | null
			inject_json: string
			source_json: string
		}>
	).map((row) => ({
		provider: row.provider,
		inject: JSON.parse(row.inject_json),
		source: JSON.parse(row.source_json),
	}))
}

test('0111 backfills integration providers from their OAuth app and defaults inject and source on every credential row', () => {
	const sqlite = databaseBeforeMigration()
	runMigration(sqlite)

	expect(fieldsOf(sqlite, 'user_integrations')).toEqual([
		{ provider: 'github', inject: bearerInject, source: 'stored' },
		{ provider: 'google', inject: bearerInject, source: 'stored' },
		{ provider: null, inject: bearerInject, source: 'stored' },
		{ provider: 'github', inject: bearerInject, source: 'stored' },
	])
	expect(fieldsOf(sqlite, 'secret_entries')).toEqual([
		{ provider: null, inject: bearerInject, source: 'stored' },
	])
	expect(fieldsOf(sqlite, 'mcp_server_settings')).toEqual([
		{ provider: null, inject: bearerInject, source: 'stored' },
	])
	expect(fieldsOf(sqlite, 'secret_provider_bindings')).toEqual([
		{ provider: null, inject: bearerInject, source: { vault: '1password' } },
	])
	expect(() =>
		sqlite.exec(
			`UPDATE secret_entries SET inject_json = 'not json' WHERE name = 'OPENAI_KEY'`,
		),
	).toThrow(/CHECK constraint failed/)
})

test('connecting or reconnecting an integration records its OAuth app provider', async () => {
	const sqlite = databaseBeforeMigration()
	runMigration(sqlite)
	// Live upserts write placement_json (0163); apply it so the writer matches
	// today's schema without re-running the whole ledger.
	sqlite.exec(
		readFileSync(
			new URL('0163-credential-fill-placement.sql', migrationsDirectory),
			'utf8',
		),
	)
	// Live upserts also write app_owner_id (0202).
	sqlite.exec('ALTER TABLE user_integrations ADD COLUMN app_owner_id TEXT')
	sqlite.exec(
		readFileSync(
			new URL('0456-member-oauth-connections.sql', migrationsDirectory),
			'utf8',
		),
	)
	// The current writer checks the app's grant policy and workspace preview.
	for (const migration of [
		'0506-platform-token-options.sql',
		'0525-platform-oauth-preview.sql',
	]) {
		sqlite.exec(readFileSync(new URL(migration, migrationsDirectory), 'utf8'))
	}
	// Reading a connection settles its expired temporary grants first.
	sqlite.exec(
		`CREATE TABLE credential_temporary_grants (
			credential_id TEXT NOT NULL, expires_at TEXT NOT NULL, ended_at TEXT
		)`,
	)
	const db = createD1FromSqlite(sqlite)
	const row: Parameters<typeof upsertIntegrationConnection>[0]['row'] = {
		user_id: 'org-a',
		name: 'work',
		app_slug: 'my-github',
		platform_app_slug: null,
		account_label: null,
		description: '',
		scopes_json: '[]',
		required_hosts_json: '[]',
		connected_at: '2026-10-11T00:00:00Z',
		token_refreshed_at: null,
	}
	const providerOf = () =>
		sqlite
			.prepare(`SELECT provider FROM user_integrations WHERE name = 'work'`)
			.get()

	await upsertIntegrationConnection({ db, row })
	expect(providerOf()).toEqual({ provider: 'github' })
	expect(
		await getIntegrationFillPlacement({
			db,
			userId: row.user_id,
			name: row.name,
		}),
	).toEqual({ headers: true })

	await upsertIntegrationConnection({
		db,
		row: { ...row, app_slug: null, platform_app_slug: 'kody-google' },
	})
	expect(providerOf()).toEqual({ provider: 'google' })
	expect(
		await getIntegrationFillPlacement({
			db,
			userId: row.user_id,
			name: row.name,
		}),
	).toEqual({ headers: true })
})

test('a vault binding created or rebound after 0111 records its vault as its source', async () => {
	const sqlite = databaseBeforeMigration()
	runMigration(sqlite)
	// Live upserts select placement_json (0163); apply it so the reader matches
	// today's schema without re-running the whole ledger.
	sqlite.exec(
		readFileSync(
			new URL('0163-credential-fill-placement.sql', migrationsDirectory),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	sqlite.exec(
		readFileSync(
			new URL('0117-credential-kinds.sql', migrationsDirectory),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL('0127-webhook-hmac-rotation-grace.sql', migrationsDirectory),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL('0292-stable-settings-credential-ids.sql', migrationsDirectory),
			'utf8',
		),
	)
	const binding = {
		userId: 'org-a',
		providerId: 'bitwarden',
		packageId: 'pkg-bw',
		doorSecretName: 'BW_DOOR',
		doorCredentialId: 'test-door-id',
		configJson: '{}',
	}
	await upsertSecretProviderBinding(db, binding)
	await upsertSecretProviderBinding(db, { ...binding, packageId: 'pkg-bw-2' })
	expect(fieldsOf(sqlite, 'secret_provider_bindings')).toEqual([
		{ provider: null, inject: bearerInject, source: { vault: '1password' } },
		{ provider: null, inject: bearerInject, source: { vault: 'bitwarden' } },
	])
})

test('stable settings IDs preserve the live legacy scope lookup', () => {
	const migration = '0292-stable-settings-credential-ids.sql'
	using sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	for (const name of readdirSync(migrationsDirectory)
		.filter((name) => name.endsWith('.sql') && name < migration)
		.sort()) {
		sqlite.exec(readFileSync(new URL(name, migrationsDirectory), 'utf8'))
	}
	sqlite.exec(`
		INSERT INTO secret_buckets (id, user_id, scope, binding_key, expires_at)
		VALUES
			('user-bucket', 'owner', 'user', '', NULL),
			('live-bucket', 'owner', 'package', 'live-pkg', NULL),
			('expired-bucket', 'owner', 'package', 'expired-pkg', '2000-01-01T00:00:00.000Z');
		INSERT INTO secret_entries (id, bucket_id, name, encrypted_value, kind, expires_at)
		VALUES
			('org-live', 'user-bucket', 'live', 'ct', 'secret', NULL),
			('org-shadow', 'user-bucket', 'shadow', 'ct', 'secret', NULL),
			('org-expired', 'user-bucket', 'expired', 'ct', 'secret', NULL),
			('expired-door', 'user-bucket', 'door', 'ct', 'secret', '2000-01-01T00:00:00.000Z'),
			('pkg-live', 'live-bucket', 'live', 'ct', 'secret', NULL),
			('pkg-login', 'live-bucket', 'shadow', 'ct', 'login', NULL),
			('pkg-expired-entry', 'live-bucket', 'expired', 'ct', 'secret', '2000-01-01T00:00:00.000Z'),
			('pkg-expired-bucket', 'expired-bucket', 'expired', 'ct', 'secret', NULL);
		INSERT INTO webhook_endpoints (id, user_id, package_id, webhook_name,
			url_secret_hash, hmac_secret_name, previous_hmac_secret_name, created_at, rotated_at)
		VALUES
			('1-live', 'owner', 'live-pkg', 'live', 'hash', 'live', 'live', 'now', 'now'),
			('2-shadow', 'owner', 'live-pkg', 'shadow', 'hash', 'shadow', NULL, 'now', 'now'),
			('3-expired-entry', 'owner', 'live-pkg', 'expired', 'hash', 'expired', NULL, 'now', 'now'),
			('4-expired-bucket', 'owner', 'expired-pkg', 'expired', 'hash', 'expired', NULL, 'now', 'now');
		INSERT INTO secret_provider_bindings (user_id, provider_id, package_id, door_secret_name)
		VALUES ('owner', 'provider', 'live-pkg', 'door');
	`)
	sqlite.exec(readFileSync(new URL(migration, migrationsDirectory), 'utf8'))
	expect(
		sqlite
			.prepare(`SELECT hmac_credential_id, previous_hmac_credential_id
			FROM webhook_endpoints ORDER BY id`)
			.all(),
	).toEqual([
		{ hmac_credential_id: 'pkg-live', previous_hmac_credential_id: 'pkg-live' },
		{ hmac_credential_id: null, previous_hmac_credential_id: null },
		{ hmac_credential_id: 'org-expired', previous_hmac_credential_id: null },
		{ hmac_credential_id: 'org-expired', previous_hmac_credential_id: null },
	])
	expect(
		sqlite
			.prepare('SELECT door_credential_id FROM secret_provider_bindings')
			.get(),
	).toEqual({ door_credential_id: null })
})
