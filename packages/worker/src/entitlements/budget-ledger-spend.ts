import type { CreditDebitMeter } from '#universal/credits.ts'

export type BudgetSpend = {
	users: Record<string, number>
	automation: number
}

export type BudgetLedgerSpend = BudgetSpend & {
	month: string
	/** Older callers send only the totals. Each supplied meter is complete. */
	byMeter?: Partial<Record<CreditDebitMeter, BudgetSpend>>
}

export function addBudgetSpend(
	target: BudgetSpend,
	userId: string | null,
	amount: number,
) {
	if (userId) target.users[userId] = (target.users[userId] ?? 0) + amount
	else target.automation += amount
}

/**
 * Keep the latest confirmed split per meter in the same UserMeter transaction
 * as the live counters. If CPU is short, a member's next worker day still adds
 * to their previous CPU spend. No partial sample ever replaces a meter.
 * The empty user id is the shared automation budget.
 */
export function rememberBudgetSplits(
	sql: SqlStorage,
	input: BudgetLedgerSpend,
	complete: boolean,
): BudgetSpend {
	if (complete) sql.exec('DELETE FROM budget_spend_by_meter')
	if (!input.byMeter) return input
	for (const [meter, spend] of Object.entries(input.byMeter)) {
		if (!complete)
			sql.exec('DELETE FROM budget_spend_by_meter WHERE meter = ?', meter)
		for (const [userId, amount] of Object.entries({
			...spend.users,
			'': spend.automation,
		})) {
			if (amount > 0) {
				sql.exec(
					'INSERT INTO budget_spend_by_meter (month, meter, user_id, micro_usd) VALUES (?, ?, ?, ?)',
					input.month,
					meter,
					userId,
					amount,
				)
			}
		}
	}
	if (complete) return input
	const combined: BudgetSpend = { users: {}, automation: 0 }
	for (const row of sql.exec<{ user_id: string; total: number }>(
		'SELECT user_id, SUM(micro_usd) AS total FROM budget_spend_by_meter WHERE month = ? GROUP BY user_id',
		input.month,
	)) {
		addBudgetSpend(combined, row.user_id, row.total)
	}
	return combined
}
