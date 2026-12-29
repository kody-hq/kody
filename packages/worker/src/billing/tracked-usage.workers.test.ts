import { env, runInDurableObject } from 'cloudflare:test'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { toApiError } from '#worker/open-api/errors.ts'
import { parseOwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { assertWithinMonthlySafetyCaps } from '#worker/entitlements/monthly-safety-caps.ts'
import { parseComputeOverageLimitMessage } from '#worker/entitlements/errors.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureCreditWalletTestSchema } from './test-schema.ts'
import { readCreditWallet } from './credit-wallet.ts'
import { readAllowanceAlert, settleTrackedUsage } from './tracked-usage.ts'

const db = env.APP_DB
const now = new Date('2026-12-29T19:00:00.000Z')
const january = new Date('2027-01-01T00:00:01.000Z')
const month = '2026-12'

async function seed(balanceMicroUsd = 0, createdAt = now.toISOString()) {
	await ensureCreditWalletTestSchema(db)
	const slug = 'org-' + crypto.randomUUID().slice(0, 8)
	const userId = parseOwnerId(testStableUserIdFromEmail(slug + '@example.com'))!
	await db
		.prepare(`INSERT INTO orgs (id, slug, plan, entitlement_ladder, created_at, updated_at)
		VALUES (?, ?, 'free', 'public', ?, ?)`)
		.bind(userId, slug, createdAt, now.toISOString())
		.run()
	if (balanceMicroUsd) {
		await db
			.prepare(`INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at)
			VALUES (?, ?, ?, ?)`)
			.bind(userId, balanceMicroUsd, now.toISOString(), now.toISOString())
			.run()
	}
	// Drop every analytics point. The allowance still sees exact unsampled usage.
	const usageEnv = {
		USER_METER: env.USER_METER,
		APP_DB: db,
		USAGE_EVENTS: { writeDataPoint() {} },
	}
	const reads = (eventCount: number, at = now) =>
		recordUsage(usageEnv, {
			userId,
			eventType: 'durable_object_rows_read',
			outcome: 'success',
			eventCount,
			timestamp: at.toISOString(),
		})
	const check = (at = now) =>
		assertWithinMonthlySafetyCaps({
			env,
			db,
			orgId: userId,
			now: at,
			entitlement: { plan: 'free', ladder: 'public', creditWallet: 'none' },
			overridesLive: true,
			surface: 'execute_admission',
		})
	const settle = () => settleTrackedUsage({ env, userId, month, now })
	return { userId, usageEnv, reads, check, settle }
}

test('only new trusted usage counts, down to the last row, regardless of sampled rollups', async () => {
	const { userId, usageEnv, reads, check } = await seed()
	await db
		.prepare(`INSERT INTO usage_rollups (user_id, month, metric, event_count)
		VALUES (?, ?, 'dynamic_worker_day', 5000)`)
		.bind(userId, month)
		.run()
	const base = {
		userId,
		outcome: 'success',
		timestamp: now.toISOString(),
	} as const
	await recordUsage(usageEnv, {
		...base,
		eventType: 'dynamic_worker_cpu',
		cpuMs: 50000,
	})
	await recordUsage(usageEnv, {
		...base,
		eventType: 'durable_object_gb_seconds',
		durationMs: 5000,
	})
	await recordUsage(usageEnv, { ...base, eventType: 'dynamic_worker_day' })
	await recordUsage(usageEnv, {
		...base,
		eventType: 'dynamic_worker_cpu',
		surface: 'sandbox',
		cpuMs: 100,
	})
	await reads(1_997_997_999)
	await check()
	await recordUsage(usageEnv, {
		...base,
		eventType: 'durable_object_platform_rows_read',
		eventCount: 1,
	})
	const error = await check().catch((cause: Error) => cause)
	expect(error).toBeInstanceOf(Error)
	expect(
		parseComputeOverageLimitMessage((error as Error).message),
	).toMatchObject({
		resource: 'tracked_cost_cents',
		creditsStatus: 'add_credits',
		limit: 1000,
	})
	await check(january)
})

test('concurrent usage and overlapping settlement never spend more than available or debit twice', async () => {
	const { userId, reads, check, settle } = await seed(30_000)
	await reads(2_000_000_000)
	await check()
	await Promise.all([reads(4_000_000), reads(4_000_000)])
	await expect(check()).rejects.toThrow('allowance exhausted')
	const debits = await Promise.all([settle(), settle()])
	expect(debits.sort()).toEqual([0, 30_000])
	expect((await readCreditWallet(db, userId)).balanceMicroUsd).toBe(0)
	await expect(check()).rejects.toThrow('allowance exhausted')
	await db
		.prepare(
			'UPDATE credit_wallets SET balance_micro_usd = 100 WHERE user_id = ?',
		)
		.bind(userId)
		.run()
	await check()
	expect(await settle()).toBe(0)
	await reads(199)
	expect(await settle()).toBe(0)
	await reads(1)
	expect(await settle()).toBe(1)
	expect((await readCreditWallet(db, userId)).balanceMicroUsd).toBe(99)
})

test('prior month settlement and new allowance share prepaid funds without rolling over free usage', async () => {
	const { userId, reads, check, settle } = await seed(100)
	await reads(2_000_016_000)
	await check(january)
	await reads(2_000_004_000, january)
	await expect(check(january)).rejects.toThrow('allowance exhausted')
	expect(await settle()).toBe(80)
	await expect(check(january)).rejects.toThrow('allowance exhausted')
	expect(
		await settleTrackedUsage({ env, userId, month: '2027-01', now: january }),
	).toBe(20)
})

test('paid, gifted and manually granted usage cannot become a post-switch debit', async () => {
	const { userId, reads, check, settle } = await seed(100)
	for (const [plan, stripe, gift] of [
		['free', 'pro', null],
		['max', null, null],
		['free', null, january.toISOString()],
	] as const) {
		await db
			.prepare(
				'UPDATE orgs SET plan = ?, stripe_plan = ?, second_agent_standard_gift_expires_at = ? WHERE id = ?',
			)
			.bind(plan, stripe, gift, userId)
			.run()
		await reads(1_200_000_000)
		await check()
	}
	await db
		.prepare(
			"UPDATE orgs SET plan = 'free', stripe_plan = NULL, second_agent_standard_gift_expires_at = NULL WHERE id = ?",
		)
		.bind(userId)
		.run()
	expect(await settle()).toBe(0)
	await reads(1_999_999_999)
	await check()
	expect(await settle()).toBe(0)
})

test('one burst writes one monthly row, including replay protection', async () => {
	const { userId } = await seed()
	const meter = userMeterRpc({ env, userId })
	const stub = env.USER_METER.get(env.USER_METER.idFromName(userId))
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec('CREATE TABLE writes (op TEXT)')
		for (const op of ['INSERT', 'UPDATE']) {
			state.storage.sql.exec(
				`CREATE TRIGGER count_${op} AFTER ${op} ON tracked_usage BEGIN INSERT INTO writes VALUES ('${op}'); END`,
			)
		}
	})
	const deltas = Array.from({ length: 32 }, () => ({
		id: crypto.randomUUID(),
		at: now.toISOString(),
		nanos: 25,
	}))
	// Deliver in one turn to make the coalescing window deterministic.
	await runInDurableObject(stub, async (instance) => {
		await Promise.all(deltas.map((delta) => instance.addTrackedUsage(delta)))
	})
	await meter.addTrackedUsage(deltas[0]!)
	expect(await meter.trackedUsageSnapshot(month)).toEqual({
		cost: 800,
		covered: 800,
		allowanceCents: 1000,
	})
	await runInDurableObject(stub, async (_instance, state) => {
		expect(state.storage.sql.exec('SELECT op FROM writes').toArray()).toEqual([
			{ op: 'INSERT' },
		])
	})
	expect(
		await db
			.prepare('SELECT * FROM tracked_usage_checkpoints WHERE org_id=?')
			.bind(userId)
			.first(),
	).toBeNull()
})

