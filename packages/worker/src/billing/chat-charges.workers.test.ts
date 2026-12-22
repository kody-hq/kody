import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { writeOrgCreditEligibility } from '#worker/admin/org-billing-mutations.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import type { UserMeter } from '#worker/entitlements/user-meter-do.ts'
import { userMeterDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { runCreditDebits } from './credit-debits.ts'
import {
	applyCreditPayment,
	listCreditLedgerEntries,
	readCreditWallet,
} from './credit-wallet.ts'
import { ensureCreditWalletTestSchema } from './test-schema.ts'

const gb = 1_000_000_000
const november = (day: number) => new Date(Date.UTC(2026, 10, day))

async function createOrg(balanceMicroUsd: number, eligible = true) {
	const db = env.APP_DB
	await ensureCreditWalletTestSchema(db)
	const slug = `chat-${crypto.randomUUID()}`
	const userId = ownerIdFromStored(
		testStableUserIdFromEmail(`${slug}@example.com`),
	)
	const created = november(1).toISOString()
	await db
		.prepare(
			`INSERT INTO orgs (id, slug, plan, admin_credits_eligible, created_at, updated_at)
		 VALUES (?, ?, 'pro', ?, ?, ?)`,
		)
		.bind(userId, slug, Number(eligible), created, created)
		.run()
	await db
		.prepare(
			`INSERT INTO credit_wallets (user_id, balance_micro_usd, notify_low_balance, created_at, updated_at)
		 VALUES (?, ?, 0, ?, ?)`,
		)
		.bind(userId, balanceMicroUsd, created, created)
		.run()
	const meter = userMeterRpc({ env, userId })
	await meter.initializeStorageBytes({ bytes: 1234, updatedAt: created })
	const allocation = (
		room: string,
		version: number,
		bytes: number,
		storedBytes: number,
		day = 1,
	) => ({
		key: `chat:v1/${userId}/${room}/`,
		bytes,
		storedBytes,
		version,
		limit: 10 * gb,
		updatedAt: november(day).toISOString(),
	})
	const set = (...args: Parameters<typeof allocation>) =>
		meter.setStorageAllocation(allocation(...args))
	const expectStale = (...args: Parameters<typeof allocation>) =>
		runInDurableObject(
			env.USER_METER.get(
				env.USER_METER.idFromName(userMeterDurableObjectName(userId)),
			),
			async (instance: UserMeter) => {
				await expect(
					instance.setStorageAllocation(allocation(...args)),
				).rejects.toThrow('Stale storage allocation')
			},
		)
	const balance = async () =>
		(await readCreditWallet(db, userId)).balanceMicroUsd
	const ledger = async () =>
		(await listCreditLedgerEntries({ db, userId, limit: 100 })).filter(
			(row) => row.kind === 'debit',
		)
	return { db, userId, meter, set, expectStale, balance, ledger }
}

test('reservations, lost acknowledgements and concurrent sweeps charge one org-wide daily peak', async () => {
	const { set, expectStale, balance, ledger, meter } =
		await createOrg(1_000_000)
	// An abandoned upload can be released before a delayed initial RPC.
	await set('cancelled', 2, 0, 0)
	await expectStale('cancelled', 1, gb, 0)
	await set('one', 1, gb, 0)
	await runCreditDebits({ env, now: november(1) })
	expect(await balance()).toBe(1_000_000)
	await set('one', 2, gb, gb)
	await set('one', 2, gb, gb)
	await set('one', 3, gb, gb)
	const sweep = () => runCreditDebits({ env, now: november(1) })
	const concurrent = await Promise.all([sweep(), sweep()])
	expect(concurrent.map((run) => run.failed)).toEqual([0, 0])
	expect(concurrent.reduce((sum, run) => sum + run.debitedMicroUsd, 0)).toBe(
		529,
	)
	expect(await balance()).toBe(999_471)
	expect(await ledger()).toMatchObject([
		{ meter: 'chat_r2', amountMicroUsd: -529 },
	])

	await set('two', 1, gb / 2, 0)
	await set('two', 2, gb / 2, gb / 2)
	await set('one', 4, 0, 0)
	await expectStale('one', 3, gb, gb)
	await sweep()
	expect(await balance()).toBe(1_000_000 - 796)
	// Idle days accrue without room activity. A deletion on day 3 keeps
	// that day's opening peak, but day 4 and later carry zero bytes.
	await runCreditDebits({ env, now: november(2) })
	expect(await balance()).toBe(1_000_000 - 1_059)
	await set('two', 3, 0, 0, 3)
	await set('two', 3, 0, 0, 3)
	await runCreditDebits({ env, now: november(30) })
	expect(await balance()).toBe(1_000_000 - 1_321)
	expect(await meter.readStorageBytes()).toMatchObject({ bytes: 1234 })
	expect(await ledger()).toHaveLength(4)
})

test('successful reads accumulate below one microdollar and an empty wallet never pays arrears', async () => {
	const { db, userId, meter, balance, ledger } = await createOrg(1)
	const now = new Date()
	const sweep = () => runCreditDebits({ env, now })
	await meter.recordChatRead(2)
	await sweep()
	expect(await ledger()).toEqual([])
	await meter.recordChatRead(1)
	await sweep()
	expect(await balance()).toBe(0)
	await meter.recordChatRead(50)
	await sweep()
	expect(await balance()).toBe(0)
	// Usage after the last hourly sweep must be forgiven at funding too.
	await meter.recordChatRead(20)
	const payment = {
		db,
		env,
		userId,
		now,
		amountCents: 100,
		kind: 'top_up' as const,
		stripeReference: crypto.randomUUID(),
	}
	await applyCreditPayment(payment)
	await applyCreditPayment(payment)
	await sweep()
	expect(await balance()).toBe(1_000_000)
	await meter.recordChatRead(500)
	await sweep()
	await sweep()
	expect(await balance()).toBe(999_811)
	expect(
		(await ledger()).map((entry) => entry.amountMicroUsd).sort((a, b) => a - b),
	).toEqual([-189, -1])
	expect(
		(await ledger()).every((entry) => entry.month === utcMonthKey(now)),
	).toBe(true)
})

test('settling last month can exhaust a wallet before this month is processed', async () => {
	const { db, userId, set, balance, ledger } = await createOrg(100)
	await set('one', 1, gb, gb, 30)
	const first = new Date('2026-12-01T01:00:00Z')
	await runCreditDebits({ env, now: first })
	// Like compute, one funded interval can take a balance below zero.
	// The December peak in this very same sweep is already unfunded.
	expect(await ledger()).toMatchObject([
		{ month: '2026-11', amountMicroUsd: -529 },
	])
	expect(await balance()).toBe(-429)
	await applyCreditPayment({
		db,
		env,
		userId,
		now: first,
		kind: 'top_up',
		amountCents: 100,
		stripeReference: crypto.randomUUID(),
	})
	await runCreditDebits({ env, now: first })
	expect(await balance()).toBe(999_571)
	await runCreditDebits({ env, now: new Date('2026-12-02T01:00:00Z') })
	expect(await balance()).toBe(999_046)
})

test('a wallet on an ineligible plan keeps its credits and never pays for storage before eligibility', async () => {
	const { db, userId, set, balance, ledger } = await createOrg(1_000_000, false)
	await set('one', 1, gb, gb)
	await runCreditDebits({ env, now: november(4) })
	expect(await ledger()).toEqual([])
	await writeOrgCreditEligibility({
		db,
		env,
		orgId: userId,
		creditsEligible: true,
		now: november(8),
	})
	await runCreditDebits({ env, now: november(8) })
	expect(await balance()).toBe(1_000_000)
	await runCreditDebits({ env, now: november(9) })
	expect(await balance()).toBe(999_475)
	expect(await ledger()).toMatchObject([
		{ meter: 'chat_r2', amountMicroUsd: -525 },
	])
})
