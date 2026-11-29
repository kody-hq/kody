import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import {
	d1 as callD1,
	outboundCause,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	type AppDatabase,
	passwordResetsTable,
	usersTable,
} from '#worker/db.ts'
import { utcSqliteTimestamp } from '@kody-internal/shared/date-keys.ts'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import {
	type OAuthGrantHelpers,
	revokeAllOAuthGrantsForUser,
} from '#worker/oauth-grants.ts'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import { deleteMcpEventSubscriptionsForUser } from '#mcp/events/subscriptions-repo.ts'
import { AccountDeletionInProgressError } from '#worker/account/deletion-state.ts'
import {
	type ClearedAccountFactors,
	clearSecondFactorsAndConnections,
} from '#app/clear-account-factors.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export type { ClearedAccountFactors }

export type ApplyPasswordChangeResult =
	| { ok: true; changedAtMs: number; cleared: ClearedAccountFactors | null }
	| {
			ok: false
			reason: 'oauth_provider_unavailable'
			stamped: false
	  }
	| {
			ok: false
			reason: 'oauth_grant_revoke_failed'
			stamped: boolean
			detail: string
			changedAtMs?: number
	  }

type ApplyPasswordChangeCredential =
	| { password: string; unusablePasswordHash?: undefined }
	| { unusablePasswordHash: string; password?: undefined }

/**
 * Stamp a new password hash, revoke MCP grants around the stamp, and drop
 * outstanding reset tokens and pending email changes. Callers map the result
 * onto HTTP + audit events.
 *
 * Reset tokens stay until both revoke passes succeed so a retry remains
 * safe. `changedAtMs` is millisecond-precision so a freshly issued session
 * cookie can postdate `password_changed_at`.
 *
 * Password-reset confirmation passes `clearSecondFactorsAndConnections` so
 * attacker-added TOTP, passkeys, and linked providers cannot survive the
 * new password. Signed-in password change leaves those factors in place.
 */
export const applyPasswordChange = Effect.fn(
	'apply-password-change.applyPasswordChange',
)(function* (
	input: {
		db: AppDatabase
		d1: D1Database
		helpers: OAuthGrantHelpers | undefined
		userId: number
		stableUserId: OwnerId
		clearSecondFactorsAndConnections?: boolean
		/** Stamp with `AND deleting_at IS NULL` and throw if the fence landed. */
		requireWritableAccount?: boolean
	} & ApplyPasswordChangeCredential,
): Effect.fn.Return<ApplyPasswordChangeResult, unknown> {
	if (!input.helpers) {
		return { ok: false, reason: 'oauth_provider_unavailable', stamped: false }
	}

	const helpers = input.helpers
	const revoke = Effect.fn('apply-password-change.revoke')(
		function* (): Effect.fn.Return<string | null, unknown> {
			return yield* Effect.gen(function* () {
				yield* legacy('apply-password-change.revokeAllOAuthGrantsForUser', () =>
					revokeAllOAuthGrantsForUser({
						helpers,
						userId: input.stableUserId,
					}),
				)
				yield* legacy(
					'apply-password-change.deleteMcpEventSubscriptionsForUser',
					() =>
						deleteMcpEventSubscriptionsForUser({
							db: input.d1,
							userId: input.stableUserId,
						}),
				)
				return null
			}).pipe(
				Effect.catchCause((caughtCause) =>
					Effect.sync(() => {
						const error = Cause.squash(caughtCause)

						return error instanceof Error
							? error.message
							: 'oauth_grant_revoke_failed'
					}),
				),
			)
		},
	)

	// Revoke before stamping so a failed listing/revoke cannot leave refresh
	// tokens alive after the user thinks lockout succeeded.
	const beforeStampFailure = yield* revoke()
	if (beforeStampFailure) {
		return {
			ok: false,
			reason: 'oauth_grant_revoke_failed',
			stamped: false,
			detail: beforeStampFailure,
		}
	}

	// Hash before touching account state: PBKDF2 is slow by design, and any
	// time spent between the timestamp and the row write is a window where a
	// login could mint a cookie that postdates the stamp.
	const passwordHash = yield* resolvePasswordHash(input)

	// Clear second factors and linked providers before the stamp: a passkey or
	// provider sign-in that completes after `password_changed_at` would mint a
	// cookie that postdates it and survives the lockout. A failure here leaves
	// the account unstamped and the reset token intact so the caller can retry.
	const clearedBeforeStamp = input.clearSecondFactorsAndConnections
		? yield* clearSecondFactorsAndConnections(input.d1, input.userId)
		: null

	const changedAtMs = yield* Clock.currentTimeMillis
	const changedAt = new Date(changedAtMs).toISOString()
	const updatedAt = utcSqliteTimestamp()
	if (input.requireWritableAccount) {
		const stamped = yield* callD1('apply-password-change.run', () =>
			input.d1
				.prepare(
					`UPDATE users
				 SET password_hash = ?, password_changed_at = ?, updated_at = ?
				 WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(passwordHash, changedAt, updatedAt, input.userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((stamped.meta.changes ?? 0) !== 1) {
			return yield* Effect.fail(new AccountDeletionInProgressError())
		}
	} else {
		yield* outbound(
			'apply-password-change.update',
			() =>
				input.db.update(usersTable, input.userId, {
					password_hash: passwordHash,
					password_changed_at: changedAt,
					updated_at: updatedAt,
				}),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
	}

	// Invalidate immediately after the stamp so same-isolate package-app
	// sessions issued before password_changed_at fail closed even if a later
	// revoke or factor sweep returns stamped:true with ok:false.
	invalidatePackageAppOwnerCache({ stableUserId: input.stableUserId })

	// Stamp, then revoke again so a grant created in that window is still
	// collected.
	const afterStampFailure = yield* revoke()
	if (afterStampFailure) {
		return {
			ok: false,
			reason: 'oauth_grant_revoke_failed',
			stamped: true,
			detail: afterStampFailure,
			changedAtMs,
		}
	}

	// Same double-pass for factors: a still-live session could have enrolled a
	// passkey or TOTP between the first sweep and the stamp.
	const clearedAfterStamp = input.clearSecondFactorsAndConnections
		? yield* clearSecondFactorsAndConnections(input.d1, input.userId)
		: null
	const cleared =
		clearedBeforeStamp && clearedAfterStamp
			? {
					twoFactorRows:
						clearedBeforeStamp.twoFactorRows + clearedAfterStamp.twoFactorRows,
					passkeys: clearedBeforeStamp.passkeys + clearedAfterStamp.passkeys,
					oauthConnections:
						clearedBeforeStamp.oauthConnections +
						clearedAfterStamp.oauthConnections,
				}
			: clearedBeforeStamp

	// An email change started before the password change (possibly by whoever
	// the change locks out) must not complete after it.
	yield* callD1('apply-password-change.run', () =>
		input.d1
			.prepare(`DELETE FROM pending_email_changes WHERE user_id = ?`)
			.bind(input.userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	// Reset tokens go last so every earlier step can be retried with the same
	// token if it fails.
	yield* outbound(
		'apply-password-change.deleteMany',
		() =>
			input.db.deleteMany(passwordResetsTable, {
				where: { user_id: input.userId },
			}),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))

	return { ok: true, changedAtMs, cleared }
})

const resolvePasswordHash = Effect.fn(
	'apply-password-change.resolvePasswordHash',
)(function* (input: ApplyPasswordChangeCredential) {
	if (input.unusablePasswordHash !== undefined) {
		return input.unusablePasswordHash
	}
	return yield* legacy('apply-password-change.createPasswordHash', () =>
		createPasswordHash(input.password),
	)
})