test('a Free org without a wallet recovers its stop without per-event D1 writes', async () => {
	const { userId, reads, check } = await seed()
	const checkpoint = () =>
		db
			.prepare(
				'SELECT covered_nanos FROM tracked_usage_checkpoints WHERE org_id=? AND month=?',
			)
			.bind(userId, month)
			.first('covered_nanos')
	await reads(200_000_000)
	await reads(199_999_999)
	expect(await checkpoint()).toBe(1_000_000_000)
	await reads(1_600_000_001)
	expect(await checkpoint()).toBe(10_000_000_000)
	const stub = env.USER_METER.get(env.USER_METER.idFromName(userId))
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec('DELETE FROM tracked_usage')
	})
	consoleWarn.mockImplementation(() => {})
	await expect(check()).rejects.toThrow('allowance exhausted')
	expect(consoleWarn).toHaveBeenCalledWith(
		'tracked-usage-restoring-checkpoint',
		{ month },
	)
})

test('a lost reply can be replayed after a burst larger than the inline id buffer', async () => {
	const { userId } = await seed()
	const stub = env.USER_METER.get(env.USER_METER.idFromName(userId))
	const first = { id: crypto.randomUUID(), at: now.toISOString(), nanos: 1 }
	await runInDurableObject(stub, async (instance) => {
		await instance.addTrackedUsage(first)
		await Promise.all(
			Array.from({ length: 300 }, () =>
				instance.addTrackedUsage({ ...first, id: crypto.randomUUID() }),
			),
		)
	})
	const meter = userMeterRpc({ env, userId })
	await meter.addTrackedUsage(first)
	expect(await meter.trackedUsageSnapshot(month)).toEqual({
		cost: 301,
		covered: 301,
		allowanceCents: 1000,
	})
})

