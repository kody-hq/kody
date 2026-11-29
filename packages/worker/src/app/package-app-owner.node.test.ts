import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import { updateAdminUserSuspension } from '#worker/admin/users-data.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createDb } from '#worker/db.ts'
import { applyPasswordChange } from './apply-password-change.ts'
import {
	invalidatePackageAppOwnerCache,
	invalidatePackageAppOwnerCacheForDbUserId,
	resolvePackageAppOwnerByStableUserId,
} from './package-app-owner.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
async function seedOwnerUser() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const email = 'pkg-owner-cache@example.com'
	const passwordHash = await runEdge(createPasswordHash('password-ok'))
	const stableUserId = testStableUserIdFromEmail(email)
	sqlite.exec(`
		INSERT INTO users (
			id, username, email, stable_user_id, password_hash, email_verified_at
		) VALUES (
			1, 'pkg-owner-cache', ${quoteSqlString(email)},
			${quoteSqlString(stableUserId)}, ${quoteSqlString(passwordHash)},
			CURRENT_TIMESTAMP
		);
	`)
	const d1 = createD1FromSqlite(sqlite)
	const env = { APP_DB: d1 } as Env
	return { sqlite, d1, env, stableUserId, db: createDb(d1) }
}

const oauthHelpers = {
	listUserGrants: async () => ({ items: [] }),
	revokeGrant: async () => {},
} as never

// effect-migration: needs packages/worker/src/admin/users-data.ts:updateAdminUserSuspension to pass a clock Date into utcSqliteTimestamp
test('admin suspend and unsuspend invalidate the owner cache through real users-data', async () => {
	const { env, stableUserId, d1 } = await seedOwnerUser()
	invalidatePackageAppOwnerCache({ stableUserId })
	const issuedAt = Date.now()
	const warm = await runEdge(
		resolvePackageAppOwnerByStableUserId({
			env,
			stableUserId,
			issuedAt,
		}),
	)
	expect(warm).not.toBeNull()

	await runEdge(
		updateAdminUserSuspension(d1, {
			stableUserId,
			suspended: true,
		}),
	)
	expect(
		await runEdge(
			resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt,
			}),
		),
	).toBeNull()

	await runEdge(
		updateAdminUserSuspension(d1, {
			stableUserId,
			suspended: false,
		}),
	)
	expect(
		await runEdge(
			resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt,
			}),
		),
	).toMatchObject({ userId: stableUserId })
})

test('soft-deleted owners resolve to null and db-id invalidation still clears cache', async () => {
	const { env, stableUserId, d1 } = await seedOwnerUser()
	invalidatePackageAppOwnerCache({ stableUserId })
	const issuedAt = Date.now()
	expect(
		await runEdge(
			resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt,
			}),
		),
	).not.toBeNull()

	await d1
		.prepare(`UPDATE users SET deleted_at = ? WHERE id = 1`)
		.bind(new Date().toISOString())
		.run()
	await runEdge(invalidatePackageAppOwnerCacheForDbUserId(d1, 1))
	expect(
		await runEdge(
			resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt,
			}),
		),
	).toBeNull()
})

// effect-migration: needs packages/worker/src/app/apply-password-change.ts:applyPasswordChange to pass a clock Date into utcSqliteTimestamp
test('applyPasswordChange invalidates sessions issued before the stamp', async () => {
	const { env, stableUserId, db, d1 } = await seedOwnerUser()
	invalidatePackageAppOwnerCache({ stableUserId })
	const issuedBeforeChange = Date.now() - 60_000
	expect(
		await runEdge(
			resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt: issuedBeforeChange,
			}),
		),
	).not.toBeNull()

	const result = await runEdge(
		applyPasswordChange({
			db,
			d1,
			helpers: oauthHelpers,
			userId: 1,
			stableUserId: ownerIdFromStored(stableUserId),
			password: 'new-password-ok',
		}),
	)
	if (!result.ok)
		throw new Error(
			'Password change must succeed before checking session invalidation',
		)

	expect(
		await runEdge(
			resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt: issuedBeforeChange,
			}),
		),
	).toBeNull()
	expect(
		await runEdge(
			resolvePackageAppOwnerByStableUserId({
				env,
				stableUserId,
				issuedAt: result.changedAtMs + 1,
			}),
		),
	).toMatchObject({ userId: stableUserId })
})
