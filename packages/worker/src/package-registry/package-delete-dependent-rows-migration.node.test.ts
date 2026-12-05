import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const migrationFileName = '0356-package-delete-dependent-rows.sql'

function applyMigrations(db: DatabaseSync, include: (name: string) => boolean) {
	for (const fileName of readdirSync(migrationsDirectory)
		.filter((fileName) => fileName.endsWith('.sql') && include(fileName))
		.sort()) {
		db.exec(readFileSync(new URL(fileName, migrationsDirectory), 'utf8'))
	}
}

const now = '2026-12-01T00:00:00.000Z'

function insertPackage(
	db: DatabaseSync,
	input: { id: string; deletedAt?: string },
) {
	db.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, deleted_at)
		VALUES (?, 'org-a', ?, ?, '', ?, ?)`,
	).run(
		input.id,
		`@a/${input.id}`,
		input.id,
		`source-${input.id}`,
		input.deletedAt ?? null,
	)
}

function insertDependents(db: DatabaseSync, packageId: string) {
	for (const [kind, instanceId] of [
		['cron', `package-job:${packageId}:tick`],
		['subscription', packageId],
		['webhook', `endpoint-${packageId}`],
	] as const) {
		db.prepare(
			`INSERT INTO enablements (id, org_id, package_id, trigger_kind, trigger_name,
				instance_id, enabler_user_id, origin, enabled_at, updated_at)
			VALUES (?, 'org-a', ?, ?, 'tick', ?, 'person-a', 'enabled', ?, ?)`,
		).run(`${kind}-${packageId}`, packageId, kind, instanceId, now, now)
	}
	db.prepare(
		`INSERT INTO webhook_endpoints (id, user_id, package_id, webhook_name,
			url_secret_hash, created_at, rotated_at)
		VALUES (?, 'org-a', ?, 'hook', ?, ?, ?)`,
	).run(`endpoint-${packageId}`, packageId, `hash-${packageId}`, now, now)
	db.prepare(
		`INSERT INTO webhook_apply_destination_grants (user_id, webhook_endpoint_id,
			destination_fingerprint, destination_json, package_id, webhook_name, approved_at)
		VALUES ('org-a', ?, 'fp', '{}', ?, 'hook', ?)`,
	).run(`endpoint-${packageId}`, packageId, now)
	db.prepare(
		`INSERT INTO package_git_write_minters (package_id, owner_id, person_id, expires_at)
		VALUES (?, 'org-a', 'person-a', ?)`,
	).run(packageId, now)
	db.prepare(
		`INSERT INTO credential_mapping_proposals (id, org_id, package_id, person_user_id,
			agent_credential_kind, agent_credential_id, proposal_json, created_at)
		VALUES (?, 'org-a', ?, 'person-a', 'cli', 'cred-a', '{}', ?)`,
	).run(`proposal-${packageId}`, packageId, now)
}

const dependentTables = [
	'enablements',
	'webhook_endpoints',
	'webhook_apply_destination_grants',
	'package_git_write_minters',
	'credential_mapping_proposals',
] as const

function countDependents(db: DatabaseSync, packageId: string) {
	return Object.fromEntries(
		dependentTables.map((table) => [
			table,
			(
				db
					.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE package_id = ?`)
					.get(packageId) as { n: number }
			).n,
		]),
	)
}

const none = Object.fromEntries(dependentTables.map((table) => [table, 0]))

test('0356 deletes rows left by deleted packages and keeps live and soft-deleted ones', () => {
	const db = new DatabaseSync(':memory:')
	applyMigrations(db, (name) => name < migrationFileName)
	insertPackage(db, { id: 'live' })
	insertPackage(db, { id: 'soft', deletedAt: now })
	for (const packageId of ['live', 'soft', 'gone']) {
		insertDependents(db, packageId)
	}
	const kept = countDependents(db, 'live')
	expect(kept.enablements).toBe(3)

	db.exec(readFileSync(new URL(migrationFileName, migrationsDirectory), 'utf8'))

	expect(countDependents(db, 'gone')).toEqual(none)
	expect(countDependents(db, 'live')).toEqual(kept)
	expect(countDependents(db, 'soft')).toEqual(kept)
})

test('deleting a saved package deletes its dependents; soft-deleting keeps them', () => {
	const db = new DatabaseSync(':memory:')
	applyMigrations(db, () => true)
	insertPackage(db, { id: 'doomed' })
	insertPackage(db, { id: 'paused-org' })
	insertDependents(db, 'doomed')
	insertDependents(db, 'paused-org')

	db.prepare(`UPDATE saved_packages SET deleted_at = ? WHERE id = ?`).run(
		now,
		'paused-org',
	)
	db.prepare(`DELETE FROM saved_packages WHERE id = ?`).run('doomed')

	expect(countDependents(db, 'doomed')).toEqual(none)
	expect(countDependents(db, 'paused-org').enablements).toBe(3)
	expect(countDependents(db, 'paused-org').webhook_endpoints).toBe(1)
})
