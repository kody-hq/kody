import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import {
	d1,
	outboundCause,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	sqlSourcesOf,
	nextState,
	parseState,
} from '@kody-internal/shared/state-machine.ts'
/**
 * Signup and early billing-page attribution for invoice-gated Pro credit.
 * A referral code is a handle: a username credits that person's personal
 * org, a team org slug credits that org. Reward is one stacked month for
 * the referrer org and the referee's personal org; there is no annual or
 * lifetime cap on how many a referrer can earn.
 */

import { referralState } from './referral-state.ts'
import { utcSqliteTimestamp } from '@kody-internal/shared/date-keys.ts'
import { computeOverageInvoiceMetadataKey } from '#worker/billing/stripe-client.ts'
import {
	isReferralStandardCreditActive,
	laterIsoTimestamp,
	normalizeEmailForReferralFraud,
	normalizeReferralCode,
	parseReferrerInput,
	lateReferralWindowMs,
	referralSharePath,
	referralStandardCreditDurationMs,
	unixSecondsToIso,
	type ReferralProgramListItem,
	type ReferralProgramSummary,
	type ReferralRejectReason,
	type ReferredByState,
} from '#universal/referral-program.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
const rejectReferralGuard = sqlSourcesOf(referralState, 'REJECT_FRAUD', [
	'pending',
])
const rewardReferralGuard = sqlSourcesOf(referralState, 'REWARD', ['pending'])

export type ReferralAttributionOutcome =
	| { outcome: 'attributed' }
	| { outcome: 'ignored'; reason: 'missing_code' | 'unknown_referrer' | 'self' }
	| { outcome: 'already_attributed' }

export type LateReferralAttributionOutcome =
	| { outcome: 'attributed'; referrerHandle: string }
	| {
			outcome: 'rejected'
			reason:
				| 'invalid_code'
				| 'unknown_referrer'
				| 'self'
				| 'already_attributed'
				| 'already_paid'
				| 'window_closed'
	  }

export type ReferralRewardOutcome =
	| { outcome: 'rewarded' }
	| { outcome: 'held_unverified' }
	| { outcome: 'already_rewarded' }
	| { outcome: 'rejected'; reason: ReferralRejectReason }
	| { outcome: 'ignored'; reason: 'no_pending' | 'invoice_unqualified' }

type ReferralParty = {
	stable_user_id: string
	org_id: string
	username: string
	email: string
	email_verified_at: string | null
	stripe_customer_id: string | null
	referral_standard_credit_expires_at: string | null
}

type ReferrerOrg = {
	org_id: string
	stripe_customer_id: string | null
	/** Live members; any owner with a verified email unlocks the reward. */
	members: Array<{
		stable_user_id: string
		role: string
		email: string | null
		email_verified_at: string | null
	}>
}

type PendingReferralRow = {
	id: number
	referrer_org_id: string
	referee_stable_user_id: string
	status: string
	reward_invoice_id: string | null
	held_invoice_id: string | null
	held_period_end_at: string | null
	credits_granted_at: string | null
}

export function isQualifyingPaidReferralInvoice(invoice: {
	status?: unknown
	paid?: unknown
	amount_paid?: unknown
	billing_reason?: unknown
	subscription?: unknown
	metadata?: Record<string, string> | null
}): boolean {
	const amountPaid =
		typeof invoice.amount_paid === 'number' ? invoice.amount_paid : Number.NaN
	if (!Number.isFinite(amountPaid) || amountPaid <= 0) return false
	const status = typeof invoice.status === 'string' ? invoice.status.trim() : ''
	const paid = invoice.paid === true || status === 'paid'
	if (!paid) return false
	if (invoice.metadata?.[computeOverageInvoiceMetadataKey] === '1') {
		return false
	}
	const reason =
		typeof invoice.billing_reason === 'string'
			? invoice.billing_reason.trim()
			: ''
	const hasSubscription =
		typeof invoice.subscription === 'string' &&
		invoice.subscription.trim().length > 0
	if (reason === 'manual' && !hasSubscription) return false
	if (reason === 'upcoming') return false
	return true
}

export function readStripeInvoiceCustomerId(
	object: Record<string, unknown>,
): string | null {
	const customer = object.customer
	if (typeof customer === 'string' && customer.trim()) return customer.trim()
	if (customer && typeof customer === 'object' && 'id' in customer) {
		const id = (customer as { id?: unknown }).id
		if (typeof id === 'string' && id.trim()) return id.trim()
	}
	return null
}