test('retries after a rolled back batch and repairs both mirrors from the committed checkpoint', async () => {
	const { userId, reads, settle, check } = await seed(500)
	await reads(2_000_100_000)
	await db
		.prepare(`CREATE TRIGGER fail_checkpoint BEFORE INSERT ON tracked_usage_checkpoints
		BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
		.run()
	try {
		await expect(settle()).rejects.toThrow('unavailable')
		expect((await readCreditWallet(db, userId)).balanceMicroUsd).toBe(500)
	} finally {
		await db.prepare('DROP TRIGGER fail_checkpoint').run()
	}
	expect(await settle()).toBe(500)
	await db
		.prepare('UPDATE tracked_usage_checkpoints SET paid_micro=0 WHERE org_id=?')
		.bind(userId)
		.run()
	const stub = env.USER_METER.get(env.USER_METER.idFromName(userId))
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec('DELETE FROM tracked_usage')
	})
	consoleWarn.mockImplementation(() => {})
	expect(await settle()).toBe(0)
	await expect(check()).rejects.toThrow('allowance exhausted')
	expect(consoleWarn).toHaveBeenCalledWith(
		'tracked-usage-restoring-checkpoint',
		{ month },
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		'tracked-usage-repaired-ledger-drift',
		{ month },
	)
	expect(
		await db
			.prepare(
				'SELECT paid_micro FROM tracked_usage_checkpoints WHERE org_id=?',
			)
			.bind(userId)
			.first('paid_micro'),
	).toBe(500)
	expect(
		await db
			.prepare(
				"SELECT count(*) FROM credit_ledger_entries WHERE user_id=? AND kind='debit'",
			)
			.bind(userId)
			.first('count(*)'),
	).toBe(1)
})

test('late pre-launch and pre-switch events cannot consume a new allowance', async () => {
	const { userId, reads, check } = await seed(0, '2025-12-30T00:00:00.000Z')
	await reads(1_200_000_000, new Date('2025-12-31T23:59:59.999Z'))
	const meter = userMeterRpc({ env, userId })
	expect((await meter.trackedUsageSnapshot('2025-12')).cost).toBe(0)
	await db
		.prepare(
			`INSERT INTO org_subscription_switches
			 (org_id, quote_id, requested_by_user_id, customer_id, subscription_id, invoice_id,
			  source_digest, credit_cents, quoted_at, expires_at, confirmed_at, completed_at)
			 VALUES (?1, 'confirmed', ?1, 'customer', 'sub', 'invoice', 'digest', 0, ?2, ?2, ?2, ?2),
			        (?1, 'pending', ?1, 'customer', 'sub', 'invoice', 'digest', 0, ?2, ?2, NULL, NULL)`,
		)
		.bind(userId, now.toISOString())
		.run()
	await reads(1_200_000_000, new Date(now.getTime() - 1))
	await check()
	await reads(2_999_999_999)
	await check()
	await reads(1)
	const error = await check().catch((cause: unknown) => cause)
	expect(toApiError(error)).toMatchObject({
		status: 429,
		details: {
			limit: 1_500,
			creditsStatus: 'add_credits',
			upgradeHint: expect.stringContaining('/-/credits'),
		},
	})
})

test('attributable writes stop at the credit ceiling even with a funded wallet', async () => {
	const { userId, usageEnv, check, settle } = await seed(3_000_000_000)
	const writes = (eventCount: number) =>
		recordUsage(usageEnv, {
			userId,
			eventType: 'durable_object_rows_written',
			eventCount,
			outcome: 'success',
			timestamp: now.toISOString(),
		})
	await writes(499_999_999)
	await check()
	await writes(2)
	await expect(check()).rejects.toMatchObject({
		details: {
			meter: 'tracked_cost_cents',
			cap: 250_000,
			nextStep: expect.stringContaining('Enterprise'),
		},
	})
	expect(await settle()).toBe(2_490_000_000)
	expect(await settle()).toBe(0)
	await check(january)
})

test.each([
	['2025-12-31T23:59:59.999Z', 1_500],
	['2026-01-01T00:00:00.000Z', 1_500],
	['2026-01-01T00:00:00.001Z', 1_000],
] as const)(
	'org created at %s gets %i cents with exact alerts, settlement and UTC reset',
	async (createdAt, allowanceCents) => {
		const { userId, reads, settle } = await seed(100, createdAt)
		const alert = () => readAllowanceAlert(env, userId, month)
		const quarter = allowanceCents * 500_000
		await reads(2 * quarter - 1)
		expect(await alert()).toBeNull()
		await reads(1)
		expect(await alert()).toEqual({ percent: 50, allowanceCents })
		await reads(quarter)
		expect(await alert()).toEqual({ percent: 75, allowanceCents })
		await reads(quarter)
		expect(await alert()).toEqual({ percent: 100, allowanceCents })
		expect(await settle()).toBe(0)
		await reads(200)
		expect(await settle()).toBe(1)
		expect(await readAllowanceAlert(env, userId, '2027-01')).toBeNull()
	},
)

test('reads and writes share the last credit even when neither reaches its single-meter equivalent', async () => {
	const { userId, usageEnv, reads, check, settle } = await seed(3_000_000_000)
	await reads(249_999_999_999)
	await recordUsage(usageEnv, {
		userId,
		eventType: 'durable_object_rows_written',
		eventCount: 250_000_000,
		outcome: 'success',
		timestamp: now.toISOString(),
	})
	await check()
	await reads(1)
	await expect(check()).rejects.toMatchObject({
		details: { meter: 'tracked_cost_cents', current: 250_000, cap: 250_000 },
	})
	expect(await settle()).toBe(2_490_000_000)
	expect(await settle()).toBe(0)
})
