/**
 * One-shot $5 welcome credits for newly created person accounts. Lives
 * outside `credit-wallet.ts` so the debit/auto-refill graph (runtime worker)
 * does not carry signup-only grant code.
 *
 * Personal-org provisioning sets `orgs.signup_welcome_credits_pending = 1`
 * in the same signup that creates the account, so a later D1 failure during the
 * grant cannot erase the retry signal. Creation-time grants are best-effort
 * (`maybeGrantSignupWelcomeCredits`) so signup still succeeds when D1 blips;
 * success clears the flag. Login and wallet-touch call
 * `reconcileSignupWelcomeCreditsIfPending` to retry. The ledger id is
 * deterministic (`signup_welcome:{stableUserId}`), so retries never
 * double-grant. Migration default is 0, so pre-ship accounts are not
 * backfilled.
 */
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import {
	microUsdPerCent,
	signupWelcomeCreditCents,
	signupWelcomeCreditLedgerId,
	signupWelcomeCreditNote,
} from '#universal/credits.ts'
import { getUserEntitlement } from '#worker/entitlements/service.ts'
import {
	forgiveUnchargedCreditUsage,
	readCreditWallet,
} from './credit-wallet.ts'
import { updateOrgBillingColumns } from '#worker/orgs/org-billing-columns.ts'

export type SignupWelcomeCreditResult = {
	applied: boolean
	entryId: string
	balanceMicroUsd: number
	createdAt: string
}

function isUniqueConstraintError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return /UNIQUE constraint failed/i.test(message)
}

const setSignupWelcomeCreditsPending = Effect.fn(
	'signup-welcome-credits.setSignupWelcomeCreditsPending',
)(function* (input: {
	db: D1Database
	userId: string
	pending: boolean
}): Effect.fn.Return<void, unknown> {
	const pending = input.pending ? 1 : 0
	yield* legacy(
		'signup-welcome-credits.setSignupWelcomeCreditsPending.updateOrgBillingColumns',
		() =>
			updateOrgBillingColumns({
				db: input.db,
				orgId: input.userId,
				setClause:
					'signup_welcome_credits_pending = ?, updated_at = CURRENT_TIMESTAMP',
				values: [pending],
			}),
	)
})

const isSignupWelcomeCreditsPending = Effect.fn(
	'signup-welcome-credits.isSignupWelcomeCreditsPending',
)(function* (
	db: D1Database,
	userId: string,
): Effect.fn.Return<boolean, unknown> {
	const row = yield* d1(
		'signup-welcome-credits.isSignupWelcomeCreditsPending.first',
		() =>
			db
				.prepare(
					`SELECT signup_welcome_credits_pending AS pending
			 FROM orgs WHERE id = ? AND deleted_at IS NULL`,
				)
				.bind(userId)
				.first<{ pending: number }>(),
	)
	return row?.pending === 1
})

/**
 * House-funded welcome credits via the `admin_grant` ledger path, with a
 * deterministic entry id so retries never double-grant. `granted_by_user_id`
 * is null (platform signup, not an admin actor). Does not unlock spend —
 * Free and non-eligible accounts hold the balance until credit-eligible Pro.
 */