export function readStripeInvoiceId(
	object: Record<string, unknown>,
): string | null {
	const id = object.id
	return typeof id === 'string' && id.trim() ? id.trim() : null
}

export function readStripeInvoicePeriodEndIso(
	object: Record<string, unknown>,
): string | null {
	const lines = object.lines
	const ends: Array<string> = []
	if (lines && typeof lines === 'object' && 'data' in lines) {
		const data = (lines as { data?: unknown }).data
		if (Array.isArray(data)) {
			for (const line of data) {
				if (!line || typeof line !== 'object') continue
				const period = (line as { period?: { end?: unknown } }).period
				const iso = unixSecondsToIso(period?.end)
				if (iso) ends.push(iso)
			}
		}
	}
	return laterIsoTimestamp(...ends)
}

export function readStripeInvoiceSubscriptionId(
	object: Record<string, unknown>,
): string | null {
	const top = object.subscription
	if (typeof top === 'string' && top.trim()) return top.trim()
	const parent = object.parent
	if (parent && typeof parent === 'object') {
		const details = (
			parent as { subscription_details?: { subscription?: unknown } }
		).subscription_details
		const nested = details?.subscription
		if (typeof nested === 'string' && nested.trim()) return nested.trim()
	}
	return null
}

export const attributeReferralAtSignup = Effect.fn(
	'referral-program.attributeReferralAtSignup',
)(function* (input: {
	db: D1Database
	refereeStableUserId: string
	refereeUsername: string
	referralCode: string | null | undefined
	now?: Date
}): Effect.fn.Return<ReferralAttributionOutcome, unknown> {
	if (typeof input.db.prepare !== 'function') {
		return { outcome: 'ignored', reason: 'missing_code' }
	}
	const code = normalizeReferralCode(input.referralCode)
	if (!code) return { outcome: 'ignored', reason: 'missing_code' }
	if (code === normalizeReferralCode(input.refereeUsername)) {
		return { outcome: 'ignored', reason: 'self' }
	}
	const referrer = yield* resolveReferrerByCode(input.db, code)
	if (!referrer) {
		return { outcome: 'ignored', reason: 'unknown_referrer' }
	}
	if (referrer.personStableUserId === input.refereeStableUserId) {
		return { outcome: 'ignored', reason: 'self' }
	}
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const attempt = yield* Effect.result(
		d1('referral-program.attributeReferralAtSignup.run', () =>
			input.db
				.prepare(
					`INSERT INTO referrals (
					referrer_org_id, referee_stable_user_id, created_at, status
				) VALUES (?, ?, ?, 'pending')`,
				)
				.bind(referrer.orgId, input.refereeStableUserId, now.toISOString())
				.run(),
		),
	)
	if (attempt._tag === 'Failure') {
		const error = outboundCause(attempt.failure)
		const message = error instanceof Error ? error.message : String(error)
		if (/UNIQUE constraint failed/i.test(message)) {
			return { outcome: 'already_attributed' }
		}
		return yield* Effect.fail(attempt.failure)
	}
	return { outcome: 'attributed' }
})

/**
 * Resolve a referral handle to the org it credits: a username credits that
 * person's personal org, a team org slug credits that team org. Look up live
 * usernames first, then live non-personal org slugs.
 */
export const resolveReferrerByCode = Effect.fn(
	'referral-program.resolveReferrerByCode',
)(function* (
	db: D1Database,
	code: string,
): Effect.fn.Return<
	{
		orgId: string
		handle: string
		personStableUserId: string | null
	} | null,
	unknown
> {
	const person = yield* d1('referral-program.resolveReferrerByCode.first', () =>
		db
			.prepare(
				`SELECT stable_user_id, username,
			        COALESCE(NULLIF(TRIM(personal_org_id), ''), stable_user_id) AS org_id
			 FROM users
			 WHERE username = ?${andLiveDeletedAtSql()}`,
			)
			.bind(code)
			.first<{ stable_user_id: string; username: string; org_id: string }>(),
	)
	if (person?.stable_user_id) {
		return {
			orgId: person.org_id,
			handle: person.username,
			personStableUserId: person.stable_user_id,
		}
	}
	const org = yield* d1('referral-program.resolveReferrerByCode.first', () =>
		db
			.prepare(
				`SELECT o.id, o.slug
			 FROM orgs o
			 WHERE o.slug = ?${andLiveDeletedAtSql('o')}
			   AND NOT EXISTS (
			     SELECT 1 FROM users u
			     WHERE u.personal_org_id = o.id OR u.stable_user_id = o.id
			   )`,
			)
			.bind(code)
			.first<{ id: string; slug: string }>(),
	)
	if (!org?.id) return null
	return { orgId: org.id, handle: org.slug, personStableUserId: null }
})

