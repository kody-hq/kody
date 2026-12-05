import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	activateVerifiedUnifiedPermissionCoverage,
	readUnifiedPermissionCoverage,
	recordVerifiedUnifiedPermissionCoverage,
} from './unified-permission-coverage.ts'

test('activation only removes the floor for verified orgs whose access epoch still matches', async () => {
	using sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE orgs (id TEXT PRIMARY KEY, access_epoch INT NOT NULL, deleted_at TEXT, suspended_at TEXT);
		INSERT INTO orgs VALUES ('verified', 0, NULL, NULL), ('stale', 0, NULL, NULL), ('unverified', 0, NULL, NULL);
	`)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0355-unified-permission-coverage.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	const verifiedAt = '2026-12-01T00:00:00.000Z'
	for (const orgId of ['verified', 'stale']) {
		expect(
			await recordVerifiedUnifiedPermissionCoverage({
				db,
				orgId,
				epoch: 0,
				verifiedAt,
			}),
		).toBe(true)
	}
	sqlite.exec("UPDATE orgs SET access_epoch = 1 WHERE id = 'stale'")
	expect(await readUnifiedPermissionCoverage({ db })).toEqual({
		total: 3,
		verified: 1,
		activated: 0,
	})
	expect(
		await activateVerifiedUnifiedPermissionCoverage({ db, orgId: 'stale' }),
	).toEqual({ activated: 0 })
	expect(await activateVerifiedUnifiedPermissionCoverage({ db })).toEqual({
		activated: 1,
	})
	expect(await activateVerifiedUnifiedPermissionCoverage({ db })).toEqual({
		activated: 0,
	})
	expect(await readUnifiedPermissionCoverage({ db })).toEqual({
		total: 3,
		verified: 1,
		activated: 1,
	})
	expect(
		sqlite.prepare("SELECT access_epoch FROM orgs WHERE id = 'verified'").get()
			?.access_epoch,
	).toBe(1)
})
