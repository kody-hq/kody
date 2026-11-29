import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/** Teams P6 org billing helpers (seats, free-org cap, budgets). */
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	isPaidPlan,
	parsePlanName,
	parseStripePlanName,
	planNames,
	resolveEffectivePlan,
} from '#universal/plans.ts'

export const MAX_FREE_ORGS_PER_USER = 2

export const SEAT_ROLES = ['owner', 'admin', 'member'] as const

export type OrgSeatRole = (typeof SEAT_ROLES)[number]

export function isPaidOrg(plan: string): boolean {
	return plan !== 'free'
}

/**
 * Effective plan is the higher of the manual grant and Stripe plan; temporary
 * promo/gift overlays are deliberately excluded because they are not subscriptions.
 */
export function isPaidOrgBilling(row: {
	plan: string | null
	stripe_plan: string | null
}): boolean {
	return isPaidPlan(
		resolveEffectivePlan(parsePlanName(row.plan) ?? 'free', row.stripe_plan),
	)
}

const paidStripePlanNames = planNames.filter(
	(name) => name !== 'free' && parseStripePlanName(name) !== null,
)

/** See {@link isPaidOrgBilling} for effective-plan semantics. */
export function effectiveFreeOrgSql(alias: string): string {
	const paidStripePlans = paidStripePlanNames
		.map((name) => `'${name}'`)
		.join(', ')
	return `(${alias}.plan = 'free' AND (${alias}.stripe_plan IS NULL OR ${alias}.stripe_plan NOT IN (${paidStripePlans})))`
}

