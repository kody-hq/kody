import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { nextState } from '@kody-internal/shared/state-machine.ts'
import { emailClaimState, type EmailClaimStatus } from './email-claim-state.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import {
	mintPersonId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export type { EmailClaimStatus } from './email-claim-state.ts'

export type ActiveEmailClaim = {
	userId: number
	email: string
	status: EmailClaimStatus
	claimedAt: string
	releasedAt: string | null
}

export type FormerEmailClaim = {
	email: string
	claimedAt: string
}

export type AllocateSignupIdentityResult =
	| { ok: true; stableUserId: PersonId }
	| { ok: false; reason: 'current_email' | 'former_email_claimed' }

export type ReleasableEmailClaimResult =
	| { ok: true; email: string }
	| {
			ok: false
			reason: 'current_email' | 'not_claimed' | 'already_released'
	  }

export const findActiveEmailClaim = Effect.fn(
	'email-claims.findActiveEmailClaim',
)(function* (
	db: D1Database,
	email: string,
): Effect.fn.Return<ActiveEmailClaim | null, unknown> {
	const normalized = normalizeEmail(email)
	if (!normalized) return null
	const row = yield* d1('email-claims.findActiveEmailClaim.first', () =>
		db
			.prepare(
				`SELECT user_id, email, status, claimed_at, released_at
			 FROM user_email_claims
			 WHERE email = ? AND status = 'claimed'`,
			)
			.bind(normalized)
			.first<{
				user_id: number
				email: string
				status: EmailClaimStatus
				claimed_at: string
				released_at: string | null
			}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null
	return {
		userId: row.user_id,
		email: row.email,
		status: row.status,
		claimedAt: row.claimed_at,
		releasedAt: row.released_at,
	}
})

export const listFormerEmailClaims = Effect.fn(
	'email-claims.listFormerEmailClaims',
)(function* (
	db: D1Database,
	input: { userId: number; currentEmail: string },
): Effect.fn.Return<Array<FormerEmailClaim>, unknown> {
	const currentEmail = normalizeEmail(input.currentEmail)
	const rows = yield* d1('email-claims.listFormerEmailClaims.all', () =>
		db
			.prepare(
				`SELECT email, claimed_at
			 FROM user_email_claims
			 WHERE user_id = ? AND status = 'claimed' AND email != ?
			 ORDER BY claimed_at ASC, email ASC`,
			)
			.bind(input.userId, currentEmail)
			.all<{ email: string; claimed_at: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({
		email: row.email,
		claimedAt: row.claimed_at,
	}))
})

/**
 * True when another account currently uses this address as login or holds an
 * active former-email claim.
 */
export const isEmailReservedForOtherAccount = Effect.fn(
	'email-claims.isEmailReservedForOtherAccount',
)(function* (db: D1Database, email: string, exceptUserId?: number) {
	const normalized = normalizeEmail(email)
	if (!normalized) return false

	const currentOwner = yield* d1(
		'email-claims.isEmailReservedForOtherAccount.first',
		() =>
			db
				.prepare(`SELECT id FROM users WHERE email = ?${andLiveDeletedAtSql()}`)
				.bind(normalized)
				.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (currentOwner && currentOwner.id !== exceptUserId) return true

	const active = yield* findActiveEmailClaim(db, normalized)
	return Boolean(active && active.userId !== exceptUserId)
})

export const resolveReleasableEmailClaim = Effect.fn(
	'email-claims.resolveReleasableEmailClaim',
)(function* (input: {
	db: D1Database
	userId: number
	currentEmail: string
	email: string
}): Effect.fn.Return<ReleasableEmailClaimResult, unknown> {
	const email = normalizeEmail(input.email)
	if (!email) return { ok: false, reason: 'not_claimed' }
	if (email === normalizeEmail(input.currentEmail)) {
		return { ok: false, reason: 'current_email' }
	}

	const active = yield* findActiveEmailClaim(input.db, email)
	if (active) {
		if (active.userId !== input.userId) {
			return { ok: false, reason: 'not_claimed' }
		}
		return { ok: true, email }
	}

	const ownReleased = yield* d1(
		'email-claims.resolveReleasableEmailClaim.first',
		() =>
			input.db
				.prepare(
					`SELECT 1 AS present
			 FROM user_email_claims
			 WHERE user_id = ? AND email = ? AND status = 'released'`,
				)
				.bind(input.userId, email)
				.first<{ present: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (ownReleased) return { ok: false, reason: 'already_released' }
	return { ok: false, reason: 'not_claimed' }
})

export const claimAccountEmail = Effect.fn('email-claims.claimAccountEmail')(
	function* (
		db: D1Database,
		input: { userId: number; email: string; now?: Date },
	) {
		const email = normalizeEmail(input.email)
		if (!email) {
			return yield* Effect.fail(new Error('Email is required to claim.'))
		}
		const now = (
			input.now ?? new Date(yield* Clock.currentTimeMillis)
		).toISOString()
		const existing = yield* d1('email-claims.claimAccountEmail.first', () =>
			db
				.prepare(
					`SELECT id, user_id, status
			 FROM user_email_claims
			 WHERE user_id = ? AND email = ?`,
				)
				.bind(input.userId, email)
				.first<{ id: number; user_id: number; status: EmailClaimStatus }>(),
		).pipe(Effect.mapError(outboundCause))

		if (existing) {
			if (existing.status === 'claimed') return
			nextState(emailClaimState, existing.status, { type: 'CLAIM' })
			yield* d1('email-claims.claimAccountEmail.run', () =>
				db
					.prepare(
						`UPDATE user_email_claims
				 SET status = 'claimed',
				     claimed_at = ?,
				     released_at = NULL,
				     updated_at = ?
				 WHERE id = ?`,
					)
					.bind(now, now, existing.id)
					.run(),
			).pipe(Effect.mapError(outboundCause))
			return
		}

		yield* Effect.gen(function* () {
			yield* d1('email-claims.claimAccountEmail.run', () =>
				db
					.prepare(
						`INSERT INTO user_email_claims (user_id, email, status, claimed_at, updated_at)
				 VALUES (?, ?, 'claimed', ?, ?)`,
					)
					.bind(input.userId, email, now, now)
					.run(),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause2) =>
				Cause.hasInterrupts(cause2)
					? Effect.failCause(cause2)
					: Effect.gen(function* () {
							const error = Cause.squash(cause2)
							if (getUniqueConstraintField(error) === 'email') {
								return yield* Effect.fail(new EmailClaimConflictError(email))
							}
							return yield* Effect.fail(error)
						}),
			),
		)
	},
)

export const releaseAccountEmailClaim = Effect.fn(
	'email-claims.releaseAccountEmailClaim',
)(function* (
	db: D1Database,
	input: { userId: number; email: string; now?: Date },
) {
	const email = normalizeEmail(input.email)
	if (!email) {
		return yield* Effect.fail(new Error('Email is required to release.'))
	}
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	const existing = yield* d1(
		'email-claims.releaseAccountEmailClaim.first',
		() =>
			db
				.prepare(
					`SELECT id, status
			 FROM user_email_claims
			 WHERE user_id = ? AND email = ?`,
				)
				.bind(input.userId, email)
				.first<{ id: number; status: EmailClaimStatus }>(),
	).pipe(Effect.mapError(outboundCause))

	if (existing) {
		if (existing.status === 'released') return
		nextState(emailClaimState, existing.status, { type: 'RELEASE' })
		yield* d1('email-claims.releaseAccountEmailClaim.run', () =>
			db
				.prepare(
					`UPDATE user_email_claims
				 SET status = 'released',
				     released_at = ?,
				     updated_at = ?
				 WHERE id = ?`,
				)
				.bind(now, now, existing.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return
	}

	yield* d1('email-claims.releaseAccountEmailClaim.run', () =>
		db
			.prepare(
				`INSERT INTO user_email_claims (
				user_id, email, status, claimed_at, released_at, updated_at
			 ) VALUES (?, ?, 'released', ?, ?, ?)`,
			)
			.bind(input.userId, email, now, now, now)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const countRecentEmailClaimReleases = Effect.fn(
	'email-claims.countRecentEmailClaimReleases',
)(function* (
	db: D1Database,
	input: { userId: number; windowSeconds: number; now?: Date },
) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const since = new Date(
		now.getTime() - input.windowSeconds * 1000,
	).toISOString()
	const row = yield* d1(
		'email-claims.countRecentEmailClaimReleases.first',
		() =>
			db
				.prepare(
					`SELECT COUNT(*) AS count
			 FROM user_email_claims
			 WHERE user_id = ? AND status = 'released' AND released_at >= ?`,
				)
				.bind(input.userId, since)
				.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.count ?? 0
})

export const allocateSignupIdentity = Effect.fn(
	'email-claims.allocateSignupIdentity',
)(function* (
	db: D1Database,
	email: string,
): Effect.fn.Return<AllocateSignupIdentityResult, unknown> {
	const normalized = normalizeEmail(email)
	if (!normalized) return { ok: false, reason: 'current_email' }

	const currentOwner = yield* d1(
		'email-claims.allocateSignupIdentity.first',
		() =>
			db
				.prepare(`SELECT id FROM users WHERE email = ?${andLiveDeletedAtSql()}`)
				.bind(normalized)
				.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (currentOwner) return { ok: false, reason: 'current_email' }

	if (yield* isEmailReservedForOtherAccount(db, normalized)) {
		return { ok: false, reason: 'former_email_claimed' }
	}
	return { ok: true, stableUserId: mintPersonId() }
})

export class EmailClaimConflictError extends Error {
	readonly email: string

	constructor(email: string) {
		super('Email claim is already held by another account.')
		this.name = 'EmailClaimConflictError'
		this.email = email
	}
}
