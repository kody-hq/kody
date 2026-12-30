import { debitUsageKey } from './compute-overage-usage.ts'
import { env } from 'cloudflare:test'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { expect, test } from 'vitest'
import { creditDebitCostMicroUsd } from '#universal/credits.ts'
import {
	checkUserMeterBudgetAndRecord,
	userMeterRpc,
} from '#worker/entitlements/user-meter-client.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	creditDebitBatchSize,
	creditDebitMaxBatchesPerRun,
	listCreditDebitCandidates,
	runCreditDebits,
} from './credit-debits.ts'
import { applyCreditPayment, readCreditWallet } from './credit-wallet.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { ensureCreditWalletTestSchema } from './test-schema.ts'

import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
const now = new Date('2026-09-27T12:00:00.000Z')
const month = utcMonthKey(now)
const oneBillableDayMicroUsd =
	creditDebitCostMicroUsd('unique_worker_days', 1) -
	creditDebitCostMicroUsd('unique_worker_days', 0)

async function ensureSchema() {
	await ensureCreditWalletTestSchema(env.APP_DB)
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS usage_attribution_daily (
			user_id TEXT NOT NULL,
			day TEXT NOT NULL,
			package_id TEXT NOT NULL,
			meter TEXT NOT NULL,
			units REAL NOT NULL DEFAULT 0,
			actor_user_id TEXT,
			automation_source TEXT,
			PRIMARY KEY (user_id, day, package_id, meter)
		)`,
	).run()
}

async function seedPersonalPro(label: string, stripeCustomerId: string) {
	await ensureSchema()
	const email = `${label}-${crypto.randomUUID()}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	const username = `${label}-${crypto.randomUUID().slice(0, 8)}`
	await env.APP_DB.prepare(
		`INSERT INTO users (
			username, email, password_hash, email_verified_at, stable_user_id
		) VALUES (?, ?, ?, ?, ?)`,
	)
		.bind(
			username,
			email,
			'test-password-hash',
			now.toISOString(),
			stableUserId,
		)
		.run()
	await provisionPersonalOrg(env.APP_DB, {
		stableUserId,
		username,
		plan: 'free',
		stripeCustomerId,
		stripePlan: 'pro',
		stripeCreditsEligible: 1,
		createdAt: now.toISOString(),
	})
	return { email, stableUserId, stripeCustomerId }
}

async function insertPurchasableProOrg(input: {
	id: string
	slug: string
	stripeCustomerId: string
	deletedAt?: string | null
}) {
	await ensureSchema()
	await env.APP_DB.prepare(
		`INSERT INTO orgs (
			id, slug, plan, entitlement_ladder, stripe_customer_id, stripe_plan,
			stripe_credits_eligible, deleted_at, created_at, updated_at
		) VALUES (?, ?, 'free', 'public', ?, 'pro', 1, ?, ?, ?)`,
	)
		.bind(
			input.id,
			input.slug,
			input.stripeCustomerId,
			input.deletedAt ?? null,
			now.toISOString(),
			now.toISOString(),
		)
		.run()
}

async function fund(ownerId: string) {
	await applyCreditPayment({
		db: env.APP_DB,
		userId: ownerId,
		kind: 'top_up',
		amountCents: 1_000,
		stripeReference: `cs_${crypto.randomUUID()}`,
		now,
	})
	return (await readCreditWallet(env.APP_DB, ownerId)).balanceMicroUsd
}

async function setRollup(ownerId: string, uniqueWorkerDays: number) {
	await env.APP_DB.prepare(
		`INSERT INTO usage_rollups (user_id, metric, month, event_count)
		 VALUES (?, 'dynamic_worker_day', ?, ?)
		 ON CONFLICT (user_id, metric, month) DO UPDATE SET event_count = excluded.event_count`,
	)
		.bind(ownerId, month, uniqueWorkerDays)
		.run()
}

async function candidatesFor(ownerId: string) {
	const matches: Awaited<ReturnType<typeof listCreditDebitCandidates>> = []
	let startAfter = ''
	for (let page = 0; page < creditDebitMaxBatchesPerRun; page += 1) {
		const rows = await listCreditDebitCandidates({
			db: env.APP_DB,
			startAfter,
			now,
		})
		for (const row of rows) {
			if (row.user_id === ownerId) matches.push(row)
		}
		const last = rows.at(-1)
		if (!last || rows.length < creditDebitBatchSize) break
		startAfter = last.user_id
	}
	return matches
}

