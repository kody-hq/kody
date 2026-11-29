import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	loadAdminUserByTarget,
	loadAdminUserRowByStableUserId,
	type AdminUserListItem,
	type AdminUserTarget,
} from '#worker/admin/users-data.ts'
import { assertAccountWritableDb } from '#worker/account/deletion-state.ts'
import { normalizeEmailAddress } from './address.ts'
import {
	markEmailNotificationDestinationVerified,
	type EmailNotificationDestination,
} from './destinations.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export class AdminEmailDestinationVerificationError extends Error {
	readonly code: 'not_found' | 'already_verified' | 'invalid_email'

	constructor(
		code: 'not_found' | 'already_verified' | 'invalid_email',
		message: string,
	) {
		super(message)
		this.name = 'AdminEmailDestinationVerificationError'
		this.code = code
	}
}

/**
 * Operator unblock for destination verification when mail never arrives
 * (strict DMARC receivers, silent provider drops). Audited by the caller.
 */
export const markAdminEmailDestinationVerified = Effect.fn(
	'destination-verification-admin.markAdminEmailDestinationVerified',
)(function* (input: {
	db: D1Database
	target: AdminUserTarget
	destinationEmail: string
	now?: Date
}): Effect.fn.Return<
	{
		user: AdminUserListItem
		destination: EmailNotificationDestination
	},
	unknown
> {
	const destinationEmail = normalizeEmailAddress(input.destinationEmail)
	if (!destinationEmail) {
		return yield* Effect.fail(
			new AdminEmailDestinationVerificationError(
				'invalid_email',
				'Enter a valid destination email address.',
			),
		)
	}

	const existing = yield* legacy('loadAdminUserByTarget', () =>
		loadAdminUserByTarget(input.db, input.target),
	)
	if (!existing) {
		return yield* Effect.fail(
			new AdminEmailDestinationVerificationError(
				'not_found',
				'User not found.',
			),
		)
	}
	const existingRow = yield* legacy('loadAdminUserRowByStableUserId', () =>
		loadAdminUserRowByStableUserId(input.db, existing.stableUserId),
	)
	if (!existingRow) {
		return yield* Effect.fail(
			new AdminEmailDestinationVerificationError(
				'not_found',
				'User not found.',
			),
		)
	}
	yield* legacy('assertAccountWritableDb', () =>
		assertAccountWritableDb(input.db, existing.stableUserId),
	)

	const row = yield* d1(
		'destination-verification-admin.markAdminEmailDestinationVerified.first-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`SELECT id, email, verified_at, is_default
			 FROM email_notification_destinations
			 WHERE user_id = ? AND lower(email) = ?${andLiveDeletedAtSql()}`,
				)
				.bind(existingRow.id, destinationEmail)
				.first<{
					id: string
					email: string
					verified_at: string | null
					is_default: number
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(
			new AdminEmailDestinationVerificationError(
				'not_found',
				'Email destination was not found for that account.',
			),
		)
	}
	if (row.verified_at) {
		return yield* Effect.fail(
			new AdminEmailDestinationVerificationError(
				'already_verified',
				'That email destination is already verified.',
			),
		)
	}

	const destination = yield* markEmailNotificationDestinationVerified({
		db: input.db,
		destinationId: row.id,
		userId: existingRow.id,
		now: input.now,
	})
	if (!destination) {
		return yield* Effect.fail(
			new AdminEmailDestinationVerificationError(
				'not_found',
				'Email destination was not found for that account.',
			),
		)
	}

	yield* d1(
		'destination-verification-admin.markAdminEmailDestinationVerified.run-pending_email_destination_verifications',
		() =>
			input.db
				.prepare(
					`DELETE FROM pending_email_destination_verifications
			 WHERE destination_id = ?`,
				)
				.bind(row.id)
				.run(),
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(
			Effect.catchCause(() =>
				Effect.sync(() => {
					return undefined
				}),
			),
		)

	return { user: existing, destination }
})
