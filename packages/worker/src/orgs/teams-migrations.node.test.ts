import { readdirSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { storedOrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { expect, test } from 'vitest'
import { localExecuteOrgPermissions } from '#worker/api-tokens/legacy-scope-rewrite.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'

test('Teams P4 migration 0090 binds credentials and rewrites legacy scopes', () => {
	const migrationsDirectory = new URL('../../migrations/', import.meta.url)
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE api_tokens (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			scopes_json TEXT NOT NULL
		);
		CREATE TABLE cli_credential_bootstrap_codes (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			scopes_json TEXT NOT NULL
		);
		CREATE TABLE mcp_agent_sessions (
			do_id TEXT PRIMARY KEY NOT NULL,
			user_id TEXT NOT NULL
		);
		CREATE TABLE connection_profiles (
			id TEXT PRIMARY KEY NOT NULL,
			user_id TEXT NOT NULL,
			name TEXT NOT NULL
		);
	`)
	sqlite
		.prepare(
			`INSERT INTO api_tokens (id, user_id, scopes_json) VALUES (?, ?, ?)`,
		)
		.run('tok-1', 'user-1', JSON.stringify(['account:write', 'local-execute']))
	sqlite
		.prepare(
			`INSERT INTO cli_credential_bootstrap_codes (id, user_id, scopes_json)
			 VALUES (?, ?, ?)`,
		)
		.run('bc-1', 'user-1', JSON.stringify(['account:read', 'local-execute']))
	sqlite
		.prepare(`INSERT INTO mcp_agent_sessions (do_id, user_id) VALUES (?, ?)`)
		.run('do-1', 'user-1')
	sqlite
		.prepare(
			`INSERT INTO connection_profiles (id, user_id, name) VALUES (?, ?, ?)`,
		)
		.run('p-1', 'user-1', 'work')

	sqlite.exec(
		readFileSync(
			new URL('0090-teams-credential-org-binding.sql', migrationsDirectory),
			'utf8',
		),
	)

	const token = sqlite
		.prepare(`SELECT org_id, scopes_json FROM api_tokens WHERE id = ?`)
		.get('tok-1') as { org_id: string; scopes_json: string }
	expect(token.org_id).toBe('user-1')
	expect(JSON.parse(token.scopes_json)).toEqual([
		'billing:read',
		'billing:write',
		'member:read',
		'org:execute',
		'org:read',
		'org:write',
	])

	const bootstrap = sqlite
		.prepare(
			`SELECT org_id, scopes_json FROM cli_credential_bootstrap_codes WHERE id = ?`,
		)
		.get('bc-1') as { org_id: string; scopes_json: string }
	expect(bootstrap.org_id).toBe('user-1')
	expect(JSON.parse(bootstrap.scopes_json)).toEqual([
		'billing:read',
		'member:read',
		'org:execute',
		'org:read',
	])

	expect(
		sqlite
			.prepare(`SELECT org_id FROM mcp_agent_sessions WHERE do_id = ?`)
			.get('do-1'),
	).toEqual({ org_id: 'user-1' })
	expect(
		sqlite
			.prepare(`SELECT org_id FROM connection_profiles WHERE id = ?`)
			.get('p-1'),
	).toEqual({ org_id: 'user-1' })
})

test('migration 0092 restores local-execute parity through the current schema', () => {
	const migrationsDirectory = new URL('../../migrations/', import.meta.url)
	const sqlite = new DatabaseSync(':memory:')
	const before = '0092'
	applyAllMigrations(sqlite, migrationsDirectory, { before })
	const insertToken = sqlite.prepare(`
		INSERT INTO api_tokens (
			id, user_id, org_id, name, token_hash, scopes_json, idle_ttl_seconds,
			expires_at, max_expires_at, created_via, created_at, updated_at
		) VALUES (?, 'user-1', 'user-1', ?, ?, ?, 3600,
			'2099-01-01', '2099-01-01', ?, '2026-01-01', '2026-01-01')
	`)
	const token = (id: string, scopes: Array<string>, createdVia: string) =>
		insertToken.run(id, id, id, JSON.stringify(scopes), createdVia)
	// Post-0090 shape of account:read + local-execute (Pam's token).
	token(
		'tok-local',
		['billing:read', 'member:read', 'org:execute', 'org:read'],
		'cli-bootstrap',
	)
	// Post-package:execute bootstrap still missing integration:read.
	token(
		'tok-bootstrap',
		['org:execute', 'org:read', 'package:execute'],
		'cli-bootstrap',
	)
	// Intentional narrow CI token without org:execute stays untouched.
	token('tok-search', ['org:read', 'search:read'], 'api')
	// Intentional CapabilityProxy CI token with package:execute already —
	// not a 0090 local-execute rewrite and not cli-bootstrap; leave alone.
	token('tok-ci-narrow', ['org:execute', 'org:read', 'package:execute'], 'api')
	sqlite
		.prepare(
			`INSERT INTO cli_credential_bootstrap_codes (
				id, user_id, org_id, code_hash, name, scopes_json, idle_ttl_seconds,
				max_lifetime_seconds, expires_at, created_at
			) VALUES ('bc-1', 'user-1', 'user-1', 'hash', 'bootstrap', ?,
				3600, 3600, '2099-01-01', '2026-01-01')`,
		)
		.run(JSON.stringify(['org:execute', 'org:read', 'package:execute']))

	for (const file of readdirSync(migrationsDirectory)
		.filter((file) => file.endsWith('.sql') && file >= before)
		.sort()) {
		sqlite.exec(readFileSync(new URL(file, migrationsDirectory), 'utf8'))
	}

	// Pending bootstrap codes are intentionally not widened (short TTL /
	// parent-cap). Post-deploy mints get parity from TypeScript defaults.

	const local = JSON.parse(
		(
			sqlite
				.prepare(`SELECT scopes_json FROM api_tokens WHERE id = ?`)
				.get('tok-local') as { scopes_json: string }
		).scopes_json,
	) as Array<string>
	expect(local.sort()).toEqual(
		[
			...localExecuteOrgPermissions.map(storedOrgPermission),
			'billing:read',
			'member:read',
			'org:read',
		].sort(),
	)

	const bootstrap = JSON.parse(
		(
			sqlite
				.prepare(`SELECT scopes_json FROM api_tokens WHERE id = ?`)
				.get('tok-bootstrap') as { scopes_json: string }
		).scopes_json,
	) as Array<string>
	expect(bootstrap.sort()).toEqual(
		[...localExecuteOrgPermissions.map(storedOrgPermission), 'org:read'].sort(),
	)

	expect(
		JSON.parse(
			(
				sqlite
					.prepare(`SELECT scopes_json FROM api_tokens WHERE id = ?`)
					.get('tok-search') as { scopes_json: string }
			).scopes_json,
		),
	).toEqual(['org:read', 'search:read'])
	expect(
		JSON.parse(
			(
				sqlite
					.prepare(`SELECT scopes_json FROM api_tokens WHERE id = ?`)
					.get('tok-ci-narrow') as { scopes_json: string }
			).scopes_json,
		),
	).toEqual(['org:execute', 'org:read', 'package:execute'])

	expect(
		JSON.parse(
			(
				sqlite
					.prepare(
						`SELECT scopes_json FROM cli_credential_bootstrap_codes WHERE id = ?`,
					)
					.get('bc-1') as { scopes_json: string }
			).scopes_json,
		),
	).toEqual(['org:execute', 'org:read', 'package:execute'])
})

test('migration 0239 lets a deleted team slug be reused', () => {
	const migrationsDirectory = new URL('../../migrations/', import.meta.url)
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE teams (
			id TEXT PRIMARY KEY NOT NULL,
			org_id TEXT NOT NULL,
			slug TEXT NOT NULL,
			name TEXT NOT NULL,
			description TEXT,
			parent_team_id TEXT CHECK (parent_team_id IS NULL),
			created_by_user_id TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			deleted_at TEXT,
			UNIQUE (org_id, slug)
		);
		INSERT INTO teams (id, org_id, slug, name, created_at, updated_at, deleted_at)
		VALUES
			('t-1', 'org-1', 'core', 'Core', 'now', 'now', 'gone'),
			('t-2', 'org-1', 'ops', 'Ops', 'now', 'now', NULL);
	`)
	sqlite.exec(
		readFileSync(
			new URL('0239-teams-live-slug-unique.sql', migrationsDirectory),
			'utf8',
		),
	)
	expect(
		sqlite.prepare(`SELECT id, deleted_at FROM teams ORDER BY id`).all(),
	).toEqual([
		{ id: 't-1', deleted_at: 'gone' },
		{ id: 't-2', deleted_at: null },
	])
	const insert = sqlite.prepare(
		`INSERT INTO teams (id, org_id, slug, name, created_at, updated_at)
		 VALUES (?, 'org-1', ?, 'X', 'now', 'now')`,
	)
	insert.run('t-3', 'core')
	expect(() => insert.run('t-4', 'core')).toThrow(/UNIQUE constraint failed/)
	expect(() => insert.run('t-5', 'ops')).toThrow(/UNIQUE constraint failed/)
	expect(
		sqlite
			.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = ?`)
			.get('__migration_assertions'),
	).toEqual({ n: 0 })
})
