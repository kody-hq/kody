/**
 * Prepaid credit wallet storage (D1). Balances are integer micro-USD.
 *
 * Every balance change writes one `credit_ledger_entries` row in the same
 * D1 batch as the balance update, so the ledger always explains the
 * balance. Top-ups and auto-refills are idempotent on `stripe_reference`
 * (unique); admin grants record who granted, the amount, the recipient,
 * when, and an optional note. Signup welcome credits live in
 * `signup-welcome-credits.ts` (deterministic `signup_welcome:{userId}` id)
 * so this module stays out of that code path. Debits live in
 * `credit-debits.ts`.
 */
import { prepareOrgBillingUpdate } from '#worker/orgs/org-billing-columns.ts'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { chatDebitLabel, chatDebitMeter } from '#universal/chat-pricing.ts'
import {
	computeMonthlyOverage,
	computeOverageWarningResourceLabels,
} from '#universal/compute-overage.ts'
import type { AccountCreditsLedgerItem } from '#universal/loader-data.ts'
import {
	creditDebitMeters,
	defaultCreditAutoRefillSettings,
	defaultCreditNotifySettings,
	microUsdPerCent,
	signupWelcomeCreditLedgerIdPrefix,
	signupWelcomeCreditNote,
	type CreditAutoRefillSettings,
	type CreditLedgerEntryKind,
	type CreditNotifySettings,
} from '#universal/credits.ts'
import type { UserEntitlement } from '#universal/plans.ts'
import {
	getUserEntitlement,
	resolveUserPlanFromRow,
	resolveUserEntitlementFromRow,
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { readMonthlyComputeUsage } from './compute-overage-usage.ts'
import { chatProgressStatement, loadChatCharges } from './chat-charges.ts'
import type { UserMeterEnv } from '#worker/entitlements/user-meter-client.ts'

type CreditWalletRow = {
	user_id: string
	balance_micro_usd: number
	auto_refill_enabled: number
	auto_refill_threshold_cents: number | null
	auto_refill_amount_cents: number | null
	auto_refill_monthly_cap_cents: number | null
	auto_refill_payment_method_id: string | null
	auto_refill_failed_at: string | null
	notify_auto_refilled: number
	notify_monthly_cap: number
	notify_low_balance: number
	created_at: string
	updated_at: string
}

export type CreditWallet = {
	userId: string
	balanceMicroUsd: number
	autoRefill: CreditAutoRefillSettings
	autoRefillPaymentMethodId: string | null
	autoRefillFailedAt: string | null
	notify: CreditNotifySettings
}

export type CreditLedgerEntry = {
	id: string
	kind: CreditLedgerEntryKind
	amountMicroUsd: number
	meter: string | null
	month: string | null
	units: number | null
	grantedByUserId: string | null
	note: string | null
	createdAt: string
}

const walletColumns = `user_id, balance_micro_usd, auto_refill_enabled,
	auto_refill_threshold_cents, auto_refill_amount_cents,
	auto_refill_monthly_cap_cents, auto_refill_payment_method_id,
	auto_refill_failed_at, notify_auto_refilled, notify_monthly_cap,
	notify_low_balance, created_at, updated_at`

function toCreditWallet(row: CreditWalletRow): CreditWallet {
	return {
		userId: row.user_id,
		balanceMicroUsd: Number(row.balance_micro_usd),
		autoRefill: {
			enabled: Number(row.auto_refill_enabled) === 1,
			thresholdCents: row.auto_refill_threshold_cents,
			amountCents: row.auto_refill_amount_cents,
			monthlyCapCents: row.auto_refill_monthly_cap_cents,
		},
		autoRefillPaymentMethodId: row.auto_refill_payment_method_id,
		autoRefillFailedAt: row.auto_refill_failed_at,
		notify: {
			autoRefilled: Number(row.notify_auto_refilled) === 1,
			monthlyCap: Number(row.notify_monthly_cap) === 1,
			lowBalance: Number(row.notify_low_balance) === 1,
		},
	}
}

/** Wallet for a user, or the defaults (zero balance, auto-refill off). */
export async function readCreditWallet(
	db: D1Database,
	userId: string,
): Promise<CreditWallet> {
	const row = await db
		.prepare(`SELECT ${walletColumns} FROM credit_wallets WHERE user_id = ?`)
		.bind(userId)
		.first<CreditWalletRow>()
	if (row) return toCreditWallet(row)
	return {
		userId,
		balanceMicroUsd: 0,
		autoRefill: defaultCreditAutoRefillSettings,
		autoRefillPaymentMethodId: null,
		autoRefillFailedAt: null,
		notify: defaultCreditNotifySettings,
	}
}

/**
 * Create the wallet row on first use, with debit progress at the usage
 * already above the include (see {@link forgiveUnchargedCreditUsage}).
 */
export async function ensureCreditWallet(input: {
	db: D1Database
	userId: string
	entitlement: UserEntitlement
	now: Date
}): Promise<void> {
	const nowIso = input.now.toISOString()
	const created = await input.db
		.prepare(
			`INSERT OR IGNORE INTO credit_wallets (user_id, created_at, updated_at)
			 VALUES (?, ?, ?)`,
		)
		.bind(input.userId, nowIso, nowIso)
		.run()
	if (!Number(created.meta.changes ?? 0)) return
	await forgiveUnchargedCreditUsage(input)
}

/**
 * Baseline debit progress for the prior and current UTC months. Compute uses
 * overage in `usage_rollups`; an eligible wallet with UserMeter also captures
 * cumulative Chat attachment cost. Compute not yet in the rollups can still
 * be debited later.
 */
export async function forgiveUnchargedCreditUsage(input: {
	db: D1Database
	env?: UserMeterEnv
	userId: string
	entitlement: UserEntitlement
	now: Date
}): Promise<void> {
	const nowIso = input.now.toISOString()
	const statements: Array<D1PreparedStatement> = []
	// Settlement and forgiveness must price the same standing storage,
	// including quiet days before a top-up or newly eligible plan.
	const chatCharges: Record<string, number> =
		input.env?.USER_METER && input.entitlement.creditWallet !== 'none'
			? await loadChatCharges({ ...input, env: input.env })
			: {}
	for (const month of creditDebitMonths(input.now)) {
		const chatMicroUsd = chatCharges[month] ?? 0
		if (chatMicroUsd > 0) {
			statements.push(
				chatProgressStatement({ ...input, month, next: chatMicroUsd }),
			)
		}
		const usage = await readMonthlyComputeUsage({
			db: input.db,
			stableUserId: input.userId,
			month,
		})
		const { billable } = computeMonthlyOverage({ ...input.entitlement, usage })
		for (const meter of creditDebitMeters) {
			statements.push(
				input.db
					.prepare(
						`INSERT INTO credit_debit_progress
							(user_id, month, meter, accounted_units, updated_at)
						 VALUES (?, ?, ?, ?, ?)
						 ON CONFLICT (user_id, month, meter) DO UPDATE SET
							accounted_units = MAX(accounted_units, excluded.accounted_units),
							updated_at = excluded.updated_at`,
					)
					.bind(input.userId, month, meter, billable[meter], nowIso),
			)
		}
	}
	await input.db.batch(statements)
}

/** A temporary Pro overlay can also activate a previously approved wallet.
 * Capture both months before the gift or referral becomes visible to a sweep.
 * Extensions of an active overlay must leave billable usage alone. */
export async function forgiveCreditUsageBeforeProOverlay(input: {
	db: D1Database
	env?: UserMeterEnv
	userId: string
	now: Date
}) {
	const row = await input.db
		.prepare(
			`SELECT ${userEntitlementColumnsSql()} FROM orgs
			 WHERE id = ? AND deleted_at IS NULL AND deleting_at IS NULL
			   AND (admin_credits_eligible = 1 OR stripe_credits_eligible = 1)`,
		)
		.bind(input.userId)
		.first<UserEntitlementRow>()
	if (!row || resolveUserPlanFromRow(row, input.now).plan !== 'free') return
	// Only Free can be raised to Pro by a new overlay. Its billing baseline
	// is the same as a Pro grant with the existing eligibility and ladder.
	await forgiveCreditUsageBeforeUnlock({
		...input,
		current: row,
		next: { ...row, plan: 'pro' },
	})
}

/**
 * Call before an org write that may unlock the wallet (admin eligibility or
 * a manual plan change), with the row before and after that write. When the
 * wallet goes from `none` to eligible, forgive usage above the unlocked
 * include so the unlock never charges for the locked period. Running first
 * means a concurrent debit sweep still sees the locked wallet, and a failure
 * leaves the account locked so a retry forgives again.
 */
export async function forgiveCreditUsageBeforeUnlock(input: {
	db: D1Database
	env?: UserMeterEnv
	userId: string
	current: UserEntitlementRow
	next: UserEntitlementRow
	now: Date
}): Promise<void> {
	const [previous, next] = await Promise.all([
		resolveUserEntitlementFromRow({
			db: input.db,
			stableUserId: input.userId,
			row: input.current,
			now: input.now,
		}),
		resolveUserEntitlementFromRow({
			db: input.db,
			stableUserId: input.userId,
			row: input.next,
			now: input.now,
		}),
	])
	if (previous.creditWallet !== 'none' || next.creditWallet === 'none') return
	await forgiveUnchargedCreditUsage({
		db: input.db,
		env: input.env,
		userId: input.userId,
		entitlement: next,
		now: input.now,
	})
}

/** Forgive uncharged usage when a credit is about to fund an empty wallet. */
async function forgiveBeforeFunding(input: {
	db: D1Database
	env?: UserMeterEnv
	userId: string
	now: Date
}) {
	const wallet = await readCreditWallet(input.db, input.userId)
	if (wallet.balanceMicroUsd > 0) return
	await forgiveUnchargedCreditUsage({
		...input,
		entitlement: await getUserEntitlement(input.db, {
			userId: input.userId,
			email: null,
		}),
	})
}

/** UTC months the debit lane settles: the prior month, then the current. */
export function creditDebitMonths(now: Date): [string, string] {
	return [
		utcMonthKey(
			new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)),
		),
		utcMonthKey(now),
	]
}