/** SQL for the handle that credits `orgIdExpr`: the username for a personal org, else the org slug. */
function referrerHandleSql(orgIdExpr: string) {
	return `COALESCE(
		(SELECT u.username FROM users u
		 WHERE u.deleted_at IS NULL
		   AND (u.personal_org_id = ${orgIdExpr}
		     OR (COALESCE(TRIM(u.personal_org_id), '') = '' AND u.stable_user_id = ${orgIdExpr}))
		 LIMIT 1),
		(SELECT o.slug FROM orgs o WHERE o.id = ${orgIdExpr} AND o.deleted_at IS NULL)
	)`
}

/**
 * Orgs whose payments count as this person's: their personal org (by id or
 * `personal_org_id`) and every live org they own or bill. Binds the person's
 * stable id three times.
 */
const personPaymentOrgsSql = `SELECT o.id, o.stripe_customer_id, o.referral_first_paid_at
	FROM orgs o
	WHERE o.deleted_at IS NULL
	  AND (
		o.id = ?
		OR o.id IN (
			SELECT NULLIF(TRIM(u.personal_org_id), '')
			FROM users u
			WHERE u.stable_user_id = ? AND u.deleted_at IS NULL
		)
		OR o.id IN (
			SELECT m.org_id
			FROM org_memberships m
			WHERE m.user_id = ?
			  AND m.role IN ('owner', 'billing')
			  AND m.deleted_at IS NULL
		)
	  )`

/** Stripe lookup for a customer's paid invoices (injected for tests). */
export type ListCustomerPaidInvoices = (
	customerId: string,
) => Promise<{ invoices: Array<Record<string, unknown>>; hasMore: boolean }>

/**
 * Checks the paid marker and Stripe history for the personal org and live orgs
 * this person owns or bills. A Stripe page with `hasMore` counts as paid even
 * without a qualifying invoice on that page, so an unseen payment cannot
 * reopen late referral entry.
 */
export const personHasPaidKodyInvoice = Effect.fn(
	'referral-program.personHasPaidKodyInvoice',
)(function* (input: {
	db: D1Database
	stableUserId: string
	listPaidInvoices: ListCustomerPaidInvoices
}): Effect.fn.Return<boolean, unknown> {
	const orgs = yield* d1('referral-program.personHasPaidKodyInvoice.all', () =>
		input.db
			.prepare(personPaymentOrgsSql)
			.bind(input.stableUserId, input.stableUserId, input.stableUserId)
			.all<{
				id: string
				stripe_customer_id: string | null
				referral_first_paid_at: string | null
			}>(),
	)
	const rows = orgs.results ?? []
	if (rows.some((row) => row.referral_first_paid_at?.trim())) return true
	const customers = new Set(
		rows
			.map((row) => row.stripe_customer_id?.trim() ?? '')
			.filter((id) => id.length > 0),
	)
	for (const customerId of customers) {
		const page = yield* outbound(
			'referral-program.personHasPaidKodyInvoice.listPaidInvoices',
			() => input.listPaidInvoices(customerId),
			{ timeout: Infinity },
		)
		const qualifying = page.invoices.some((invoice) =>
			isQualifyingPaidReferralInvoice({
				status: invoice.status,
				paid: invoice.paid,
				amount_paid: invoice.amount_paid,
				billing_reason: invoice.billing_reason,
				subscription: readStripeInvoiceSubscriptionId(invoice),
				metadata:
					invoice.metadata && typeof invoice.metadata === 'object'
						? (invoice.metadata as Record<string, string>)
						: null,
			}),
		)
		if (qualifying || page.hasMore) return true
	}
	return false
})

/**
 * Billing-page "Referred by" for an existing account. Write-once (unique
 * referee index), only within 72 hours of signup, and only before the
 * person's first paid Kody invoice. The insert rechecks the paid marker;
 * invoice.paid stamps it before looking for a pending referral to reward on
 * the paying org's personal account, if any.
 */
