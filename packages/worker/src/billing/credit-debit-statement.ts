import {
	userEntitlementColumns,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'

/** The prior month or another sweep may already have spent the last credit.
 * Match the org columns used for the original entitlement, too. A plan change
 * during the meter read must never debit a now-ineligible wallet. */
export function debitFundedWallet(input: {
	db: D1Database
	userId: string
	now: Date
	row: UserEntitlementRow
	amount: number
	afterProgress: boolean
}) {
	const match = userEntitlementColumns.map((column) => `o.${column} IS ?`)
	return input.db
		.prepare(
			`UPDATE credit_wallets
			 SET balance_micro_usd = balance_micro_usd - ?, updated_at = ?
			 WHERE user_id = ? AND balance_micro_usd > 0
			   ${input.afterProgress ? 'AND changes() = 1' : ''}
			   AND EXISTS (
			     SELECT 1 FROM orgs o WHERE o.id = credit_wallets.user_id
			       AND o.deleted_at IS NULL AND o.deleting_at IS NULL
			       AND ${match.join(' AND ')}
			   )`,
		)
		.bind(
			input.amount,
			input.now.toISOString(),
			input.userId,
			...userEntitlementColumns.map((column) => input.row[column] ?? null),
		)
}
