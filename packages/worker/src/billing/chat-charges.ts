import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { chatDebitMeter } from '#universal/chat-pricing.ts'
import type { UserEntitlementRow } from '#worker/entitlements/service.ts'
import { debitFundedWallet } from './credit-debit-statement.ts'
import {
	userMeterRpc,
	type UserMeterEnv,
} from '#worker/entitlements/user-meter-client.ts'

/** One org-scoped snapshot covers both months the hourly sweep settles. */
export async function loadChatCharges(input: {
	env: UserMeterEnv
	userId: string
	now: Date
}) {
	const meter = userMeterRpc({
		env: input.env,
		userId: ownerIdFromStored(input.userId),
	})
	return withDeadline(
		{ label: 'meter.chat_charges', timeoutMs: outboundTimeoutMs.durableObject },
		() => meter.readChatCharges(input.now.toISOString()),
	)
}

type ChatProgress = {
	db: D1Database
	userId: string
	month: string
	now: Date
	next: number
}

/** Chat combines three rates, so its cumulative units are whole micro-USD. */
export function chatProgressStatement(input: ChatProgress, from?: number) {
	return input.db
		.prepare(
			`INSERT INTO credit_debit_progress
			(user_id, month, meter, accounted_units, updated_at)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT (user_id, month, meter) DO UPDATE SET
			accounted_units = excluded.accounted_units,
			updated_at = excluded.updated_at
		 WHERE accounted_units < excluded.accounted_units
		   AND (? IS NULL OR accounted_units = ?)`,
		)
		.bind(
			input.userId,
			input.month,
			chatDebitMeter,
			input.next,
			input.now.toISOString(),
			from ?? null,
			from ?? null,
		)
}

/**
 * Progress, wallet and ledger share the compute debit's D1 transaction.
 * Only the sweep that advances its starting point can debit, and only if
 * credit remains at commit time. Each changes() checks the statement just
 * before it. A concurrent forgiveness also invalidates the starting point.
 */
export function appendChatDebit(
	input: ChatProgress & {
		row: UserEntitlementRow
		statements: Array<D1PreparedStatement>
		from: number
		charge: boolean
	},
) {
	const delta = input.next - input.from
	if (delta <= 0) return null
	input.statements.push(chatProgressStatement(input, input.from))
	if (!input.charge) return null
	const nowIso = input.now.toISOString()
	input.statements.push(
		debitFundedWallet({ ...input, amount: delta, afterProgress: true }),
		input.db
			.prepare(
				`INSERT INTO credit_ledger_entries
				(id, user_id, kind, amount_micro_usd, meter, month, created_at)
			 SELECT ?, ?, 'debit', ?, ?, ?, ? WHERE changes() = 1`,
			)
			.bind(
				`debit:${input.userId}:${input.month}:${chatDebitMeter}:${input.from}`,
				input.userId,
				-delta,
				chatDebitMeter,
				input.month,
				nowIso,
			),
	)
	return { ledgerIndex: input.statements.length - 1, delta }
}