export const attributeReferralBeforeFirstPayment = Effect.fn(
	'referral-program.attributeReferralBeforeFirstPayment',
)(function* (input: {
	db: D1Database
	refereeStableUserId: string
	referrerInput: unknown
	listPaidInvoices: ListCustomerPaidInvoices
	now?: Date
}): Effect.fn.Return<LateReferralAttributionOutcome, unknown> {
	const code = parseReferrerInput(input.referrerInput)
	if (!code) return { outcome: 'rejected', reason: 'invalid_code' }
	const referrer = yield* resolveReferrerByCode(input.db, code)
	if (!referrer) {
		return { outcome: 'rejected', reason: 'unknown_referrer' }
	}
	if (referrer.personStableUserId === input.refereeStableUserId) {
		return { outcome: 'rejected', reason: 'self' }
	}
	const [referrerOrg, refereeParty] = yield* Effect.all(
		[
			loadReferrerOrg(input.db, referrer.orgId),
			loadParty(input.db, input.refereeStableUserId),
		],
		{ concurrency: 'unbounded' },
	)
	if (
		referrerOrg &&
		refereeParty &&
		rejectReasonForReferral(referrerOrg, refereeParty)
	) {
		return { outcome: 'rejected', reason: 'self' }
	}
	const existing = yield* d1(
		'referral-program.attributeReferralBeforeFirstPayment.first',
		() =>
			input.db
				.prepare(
					`SELECT 1 AS found FROM referrals WHERE referee_stable_user_id = ?`,
				)
				.bind(input.refereeStableUserId)
				.first<{ found: number }>(),
	)
	if (existing) return { outcome: 'rejected', reason: 'already_attributed' }
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	if (
		!(yield* signedUpWithinLateReferralWindow(
			input.db,
			input.refereeStableUserId,
			now,
		))
	) {
		return { outcome: 'rejected', reason: 'window_closed' }
	}
	if (
		yield* personHasPaidKodyInvoice({
			db: input.db,
			stableUserId: input.refereeStableUserId,
			listPaidInvoices: input.listPaidInvoices,
		})
	) {
		return { outcome: 'rejected', reason: 'already_paid' }
	}
	const attempt = yield* Effect.result(
		d1('referral-program.attributeReferralBeforeFirstPayment.run', () =>
			input.db
				.prepare(
					`INSERT INTO referrals (
					referrer_org_id, referee_stable_user_id, created_at, status
				)
				SELECT ?, ?, ?, 'pending'
				WHERE NOT EXISTS (
					SELECT 1 FROM (${personPaymentOrgsSql}) paid
					WHERE paid.referral_first_paid_at IS NOT NULL
				)`,
				)
				.bind(
					referrer.orgId,
					input.refereeStableUserId,
					now.toISOString(),
					input.refereeStableUserId,
					input.refereeStableUserId,
					input.refereeStableUserId,
				)
				.run(),
		),
	)
	if (attempt._tag === 'Failure') {
		const error = outboundCause(attempt.failure)
		const message = error instanceof Error ? error.message : String(error)
		if (/UNIQUE constraint failed/i.test(message)) {
			return { outcome: 'rejected', reason: 'already_attributed' }
		}
		return yield* Effect.fail(attempt.failure)
	}
	if ((attempt.success.meta?.changes ?? 0) === 0) {
		return { outcome: 'rejected', reason: 'already_paid' }
	}
	return { outcome: 'attributed', referrerHandle: referrer.handle }
})

