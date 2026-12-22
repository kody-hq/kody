import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { describeOrgCreditsLedgerEntry } from '#app/org-credits-data.ts'
import { loadAccountUsageCredits } from '#app/account-credits-data.ts'
import {
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { settleCreditDebitMonth } from './credit-debits.ts'
import {
	listCreditLedgerEntries,
	monthlyCreditTotals,
	readCreditWallet,
	toAccountCreditsLedgerItem,
} from './credit-wallet.ts'
import { ensureCreditWalletTestSchema } from './test-schema.ts'

test('a failed Chat ledger write rolls back compute, Chat progress and the balance, and retries settle once', async () => {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	const db = createD1FromSqlite(sqlite)
	await ensureCreditWalletTestSchema(db)
	const userId = ownerIdFromStored('team')
	const month = '2026-12'
	const now = new Date('2026-12-19T06:00:00Z')
	sqlite.exec(`
		INSERT INTO orgs (id, slug, plan, admin_credits_eligible, created_at, updated_at)
		VALUES ('team', 'team', 'pro', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at)
		VALUES ('team', 5000, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO usage_rollups (user_id, metric, month, event_count)
		VALUES ('team', 'dynamic_worker_day', '2026-12', 2001);
		CREATE TRIGGER fail_chat BEFORE INSERT ON credit_ledger_entries
		WHEN NEW.meter = 'chat_r2' BEGIN SELECT RAISE(ABORT, 'unavailable ledger'); END;
	`)
	const row = sqlite
		.prepare(
			`SELECT ${userEntitlementColumnsSql()} FROM orgs WHERE id = 'team' AND deleted_at IS NULL`,
		)
		.get() as UserEntitlementRow
	const settle = (cost: number) =>
		settleCreditDebitMonth({
			db,
			row,
			env: { APP_DB: db } as Env,
			userId,
			month,
			now,
			budgetUnits: null,
			entitlement: { plan: 'pro', ladder: 'public', creditWallet: 'funded' },
			chatCharges: { [month]: cost },
		})
	const balance = async () =>
		(await readCreditWallet(db, userId)).balanceMicroUsd
	const ledger = () => listCreditLedgerEntries({ db, userId, limit: 100 })
	await expect(settle(529)).rejects.toThrow('unavailable ledger')
	expect(await balance()).toBe(5000)
	expect(await ledger()).toEqual([])
	expect(sqlite.prepare('SELECT * FROM credit_debit_progress').all()).toEqual(
		[],
	)
	sqlite.exec('DROP TRIGGER fail_chat')
	expect((await settle(529)).debitedMicroUsd).toBe(4529)
	expect((await settle(529)).debitedMicroUsd).toBe(0)
	const overlap = await Promise.all([settle(550), settle(550)])
	expect(overlap.reduce((sum, result) => sum + result.debitedMicroUsd, 0)).toBe(
		21,
	)
	expect(await balance()).toBe(450)
	const entries = await ledger()
	expect(entries).toHaveLength(3)
	const chat = entries.find((row) => row.amountMicroUsd === -529)!
	expect(describeOrgCreditsLedgerEntry(chat)).toEqual({
		typeLabel: 'Usage',
		description: 'Chat attachments',
		detail: 'Storage and requests for December 2026',
	})
	expect(toAccountCreditsLedgerItem(chat).description).toBe('Chat attachments')
	expect(await monthlyCreditTotals({ db, userId, month })).toEqual({
		chatDebitedMicroUsd: 550,
		refilledThisMonthCents: 0,
	})
	// A stale funded snapshot cannot debit again after a different sweep
	// drains the wallet. The unpaid interval is still accounted for.
	expect((await settle(1000)).debitedMicroUsd).toBe(450)
	expect((await settle(1100)).debitedMicroUsd).toBe(0)
	expect(await balance()).toBe(0)
	expect(await ledger()).toHaveLength(4)
	// A positive balance alone is insufficient if the org ceased to be
	// eligible after the sweep captured its plan and read UserMeter.
	sqlite.exec(`
		UPDATE credit_wallets SET balance_micro_usd = 5000;
		UPDATE orgs SET admin_credits_eligible = 0;
		UPDATE usage_rollups SET event_count = 2002;
	`)
	expect(await settle(1200)).toMatchObject({
		debitedMicroUsd: 0,
		forgivenUnits: { unique_worker_days: 1 },
	})
	expect(await balance()).toBe(5000)
	expect(await ledger()).toHaveLength(4)
	sqlite.exec('UPDATE orgs SET admin_credits_eligible = 1')
	expect((await settle(1200)).debitedMicroUsd).toBe(0)
	expect((await settle(1201)).debitedMicroUsd).toBe(1)
})

test('the Credits subtotal counts the full month of Chat and separates refills and compute', async () => {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	const db = createD1FromSqlite(sqlite)
	await ensureCreditWalletTestSchema(db)
	sqlite.exec(`
		INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at)
		VALUES ('team', 45000, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO credit_ledger_entries (id, user_id, kind, amount_micro_usd, meter, month, created_at)
		VALUES ('older', 'team', 'debit', -225, 'chat_r2', '2026-11', '2026-12-01'),
			('refill', 'team', 'auto_refill', 10000000, NULL, '2026-12', '2026-12-02'),
			('compute', 'team', 'debit', -4000, 'unique_worker_days', '2026-12', '2026-12-03'),
			('elsewhere', 'other', 'debit', -599, 'chat_r2', '2026-12', '2026-12-03');
	`)
	const insert = sqlite.prepare(`INSERT INTO credit_ledger_entries
		(id, user_id, kind, amount_micro_usd, meter, month, created_at)
		VALUES (?, 'team', 'debit', -525, 'chat_r2', '2026-12', '2026-12-04')`)
	for (let i = 0; i < 12; i++) insert.run(`entry-${i}`)
	const { credits } = await loadAccountUsageCredits({
		env: { APP_DB: db } as Env,
		stableUserId: 'team',
		entitlement: { plan: 'pro', ladder: 'public', creditWallet: 'funded' },
		canBuyCredits: false,
		hasPaidProSubscription: false,
		computeOverage: null,
		now: new Date('2026-12-20T08:00:00Z'),
		billingHref: '/@team/-/billing',
	})
	expect(credits).toMatchObject({
		eligible: true,
		chatDebitedMicroUsd: 6_300,
		autoRefill: { refilledThisMonthCents: 1_000 },
	})
	expect(credits?.eligible && credits.recent).toHaveLength(10)
})
