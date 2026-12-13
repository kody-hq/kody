import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { inferJwtSignSendToHost } from './jwt-sign-any-host.ts'

const migration = readFileSync(
	new URL(
		'../../migrations/0240-jwt-sign-any-host-callers.sql',
		import.meta.url,
	),
	'utf8',
)
const caller = { ownerId: 'org-1', packageId: 'pkg-1' }

test('send_to_host is inferred only when every fill went to one registrable domain', async () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(migration)
	const env = { APP_DB: createD1FromSqlite(sqlite) }
	const historicFill = sqlite.prepare(
		`INSERT INTO jwt_sign_any_host_destinations
			(user_id, package_id, host, fill_count, first_filled_at, last_filled_at)
		VALUES (?, ?, ?, ?, 1, 2)`,
	)
	await expect(inferJwtSignSendToHost({ env, caller })).resolves.toBeNull()

	historicFill.run(caller.ownerId, caller.packageId, 'api.example.com', 2)
	historicFill.run(caller.ownerId, caller.packageId, 'auth.example.com', 1)
	await expect(inferJwtSignSendToHost({ env, caller })).resolves.toBe(
		'api.example.com',
	)
	historicFill.run(caller.ownerId, caller.packageId, 'api.example.org', 1)
	await expect(inferJwtSignSendToHost({ env, caller })).resolves.toBeNull()
	await expect(
		inferJwtSignSendToHost({
			env,
			caller: { ...caller, packageId: '' },
		}),
	).resolves.toBeNull()
})