const signedUpWithinLateReferralWindow = Effect.fn(
	'referral-program.signedUpWithinLateReferralWindow',
)(function* (db: D1Database, stableUserId: string, now: Date) {
	const row = yield* d1(
		'referral-program.signedUpWithinLateReferralWindow.first',
		() =>
			db
				.prepare(
					`SELECT created_at FROM users
			 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(stableUserId)
				.first<{ created_at: string | null }>(),
	)
	const createdAt = row?.created_at?.trim()
	if (!createdAt) return false
	const createdMs = Date.parse(
		createdAt.includes('T') ? createdAt : `${createdAt.replace(' ', 'T')}Z`,
	)
	if (!Number.isFinite(createdMs)) return false
	return now.getTime() < createdMs + lateReferralWindowMs
})

const loadReferredByState = Effect.fn('referral-program.loadReferredByState')(
	function* (input: {
		db: D1Database
		stableUserId: string
		personHasPaid?: () => Promise<boolean>
		now: Date
	}): Effect.fn.Return<ReferredByState, unknown> {
		const row = yield* d1('referral-program.loadReferredByState.first', () =>
			input.db
				.prepare(
					`SELECT r.status, ${referrerHandleSql('r.referrer_org_id')} AS referrer_handle
			 FROM referrals r
			 WHERE r.referee_stable_user_id = ?`,
				)
				.bind(input.stableUserId)
				.first<{ status: string; referrer_handle: string | null }>(),
		)
		if (row) {
			if (row.status !== 'pending' && row.status !== 'rewarded') {
				return { state: 'closed' }
			}
			return {
				state: 'attributed',
				referrerHandle: row.referrer_handle,
				status: row.status,
			}
		}
		if (!input.personHasPaid) return { state: 'closed' }
		if (
			!(yield* signedUpWithinLateReferralWindow(
				input.db,
				input.stableUserId,
				input.now,
			))
		) {
			return { state: 'closed' }
		}
		const attempt = yield* Effect.result(
			outbound(
				'referral-program.loadReferredByState.personHasPaid',
				input.personHasPaid,
				{ timeout: Infinity },
			),
		)
		if (attempt._tag === 'Failure') {
			const error = outboundCause(attempt.failure)
			console.error('referral_referred_by_state_failed', {
				message: error instanceof Error ? error.message : String(error),
			})
			return { state: 'closed' }
		}
		return attempt.success ? { state: 'closed' } : { state: 'open' }
	},
)

const loadParty = Effect.fn('referral-program.loadParty')(function* (
	db: D1Database,
	stableUserId: string,
): Effect.fn.Return<ReferralParty | null, unknown> {
	return yield* d1('referral-program.loadParty.first', () =>
		db
			.prepare(
				`SELECT u.stable_user_id,
			        COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id) AS org_id,
			        u.username, u.email, u.email_verified_at,
			        o.stripe_customer_id,
			        o.referral_standard_credit_expires_at
			 FROM users u
			 LEFT JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)${andLiveDeletedAtSql('o')}
			 WHERE u.stable_user_id = ?${andLiveDeletedAtSql('u')}`,
			)
			.bind(stableUserId)
			.first<ReferralParty>(),
	)
})

const loadReferrerOrg = Effect.fn('referral-program.loadReferrerOrg')(
	function* (
		db: D1Database,
		orgId: string,
	): Effect.fn.Return<ReferrerOrg | null, unknown> {
		const org = yield* d1('referral-program.loadReferrerOrg.first', () =>
			db
				.prepare(
					`SELECT id, stripe_customer_id FROM orgs
			 WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(orgId)
				.first<{ id: string; stripe_customer_id: string | null }>(),
		)
		if (!org?.id) return null
		// The personal-org person counts as owner even without a membership row.
		const members = yield* d1('referral-program.loadReferrerOrg.all', () =>
			db
				.prepare(
					`SELECT u.stable_user_id, m.role, u.email, u.email_verified_at
			 FROM org_memberships m
			 JOIN users u ON u.stable_user_id = m.user_id${andLiveDeletedAtSql('u')}
			 WHERE m.org_id = ?${andLiveDeletedAtSql('m')}
			 UNION
			 SELECT u.stable_user_id, 'owner' AS role, u.email, u.email_verified_at
			 FROM users u
			 WHERE (u.personal_org_id = ?
			     OR (COALESCE(TRIM(u.personal_org_id), '') = '' AND u.stable_user_id = ?))${andLiveDeletedAtSql('u')}`,
				)
				.bind(org.id, org.id, org.id)
				.all<ReferrerOrg['members'][number]>(),
		)
		return {
			org_id: org.id,
			stripe_customer_id: org.stripe_customer_id,
			members: members.results ?? [],
		}
	},
)

function rejectReasonForReferral(
	referrer: ReferrerOrg,
	referee: ReferralParty,
): ReferralRejectReason | null {
	if (
		referrer.org_id === referee.org_id ||
		referrer.members.some(
			(member) => member.stable_user_id === referee.stable_user_id,
		)
	) {
		return 'self_referral'
	}
	const refereeEmail = normalizeEmailForReferralFraud(referee.email)
	if (
		referrer.members.some(
			(member) =>
				member.email &&
				normalizeEmailForReferralFraud(member.email) === refereeEmail,
		)
	) {
		return 'same_email'
	}
	const referrerCustomer = referrer.stripe_customer_id?.trim() || null
	const refereeCustomer = referee.stripe_customer_id?.trim() || null
	if (
		referrerCustomer &&
		refereeCustomer &&
		referrerCustomer === refereeCustomer
	) {
		return 'same_stripe_customer'
	}
	return null
}

function referrerOrgHasVerifiedOwner(referrer: ReferrerOrg) {
	return referrer.members.some(
		(member) => member.role === 'owner' && Boolean(member.email_verified_at),
	)
}

