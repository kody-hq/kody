import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { AccountDeletionInProgressError } from '#worker/account/deletion-state.ts'
import { normalizeEmailAddress } from './address.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import {
	identityEmailDestinationId,
	maxAdditionalEmailNotificationDestinations,
	type EmailNotificationDestination,
} from '#universal/email-destinations.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export {
	identityEmailDestinationId,
	maxAdditionalEmailNotificationDestinations,
	type EmailNotificationDestination,
}

export type EmailDestinationErrorCode =
	| 'invalid_email'
	| 'identity_email'
	| 'already_added'
	| 'not_found'
	| 'not_verified'
	| 'at_cap'
	| 'cannot_remove_identity'
	| 'rate_limited'
	| 'user_daily_cap'
	| 'recipient_daily_cap'
	| 'account_too_new'

export class EmailDestinationError extends Error {
	readonly code: EmailDestinationErrorCode
	/** Seconds until the caller can retry, when this error is a temporary cap. */
	readonly retryAfterSeconds: number | null

	constructor(
		code: EmailDestinationErrorCode,
		message: string,
		options?: { retryAfterSeconds?: number },
	) {
		super(message)
		this.name = 'EmailDestinationError'
		this.code = code
		this.retryAfterSeconds = options?.retryAfterSeconds ?? null
	}
}

export type EmailDestinationAccount = {
	id: number
	email: string
	emailVerifiedAt: string | null
	stableUserId: string
}

type DestinationRow = {
	id: string
	email: string
	verified_at: string | null
	is_default: number
}

export function getEmailDestinationValidationError(email: string) {
	if (!email.trim()) return 'Email is required.'
	if (email.length > 254) return 'Email is too long.'
	if (!normalizeEmailAddress(email)) {
		return 'Enter a valid email address.'
	}
	return null
}

function requireCanonicalDestinationEmail(email: string) {
	const validationError = getEmailDestinationValidationError(email)
	if (validationError) {
		throw new EmailDestinationError('invalid_email', validationError)
	}
	return normalizeEmailAddress(email) as string
}

function canonicalizeStoredEmail(email: string) {
	return normalizeEmailAddress(email) ?? normalizeEmail(email)
}

export const loadEmailDestinationAccount = Effect.fn(
	'destinations.loadEmailDestinationAccount',
)(function* (input: {
	db: D1Database
	dbUserId?: number
	stableUserId?: string
}): Effect.fn.Return<EmailDestinationAccount | null, unknown> {
	if (input.dbUserId != null) {
		const row = yield* d1(
			'destinations.loadEmailDestinationAccount.first-users',
			() =>
				input.db
					.prepare(
						`SELECT id, email, email_verified_at, stable_user_id
				 FROM users
				 WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
					)
					.bind(input.dbUserId)
					.first<{
						id: number
						email: string
						email_verified_at: string | null
						stable_user_id: string
					}>(),
		).pipe(Effect.mapError(outboundCause))
		if (!row) return null
		return {
			id: row.id,
			email: row.email,
			emailVerifiedAt: row.email_verified_at,
			stableUserId: row.stable_user_id,
		}
	}
	if (input.stableUserId) {
		const row = yield* d1(
			'destinations.loadEmailDestinationAccount.first-users',
			() =>
				input.db
					.prepare(
						`SELECT id, email, email_verified_at, stable_user_id
				 FROM users
				 WHERE stable_user_id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
					)
					.bind(input.stableUserId)
					.first<{
						id: number
						email: string
						email_verified_at: string | null
						stable_user_id: string
					}>(),
		).pipe(Effect.mapError(outboundCause))
		if (!row) return null
		return {
			id: row.id,
			email: row.email,
			emailVerifiedAt: row.email_verified_at,
			stableUserId: row.stable_user_id,
		}
	}
	return null
})

const requireEmailDestinationAccount = Effect.fn(
	'destinations.requireEmailDestinationAccount',
)(function* (input: {
	db: D1Database
	dbUserId?: number
	stableUserId?: string
}): Effect.fn.Return<EmailDestinationAccount, unknown> {
	const account = yield* loadEmailDestinationAccount(input)
	if (!account) {
		return yield* Effect.fail(new AccountDeletionInProgressError())
	}
	return account
})

