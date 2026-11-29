import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { utcSqliteTimestamp } from '@kody-internal/shared/date-keys.ts'
import {
	loadAdminUserByTarget,
	loadAdminUserRowByStableUserId,
	type AdminUserListItem,
	type AdminUserTarget,
} from '#worker/admin/users-data.ts'
import {
	AccountDeletionInProgressError,
	assertAccountWritableDb,
} from '#worker/account/deletion-state.ts'
import { clearUserEmailVerificationDelivery } from '#worker/email/verification-delivery.ts'
import {
	buildEmailVerificationUrl,
	deleteEmailVerificationsForUser,
	insertEmailVerificationToken,
	retireOtherEmailVerificationTokens,
} from './email-verification-tokens.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export class AdminEmailVerificationError extends Error {
	readonly code: 'not_found' | 'already_verified'

	constructor(code: 'not_found' | 'already_verified', message: string) {
		super(message)
		this.name = 'AdminEmailVerificationError'
		this.code = code
	}
}

export const markAdminUserEmailVerified = Effect.fn(
	'email-verification-admin.markAdminUserEmailVerified',
)(function* (
	db: D1Database,
	input: AdminUserTarget & { now?: Date },
): Effect.fn.Return<AdminUserListItem, unknown> {
	const existing = yield* legacy(
		'email-verification-admin.markAdminUserEmailVerified.loadAdminUserByTarget',
		() => loadAdminUserByTarget(db, input),
	)
	if (!existing) {
		return yield* Effect.fail(
			new AdminEmailVerificationError('not_found', 'User not found.'),
		)
	}
	const existingRow = yield* legacy(
		'email-verification-admin.markAdminUserEmailVerified.loadAdminUserRowByStableUserId',
		() => loadAdminUserRowByStableUserId(db, existing.stableUserId),
	)
	if (!existingRow) {
		return yield* Effect.fail(
			new AdminEmailVerificationError('not_found', 'User not found.'),
		)
	}
	yield* legacy(
		'email-verification-admin.markAdminUserEmailVerified.assertAccountWritableDb',
		() => assertAccountWritableDb(db, existing.stableUserId),
	)

	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const verifiedAt = existing.email_verified_at ?? now.toISOString()
	const stamped = yield* d1(
		'email-verification-admin.markAdminUserEmailVerified.run',
		() =>
			db
				.prepare(
					`UPDATE users
			 SET email_verified_at = COALESCE(email_verified_at, ?),
			     updated_at = ?
			 WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(verifiedAt, utcSqliteTimestamp(now), existingRow.id)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((stamped.meta.changes ?? 0) !== 1) {
		return yield* Effect.fail(new AccountDeletionInProgressError())
	}
	yield* legacy(
		'email-verification-admin.markAdminUserEmailVerified.clearUserEmailVerificationDelivery',
		() => clearUserEmailVerificationDelivery(db, existingRow.id),
	)
	yield* deleteEmailVerificationsForUser(db, existingRow.id)

	const updated = yield* legacy(
		'email-verification-admin.markAdminUserEmailVerified.loadAdminUserByTarget',
		() =>
			loadAdminUserByTarget(db, {
				stableUserId: existing.stableUserId,
			}),
	)
	if (!updated) {
		return yield* Effect.fail(
			new AdminEmailVerificationError('not_found', 'User not found.'),
		)
	}
	return updated
})

export const mintAdminEmailVerificationUrl = Effect.fn(
	'email-verification-admin.mintAdminEmailVerificationUrl',
)(function* (input: {
	db: D1Database
	appBaseUrl: string
	target: AdminUserTarget
	now?: Date
}): Effect.fn.Return<
	{ user: AdminUserListItem; verifyUrl: string; expiresAt: number },
	unknown
> {
	const existing = yield* legacy(
		'email-verification-admin.mintAdminEmailVerificationUrl.loadAdminUserByTarget',
		() => loadAdminUserByTarget(input.db, input.target),
	)
	if (!existing) {
		return yield* Effect.fail(
			new AdminEmailVerificationError('not_found', 'User not found.'),
		)
	}
	if (existing.email_verified) {
		return yield* Effect.fail(
			new AdminEmailVerificationError(
				'already_verified',
				'Email is already verified.',
			),
		)
	}
	const existingRow = yield* legacy(
		'email-verification-admin.mintAdminEmailVerificationUrl.loadAdminUserRowByStableUserId',
		() => loadAdminUserRowByStableUserId(input.db, existing.stableUserId),
	)
	if (!existingRow) {
		return yield* Effect.fail(
			new AdminEmailVerificationError('not_found', 'User not found.'),
		)
	}
	yield* legacy(
		'email-verification-admin.mintAdminEmailVerificationUrl.assertAccountWritableDb',
		() => assertAccountWritableDb(input.db, existing.stableUserId),
	)

	const minted = yield* insertEmailVerificationToken({
		db: input.db,
		userId: existingRow.id,
		now: input.now,
	})
	yield* retireOtherEmailVerificationTokens(
		input.db,
		existingRow.id,
		minted.tokenHash,
	)
	const verifyUrl = buildEmailVerificationUrl({
		appBaseUrl: input.appBaseUrl,
		token: minted.token,
	}).toString()

	return {
		user: existing,
		verifyUrl,
		expiresAt: minted.expiresAt,
	}
})