function isUniqueConstraintError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return /UNIQUE constraint failed/i.test(message)
}

export type CreditTopUpResult = {
	applied: boolean
	balanceMicroUsd: number
}

/**
 * Credit a paid top-up or auto-refill. Replays of the same Stripe object
 * (webhook plus success redirect, retried refills) are no-ops.
 */
export async function applyCreditPayment(input: {
	db: D1Database
	env?: UserMeterEnv
	userId: string
	kind: Extract<CreditLedgerEntryKind, 'top_up' | 'auto_refill'>
	amountCents: number
	stripeReference: string
	paymentMethodId?: string | null
	usagePayment?: { id: string; customerId: string; month: string }
	now: Date
}): Promise<CreditTopUpResult> {
	const nowIso = input.now.toISOString()
	const amountMicroUsd = input.amountCents * microUsdPerCent
	const paymentMethodId = input.paymentMethodId?.trim() || null
	const payment = input.usagePayment
	// Permanent: Usage settlement owns progress. Unlock forgiveness must never run
	// on a replay of a usage payment.
	if (!payment) await forgiveBeforeFunding(input)
	const checkout = payment && input.kind === 'top_up'
	const claim = payment
		? input.db
				.prepare(
					`UPDATE usage_credit_payments SET status = 'paid', stripe_reference = ?
		 WHERE id = ? AND org_id = ? AND kind = ? AND amount_cents = ? AND month = ?
		   AND status = 'pending' AND (stripe_reference IS NULL OR stripe_reference = ?)
		   AND (customer_id = ? OR (kind = 'top_up' AND customer_id IS NULL))
		   AND EXISTS (SELECT 1 FROM orgs WHERE id = ? AND deleted_at IS NULL AND deleting_at IS NULL)`,
				)
				.bind(
					input.stripeReference,
					payment.id,
					input.userId,
					input.kind,
					input.amountCents,
					payment.month,
					input.stripeReference,
					payment.customerId,
					input.userId,
				)
		: null
	try {
		const results = await input.db.batch([
			input.db
				.prepare(
					`INSERT OR IGNORE INTO credit_wallets (user_id, created_at, updated_at)
					 VALUES (?, ?, ?)`,
				)
				.bind(input.userId, nowIso, nowIso),
			...(claim ? [claim] : []),
			input.db
				.prepare(
					`INSERT INTO credit_ledger_entries
						(id, user_id, kind, amount_micro_usd, month, stripe_reference, created_at)
					 SELECT ?, ?, ?, ?, ?, ?, ? ${claim ? 'WHERE changes() = 1' : ''}`,
				)
				.bind(
					crypto.randomUUID(),
					input.userId,
					input.kind,
					amountMicroUsd,
					payment?.month ?? utcMonthKey(input.now),
					input.stripeReference,
					nowIso,
				),
			input.db
				.prepare(
					`UPDATE credit_wallets
					 SET balance_micro_usd = balance_micro_usd + ?,
					     auto_refill_payment_method_id = COALESCE(?, auto_refill_payment_method_id),
					     ${
									checkout
										? `usage_checkout_version = usage_checkout_version + 1,
						 usage_refill_version = lower(hex(randomblob(16))),
						 usage_refill_customer_id = CASE WHEN auto_refill_payment_method_id IS ? THEN usage_refill_customer_id END,`
										: paymentMethodId
											? 'usage_refill_customer_id = NULL, usage_refill_version = lower(hex(randomblob(16))),'
											: ''
								}
					     auto_refill_failed_at = CASE WHEN ? = 'auto_refill' THEN NULL ELSE auto_refill_failed_at END,
					     updated_at = ?
					 WHERE user_id = ? AND changes() = 1`,
				)
				.bind(
					amountMicroUsd,
					paymentMethodId,
					...(checkout ? [paymentMethodId] : []),
					input.kind,
					nowIso,
					input.userId,
				),
			...(checkout
				? [
						prepareOrgBillingUpdate(
							input.db,
							input.userId,
							'stripe_customer_id = ?, updated_at = ?',
							[payment.customerId, nowIso],
							' AND stripe_customer_id IS NULL AND changes() = 1',
						),
					]
				: []),
		])
		if (claim && results[1]?.meta.changes !== 1) {
			const wallet = await readCreditWallet(input.db, input.userId)
			return { applied: false, balanceMicroUsd: wallet.balanceMicroUsd }
		}
	} catch (error) {
		if (claim || !isUniqueConstraintError(error)) throw error
		const wallet = await readCreditWallet(input.db, input.userId)
		return { applied: false, balanceMicroUsd: wallet.balanceMicroUsd }
	}
	const wallet = await readCreditWallet(input.db, input.userId)
	return { applied: true, balanceMicroUsd: wallet.balanceMicroUsd }
}