/** Stripe customer for org-scoped checkout (team org row, else personal user). */
export const readOrgStripeCustomerId = Effect.fn(
	'orgs/billing.readOrgStripeCustomerId',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<string | null, unknown> {
	const org = yield* d1('orgs/billing.readOrgStripeCustomerId.first', () =>
		db
			.prepare(
				`SELECT stripe_customer_id FROM orgs WHERE id = ? AND deleted_at IS NULL`,
			)
			.bind(orgId)
			.first<{ stripe_customer_id: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	return org?.stripe_customer_id?.trim() || null
})

export class FreeOrgLimitError extends Error {
	override name = 'FreeOrgLimitError'

	constructor(message: string) {
		super(message)
	}
}

export const FREE_ORG_LIMIT_MESSAGE =
	'You already own 2 free organizations. Make one paid or delete one before creating or accepting ownership of another free org.'

/**
 * Count live owner/member memberships (seats). Billing-only and deleted rows
 * are excluded.
 */
export const countLiveSeats = Effect.fn('orgs/billing.countLiveSeats')(
	function* (db: D1Database, orgId: string): Effect.fn.Return<number, unknown> {
		const row = yield* d1('orgs/billing.countLiveSeats.first', () =>
			db
				.prepare(
					`SELECT COUNT(*) AS count
			 FROM org_memberships m
			 INNER JOIN users u
			   ON u.stable_user_id = m.user_id
			  AND u.deleted_at IS NULL
			 WHERE m.org_id = ?
			   AND m.role IN ('owner', 'admin', 'member')
			   AND m.deleted_at IS NULL`,
				)
				.bind(orgId)
				.first<{ count: number }>(),
		).pipe(Effect.mapError(outboundCause))
		return row?.count ?? 0
	},
)

/**
 * Admin seat comp (`orgs.comped_seats`). A manual paid plan grant with a
 * whole-number cap covers that many live seats; NULL covers every seat. The
 * cap binds only while the manual grant is paid and there is no paid Stripe
 * plan. Stripe billing follows the subscription's own terms.
 */
export class CompedSeatLimitError extends Error {
	override name = 'CompedSeatLimitError'

	constructor(compedSeats: number) {
		super(compedSeatLimitMessage(compedSeats))
	}
}

export function compedSeatLimitMessage(compedSeats: number): string {
	const seats =
		compedSeats === 1
			? '1 complimentary seat'
			: `${compedSeats} complimentary seats`
	return `This organization has used all ${seats}. An Owner or Admin can remove a member or move one to the Billing role to free a seat, or email support@kody.codes to ask for more seats.`
}

/**
 * SQL predicate on the org row aliased `alias`: true when the comped seat
 * cap applies and every comped seat is taken. Seat-adding membership writes
 * append `AND NOT (...)` so the check and the write are one statement.
 */
export function compedSeatCapFullSql(alias: string): string {
	return `(${alias}.comped_seats IS NOT NULL
		AND ${alias}.plan <> 'free'
		AND (${alias}.stripe_plan IS NULL OR ${alias}.stripe_plan NOT IN (${paidStripePlanNames.map((name) => `'${name}'`).join(', ')}))
		AND (
			SELECT COUNT(*)
			FROM org_memberships seat_m
			INNER JOIN users seat_u
			  ON seat_u.stable_user_id = seat_m.user_id
			 AND seat_u.deleted_at IS NULL
			WHERE seat_m.org_id = ${alias}.id
			  AND seat_m.role IN ('owner', 'admin', 'member')
			  AND seat_m.deleted_at IS NULL
		) >= ${alias}.comped_seats)`
}

/** The org's comped seat cap when it is full, else null. */
export const readFullCompedSeatCap = Effect.fn(
	'orgs/billing.readFullCompedSeatCap',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<number | null, unknown> {
	const row = yield* d1('orgs/billing.readFullCompedSeatCap.first', () =>
		db
			.prepare(
				`SELECT o.comped_seats AS comped_seats
			 FROM orgs o
			 WHERE o.id = ? AND o.deleted_at IS NULL AND ${compedSeatCapFullSql('o')}`,
			)
			.bind(orgId)
			.first<{ comped_seats: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row ? row.comped_seats : null
})

/**
 * Refuse a new seat (invite or join) when the comp is full. A person who is
 * already a live member keeps their row as is, so they take no new seat.
 */
export const assertCompedSeatAvailable = Effect.fn(
	'orgs/billing.assertCompedSeatAvailable',
)(function* (
	db: D1Database,
	orgId: string,
	joiningUserId?: string,
): Effect.fn.Return<void, unknown> {
	if (joiningUserId) {
		const live = yield* d1('orgs/billing.assertCompedSeatAvailable.first', () =>
			db
				.prepare(
					`SELECT 1 AS ok FROM org_memberships
				 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(orgId, joiningUserId)
				.first<{ ok: number }>(),
		).pipe(Effect.mapError(outboundCause))
		if (live) return undefined
	}
	const cap = yield* readFullCompedSeatCap(db, orgId)
	if (cap !== null) return yield* Effect.fail(new CompedSeatLimitError(cap))
})

/** User ids for live owners and billing-role members (invoice recipients). */
export const listOrgBillingRecipientUserIds = Effect.fn(
	'orgs/billing.listOrgBillingRecipientUserIds',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<Array<string>, unknown> {
	const { results } = yield* d1(
		'orgs/billing.listOrgBillingRecipientUserIds.all',
		() =>
			db
				.prepare(
					`SELECT user_id
			 FROM org_memberships
			 WHERE org_id = ?
			   AND role IN ('owner', 'billing')
			   AND deleted_at IS NULL`,
				)
				.bind(orgId)
				.all<{ user_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return results.map((row) => row.user_id)
})

/** Free orgs this user owns (live owner membership, org not deleted). */
export const countLiveFreeOwnedOrgs = Effect.fn(
	'orgs/billing.countLiveFreeOwnedOrgs',
)(function* (
	db: D1Database,
	userId: string,
): Effect.fn.Return<number, unknown> {
	const row = yield* d1('orgs/billing.countLiveFreeOwnedOrgs.first', () =>
		db
			.prepare(`SELECT (${liveFreeOwnedOrgCountSql}) AS count`)
			.bind(userId)
			.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.count ?? 0
})

/**
 * Scalar subquery: free orgs the bound user (one `?`) owns live. Shared by
 * the count above and the guarded insert in createOrg so the cap has one
 * definition.
 */
export const liveFreeOwnedOrgCountSql = `SELECT COUNT(*)
	 FROM orgs o
	 INNER JOIN org_memberships m
	   ON m.org_id = o.id
	  AND m.user_id = ?
	  AND m.role = 'owner'
	  AND m.deleted_at IS NULL
	 WHERE ${effectiveFreeOrgSql('o')}
	   AND o.deleted_at IS NULL`

export const assertCanOwnAnotherFreeOrg = Effect.fn(
	'orgs/billing.assertCanOwnAnotherFreeOrg',
)(function* (db: D1Database, userId: string): Effect.fn.Return<void, unknown> {
	const count = yield* countLiveFreeOwnedOrgs(db, userId)
	if (count >= MAX_FREE_ORGS_PER_USER) {
		return yield* Effect.fail(new FreeOrgLimitError(FREE_ORG_LIMIT_MESSAGE))
	}
})

/**
 * Before granting live Owner on a free org, enforce the two-free-org cap.
 * Skips when the org is paid or the user already owns it.
 */
export const assertCanAcceptFreeOrgOwnership = Effect.fn(
	'orgs/billing.assertCanAcceptFreeOrgOwnership',
)(function* (input: {
	db: D1Database
	orgId: string
	userId: string
}): Effect.fn.Return<void, unknown> {
	const org = yield* d1(
		'orgs/billing.assertCanAcceptFreeOrgOwnership.first',
		() =>
			input.db
				.prepare(
					`SELECT plan, stripe_plan FROM orgs WHERE id = ? AND deleted_at IS NULL`,
				)
				.bind(input.orgId)
				.first<{ plan: string; stripe_plan: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!org || isPaidOrgBilling(org)) {
		return undefined
	}
	const existingOwner = yield* d1(
		'orgs/billing.assertCanAcceptFreeOrgOwnership.first',
		() =>
			input.db
				.prepare(
					`SELECT 1 AS ok FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND role = 'owner' AND deleted_at IS NULL`,
				)
				.bind(input.orgId, input.userId)
				.first<{ ok: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (existingOwner) {
		return undefined
	}
	yield* assertCanOwnAnotherFreeOrg(input.db, input.userId)
})

export function resolveEffectiveUserBudgetMicroUsd(input: {
	individualBudget: number | null | undefined
	orgDefaultBudget: number | null | undefined
}): number | null {
	if (input.individualBudget != null) {
		return input.individualBudget
	}
	if (input.orgDefaultBudget != null) {
		return input.orgDefaultBudget
	}
	return null
}

export const readOrgBudgetSettings = Effect.fn(
	'orgs/billing.readOrgBudgetSettings',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<
	{
		defaultUserBudgetMicroUsd: number | null
		automationBudgetMicroUsd: number | null
	},
	unknown
> {
	const row = yield* d1('orgs/billing.readOrgBudgetSettings.first', () =>
		db
			.prepare(
				`SELECT default_user_budget_micro_usd, automation_budget_micro_usd
			 FROM orgs
			 WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(orgId)
			.first<{
				default_user_budget_micro_usd: number | null
				automation_budget_micro_usd: number | null
			}>(),
	).pipe(Effect.mapError(outboundCause))
	return {
		defaultUserBudgetMicroUsd: row?.default_user_budget_micro_usd ?? null,
		automationBudgetMicroUsd: row?.automation_budget_micro_usd ?? null,
	}
})

export const readUserBudgetMicroUsd = Effect.fn(
	'orgs/billing.readUserBudgetMicroUsd',
)(function* (
	db: D1Database,
	orgId: string,
	userId: string,
): Effect.fn.Return<number | null, unknown> {
	const row = yield* d1('orgs/billing.readUserBudgetMicroUsd.first', () =>
		db
			.prepare(
				`SELECT monthly_budget_micro_usd
			 FROM org_user_budgets
			 WHERE org_id = ?
			   AND user_id = ?
			   AND deleted_at IS NULL`,
			)
			.bind(orgId, userId)
			.first<{ monthly_budget_micro_usd: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.monthly_budget_micro_usd ?? null
})