async function debitCount(ownerId: string) {
	const row = await env.APP_DB.prepare(
		`SELECT COUNT(*) AS n FROM credit_ledger_entries
		 WHERE user_id = ? AND kind = 'debit' AND month = ?`,
	)
		.bind(ownerId, month)
		.first<{ n: number }>()
	return Number(row?.n ?? 0)
}

async function rewindDebitCursor() {
	await env.APP_DB.prepare(
		`UPDATE credit_debit_cursor SET position = '' WHERE singleton = 1`,
	).run()
}

async function balance(ownerId: string) {
	return (await readCreditWallet(env.APP_DB, ownerId)).balanceMicroUsd
}

/** One funded day past the Pro include, then a second run that must not charge again. */
async function expectSettledOnce(ownerId: string, startingBalance: number) {
	await setRollup(ownerId, 2_001)
	// This local sample has full coverage but no identified subject.
	await env.APP_DB.prepare(`INSERT INTO usage_attribution_daily
		(user_id,day,package_id,meter,units)
		VALUES (?, '2026-09-01','pkg','unique_worker_days',2001)`)
		.bind(ownerId)
		.run()
	await rewindDebitCursor()
	await runCreditDebits({ env, now })
	const expected = startingBalance - oneBillableDayMicroUsd
	expect(await balance(ownerId)).toBe(expected)
	expect(await debitCount(ownerId)).toBe(1)
	await rewindDebitCursor()
	await runCreditDebits({ env, now })
	expect(await balance(ownerId)).toBe(expected)
	expect(await debitCount(ownerId)).toBe(1)
	return expected
}

test('local settlement keeps the last member spend until the daily rows cover each paid unit', async () => {
	const { stableUserId: id } = await seedPersonalPro(
		'local-shares',
		'cus_local_shares',
	)
	const start = await fund(id)
	const meter = userMeterRpc({ env, userId: ownerIdFromStored(id) })
	const settle = async () => {
		await rewindDebitCursor()
		await runCreditDebits({ env, now })
		return (await meter.getBudgetSpend({ month })).users
	}
	await setRollup(id, 2_001)
	const seed = env.APP_DB.prepare(`INSERT INTO usage_attribution_daily
		(user_id,day,package_id,meter,units,actor_user_id)
		VALUES (?, ?, 'pkg','unique_worker_days',?,?)`)
	await seed.bind(id, '2026-09-01', 2_001, 'alice').run()
	expect(await settle()).toEqual({ alice: 4_000 })
	// The local rollup write committed but the attribution write failed.
	await setRollup(id, 2_002)
	expect(await settle()).toEqual({ alice: 4_000 })
	expect(await balance(id)).toBe(start - 8_000)
	await env.APP_DB.prepare(
		'DELETE FROM usage_attribution_daily WHERE user_id = ?',
	)
		.bind(id)
		.run()
	expect(await settle()).toEqual({ alice: 4_000 })
	// A covered row with no identity belongs only to the org.
	await seed.bind(id, '2026-09-01', 2_001, 'alice').run()
	await seed.bind(id, '2026-09-02', 1, null).run()
	expect(await settle()).toEqual({ alice: 4_000, [id]: 4_000 })
	expect(await balance(id)).toBe(start - 8_000)
	expect(await debitCount(id)).toBe(2)
})

