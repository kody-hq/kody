import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'

test('expand migration preserves permissions for the previous Worker on every 0346 surface', () => {
	using db = new DatabaseSync(':memory:')
	const stored = JSON.stringify([
		'secret:write',
		'integration:view',
		'integration:read',
		'secret:read',
		'secret:read_local',
	])
	const permissions = ['secret:write', 'integration:read', 'secret:read_local']
	const layers = [
		{ resourceType: 'credential', resourceId: 'synthetic', permissions },
		{
			resourceType: 'package',
			resourceId: 'unrelated',
			permissions: ['package:read'],
		},
	]
	db.exec(`
CREATE TABLE grant_permissions (grant_id TEXT, permission TEXT, PRIMARY KEY (grant_id, permission));
CREATE TABLE api_tokens (scopes_json TEXT);
CREATE TABLE cli_credential_bootstrap_codes (scopes_json TEXT);
CREATE TABLE enablements (enabler_scopes_json TEXT, paused_permission TEXT);
CREATE TABLE invites (permissions_json TEXT);
CREATE TABLE package_app_authority (profile_grants_json TEXT);
INSERT INTO grant_permissions VALUES ('grant', 'secret:read'), ('grant', 'secret:read_local'), ('grant', 'integration:view'), ('grant', 'package:read');
`)
	db.prepare('INSERT INTO api_tokens VALUES (?)').run(stored)
	db.prepare('INSERT INTO cli_credential_bootstrap_codes VALUES (?)').run(
		stored,
	)
	db.prepare('INSERT INTO enablements VALUES (?, ?)').run(
		stored,
		'integration:view',
	)
	db.prepare('INSERT INTO invites VALUES (?)').run(stored)
	db.prepare('INSERT INTO package_app_authority VALUES (?)').run(
		JSON.stringify([
			{ ...layers[0], permissions: JSON.parse(stored) },
			layers[1],
		]),
	)
	const migration = readFileSync(
		new URL(
			'../../migrations/0369-restore-rollback-readable-credential-permissions.sql',
			import.meta.url,
		),
		'utf8',
	)
	for (let replay = 0; replay < 2; replay++) {
		db.exec(migration)
		expect(
			db
				.prepare('SELECT permission FROM grant_permissions ORDER BY permission')
				.all()
				.map((row) => row.permission),
		).toEqual(['integration:read', 'package:read', 'secret:read_local'])
		const queries = [
			'SELECT scopes_json AS permissions FROM api_tokens',
			'SELECT scopes_json AS permissions FROM cli_credential_bootstrap_codes',
			'SELECT enabler_scopes_json AS permissions FROM enablements',
			'SELECT permissions_json AS permissions FROM invites',
		]
		for (const sql of queries) {
			expect(JSON.parse(String(db.prepare(sql).get()?.permissions))).toEqual(
				permissions,
			)
		}
		expect(
			db.prepare('SELECT paused_permission FROM enablements').get()
				?.paused_permission,
		).toBe('integration:read')
		expect(
			JSON.parse(
				String(
					db
						.prepare(
							'SELECT profile_grants_json AS permissions FROM package_app_authority',
						)
						.get()?.permissions,
				),
			),
		).toEqual(layers)
	}
})