export type CreditAdminGrantResult = {
	entryId: string
	balanceMicroUsd: number
	createdAt: string
}

export async function buildAdminCreditGrantStatements(input: {
	db: D1Database
	env: UserMeterEnv
	recipientUserId: string
	grantedByUserId: string
	amountCents: number
	note: string | null
	idempotencyKey?: string | null
	now: Date
}): Promise<{
	entryId: string
	createdAt: string
	statements: Array<D1PreparedStatement>
}> {
	const createdAt = input.now.toISOString()
	const amountMicroUsd = input.amountCents * microUsdPerCent
	const entryId = crypto.randomUUID()
	await forgiveBeforeFunding({
		db: input.db,
		env: input.env,
		userId: input.recipientUserId,
		now: input.now,
	})
	return {
		entryId,
		createdAt,
		statements: [
			input.db
				.prepare(
					`INSERT OR IGNORE INTO credit_wallets (user_id, created_at, updated_at)
					 VALUES (?, ?, ?)`,
				)
				.bind(input.recipientUserId, createdAt, createdAt),
			input.db
				.prepare(
					`INSERT INTO credit_ledger_entries
						(id, user_id, kind, amount_micro_usd, month, granted_by_user_id, note, created_at, idempotency_key)
					 VALUES (?, ?, 'admin_grant', ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					entryId,
					input.recipientUserId,
					amountMicroUsd,
					utcMonthKey(input.now),
					input.grantedByUserId,
					input.note?.trim() || null,
					createdAt,
					input.idempotencyKey ?? null,
				),
			input.db
				.prepare(
					`UPDATE credit_wallets
					 SET balance_micro_usd = balance_micro_usd + ?, updated_at = ?
					 WHERE user_id = ?`,
				)
				.bind(amountMicroUsd, createdAt, input.recipientUserId),
		],
	}
}

/**
 * House-funded credit grant by an admin (including to themselves). No
 * Stripe charge. The ledger row is the audit record: granted_by, amount,
 * recipient, time, and note.
 */
export async function grantAdminCredits(input: {
	db: D1Database
	env: UserMeterEnv
	recipientUserId: string
	grantedByUserId: string
	amountCents: number
	note: string | null
	now: Date
}): Promise<CreditAdminGrantResult> {
	const grant = await buildAdminCreditGrantStatements(input)
	await input.db.batch(grant.statements)
	const wallet = await readCreditWallet(input.db, input.recipientUserId)
	return {
		entryId: grant.entryId,
		balanceMicroUsd: wallet.balanceMicroUsd,
		createdAt: grant.createdAt,
	}
}

/**
 * Save auto-refill and notice settings, creating the wallet row when a
 * settings save comes before any top-up. A wallet created here keeps a $0
 * balance; its first funding forgives earlier usage above the include.
 */
export async function updateCreditWalletSettings(input: {
	db: D1Database
	userId: string
	autoRefill: CreditAutoRefillSettings
	notify: CreditNotifySettings
	now: Date
}): Promise<CreditWallet> {
	const nowIso = input.now.toISOString()
	await input.db
		.prepare(
			`INSERT INTO credit_wallets (
				user_id, auto_refill_enabled, auto_refill_threshold_cents,
				auto_refill_amount_cents, auto_refill_monthly_cap_cents,
				notify_auto_refilled, notify_monthly_cap, notify_low_balance,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (user_id) DO UPDATE SET
				auto_refill_enabled = excluded.auto_refill_enabled,
				auto_refill_threshold_cents = excluded.auto_refill_threshold_cents,
				auto_refill_amount_cents = excluded.auto_refill_amount_cents,
				auto_refill_monthly_cap_cents = excluded.auto_refill_monthly_cap_cents,
				notify_auto_refilled = excluded.notify_auto_refilled,
				notify_monthly_cap = excluded.notify_monthly_cap,
				notify_low_balance = excluded.notify_low_balance,
				updated_at = excluded.updated_at`,
		)
		.bind(
			input.userId,
			input.autoRefill.enabled ? 1 : 0,
			input.autoRefill.thresholdCents,
			input.autoRefill.amountCents,
			input.autoRefill.monthlyCapCents,
			input.notify.autoRefilled ? 1 : 0,
			input.notify.monthlyCap ? 1 : 0,
			input.notify.lowBalance ? 1 : 0,
			nowIso,
			nowIso,
		)
		.run()
	return await readCreditWallet(input.db, input.userId)
}

export async function markCreditAutoRefillFailed(input: {
	db: D1Database
	userId: string
	now: Date
}) {
	await input.db
		.prepare(
			`UPDATE credit_wallets SET auto_refill_failed_at = ?, updated_at = ?
			 WHERE user_id = ?`,
		)
		.bind(input.now.toISOString(), input.now.toISOString(), input.userId)
		.run()
}

/** The Credits page can show the full month's Chat charges even when only
 * the most recent ten ledger entries are displayed. */
export async function monthlyCreditTotals(input: {
	db: D1Database
	userId: string
	month: string
}) {
	const row = await input.db
		.prepare(
			`SELECT SUM(amount_micro_usd) FILTER (WHERE kind = 'auto_refill') AS refills,
				SUM(-amount_micro_usd) FILTER (WHERE kind = 'debit' AND meter = ?) AS chat
			 FROM credit_ledger_entries
			 WHERE user_id = ? AND month = ?`,
		)
		.bind(chatDebitMeter, input.userId, input.month)
		.first<{ refills: number | null; chat: number | null }>()
	return {
		refilledThisMonthCents: Math.round(
			Number(row?.refills ?? 0) / microUsdPerCent,
		),
		chatDebitedMicroUsd: Number(row?.chat ?? 0),
	}
}

/** Whole cents auto-refilled in one UTC month (for the monthly cap). */
export async function sumCreditAutoRefillCents(input: {
	db: D1Database
	userId: string
	month: string
}): Promise<number> {
	return (await monthlyCreditTotals(input)).refilledThisMonthCents
}

export async function countCreditAutoRefills(input: {
	db: D1Database
	userId: string
	month: string
}): Promise<number> {
	const row = await input.db
		.prepare(
			`SELECT COUNT(*) AS count FROM credit_ledger_entries
			 WHERE user_id = ? AND kind = 'auto_refill' AND month = ?`,
		)
		.bind(input.userId, input.month)
		.first<{ count: number }>()
	return Number(row?.count ?? 0)
}

type CreditLedgerRow = {
	id: string
	kind: CreditLedgerEntryKind
	amount_micro_usd: number
	meter: string | null
	month: string | null
	units: number | null
	granted_by_user_id: string | null
	note: string | null
	created_at: string
}

export async function listCreditLedgerEntries(input: {
	db: D1Database
	userId: string
	limit: number
}): Promise<Array<CreditLedgerEntry>> {
	const rows = await input.db
		.prepare(
			`SELECT id, kind, amount_micro_usd, meter, month, units,
				granted_by_user_id, note, created_at
			 FROM credit_ledger_entries
			 WHERE user_id = ?
			 ORDER BY created_at DESC, id DESC
			 LIMIT ?`,
		)
		.bind(input.userId, input.limit)
		.all<CreditLedgerRow>()
	return (rows.results ?? []).map(toCreditLedgerEntry)
}

function toCreditLedgerEntry(row: CreditLedgerRow): CreditLedgerEntry {
	return {
		id: row.id,
		kind: row.kind,
		amountMicroUsd: Number(row.amount_micro_usd),
		meter: row.meter,
		month: row.month,
		units: row.units == null ? null : Number(row.units),
		grantedByUserId: row.granted_by_user_id,
		note: row.note,
		createdAt: row.created_at,
	}
}

/** Position in the ledger's newest-first order: the last row already shown. */
export type CreditLedgerCursor = { createdAt: string; id: string }

/**
 * One newest-first page of a wallet's ledger, older than `before` when set.
 * The balance, the page, and `newerAmountMicroUsd` (every row newer than
 * this page) come from one D1 batch, so walking the running balance back from
 * `balanceMicroUsd` cannot straddle a concurrent write.
 */
export async function listCreditLedgerPage(input: {
	db: D1Database
	userId: string
	limit: number
	before: CreditLedgerCursor | null
}): Promise<{
	balanceMicroUsd: number
	entries: Array<CreditLedgerEntry>
	hasMore: boolean
	newerAmountMicroUsd: number
}> {
	const { before } = input
	const olderThanCursorSql = before
		? ' AND (created_at < ? OR (created_at = ? AND id < ?))'
		: ''
	const cursorBindings = before
		? [before.createdAt, before.createdAt, before.id]
		: []
	const statements = [
		input.db
			.prepare(
				`SELECT balance_micro_usd AS value FROM credit_wallets WHERE user_id = ?`,
			)
			.bind(input.userId),
		input.db
			.prepare(
				`SELECT id, kind, amount_micro_usd, meter, month, units,
					granted_by_user_id, note, created_at
				 FROM credit_ledger_entries
				 WHERE user_id = ?${olderThanCursorSql}
				 ORDER BY created_at DESC, id DESC
				 LIMIT ?`,
			)
			.bind(input.userId, ...cursorBindings, input.limit + 1),
		...(before
			? [
					input.db
						.prepare(
							`SELECT COALESCE(SUM(amount_micro_usd), 0) AS value
							 FROM credit_ledger_entries
							 WHERE user_id = ?
							   AND (created_at > ? OR (created_at = ? AND id >= ?))`,
						)
						.bind(input.userId, before.createdAt, before.createdAt, before.id),
				]
			: []),
	]
	const [balance, rows, newer] = await input.db.batch(statements)
	const results = (rows?.results ?? []) as Array<CreditLedgerRow>
	const firstValue = (result: D1Result | undefined) =>
		Number((result?.results?.[0] as { value?: number } | undefined)?.value ?? 0)
	return {
		balanceMicroUsd: firstValue(balance),
		entries: results.slice(0, input.limit).map(toCreditLedgerEntry),
		hasMore: results.length > input.limit,
		newerAmountMicroUsd: firstValue(newer),
	}
}

function describeLedgerEntry(entry: CreditLedgerEntry): string {
	switch (entry.kind) {
		case 'top_up':
			if (entry.id.startsWith('subscription-switch:'))
				return 'Unused subscription credit'
			return 'Added credits'
		case 'auto_refill':
			return 'Auto-refill'
		case 'admin_grant':
			return entry.id.startsWith(signupWelcomeCreditLedgerIdPrefix)
				? signupWelcomeCreditNote
				: 'Credits granted'
		case 'debit': {
			if (entry.meter === 'tracked_cost')
				return 'Tracked cost above monthly allowance'
			if (entry.meter === 'free_plan_migration') return 'Move to Free'
			if (entry.meter === chatDebitMeter) return chatDebitLabel
			if (entry.meter === 'customer_code_cpu_ms' && entry.units != null) {
				return `CPU time · ${entry.units.toLocaleString('en-US')} ms`
			}
			const label =
				entry.meter && entry.meter in computeOverageWarningResourceLabels
					? computeOverageWarningResourceLabels[
							entry.meter as keyof typeof computeOverageWarningResourceLabels
						]
					: (entry.meter ?? 'Usage')
			const units =
				entry.units == null ? '' : ` (${entry.units.toLocaleString('en-US')})`
			return `${label}${units}`
		}
		default: {
			const exhaustive: never = entry.kind
			throw new Error(`Unknown ledger entry kind: ${String(exhaustive)}`)
		}
	}
}

export function toAccountCreditsLedgerItem(
	entry: CreditLedgerEntry,
): AccountCreditsLedgerItem {
	return {
		id: entry.id,
		kind: entry.kind,
		amountMicroUsd: entry.amountMicroUsd,
		description: describeLedgerEntry(entry),
		createdAt: entry.createdAt,
	}
}