test('a team org wallet with no matching user is settled once, including budget MTD', async () => {
	const orgId = testStableUserIdFromEmail(
		`team-wallet-${crypto.randomUUID()}@example.com`,
	)
	const stripeCustomerId = `cus_${crypto.randomUUID().slice(0, 8)}`
	const deletedOrgId = testStableUserIdFromEmail(
		`deleted-team-${crypto.randomUUID()}@example.com`,
	)
	await insertPurchasableProOrg({
		id: orgId,
		slug: `team-${orgId.slice(0, 8)}`,
		stripeCustomerId,
	})
	await insertPurchasableProOrg({
		id: deletedOrgId,
		slug: `gone-${deletedOrgId.slice(0, 8)}`,
		stripeCustomerId: `cus_${crypto.randomUUID().slice(0, 8)}`,
		deletedAt: now.toISOString(),
	})
	expect(
		await env.APP_DB.prepare(
			`SELECT 1 AS present FROM users WHERE stable_user_id = ?`,
		)
			.bind(orgId)
			.first(),
	).toBeNull()

	const starting = await fund(orgId)
	const deletedStarting = await fund(deletedOrgId)
	await setRollup(deletedOrgId, 2_001)
	const candidates = await candidatesFor(orgId)
	expect(candidates).toHaveLength(1)
	expect(await candidatesFor(deletedOrgId)).toEqual([])
	expect(candidates[0]).toMatchObject({
		user_id: orgId,
		email: '',
		stripe_customer_id: stripeCustomerId,
		stripe_plan: 'pro',
		stripe_credits_eligible: 1,
	})

	await expectSettledOnce(orgId, starting)
	expect(await balance(deletedOrgId)).toBe(deletedStarting)
	expect(await debitCount(deletedOrgId)).toBe(0)

	const spend = await userMeterRpc({
		env,
		userId: ownerIdFromStored(orgId),
	}).getBudgetSpend({
		month,
	})
	expect(spend.users[orgId]).toBe(oneBillableDayMicroUsd)
	expect(spend.automationMicroUsd).toBe(0)
	await rewindDebitCursor()
	await runCreditDebits({ env, now })
	const replay = await userMeterRpc({
		env,
		userId: ownerIdFromStored(orgId),
	}).getBudgetSpend({
		month,
	})
	expect(replay.users[orgId]).toBe(oneBillableDayMicroUsd)
})