export const grantSignupWelcomeCredits = Effect.fn(
	'signup-welcome-credits.grantSignupWelcomeCredits',
)(function* (input: {
	db: D1Database
	userId: string
	now?: Date
}): Effect.fn.Return<SignupWelcomeCreditResult, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const nowIso = now.toISOString()
	const amountMicroUsd = signupWelcomeCreditCents * microUsdPerCent
	const entryId = signupWelcomeCreditLedgerId(input.userId)
	const walletBefore = yield* readCreditWallet(input.db, input.userId)
	if (walletBefore.balanceMicroUsd <= 0) {
		yield* forgiveUnchargedCreditUsage({
			db: input.db,
			userId: input.userId,
			entitlement: yield* getUserEntitlement(input.db, {
				userId: input.userId,
				email: null,
			}),
			now,
		})
	}
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				yield* d1(
					'signup-welcome-credits.grantSignupWelcomeCredits.batch',
					() =>
						input.db.batch([
							input.db
								.prepare(
									`INSERT OR IGNORE INTO credit_wallets (user_id, created_at, updated_at)
					 VALUES (?, ?, ?)`,
								)
								.bind(input.userId, nowIso, nowIso),
							input.db
								.prepare(
									`INSERT INTO credit_ledger_entries
						(id, user_id, kind, amount_micro_usd, month, granted_by_user_id, note, created_at)
					 VALUES (?, ?, 'admin_grant', ?, ?, NULL, ?, ?)`,
								)
								.bind(
									entryId,
									input.userId,
									amountMicroUsd,
									utcMonthKey(now),
									signupWelcomeCreditNote,
									nowIso,
								),
							input.db
								.prepare(
									`UPDATE credit_wallets
					 SET balance_micro_usd = balance_micro_usd + ?, updated_at = ?
					 WHERE user_id = ?`,
								)
								.bind(amountMicroUsd, nowIso, input.userId),
						]),
				)
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			if (!isUniqueConstraintError(error)) return yield* Effect.fail(error)
			const wallet = yield* readCreditWallet(input.db, input.userId)
			return {
				applied: false,
				entryId,
				balanceMicroUsd: wallet.balanceMicroUsd,
				createdAt: nowIso,
			}
		}
	}
	const wallet = yield* readCreditWallet(input.db, input.userId)
	return {
		applied: true,
		entryId,
		balanceMicroUsd: wallet.balanceMicroUsd,
		createdAt: nowIso,
	}
})

/**
 * Best-effort wrapper for account-creation sites. Signup must not fail when
 * the welcome grant cannot run (fake test DBs, transient D1 errors); the
 * deterministic ledger id still makes a later retry safe. Personal-org
 * provisioning already sets `signup_welcome_credits_pending = 1`; this clears it on
 * success and re-asserts it on failure as belt-and-suspenders.
 */
export const maybeGrantSignupWelcomeCredits = Effect.fn(
	'signup-welcome-credits.maybeGrantSignupWelcomeCredits',
)(function* (input: {
	db: D1Database
	userId: string
	now?: Date
}): Effect.fn.Return<SignupWelcomeCreditResult | null, unknown> {
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				const result = yield* grantSignupWelcomeCredits(input)
				{
					const attempt = yield* Effect.result(
						Effect.gen(function* () {
							yield* setSignupWelcomeCreditsPending({
								db: input.db,
								userId: input.userId,
								pending: false,
							})
						}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
					)
					if (attempt._tag === 'Failure') {
						const clearError =
							attempt.failure instanceof OutboundCallError
								? outboundCause(attempt.failure)
								: attempt.failure

						console.warn(
							'signup-welcome-credits-clear-pending-failed',
							clearError,
						)
					}
				}
				return result
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			console.warn('signup-welcome-credits-failed', error)
			{
				const attempt = yield* Effect.result(
					Effect.gen(function* () {
						yield* setSignupWelcomeCreditsPending({
							db: input.db,
							userId: input.userId,
							pending: true,
						})
					}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
				)
				if (attempt._tag === 'Failure') {
					const pendingError =
						attempt.failure instanceof OutboundCallError
							? outboundCause(attempt.failure)
							: attempt.failure

					console.warn(
						'signup-welcome-credits-mark-pending-failed',
						pendingError,
					)
				}
			}
			return null
		} else {
			return attempt.success
		}
	}
})

/**
 * Retry a creation-time grant that failed earlier. No-ops unless
 * `signup_welcome_credits_pending` is set, so pre-ship accounts without the
 * flag are never backfilled. Safe to call on every login / wallet touch.
 */
export const reconcileSignupWelcomeCreditsIfPending = Effect.fn(
	'signup-welcome-credits.reconcileSignupWelcomeCreditsIfPending',
)(function* (input: {
	db: D1Database
	userId: string
	now?: Date
}): Effect.fn.Return<SignupWelcomeCreditResult | null, unknown> {
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				if (!(yield* isSignupWelcomeCreditsPending(input.db, input.userId))) {
					return { returned: true as const, value: null }
				}

				return { returned: false as const }
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			console.warn('signup-welcome-credits-pending-lookup-failed', error)
			return null
		} else if (attempt.success.returned) {
			return attempt.success.value
		}
	}
	return yield* maybeGrantSignupWelcomeCredits(input)
})
