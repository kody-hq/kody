import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { assertAccountWritableDb } from '#worker/account/deletion-state.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { assertWithinOrgBudget } from './budget-gate.ts'
import { getCachedUserEntitlement, getUserEntitlement } from './service.ts'

test('one current owner read covers the plan, wallet, live seats and active overrides', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries })
	const personId = testStableUserIdFromEmail('owner@example.com')
	const orgId = testStableUserIdFromEmail('org@example.com')
	const email = 'owner@example.com'
	sqlite
		.prepare(`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
		VALUES ('owner', ?, 'unused', ?, ?)`)
		.run(email, personId, orgId)
	await provisionPersonalOrg(db, {
		username: 'owner',
		stableUserId: personId,
		orgId,
		plan: 'pro',
		stripePlan: 'pro',
		stripeCreditsEligible: 1,
	})
	for (const role of ['admin', 'billing', 'member']) {
		const memberId = testStableUserIdFromEmail(`${role}@example.com`)
		sqlite
			.prepare(`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			VALUES (?, ?, 'unused', ?, ?)`)
			.run(role, `${role}@example.com`, memberId, memberId)
		sqlite
			.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at, deleted_at)
			VALUES (?, ?, ?, '2025-01-01', ?)`)
			.run(orgId, memberId, role, role === 'member' ? '2025-01-02' : null)
	}
	sqlite
		.prepare(`INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at)
		VALUES (?, 1000, '2025-01-01', '2025-01-01')`)
		.run(orgId)
	sqlite
		.prepare(`INSERT INTO org_limit_overrides (
		org_id, limit_key, limit_value, reason, expires_at, set_by_user_id, created_at, updated_at
	) VALUES
	  (?1, 'email_sends_per_day', NULL, 'manual', NULL, ?2, '2025-01-01', '2025-01-01'),
	  (?1, 'execute_unique_workers_per_day', 5, 'guest_account', NULL, ?2, '2025-01-01', '2025-01-01'),
	  (?1, 'job_runs_per_day', 1, 'expired', '2025-01-02', ?2, '2025-01-01', '2025-01-01'),
	  (?1, 'outbound_fetches_per_day', 1, 'future', NULL, ?2, '2099-01-01', '2099-01-01'),
	  (?1, 'future_key', 2, 'unknown', NULL, ?2, '2025-01-01', '2025-01-01')`)
		.run(orgId, personId)
	queries.length = 0
	const result = await getUserEntitlement(db, { userId: personId, email })
	expect(queries).toHaveLength(1)
	expect(result).toMatchObject({
		plan: 'pro',
		seats: 2,
		creditWallet: 'funded',
	})
	expect(result.limitOverrides).toEqual([
		{ key: 'email_sends_per_day', value: 'unlimited', expiresAt: null },
		{
			key: 'execute_unique_workers_per_day',
			value: 5,
			expiresAt: null,
			ceiling: true,
		},
	])
	sqlite.prepare('DELETE FROM credit_wallets WHERE user_id = ?').run(orgId)
	expect(
		(await getUserEntitlement(db, { userId: orgId, email: null })).creditWallet,
	).toBe('empty')
	expect(
		await getUserEntitlement(db, {
			userId: orgId,
			email: 'mismatch@example.com',
		}),
	).toEqual({
		plan: 'free',
		ladder: 'public',
		creditWallet: 'none',
	})
	expect(queries).toHaveLength(3)
})

test('each admission check does one indexed read on the migrated schema', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries })
	const email = 'admit@example.com'
	const orgId = ownerIdFromStored(testStableUserIdFromEmail(email))
	await provisionPersonalOrg(db, { username: 'admit', stableUserId: orgId })
	queries.length = 0
	await assertAccountWritableDb(db, orgId)
	expect(queries).toHaveLength(1)
	await assertWithinOrgBudget({
		db,
		env: createInMemoryUserMeterEnv().env,
		orgId,
		actorUserId: orgId,
		automationSource: null,
		estimatedDeltaMicroUsd: 0,
	})
	expect(queries).toHaveLength(2)
	await getUserEntitlement(db, { userId: orgId, email })
	expect(queries).toHaveLength(3)
	await getUserEntitlement(db, { userId: orgId, email: null })
	expect(queries).toHaveLength(4)
	for (const query of queries) {
		const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + query).all()
		const steps = plan.map((row) => String(row.detail))
		expect(steps.filter((step) => /^SCAN (?!CONSTANT ROW)/.test(step))).toEqual(
			[],
		)
	}
})

test('a Pro overlay that expires during the owner read never enters the cache', async ({
	onTestFinished,
}) => {
	vi.useFakeTimers({ toFake: ['Date'] })
	onTestFinished(() => {
		vi.useRealTimers()
	})
	vi.setSystemTime('2026-11-17T11:59:59.000Z')
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries })
	const userId = testStableUserIdFromEmail('gift@example.com')
	await provisionPersonalOrg(db, {
		username: 'gift',
		stableUserId: userId,
		plan: 'free',
	})
	sqlite
		.prepare(`UPDATE orgs SET second_agent_standard_gift_expires_at = ?,
		referral_standard_credit_expires_at = ? WHERE id = ?`)
		.run('2026-11-17T11:59:59.500Z', '2026-11-17T12:00:00.000Z', userId)
	queries.length = 0
	const lookup = () => getCachedUserEntitlement(db, { userId, email: null })
	const pending = lookup()
	expect(queries).toHaveLength(1)
	vi.setSystemTime('2026-11-17T12:00:00.000Z')
	expect((await pending).plan).toBe('free')
	vi.setSystemTime('2026-11-17T12:00:45.000Z')
	expect((await lookup()).plan).toBe('free')
	expect(queries).toHaveLength(1)
})