test('a wallet with no org row is not a debit candidate', async () => {
	await ensureSchema()
	const email = `no-org-${crypto.randomUUID()}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	await env.APP_DB.prepare(
		`INSERT INTO users (username, email, password_hash, stable_user_id)
		 VALUES (?, ?, 'hash', ?)`,
	)
		.bind(`no-org-${stableUserId.slice(0, 8)}`, email, stableUserId)
		.run()
	await fund(stableUserId)
	expect(await candidatesFor(stableUserId)).toEqual([])
})

test('a personal org that shares stable_user_id is settled once', async () => {
	const stripeCustomerId = `cus_${crypto.randomUUID().slice(0, 8)}`
	const user = await seedPersonalPro('overlap-wallet', stripeCustomerId)
	const starting = await fund(user.stableUserId)
	expect(await candidatesFor(user.stableUserId)).toHaveLength(1)
	const settled = await expectSettledOnce(user.stableUserId, starting)
	expect(await balance(user.stableUserId)).toBe(settled)

	const spend = await userMeterRpc({
		env,
		userId: ownerIdFromStored(user.stableUserId),
	}).getBudgetSpend({ month })
	expect(spend.users[user.stableUserId]).toBe(oneBillableDayMicroUsd)
})

test('candidate billing columns come from the org row', async () => {
	const user = await seedPersonalPro(
		'org-row-wins',
		`cus_${crypto.randomUUID().slice(0, 8)}`,
	)
	await env.APP_DB.prepare(
		`UPDATE orgs
		 SET plan = 'free', stripe_customer_id = NULL, stripe_plan = NULL,
		     stripe_credits_eligible = 0
		 WHERE id = ?`,
	)
		.bind(user.stableUserId)
		.run()
	await fund(user.stableUserId)
	const candidates = await candidatesFor(user.stableUserId)
	expect(candidates).toHaveLength(1)
	expect(candidates[0]).toMatchObject({
		user_id: user.stableUserId,
		email: user.email,
		stripe_customer_id: null,
		plan: 'free',
		stripe_plan: null,
		stripe_credits_eligible: 0,
	})
})

test('CPU debits and replays use the member and automation budgets even for one shared package', async () => {
	const id = testStableUserIdFromEmail(
		`cpu-team-${crypto.randomUUID()}@example.com`,
	)
	await insertPurchasableProOrg({
		id,
		slug: 'cpu-team',
		stripeCustomerId: 'cus_budget_cpu',
	})
	const start = await fund(id)
	await env.APP_DB.prepare(`INSERT INTO usage_rollups (user_id,metric,month,event_count,total_cpu_ms)
		VALUES (?, 'customer_code_cpu_ms', ?, 5, 51000000)`)
		.bind(id, month)
		.run()
	// A per-package summary cannot identify which members used this CPU.
	await env.APP_DB.prepare(`INSERT INTO usage_attribution_daily (user_id,day,package_id,meter,units,actor_user_id)
		VALUES (?, '2026-09-02','shared','customer_code_cpu_ms',1000000,?)`)
		.bind(id, id)
		.run()
	const base = {
		day: '2026-09-02',
		meter: 'customer_code_cpu_ms' as const,
		automationSource: '',
	}
	const budgetUnitsByOrg = new Map([
		[
			id,
			[
				{
					...base,
					day: '2026-09-01',
					actorUserId: 'before',
					units: 50_000_000,
				},
				{ ...base, actorUserId: 'alice', units: 500_000 },
				{ ...base, actorUserId: 'bob', units: 250_000 },
				{
					...base,
					actorUserId: '',
					automationSource: 'schedule',
					units: 250_000,
				},
			],
		],
	])
	const meter = userMeterRpc({ env, userId: ownerIdFromStored(id) })
	const complete = budgetUnitsByOrg.get(id)!
	const aliceOnly = new Map([[id, complete.slice(0, 2)]])
	for (const units of [
		budgetUnitsByOrg,
		new Map(),
		aliceOnly,
		budgetUnitsByOrg,
	]) {
		await rewindDebitCursor()
		await runCreditDebits({ env, now, budgetUnitsByOrg: units })
		expect(await balance(id)).toBe(start - 40_000)
		expect(await debitCount(id)).toBe(1)
		const spend = await meter.getBudgetSpend({ month })
		expect(spend.users).toEqual({ alice: 20_000, bob: 10_000 })
		expect(spend.automationMicroUsd).toBe(10_000)
	}
	await expect(
		checkUserMeterBudgetAndRecord({
			env,
			userId: ownerIdFromStored(id),
			check: {
				month,
				actorUserId: 'alice',
				automationSource: null,
				userBudgetMicroUsd: 20_000,
				automationBudgetMicroUsd: null,
				deltaMicroUsd: 1,
			},
		}),
	).rejects.toMatchObject({
		details: { code: 'org_budget_limit_exceeded', kind: 'user' },
	})
})

test.each([false, true])(
	'top-ups leave forgiven CPU out of budgets on replay (same hour: %s)',
	checkForgivenCpuReplay,
)

async function checkForgivenCpuReplay(sameHour: boolean) {
	const id = testStableUserIdFromEmail(
		`cpu-top-up-${crypto.randomUUID()}@example.com`,
	)
	await insertPurchasableProOrg({
		id,
		slug: `cpu-top-up-${sameHour}`,
		stripeCustomerId: `cus_cpu_top_up_${sameHour}`,
	})
	await env.APP_DB.prepare(`INSERT INTO credit_wallets (user_id, notify_low_balance, created_at, updated_at)
		VALUES (?, 0, ?, ?)`)
		.bind(id, now.toISOString(), now.toISOString())
		.run()
	const meter = userMeterRpc({ env, userId: ownerIdFromStored(id) })
	const base = {
		day: '2026-09-27',
		meter: 'customer_code_cpu_ms' as const,
		automationSource: '',
	}
	const timing = (period: number) =>
		sameHour
			? { hour: 7, firstMs: period * 60000, lastMs: period * 60000 + 100 }
			: { hour: period }
	const units = [
		{ ...base, hour: 6, actorUserId: 'included', units: 50_000_000 },
		{ ...base, ...timing(7), actorUserId: 'forgiven', units: 1_000_000 },
	]
	const days = {
		...base,
		meter: 'unique_worker_days' as const,
		actorUserId: 'worker-days',
		units: 2_001,
	}
	// One forgiven worker day must receive no share of the CPU debit.
	await setRollup(id, days.units)
	const settle = async () => {
		await env.APP_DB.prepare(`INSERT INTO usage_rollups (user_id,metric,month,event_count,total_cpu_ms)
			VALUES (?, 'customer_code_cpu_ms', ?, ?, ?)
			ON CONFLICT (user_id,metric,month) DO UPDATE SET
				event_count = excluded.event_count, total_cpu_ms = excluded.total_cpu_ms`)
			.bind(
				id,
				month,
				units.length,
				units.reduce((total, row) => total + row.units, 0),
			)
			.run()
		await rewindDebitCursor()
		const result = await runCreditDebits({
			env,
			now,
			budgetUnitsByOrg: new Map([[id, [...units, days]]]),
		})
		expect(result.failed).toBe(0)
		return meter.getBudgetSpend({ month })
	}
	await settle()
	expect(await debitCount(id)).toBe(0)
	// This first funded debit empties the wallet again.
	await applyCreditPayment({
		db: env.APP_DB,
		userId: id,
		kind: 'top_up',
		amountCents: 4,
		stripeReference: `cs_${crypto.randomUUID()}`,
		now,
	})
	units.push({
		...base,
		...timing(8),
		actorUserId: 'alice',
		units: 1_000_000,
	})
	expect((await settle()).users).toEqual({ alice: 40_000 })
	expect(await balance(id)).toBe(0)
	units.push({
		...base,
		...timing(9),
		actorUserId: 'forgiven',
		units: 2_000_000,
	})
	expect((await settle()).users).toEqual({ alice: 40_000 })
	const starting = await fund(id)
	units.push({
		...base,
		...timing(10),
		actorUserId: '',
		automationSource: 'schedule',
		units: 500_000,
	})
	for (let i = 0; i < 2; i++) {
		const spent = await settle()
		expect(spent.users).toEqual({ alice: 40_000 })
		expect(spent.automationMicroUsd).toBe(20_000)
		expect(await balance(id)).toBe(starting - 20_000)
		expect(await debitCount(id)).toBe(2)
	}
	days.units += 1
	await setRollup(id, days.units)
	const paid = await settle()
	expect(paid.users).toEqual({ alice: 40_000, 'worker-days': 4_000 })
	expect(paid.automationMicroUsd).toBe(20_000)
	expect(await balance(id)).toBe(starting - 24_000)
	// An incomplete hosted replay must not replace the other meter's spend.
	await rewindDebitCursor()
	await runCreditDebits({
		env,
		now,
		budgetUnitsByOrg: new Map([[id, [days]]]),
	})
	expect(await meter.getBudgetSpend({ month })).toEqual(paid)
	// With CPU still incomplete, verified worker-day spend can raise the
	// other member's counter. The visible CPU subset must never absorb the
	// automation debit. A later complete snapshot resumes absolute replay.
	days.units += 1
	await setRollup(id, days.units)
	for (let i = 0; i < 2; i++) {
		await rewindDebitCursor()
		await runCreditDebits({
			env,
			now,
			budgetUnitsByOrg: new Map([[id, [...units.slice(0, 3), days]]]),
		})
		expect(await meter.getBudgetSpend({ month })).toEqual({
			...paid,
			users: { alice: 40_000, 'worker-days': 8_000 },
		})
	}
	// A previously verified CPU share must count *alongside* newly paid
	// worker days for that very same member, even on repeated partial runs.
	days.actorUserId = 'alice'
	for (let i = 0; i < 2; i++) {
		await rewindDebitCursor()
		await runCreditDebits({
			env,
			now,
			budgetUnitsByOrg: new Map([[id, [days]]]),
		})
		const spend = await meter.getBudgetSpend({ month })
		expect(spend.users.alice).toBe(48_000)
		expect(spend.automationMicroUsd).toBe(20_000)
	}
	days.actorUserId = 'corrected'
	const restored = await settle()
	expect(restored.users).toEqual({ alice: 40_000, corrected: 8_000 })
	expect(restored.automationMicroUsd).toBe(20_000)
	expect(await balance(id)).toBe(starting - 28_000)
	expect(await debitCount(id)).toBe(4)
	await expect(
		checkUserMeterBudgetAndRecord({
			env,
			userId: ownerIdFromStored(id),
			check: {
				month,
				actorUserId: 'alice',
				automationSource: null,
				userBudgetMicroUsd: 40_000,
				automationBudgetMicroUsd: null,
				deltaMicroUsd: 1,
			},
		}),
	).rejects.toMatchObject({
		details: { code: 'org_budget_limit_exceeded', kind: 'user' },
	})
}

test('hosted settlement advances progress only for observed usage even if D1 reports a spike', async () => {
	const { stableUserId: id } = await seedPersonalPro('sample', 'cus_sample')
	const start = await fund(id)
	await setRollup(id, 40000)
	for (const days of [2001, 2001, 2002]) {
		await rewindDebitCursor()
		await runCreditDebits({
			env,
			now,
			budgetUnitsByOrg: new Map(),
			debitUsage: new Map([
				[
					debitUsageKey(month, id),
					{
						unique_worker_days: days,
						customer_code_cpu_ms: 0,
						durable_object_rows_read: 0,
					},
				],
			]),
		})
		const progress = await env.APP_DB.prepare(
			"SELECT accounted_units FROM credit_debit_progress WHERE user_id=? AND month=? AND meter='unique_worker_days'",
		)
			.bind(id, month)
			.first('accounted_units')
		expect(progress).toBe(days - 2000)
		expect(await balance(id)).toBe(
			start - (days - 2000) * oneBillableDayMicroUsd,
		)
	}
})
