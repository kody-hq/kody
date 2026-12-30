import { env, runInDurableObject } from 'cloudflare:test'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { toApiError } from '#worker/open-api/errors.ts'
import { parseOwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { assertWithinMonthlySafetyCaps } from '#worker/entitlements/monthly-safety-caps.ts'
import { parseComputeOverageLimitMessage } from '#worker/entitlements/errors.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureCreditWalletTestSchema } from './test-schema.ts'
import { readCronFunding } from '#worker/jobs/cron-credits.ts'
import { readCreditWallet } from './credit-wallet.ts'
import { fetchBilling } from './tracked-counter.ts'
import {
	accrueTrackedUsage,
	readUsageCreditSummary,
	settleTrackedUsage,
} from './tracked-usage.ts'
import { includedCreditsForMonth } from '#universal/usage-credit-policy.ts'
import { settleCreditDebitMonth } from './credit-debits.ts'
import {
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'

const db = env.APP_DB
const now = new Date('2026-12-29T19:00:00.000Z')
const january = new Date('2027-01-01T00:00:01.000Z')
const month = '2026-12'

async function readAllowanceAlert(
	...args: Parameters<typeof readUsageCreditSummary>
) {
	return (await readUsageCreditSummary(...args))?.allowanceAlert ?? null
}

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

test.each([
	['2026-01-01T00:00:00.000Z', 1_500],
	['2026-01-01T00:00:00.001Z', 1_000],
] as const)(
	'Usage for an org created at %s shows %i included cents separately from prepaid through UTC reset and settlement',
	async (createdAt, allowanceCents) => {
		const { userId, reads, settle } = await seed(30_000_000, createdAt)
		const balances = async (key: string) =>
			(await readUsageCreditSummary(env, userId, key))?.creditBalances
		const full = {
			allowanceCents,
			remainingCents: allowanceCents,
			prepaidMicroUsd: 30_000_000,
		}
		expect(await balances(month)).toEqual(full)
		await reads(200_000_000)
		expect(await balances(month)).toEqual({
			...full,
			remainingCents: allowanceCents - 100,
		})
		expect(await settle()).toBe(0)
		expect(await balances('2027-01')).toEqual(full)
		await reads(allowanceCents * 2_000_000, january)
		expect(await balances('2027-01')).toEqual({ ...full, remainingCents: 0 })
		await reads(400_000_000, january)
		const spent = {
			allowanceCents,
			remainingCents: 0,
			prepaidMicroUsd: 28_000_000,
		}
		expect(await balances('2027-01')).toEqual(spent)
		expect(await balances('2027-02')).toEqual({
			...spent,
			remainingCents: allowanceCents,
		})
		const januarySettlement = () =>
			settleTrackedUsage({ env, userId, month: '2027-01', now: january })
		expect(await januarySettlement()).toBe(2_000_000)
		expect(await januarySettlement()).toBe(0)
		expect(await balances('2027-01')).toEqual(spent)
		expect(await balances('2027-02')).toEqual({
			...spent,
			remainingCents: allowanceCents,
		})
		expect((await readCreditWallet(db, userId)).balanceMicroUsd).toBe(
			28_000_000,
		)
	},
)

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

test.each([1000, 1500])(
	'renewal is configurable for %i included cents',
	(amount) => {
		expect(includedCreditsForMonth(amount, month, '2027-01')).toBe(amount)
		expect(includedCreditsForMonth(amount, month, month, 'once')).toBe(amount)
		expect(includedCreditsForMonth(amount, month, '2027-01', 'once')).toBe(0)
	},
)

test.each([
	['free', 'pro'],
	['pro', null],
] as const)(
	'legacy %s with Stripe %s has one ceiling and no usage debit',
	async (plan, stripe) => {
		const { userId, reads, settle } = await seed(20_000_000)
		await db
			.prepare('UPDATE orgs SET plan=?, stripe_plan=? WHERE id=?')
			.bind(plan, stripe, userId)
			.run()
		await db
			.prepare(
				"INSERT INTO usage_rollups (user_id, month, metric, event_count) VALUES (?, ?, 'dynamic_worker_day', 90000)",
			)
			.bind(userId, month)
			.run()
		const admit = (at = now) =>
			assertWithinMonthlySafetyCaps({
				env,
				db,
				orgId: userId,
				now: at,
				overridesLive: true,
				entitlement: { plan: 'pro', ladder: 'public', creditWallet: 'none' },
				surface: 'execute_admission',
			})
		await admit()
		await reads(250_000_000_000)
		for (const percent of [50, 75, 100]) {
			if (percent > 50) await reads(125_000_000_000)
			expect(await readAllowanceAlert(env, userId, month)).toEqual({
				cap: true,
				percent,
				allowanceCents: 250_000,
			})
			if (percent < 100) await admit()
		}
		await expect(admit()).rejects.toMatchObject({ details: { cap: 250_000 } })
		expect(await settle()).toBe(0)
		expect((await readCreditWallet(db, userId)).balanceMicroUsd).toBe(
			20_000_000,
		)
		await admit(january)
		expect(await readAllowanceAlert(env, userId, '2027-01')).toBeNull()
	},
)

test('compute and chat overages reduce the ceiling once across a switch, settlement and restore', async () => {
	const { userId, reads, check, settle } = await seed(
		50_000_000,
		'2025-12-01T00:00:00.000Z',
	)
	const row = await db
		.prepare(
			`UPDATE orgs SET stripe_plan='pro', stripe_credits_eligible=1 WHERE id=? RETURNING ${userEntitlementColumnsSql()}`,
		)
		.bind(userId)
		.first<UserEntitlementRow>()
	if (!row) throw new Error('Missing org')
	await db
		.prepare(
			"INSERT INTO usage_rollups (user_id,month,metric,event_count) VALUES (?,?, 'dynamic_worker_day', 3000)",
		)
		.bind(userId, month)
		.run()
	await reads(494_000_000_000)
	// $2,470 metered, plus $4 of legacy compute and $6 of chat.
	const debit = () =>
		settleCreditDebitMonth({
			db,
			env,
			userId,
			row,
			month,
			now,
			chatCharges: { [month]: 6_000_000 },
			entitlement: { plan: 'pro', ladder: 'public', creditWallet: 'funded' },
		})
	expect((await debit()).debitedMicroUsd).toBe(10_000_000)
	expect((await debit()).debitedMicroUsd).toBe(0)
	expect(await settle()).toBe(0)
	const meter = userMeterRpc({ env, userId })
	expect(await meter.trackedUsageSnapshot(month)).toMatchObject({
		covered: 0,
		allowanceCents: 0,
		legacyDebitNanos: 10_000_000_000,
	})
	await db
		.prepare('UPDATE orgs SET stripe_plan=NULL WHERE id=?')
		.bind(userId)
		.run()
	await meter.trackedUsageSnapshot(month)
	await reads(3_800_000_000)
	expect(await settle()).toBe(4_000_000)
	await check()
	await reads(400_000_000)
	expect(await settle()).toBe(1_000_000)
	expect(await settle()).toBe(0)
	expect((await readCreditWallet(db, userId)).balanceMicroUsd).toBe(35_000_000)
	const stub = env.USER_METER.get(env.USER_METER.idFromName(userId))
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec('DELETE FROM tracked_usage')
	})
	consoleWarn.mockImplementation(() => {})
	await expect(check()).rejects.toMatchObject({
		details: { current: 250_100, cap: 250_000 },
	})
	expect(await readAllowanceAlert(env, userId, month)).toMatchObject({
		cap: true,
		percent: 100,
	})
	await check(january)
})

