import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'

const migrations = new URL('../../migrations/', import.meta.url)
const migration = '0493-credential-binding-policy-stamps.sql'
const created = '2025-03-01T00:00:00.000Z'
const updated = '2025-04-01T00:00:00.000Z'

test('binding policy versions backfill conservatively and ignore token and value refresh', () => {
	using db = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	for (const file of readdirSync(migrations).sort()) {
		if (file.endsWith('.sql') && file < migration)
			db.exec(readFileSync(new URL(file, migrations), 'utf8'))
	}
	db.exec(`
		INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		VALUES ('bucket', 'org', 'user', '');
		INSERT INTO secret_entries (id, bucket_id, name, encrypted_value, created_at, updated_at)
		VALUES ('key', 'bucket', 'mail', 'ct', '${created}', '${updated}');
		INSERT INTO user_integrations (id, user_id, name, app_slug, access_token_encrypted, created_at, updated_at)
		VALUES ('oauth', 'org', 'calendar', 'calendar-app', 'ct', '${created}', '${updated}');
	`)
	db.exec(readFileSync(new URL(migration, migrations), 'utf8'))

	const stamp = (table: string) =>
		db.prepare(`SELECT policy_changed_at FROM ${table}`).get()
			?.policy_changed_at as string
	expect(stamp('secret_entries')).toBe(updated)
	expect(stamp('user_integrations')).toBe(created)
	db.exec(`
		UPDATE secret_entries SET encrypted_value = 'new', updated_at = '2999-01-01';
		UPDATE user_integrations SET access_token_encrypted = 'new', updated_at = '2999-01-01';
	`)
	expect(stamp('secret_entries')).toBe(updated)
	expect(stamp('user_integrations')).toBe(created)

	for (const [table, edits] of [
		[
			'secret_entries',
			[
				"name = 'renamed'",
				"inject_json = '{}'",
				"placement_json = '{}'",
				'allowed_hosts = \'["mail.example"]\'',
			],
		],
		[
			'user_integrations',
			[
				"name = 'renamed'",
				"placement_json = '{}'",
				'required_hosts_json = \'["calendar.example"]\'',
				'oauth_grant_version = oauth_grant_version + 1',
			],
		],
	] as const) {
		for (const edit of edits) {
			const before = stamp(table)
			db.exec(`UPDATE ${table} SET ${edit}`)
			expect(Date.parse(stamp(table))).toBeGreaterThan(Date.parse(before))
		}
	}

	for (const [table, id] of [
		['secret_entries', 'key'],
		['user_integrations', 'oauth'],
	] as const) {
		for (const edit of [
			`INSERT INTO credential_fill_placement_opt_ins
			 (credential_id, query, source, updated_at)
			 VALUES ('${id}', 1, 'owner', '${updated}')`,
			`UPDATE credential_fill_placement_opt_ins SET body = 1 WHERE credential_id = '${id}'`,
			`DELETE FROM credential_fill_placement_opt_ins WHERE credential_id = '${id}'`,
		]) {
			const before = stamp(table)
			db.exec(edit)
			expect(Date.parse(stamp(table))).toBeGreaterThan(Date.parse(before))
		}
	}
})