const markRejected = Effect.fn('referral-program.markRejected')(function* (
	db: D1Database,
	referralId: number,
	reason: ReferralRejectReason,
) {
	yield* d1('referral-program.markRejected.run', () =>
		db
			.prepare(
				`UPDATE referrals
			 SET status = 'rejected', reject_reason = ?, rewarded_at = NULL
			 WHERE id = ? AND status IN ${rejectReferralGuard}`,
			)
			.bind(reason, referralId)
			.run(),
	)
})

function stackReferralCreditStatement(input: {
	db: D1Database
	orgId: string
	paidPeriodEndAt: string | null
	referralId: number
	invoiceId: string
	now: Date
}) {
	return input.db
		.prepare(
			`UPDATE orgs
			 SET referral_standard_credit_expires_at = strftime(
			       '%Y-%m-%dT%H:%M:%fZ',
			       max(
			         strftime('%s', ?),
			         COALESCE(strftime('%s', referral_standard_credit_expires_at), 0),
			         COALESCE(strftime('%s', ?), 0)
			       ) + ?,
			       'unixepoch'
			     ),
			     updated_at = ?
			 WHERE id = ?
			   AND deleted_at IS NULL
			   AND EXISTS (
			     SELECT 1 FROM referrals
			     WHERE id = ?
			       AND reward_invoice_id = ?
			       AND credits_granted_at IS NULL
			   )`,
		)
		.bind(
			input.now.toISOString(),
			input.paidPeriodEndAt ?? '1970-01-01T00:00:00.000Z',
			referralStandardCreditDurationMs / 1000,
			utcSqliteTimestamp(input.now),
			input.orgId,
			input.referralId,
			input.invoiceId,
		)
}

export const rewardReferralForPaidInvoice = Effect.fn(
	'referral-program.rewardReferralForPaidInvoice',
)(function* (input: {
	db: D1Database
	refereeStableUserId: string
	invoiceId: string
	invoiceQualifies: boolean
	paidPeriodEndAt?: string | null
	referrerPaidPeriodEndAt?: string | null
	now?: Date
}): Effect.fn.Return<ReferralRewardOutcome, unknown> {
	if (typeof input.db.prepare !== 'function') {
		return { outcome: 'ignored', reason: 'no_pending' }
	}
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const pending = yield* d1(
		'referral-program.rewardReferralForPaidInvoice.first',
		() =>
			input.db
				.prepare(
					`SELECT id, referrer_org_id, referee_stable_user_id, status,
			        reward_invoice_id, held_invoice_id, held_period_end_at,
			        credits_granted_at
			 FROM referrals
			 WHERE referee_stable_user_id = ?`,
				)
				.bind(input.refereeStableUserId)
				.first<PendingReferralRow>(),
	)
	if (!pending) return { outcome: 'ignored', reason: 'no_pending' }
	if (pending.status === 'rewarded' && pending.credits_granted_at) {
		return { outcome: 'already_rewarded' }
	}
	if (pending.status !== 'pending' && pending.status !== 'rewarded') {
		return { outcome: 'ignored', reason: 'no_pending' }
	}
	if (!input.invoiceQualifies) {
		return { outcome: 'ignored', reason: 'invoice_unqualified' }
	}

	const [referrer, referee] = yield* Effect.all(
		[
			loadReferrerOrg(input.db, pending.referrer_org_id),
			loadParty(input.db, pending.referee_stable_user_id),
		],
		{ concurrency: 'unbounded' },
	)
	if (!referrer || !referee) return { outcome: 'ignored', reason: 'no_pending' }

	const reject = rejectReasonForReferral(referrer, referee)
	if (reject) {
		yield* markRejected(input.db, pending.id, reject)
		return { outcome: 'rejected', reason: reject }
	}

	if (!referrerOrgHasVerifiedOwner(referrer) || !referee.email_verified_at) {
		yield* d1('referral-program.rewardReferralForPaidInvoice.run', () =>
			input.db
				.prepare(
					`UPDATE referrals
				 SET held_invoice_id = COALESCE(held_invoice_id, ?),
				     held_period_end_at = COALESCE(held_period_end_at, ?)
				 WHERE id = ? AND status = 'pending'`,
				)
				.bind(input.invoiceId, input.paidPeriodEndAt ?? null, pending.id)
				.run(),
		)
		return { outcome: 'held_unverified' }
	}

	nextState(referralState, pending.status, { type: 'REWARD' })
	const rewardedAt = now.toISOString()
	const invoiceId =
		pending.status === 'rewarded'
			? (pending.reward_invoice_id ?? input.invoiceId)
			: input.invoiceId
	yield* d1('referral-program.rewardReferralForPaidInvoice.batch', () =>
		input.db.batch([
			input.db
				.prepare(
					`UPDATE referrals
				 SET status = 'rewarded',
				     rewarded_at = COALESCE(rewarded_at, ?),
				     reward_invoice_id = COALESCE(reward_invoice_id, ?),
				     held_invoice_id = NULL,
				     held_period_end_at = NULL
				 WHERE id = ? AND (status IN ${rewardReferralGuard} OR (status = 'rewarded' AND credits_granted_at IS NULL))`,
				)
				.bind(rewardedAt, invoiceId, pending.id),
			stackReferralCreditStatement({
				db: input.db,
				orgId: referrer.org_id,
				paidPeriodEndAt: input.referrerPaidPeriodEndAt ?? null,
				referralId: pending.id,
				invoiceId,
				now,
			}),
			stackReferralCreditStatement({
				db: input.db,
				orgId: referee.org_id,
				paidPeriodEndAt: input.paidPeriodEndAt ?? null,
				referralId: pending.id,
				invoiceId,
				now,
			}),
			input.db
				.prepare(
					`UPDATE referrals
				 SET credits_granted_at = ?
				 WHERE id = ? AND status = 'rewarded' AND credits_granted_at IS NULL`,
				)
				.bind(rewardedAt, pending.id),
		]),
	)
	const granted = yield* d1(
		'referral-program.rewardReferralForPaidInvoice.first',
		() =>
			input.db
				.prepare(
					`SELECT credits_granted_at, reward_invoice_id
			 FROM referrals WHERE id = ?`,
				)
				.bind(pending.id)
				.first<{
					credits_granted_at: string | null
					reward_invoice_id: string | null
				}>(),
	)
	if (
		granted?.credits_granted_at &&
		granted.reward_invoice_id !== input.invoiceId
	) {
		return { outcome: 'already_rewarded' }
	}
	if (!granted?.credits_granted_at) {
		return { outcome: 'already_rewarded' }
	}
	return { outcome: 'rewarded' }
})