test('a switch preserves prior cap usage but only settles new usage above the allowance', async () => {
	const { userId, reads, settle, check } = await seed(
		80_000_000,
		'2025-12-01T00:00:00.000Z',
	)
	await db
		.prepare("UPDATE orgs SET stripe_plan='pro' WHERE id=?")
		.bind(userId)
		.run()
	await reads(496_000_000_000)
	expect(await settle()).toBe(0)
	await db
		.prepare('UPDATE orgs SET stripe_plan=NULL WHERE id=?')
		.bind(userId)
		.run()
	await userMeterRpc({ env, userId }).trackedUsageSnapshot(month)
	await reads(3_000_000_000)
	await check()
	expect(await settle()).toBe(0)
	await reads(1_000_000_000)
	await expect(check()).rejects.toMatchObject({ details: { cap: 250_000 } })
	expect(await settle()).toBe(5_000_000)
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
		sentAtMs: Date.now(),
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
		prepaidMicroUsd: 0,
		creditFunding: {
			eligibleFrom: now.toISOString(),
			remainingNanos: 10_000_000_000 - 800,
		},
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

test('a restore preserves unpaid December reservations in January', async () => {
	const { userId, reads, settle } = await seed(3_000_000_000)
	await reads(500_000_000_000)
	const stub = env.USER_METER.get(env.USER_METER.idFromName(userId))
	await runInDurableObject(stub, async (_instance, state) => {
		state.storage.sql.exec('DELETE FROM tracked_usage')
	})
	consoleWarn.mockImplementation(() => {})
	const meter = userMeterRpc({ env, userId })
	const nextMonth = () => meter.trackedUsageSnapshot('2027-01')
	expect((await nextMonth()).prepaidMicroUsd).toBe(510_000_000)
	expect(await settle()).toBe(2_490_000_000)
	expect((await nextMonth()).prepaidMicroUsd).toBe(510_000_000)
})

test('a queued retry survives a slow flush after replay chunk rotation', async () => {
	const { userId } = await seed()
	const stub = env.USER_METER.get(env.USER_METER.idFromName(userId))
	const first = {
		id: crypto.randomUUID(),
		sentAtMs: Date.now(),
		at: now.toISOString(),
		nanos: 1,
	}
	await runInDurableObject(stub, async (instance) => {
		await instance.addTrackedUsage(first)
		await Promise.all(
			Array.from({ length: 300 }, () =>
				instance.addTrackedUsage({ ...first, id: crypto.randomUUID() }),
			),
		)
		// Both RPCs arrive promptly, then the batch stalls before persistence.
		const retry = instance.addTrackedUsage(first)
		const fresh = instance.addTrackedUsage({
			...first,
			id: crypto.randomUUID(),
		})
		const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 180_000)
		try {
			await Promise.all([retry, fresh])
			await expect(instance.addTrackedUsage(first)).rejects.toThrow(
				'outside the replay window',
			)
		} finally {
			clock.mockRestore()
		}
	})
	const meter = userMeterRpc({ env, userId })
	await meter.addTrackedUsage(first)
	expect(await meter.trackedUsageSnapshot(month)).toEqual({
		cost: 302,
		covered: 302,
		allowanceCents: 1000,
		prepaidMicroUsd: 0,
		creditFunding: {
			eligibleFrom: now.toISOString(),
			remainingNanos: 10_000_000_000 - 302,
		},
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

test('bookkeeping writes reach the cap without spending included or prepaid credits', async () => {
	const { userId, usageEnv, check, settle } = await seed(30_000_000)
	const base = {
		userId,
		outcome: 'success',
		timestamp: now.toISOString(),
	} as const
	const writes = (entityId: string, eventCount: number) =>
		recordUsage(usageEnv, {
			...base,
			eventType: 'durable_object_rows_written',
			entityId,
			eventCount,
		})
	for (const source of [
		'RunLog',
		'ExecutionContext',
		'UserMeter',
		'McpClientHub',
		'NewBookkeeping',
	]) {
		await writes(source, 10_000_000)
	}
	expect(
		(await readUsageCreditSummary(env, userId, month))?.creditBalances,
	).toEqual({
		allowanceCents: 1000,
		remainingCents: 1000,
		prepaidMicroUsd: 30_000_000,
	})
	await writes('StorageRunner', 2_000_000)
	await recordUsage(usageEnv, {
		...base,
		eventType: 'run_created',
		eventCount: 1000,
	})
	await writes('RunLog', 447_995_999)
	await check()
	await writes('RunLog', 1)
	await expect(check()).rejects.toMatchObject({
		details: { meter: 'tracked_cost_cents', cap: 250_000 },
	})
	expect(await settle()).toBe(20_000)
	expect(await settle()).toBe(0)
})

test('attributable writes stop at the credit ceiling even with a funded wallet', async () => {
	const { userId, usageEnv, check, settle } = await seed(3_000_000_000)
	const writes = (eventCount: number) =>
		recordUsage(usageEnv, {
			userId,
			eventType: 'durable_object_rows_written',
			entityId: 'StorageRunner',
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
		entityId: 'StorageRunner',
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

test('cron funding follows the active plan, allowance, and reserved wallet funds', async () => {
	const production = {
		APP_DB: db,
		USER_METER: env.USER_METER,
		SENTRY_ENVIRONMENT: 'production',
	} as Env
	for (const [created, remaining] of [
		['2025-01-01T00:00:00.000Z', 15_000_000_000],
		[now.toISOString(), 10_000_000_000],
	] as const) {
		const { userId } = await seed(0, created)
		const funding = () => readCronFunding(production, userId, now)
		expect(await funding()).toEqual({ hourly: false, remaining })
		for (const [plan, subscription] of [
			['pro', null],
			['free', 'pro'],
		] as const) {
			await db
				.prepare('UPDATE orgs SET plan=?, stripe_plan=? WHERE id=?')
				.bind(plan, subscription, userId)
				.run()
			expect(await funding()).toBeNull()
		}
	}
	const { userId, reads } = await seed(1)
	await reads(2_000_000_199)
	expect(await readCronFunding(production, userId, now)).toEqual({
		hourly: false,
		remaining: 5,
	})
	await reads(1)
	expect(await readCronFunding(production, userId, now)).toEqual({
		hourly: true,
		remaining: 0,
	})
	expect(await readCronFunding(production, userId, january)).toEqual({
		hourly: false,
		remaining: 10_000_000_000,
	})
})

test.each(['plan', 'stripe_plan'] as const)(
	'legacy %s fetches only accrue after opt-in',
	async (field) => {
		const { userId, usageEnv } = await seed()
		await db
			.prepare(`UPDATE orgs SET ${field} = 'pro' WHERE id = ?`)
			.bind(userId)
			.run()
		const meter = userMeterRpc({ env, userId })
		const fetchOnce = () =>
			accrueTrackedUsage(
				usageEnv,
				{ userId, eventType: 'outbound_fetch', outcome: 'success' },
				now.toISOString(),
			)
		expect(fetchBilling.chargeLegacyFetches).toBe(false)
		await fetchOnce()
		expect(await meter.trackedUsageSnapshot(month)).toMatchObject({
			cost: 0,
			covered: 0,
		})
		try {
			fetchBilling.chargeLegacyFetches = true
			await fetchOnce()
			expect(await meter.trackedUsageSnapshot(month)).toMatchObject({
				cost: 18000,
				covered: 18000,
			})
			await accrueTrackedUsage(
				usageEnv,
				{
					userId,
					eventType: 'outbound_fetch',
					eventCount: 1_000_000,
					outcome: 'success',
				},
				now.toISOString(),
			)
			expect(
				await meter.exhaustedUsageOrg(now.toISOString(), true),
			).toMatchObject({ kind: 'allowance' })
			expect(await meter.exhaustedUsageOrg(now.toISOString())).toBeNull()
		} finally {
			fetchBilling.chargeLegacyFetches = false
		}
	},
)