const listAdditionalDestinationRows = Effect.fn(
	'destinations.listAdditionalDestinationRows',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<Array<DestinationRow>, unknown> {
	const result = yield* d1(
		'destinations.listAdditionalDestinationRows.all-email_notification_destinations',
		() =>
			db
				.prepare(
					`SELECT id, email, verified_at, is_default
			 FROM email_notification_destinations
			 WHERE user_id = ?
			${andLiveDeletedAtSql()} ORDER BY created_at ASC, email ASC`,
				)
				.bind(userId)
				.all<DestinationRow>(),
	).pipe(Effect.mapError(outboundCause))
	return result.results ?? []
})

export const listEmailNotificationDestinations = Effect.fn(
	'destinations.listEmailNotificationDestinations',
)(function* (input: {
	db: D1Database
	dbUserId?: number
	stableUserId?: string
	accountEmail?: string
	accountEmailVerified?: boolean
}): Effect.fn.Return<Array<EmailNotificationDestination>, unknown> {
	const account = yield* loadEmailDestinationAccount(input)
	const identityEmail = canonicalizeStoredEmail(
		input.accountEmail ?? account?.email ?? '',
	)
	const identityVerified =
		input.accountEmailVerified ?? Boolean(account?.emailVerifiedAt)
	if (!identityEmail) return []

	const extras = account
		? yield* listAdditionalDestinationRows(input.db, account.id)
		: []
	const extraIsDefault = extras.some((row) => row.is_default === 1)
	return [
		{
			id: identityEmailDestinationId,
			email: identityEmail,
			kind: 'identity',
			verified: identityVerified,
			isDefault: !extraIsDefault,
			canRemove: false,
		},
		...extras.map((row) => ({
			id: row.id,
			email: canonicalizeStoredEmail(row.email),
			kind: 'additional' as const,
			verified: row.verified_at != null,
			isDefault: row.is_default === 1,
			canRemove: true,
		})),
	]
})

export function buildEmailDestinationsLoaderData(
	destinations: Array<EmailNotificationDestination>,
) {
	const additionalCount = destinations.filter(
		(destination) => destination.kind === 'additional',
	).length
	return {
		ok: true as const,
		destinations,
		additionalLimit: maxAdditionalEmailNotificationDestinations,
		additionalRemaining: Math.max(
			0,
			maxAdditionalEmailNotificationDestinations - additionalCount,
		),
	}
}