export const maybeRewardHeldReferralAfterEmailVerified = Effect.fn(
	'referral-program.maybeRewardHeldReferralAfterEmailVerified',
)(function* (input: {
	db: D1Database
	stableUserId: string
	referrerPaidPeriodEndAt?: string | null
	resolveReferrerPaidPeriodEnd?: (
		referrerOrgId: string,
	) => Promise<string | null>
	now?: Date
}): Effect.fn.Return<
	ReferralRewardOutcome | { outcome: 'ignored'; reason: 'no_held' },
	unknown
> {
	if (typeof input.db.prepare !== 'function') {
		return { outcome: 'ignored', reason: 'no_held' }
	}
	const held = yield* d1(
		'referral-program.maybeRewardHeldReferralAfterEmailVerified.all',
		() =>
			input.db
				.prepare(
					`SELECT id, referrer_org_id, referee_stable_user_id, status,
			        reward_invoice_id, held_invoice_id, held_period_end_at,
			        credits_granted_at
			 FROM referrals
			 WHERE (
			     referee_stable_user_id = ?
			     OR referrer_org_id IN (
			       SELECT COALESCE(NULLIF(TRIM(personal_org_id), ''), stable_user_id)
			       FROM users WHERE stable_user_id = ?
			       UNION
			       SELECT org_id FROM org_memberships
			       WHERE user_id = ? AND role = 'owner' AND deleted_at IS NULL
			     )
			   )
			   AND status = 'pending'
			   AND held_invoice_id IS NOT NULL
			 ORDER BY created_at ASC`,
				)
				.bind(input.stableUserId, input.stableUserId, input.stableUserId)
				.all<PendingReferralRow>(),
	)
	const rows = held.results ?? []
	if (rows.length === 0) {
		return { outcome: 'ignored', reason: 'no_held' }
	}
	let last: ReferralRewardOutcome = { outcome: 'ignored', reason: 'no_pending' }
	for (const pending of rows) {
		if (!pending.held_invoice_id) continue
		let referrerPaidPeriodEndAt = input.referrerPaidPeriodEndAt ?? null
		const resolve = input.resolveReferrerPaidPeriodEnd
		if (resolve) {
			const attempt = yield* Effect.result(
				outbound(
					'referral-program.maybeRewardHeldReferralAfterEmailVerified.resolveReferrerPaidPeriodEnd',
					() => resolve(pending.referrer_org_id),
					{ timeout: Infinity },
				),
			)
			if (attempt._tag === 'Failure') {
				console.warn(
					'referral-held-referrer-period-end-failed',
					outboundCause(attempt.failure),
				)
				continue
			}
			referrerPaidPeriodEndAt = attempt.success
		}
		last = yield* rewardReferralForPaidInvoice({
			db: input.db,
			refereeStableUserId: pending.referee_stable_user_id,
			invoiceId: pending.held_invoice_id,
			invoiceQualifies: true,
			paidPeriodEndAt: pending.held_period_end_at,
			referrerPaidPeriodEndAt,
			now: input.now,
		})
	}
	return last
})