export const addEmailNotificationDestination = Effect.fn(
	'destinations.addEmailNotificationDestination',
)(function* (input: {
	db: D1Database
	dbUserId: number
	email: string
	now?: Date
}): Effect.fn.Return<
	{
		destination: EmailNotificationDestination
		created: boolean
	},
	unknown
> {
	const account = yield* requireEmailDestinationAccount({
		db: input.db,
		dbUserId: input.dbUserId,
	})
	const email = requireCanonicalDestinationEmail(input.email)
	if (email === canonicalizeStoredEmail(account.email)) {
		return yield* Effect.fail(
			new EmailDestinationError(
				'identity_email',
				'That address is already your account email.',
			),
		)
	}

	const existing = yield* d1(
		'destinations.addEmailNotificationDestination.first-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`SELECT id, email, verified_at, is_default
			 FROM email_notification_destinations
			 WHERE user_id = ? AND email = ?${andLiveDeletedAtSql()}`,
				)
				.bind(account.id, email)
				.first<DestinationRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (existing) {
		if (existing.verified_at) {
			return yield* Effect.fail(
				new EmailDestinationError(
					'already_added',
					'That address is already an email destination.',
				),
			)
		}
		return {
			destination: {
				id: existing.id,
				email: existing.email,
				kind: 'additional',
				verified: false,
				isDefault: existing.is_default === 1,
				canRemove: true,
			},
			created: false,
		}
	}

	const id = crypto.randomUUID()
	const inserted = yield* d1(
		'destinations.addEmailNotificationDestination.run-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`INSERT INTO email_notification_destinations (id, user_id, email, verified_at, is_default)
			 SELECT ?, id, ?, NULL, 0
			 FROM users
			 WHERE id = ? AND deleting_at IS NULL
			   AND (
				 SELECT COUNT(*)
				 FROM email_notification_destinations
				 WHERE user_id = users.id
			   ) < ?`,
				)
				.bind(id, email, account.id, maxAdditionalEmailNotificationDestinations)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((inserted.meta.changes ?? 0) !== 1) {
		const stillPresent = yield* loadEmailDestinationAccount({
			db: input.db,
			dbUserId: account.id,
		})
		if (!stillPresent) {
			return yield* Effect.fail(new AccountDeletionInProgressError())
		}
		return yield* Effect.fail(
			new EmailDestinationError(
				'at_cap',
				`You can add up to ${maxAdditionalEmailNotificationDestinations} extra email destinations.`,
			),
		)
	}

	return {
		destination: {
			id,
			email,
			kind: 'additional',
			verified: false,
			isDefault: false,
			canRemove: true,
		},
		created: true,
	}
})

export const markEmailNotificationDestinationVerified = Effect.fn(
	'destinations.markEmailNotificationDestinationVerified',
)(function* (input: {
	db: D1Database
	destinationId: string
	userId: number
	now?: Date
}): Effect.fn.Return<EmailNotificationDestination | null, unknown> {
	const verifiedAt = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	const row = yield* d1(
		'destinations.markEmailNotificationDestinationVerified.first-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`UPDATE email_notification_destinations
			 SET verified_at = COALESCE(verified_at, ?)
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}
			 RETURNING id, email, verified_at, is_default`,
				)
				.bind(verifiedAt, input.destinationId, input.userId)
				.first<DestinationRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null
	return {
		id: row.id,
		email: row.email,
		kind: 'additional',
		verified: row.verified_at != null,
		isDefault: row.is_default === 1,
		canRemove: true,
	}
})

export const changeDefaultEmailNotificationDestination = Effect.fn(
	'destinations.changeDefaultEmailNotificationDestination',
)(function* (input: {
	db: D1Database
	dbUserId: number
	destinationId: string
}): Effect.fn.Return<void, unknown> {
	const account = yield* requireEmailDestinationAccount({
		db: input.db,
		dbUserId: input.dbUserId,
	})

	if (input.destinationId === identityEmailDestinationId) {
		yield* d1(
			'destinations.changeDefaultEmailNotificationDestination.run-email_notification_destinations',
			() =>
				input.db
					.prepare(
						`UPDATE email_notification_destinations
				 SET is_default = 0
				 WHERE user_id = ? AND is_default = 1${andLiveDeletedAtSql()}`,
					)
					.bind(account.id)
					.run(),
		).pipe(Effect.mapError(outboundCause))
		return
	}

	const row = yield* d1(
		'destinations.changeDefaultEmailNotificationDestination.first-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`SELECT id, email, verified_at, is_default
			 FROM email_notification_destinations
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.destinationId, account.id)
				.first<DestinationRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(
			new EmailDestinationError(
				'not_found',
				'Email destination was not found.',
			),
		)
	}
	if (!row.verified_at) {
		return yield* Effect.fail(
			new EmailDestinationError(
				'not_verified',
				'Verify this address before making it the default.',
			),
		)
	}

	yield* d1(
		'destinations.changeDefaultEmailNotificationDestination.batch-email_notification_destinations',
		() =>
			input.db.batch([
				input.db
					.prepare(
						`UPDATE email_notification_destinations
				 SET is_default = 0
				 WHERE user_id = ? AND is_default = 1${andLiveDeletedAtSql()}`,
					)
					.bind(account.id),
				input.db
					.prepare(
						`UPDATE email_notification_destinations
				 SET is_default = 1
				 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(row.id, account.id),
			]),
	).pipe(Effect.mapError(outboundCause))
})

export const deleteEmailNotificationDestination = Effect.fn(
	'destinations.deleteEmailNotificationDestination',
)(function* (input: {
	db: D1Database
	dbUserId: number
	destinationId: string
}): Effect.fn.Return<void, unknown> {
	if (input.destinationId === identityEmailDestinationId) {
		return yield* Effect.fail(
			new EmailDestinationError(
				'cannot_remove_identity',
				'The account email stays on the destination list. Change it from account settings.',
			),
		)
	}

	const account = yield* requireEmailDestinationAccount({
		db: input.db,
		dbUserId: input.dbUserId,
	})
	const deleted = yield* d1(
		'destinations.deleteEmailNotificationDestination.run-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`DELETE FROM email_notification_destinations
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.destinationId, account.id)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((deleted.meta.changes ?? 0) !== 1) {
		return yield* Effect.fail(
			new EmailDestinationError(
				'not_found',
				'Email destination was not found.',
			),
		)
	}
})

export const setDefaultEmailNotificationDestination = Effect.fn(
	'destinations.setDefaultEmailNotificationDestination',
)(function* (
	input: Parameters<typeof changeDefaultEmailNotificationDestination>[0],
) {
	yield* changeDefaultEmailNotificationDestination(input)
	return yield* listEmailNotificationDestinations({
		db: input.db,
		dbUserId: input.dbUserId,
	})
})

export const removeEmailNotificationDestination = Effect.fn(
	'destinations.removeEmailNotificationDestination',
)(function* (input: Parameters<typeof deleteEmailNotificationDestination>[0]) {
	yield* deleteEmailNotificationDestination(input)
	return yield* listEmailNotificationDestinations({
		db: input.db,
		dbUserId: input.dbUserId,
	})
})

export const deleteEmailNotificationDestinationRow = Effect.fn(
	'destinations.deleteEmailNotificationDestinationRow',
)(function* (input: { db: D1Database; destinationId: string; userId: number }) {
	yield* d1(
		'destinations.deleteEmailNotificationDestinationRow.run-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`DELETE FROM email_notification_destinations
			 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.destinationId, input.userId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * When identity email changes to an address that was an extra destination,
 * drop that extra row so the address is owned only by the identity flow.
 */
export const reconcileDestinationsAfterIdentityEmailChange = Effect.fn(
	'destinations.reconcileDestinationsAfterIdentityEmailChange',
)(function* (input: { db: D1Database; userId: number; newEmail: string }) {
	const email = canonicalizeStoredEmail(input.newEmail)
	yield* d1(
		'destinations.reconcileDestinationsAfterIdentityEmailChange.run-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`DELETE FROM email_notification_destinations
			 WHERE user_id = ? AND email = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId, email)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export function collectAcceptableNotificationEmails(input: {
	accountEmail: string
	accountEmailVerified: boolean
	extras: Array<Pick<DestinationRow, 'email' | 'verified_at'>>
}) {
	const acceptable = new Set<string>()
	const identity = canonicalizeStoredEmail(input.accountEmail)
	if (input.accountEmailVerified && identity) {
		acceptable.add(identity)
	}
	for (const extra of input.extras) {
		if (!extra.verified_at) continue
		const email = canonicalizeStoredEmail(extra.email)
		if (email) acceptable.add(email)
	}
	return acceptable
}

export const resolveDefaultNotificationEmail = Effect.fn(
	'destinations.resolveDefaultNotificationEmail',
)(function* (input: {
	db: D1Database
	stableUserId: string
	accountEmail: string
}): Effect.fn.Return<string, unknown> {
	const identity = canonicalizeStoredEmail(input.accountEmail)
	const account = yield* loadEmailDestinationAccount({
		db: input.db,
		stableUserId: input.stableUserId,
	})
	if (!account) return identity
	const defaultExtra = yield* d1(
		'destinations.resolveDefaultNotificationEmail.first-email_notification_destinations',
		() =>
			input.db
				.prepare(
					`SELECT email
			 FROM email_notification_destinations
			 WHERE user_id = ? AND is_default = 1 AND verified_at IS NOT NULL${andLiveDeletedAtSql()}`,
				)
				.bind(account.id)
				.first<{ email: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return defaultExtra ? canonicalizeStoredEmail(defaultExtra.email) : identity
})

export const resolveAcceptableNotificationEmails = Effect.fn(
	'destinations.resolveAcceptableNotificationEmails',
)(function* (input: {
	db: D1Database
	stableUserId: string
	accountEmail: string
}): Effect.fn.Return<
	{
		acceptable: Set<string>
		defaultEmail: string
	},
	unknown
> {
	const identity = canonicalizeStoredEmail(input.accountEmail)
	const account = yield* loadEmailDestinationAccount({
		db: input.db,
		stableUserId: input.stableUserId,
	})
	const extras = account
		? yield* listAdditionalDestinationRows(input.db, account.id)
		: []
	const acceptable = collectAcceptableNotificationEmails({
		accountEmail: identity,
		accountEmailVerified: Boolean(account?.emailVerifiedAt),
		extras,
	})
	const defaultExtra = extras.find(
		(row) => row.is_default === 1 && row.verified_at != null,
	)
	return {
		acceptable,
		defaultEmail: defaultExtra
			? canonicalizeStoredEmail(defaultExtra.email)
			: identity,
	}
})