export const loadReferralProgramSummary = Effect.fn(
	'referral-program.loadReferralProgramSummary',
)(function* (input: {
	db: D1Database
	/** The org this link credits: a personal org or a team org. */
	orgId: string
	/** Username for a personal org, slug for a team org. */
	handle: string
	origin: string
	/**
	 * The person viewing their own personal billing. Omit for team orgs, where
	 * "Referred by" does not apply (state `closed`).
	 */
	referee?: {
		stableUserId: string
		/** Omit to hide the "Referred by" entry (state `closed` unless attributed). */
		personHasPaid?: () => Promise<boolean>
	}
	now?: Date
}): Effect.fn.Return<ReferralProgramSummary, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const creditRow = yield* d1(
		'referral-program.loadReferralProgramSummary.first',
		() =>
			input.db
				.prepare(
					`SELECT referral_standard_credit_expires_at
			 FROM orgs
			 WHERE id = ? AND deleted_at IS NULL`,
				)
				.bind(input.orgId)
				.first<{ referral_standard_credit_expires_at: string | null }>(),
	)
	const creditExpiresAt =
		creditRow?.referral_standard_credit_expires_at?.trim() || null
	const [rows, counts, referredBy] = yield* Effect.all(
		[
			d1('referral-program.loadReferralProgramSummary.all', () =>
				input.db
					.prepare(
						`SELECT r.status, r.created_at, r.rewarded_at, u.username AS referee_username
				 FROM referrals r
				 LEFT JOIN users u
					ON u.stable_user_id = r.referee_stable_user_id
					AND u.deleted_at IS NULL
				 WHERE r.referrer_org_id = ?
				   AND r.status IN ('pending', 'rewarded')
				 ORDER BY r.created_at DESC LIMIT 50`,
					)
					.bind(input.orgId)
					.all<{
						status: string
						created_at: string
						rewarded_at: string | null
						referee_username: string | null
					}>(),
			),
			d1('referral-program.loadReferralProgramSummary.all', () =>
				input.db
					.prepare(
						`SELECT status, COUNT(*) AS total
				 FROM referrals
				 WHERE referrer_org_id = ?
				   AND status IN ('pending', 'rewarded')
				 GROUP BY status`,
					)
					.bind(input.orgId)
					.all<{ status: string; total: number }>(),
			),
			input.referee
				? loadReferredByState({
						db: input.db,
						stableUserId: input.referee.stableUserId,
						personHasPaid: input.referee.personHasPaid,
						now,
					})
				: Effect.succeed({ state: 'closed' } satisfies ReferredByState),
		],
		{ concurrency: 'unbounded' },
	)
	const referrals: Array<ReferralProgramListItem> = (rows.results ?? []).map(
		(row) => ({
			refereeUsername: row.referee_username,
			status:
				parseState(referralState, row.status) === 'rewarded'
					? 'rewarded'
					: 'pending',
			createdAt: row.created_at,
			rewardedAt: row.rewarded_at,
		}),
	)
	const countFor = (status: string) => {
		const total = counts.results?.find((row) => row.status === status)?.total
		const parsed = typeof total === 'number' ? total : Number(total)
		return Number.isFinite(parsed) ? parsed : 0
	}
	const sharePath = referralSharePath(input.handle)
	return {
		sharePath,
		shareUrl: new URL(sharePath, input.origin).toString(),
		rewardedCount: countFor('rewarded'),
		pendingCount: countFor('pending'),
		creditExpiresAt,
		creditActive: isReferralStandardCreditActive(creditExpiresAt, now),
		referrals,
		referredBy,
	}
})

export function laterStandardOverlayExpiry(
	giftExpiresAt: string | null | undefined,
	referralExpiresAt: string | null | undefined,
): string | null {
	return laterIsoTimestamp(giftExpiresAt, referralExpiresAt)
}
