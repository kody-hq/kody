import * as Effect from 'effect/Effect'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import * as Clock from 'effect/Clock'
import {
	isEmailVerificationDeliveryStatus,
	isEmailVerificationResendBlocked,
	parseEmailVerificationDelivery,
	type EmailVerificationDelivery,
	type EmailVerificationDeliveryClass,
	type EmailVerificationDeliveryStatus,
} from '#universal/email-verification-delivery.ts'
import type { EmailDeliveryStatus } from './types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const transactionalEmailVerificationKind = 'email_verification'
export const transactionalEmailDestinationVerificationKind =
	'email_destination_verification'
export const transactionalPasswordResetKind = 'password_reset'
export const transactionalPasswordResetConfirmedKind =
	'password_reset_confirmed'

const recipientHardBounceKinds = new Set<string>([
	transactionalEmailVerificationKind,
	transactionalPasswordResetKind,
	transactionalPasswordResetConfirmedKind,
])

/** Verification and password-reset mail record a recipient hard bounce. Mailbox and forwarding kinds do not. */
export function transactionalKindRecordsHardBounce(kind: string) {
	return recipientHardBounceKinds.has(kind)
}

const deliveryCursorKinds = new Set<string>([
	transactionalPasswordResetKind,
	transactionalPasswordResetConfirmedKind,
	transactionalEmailDestinationVerificationKind,
])

/**
 * Index-only kinds claim `transactional_email_delivery_index.last_status*`.
 * Signup verification uses `users.email_verification_delivery_*` instead.
 */
export function transactionalKindUsesDeliveryCursor(kind: string) {
	return deliveryCursorKinds.has(kind)
}

/** Canonical UTC ISO so lexical and instant order match. */
function canonicalIsoTimestamp(value: string): string {
	const ms = Date.parse(value)
	if (!Number.isFinite(ms)) return value
	return new Date(ms).toISOString()
}

const deliveryDetailMaxLength = 500

const senderBlockPattern =
	/\brlr613\b|\brlr813\b|blacklisted|blacklist|\bdbl\b|spamhaus|blocked.*sender|sender.*blocked|sender domain|blocked by policy|rejected by policy/

export class EmailVerificationSendBlockedError extends Error {
	readonly code = 'sender_block'

	constructor(message?: string) {
		super(
			message ??
				'Your mail provider is blocking our domain right now, try another address.',
		)
		this.name = 'EmailVerificationSendBlockedError'
	}
}

export function classifyVerificationDeliveryFailure(input: {
	status: EmailDeliveryStatus | EmailVerificationDeliveryStatus
	smtpResponse?: string | null
	smtpEnhancedStatusCode?: string | null
}): EmailVerificationDeliveryClass | null {
	const haystack = [
		input.smtpResponse ?? '',
		input.smtpEnhancedStatusCode ?? '',
	]
		.join(' ')
		.toLowerCase()
	const isSenderBlock = senderBlockPattern.test(haystack)
	// Deferred 4xx blocklist rejections (Fastmail RLR613) are retried by the
	// provider for a long time. Classify them immediately so signup stops
	// resending into a known block instead of waiting for the final failure.
	if (input.status === 'deferred') {
		return isSenderBlock ? 'sender_block' : null
	}
	if (
		input.status !== 'bounced' &&
		input.status !== 'failed' &&
		input.status !== 'rejected' &&
		input.status !== 'complained'
	) {
		return null
	}
	if (isSenderBlock) return 'sender_block'
	return 'other'
}

function truncateDeliveryDetail(value: string | null | undefined) {
	if (typeof value !== 'string') return null
	const trimmed = value.trim()
	if (!trimmed) return null
	return trimmed.length > deliveryDetailMaxLength
		? trimmed.slice(0, deliveryDetailMaxLength)
		: trimmed
}

export const registerTransactionalEmailDelivery = Effect.fn(
	'verification-delivery.registerTransactionalEmailDelivery',
)(function* (input: {
	db: D1Database
	providerMessageId: string
	userId: number
	recipient: string
	kind?: string
}) {
	const kind = input.kind ?? transactionalEmailVerificationKind
	yield* d1(
		'verification-delivery.registerTransactionalEmailDelivery.run',
		() =>
			input.db
				.prepare(
					`INSERT OR REPLACE INTO transactional_email_delivery_index
			 (provider_message_id, user_id, kind, recipient)
			 VALUES (?, ?, ?, ?)`,
				)
				.bind(input.providerMessageId, input.userId, kind, input.recipient)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	// Latest send wins for this user + kind + recipient. Extra destination
	// addresses share a kind, so recipient keeps sibling pending sends.
	yield* d1(
		'verification-delivery.registerTransactionalEmailDelivery.run',
		() =>
			input.db
				.prepare(
					`DELETE FROM transactional_email_delivery_index
			 WHERE user_id = ? AND kind = ? AND recipient = ?
			   AND provider_message_id != ?`,
				)
				.bind(input.userId, kind, input.recipient, input.providerMessageId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const lookupTransactionalEmailDelivery = Effect.fn(
	'verification-delivery.lookupTransactionalEmailDelivery',
)(function* (input: { db: D1Database; providerMessageId: string }) {
	return yield* d1(
		'verification-delivery.lookupTransactionalEmailDelivery.first',
		() =>
			input.db
				.prepare(
					`SELECT provider_message_id, user_id, kind, recipient
			 FROM transactional_email_delivery_index
			 WHERE provider_message_id = ?`,
				)
				.bind(input.providerMessageId)
				.first<{
					provider_message_id: string
					user_id: number
					kind: string
					recipient: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
})

export const loadUserEmailVerificationDelivery = Effect.fn(
	'verification-delivery.loadUserEmailVerificationDelivery',
)(function* (db: D1Database, userId: number) {
	const row = yield* d1(
		'verification-delivery.loadUserEmailVerificationDelivery.first',
		() =>
			db
				.prepare(
					`SELECT email_verification_delivery_status, email_verification_delivery_class, email_verification_delivery_at
			 FROM users
			 WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(userId)
				.first<{
					email_verification_delivery_status: string | null
					email_verification_delivery_class: string | null
					email_verification_delivery_at: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null satisfies EmailVerificationDelivery | null
	return parseEmailVerificationDelivery({
		status: row.email_verification_delivery_status,
		class: row.email_verification_delivery_class,
		at: row.email_verification_delivery_at,
	}) satisfies EmailVerificationDelivery | null
})

export const setUserEmailVerificationDelivery = Effect.fn(
	'verification-delivery.setUserEmailVerificationDelivery',
)(function* (input: {
	db: D1Database
	userId: number
	status: EmailVerificationDeliveryStatus
	class?: EmailVerificationDeliveryClass | null
	at?: string | Date
	detail?: string | null
}) {
	const at =
		input.at instanceof Date
			? input.at.toISOString()
			: (input.at ?? new Date(yield* Clock.currentTimeMillis).toISOString())
	yield* d1('verification-delivery.setUserEmailVerificationDelivery.run', () =>
		input.db
			.prepare(
				`UPDATE users
			 SET email_verification_delivery_status = ?,
			     email_verification_delivery_at = ?,
			     email_verification_delivery_detail = ?,
			     email_verification_delivery_class = ?,
			     updated_at = ?
			 WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(
				input.status,
				at,
				truncateDeliveryDetail(input.detail),
				input.class ?? null,
				at,
				input.userId,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const clearUserEmailVerificationDelivery = Effect.fn(
	'verification-delivery.clearUserEmailVerificationDelivery',
)(function* (db: D1Database, userId: number) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1(
		'verification-delivery.clearUserEmailVerificationDelivery.run',
		() =>
			db
				.prepare(
					`UPDATE users
			 SET email_verification_delivery_status = NULL,
			     email_verification_delivery_at = NULL,
			     email_verification_delivery_detail = NULL,
			     email_verification_delivery_class = NULL,
			     updated_at = ?
			 WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(now, userId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const assertVerificationResendAllowed = Effect.fn(
	'verification-delivery.assertVerificationResendAllowed',
)(function* (db: D1Database, userId: number) {
	const delivery = yield* loadUserEmailVerificationDelivery(db, userId)
	if (isEmailVerificationResendBlocked(delivery)) {
		return yield* Effect.fail(new EmailVerificationSendBlockedError())
	}
})

const terminalFailureStatuses = new Set<EmailVerificationDeliveryStatus>([
	'bounced',
	'failed',
	'rejected',
	'complained',
])

export type RecordedTransactionalDelivery = {
	userId: number
	kind: string
	recipient: string
	status: EmailVerificationDeliveryStatus
	class: EmailVerificationDeliveryClass | null
	alreadyTerminal: boolean
}

function isMissingDeliveryCursor(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return (
		error instanceof TypeError ||
		/no such column/i.test(message) ||
		/no such table/i.test(message)
	)
}

const loadTransactionalDeliveryCursor = Effect.fn(
	'verification-delivery.loadTransactionalDeliveryCursor',
)(function* (input: { db: D1Database; providerMessageId: string }) {
	return yield* Effect.gen(function* () {
		return yield* d1(
			'verification-delivery.loadTransactionalDeliveryCursor.first',
			() =>
				input.db
					.prepare(
						`SELECT last_status AS lastStatus, last_status_at AS lastStatusAt
				 FROM transactional_email_delivery_index
				 WHERE provider_message_id = ?`,
					)
					.bind(input.providerMessageId)
					.first<{ lastStatus: string | null; lastStatusAt: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
	})
		.pipe(Effect.catchDefect((defect) => Effect.fail(defect)))
		.pipe(
			Effect.catch((error) =>
				Effect.gen(function* () {
					if (isMissingDeliveryCursor(error)) return null
					return yield* Effect.fail(error)
				}),
			),
		)
})

/** True when the durable cursor still names this exact provider event. */
export const transactionalDeliveryCursorMatches = Effect.fn(
	'verification-delivery.transactionalDeliveryCursorMatches',
)(function* (input: {
	db: D1Database
	providerMessageId: string
	status: string
	at: string
}) {
	const cursor = yield* loadTransactionalDeliveryCursor(input)
	if (cursor?.lastStatus !== input.status || cursor.lastStatusAt == null) {
		return false satisfies boolean
	}
	const storedMs = Date.parse(cursor.lastStatusAt)
	const eventMs = Date.parse(canonicalIsoTimestamp(input.at))
	return (Number.isFinite(storedMs) &&
		Number.isFinite(eventMs) &&
		storedMs === eventMs) satisfies boolean
})

/** True when the durable cursor currently names a delivered event. */
export const transactionalDeliveryCursorIsDelivered = Effect.fn(
	'verification-delivery.transactionalDeliveryCursorIsDelivered',
)(function* (input: { db: D1Database; providerMessageId: string }) {
	const cursor = yield* loadTransactionalDeliveryCursor(input)
	return (cursor?.lastStatus === 'delivered') satisfies boolean
})

/**
 * Claim the per-message delivery cursor only when this event is strictly
 * newer than the stored cursor (or the cursor is empty). Equal timestamps
 * lose so a bounce cannot re-arm holds after a delivered event that shares
 * the same provider clock. Optimistic concurrency on the prior
 * `last_status_at` is the race guard when queue consumers run concurrently.
 *
 * A retry of the same event after the cursor write already committed returns
 * `recorded` so deliverability side effects can still run.
 */
const claimTransactionalDeliveryCursor = Effect.fn(
	'verification-delivery.claimTransactionalDeliveryCursor',
)(function* (input: {
	db: D1Database
	providerMessageId: string
	status: string
	at: string
}) {
	const at = canonicalIsoTimestamp(input.at)
	return yield* Effect.gen(function* () {
		const cursor = yield* loadTransactionalDeliveryCursor(input)
		if (cursor?.lastStatusAt != null) {
			const existingMs = Date.parse(cursor.lastStatusAt)
			const eventMs = Date.parse(at)
			if (Number.isFinite(existingMs) && Number.isFinite(eventMs)) {
				if (eventMs < existingMs)
					return 'stale' satisfies 'recorded' | 'stale' | 'unavailable'
				if (eventMs === existingMs) {
					// Same instant: retry of the same status recovers; a
					// different status at the same clock loses.
					return (
						cursor.lastStatus === input.status ? 'recorded' : 'stale'
					) satisfies 'recorded' | 'stale' | 'unavailable'
				}
			}
		}

		const result =
			cursor?.lastStatusAt == null
				? yield* d1(
						'verification-delivery.claimTransactionalDeliveryCursor.run',
						() =>
							input.db
								.prepare(
									`UPDATE transactional_email_delivery_index
							 SET last_status = ?, last_status_at = ?
							 WHERE provider_message_id = ?
							   AND last_status_at IS NULL`,
								)
								.bind(input.status, at, input.providerMessageId)
								.run(),
					).pipe(Effect.mapError(outboundCause))
				: yield* d1(
						'verification-delivery.claimTransactionalDeliveryCursor.run',
						() =>
							input.db
								.prepare(
									`UPDATE transactional_email_delivery_index
							 SET last_status = ?, last_status_at = ?
							 WHERE provider_message_id = ?
							   AND last_status_at = ?`,
								)
								.bind(
									input.status,
									at,
									input.providerMessageId,
									cursor.lastStatusAt,
								)
								.run(),
					).pipe(Effect.mapError(outboundCause))
		if (Number(result.meta.changes ?? 0) > 0)
			return 'recorded' satisfies 'recorded' | 'stale' | 'unavailable'
		// Lost the race, or same event already claimed after our read.
		if (
			yield* transactionalDeliveryCursorMatches({
				...input,
				at,
			})
		) {
			return 'recorded' satisfies 'recorded' | 'stale' | 'unavailable'
		}
		return 'stale' satisfies 'recorded' | 'stale' | 'unavailable'
	})
		.pipe(Effect.catchDefect((defect) => Effect.fail(defect)))
		.pipe(
			Effect.catch((error) =>
				Effect.gen(function* () {
					if (isMissingDeliveryCursor(error))
						return 'unavailable' satisfies 'recorded' | 'stale' | 'unavailable'
					return yield* Effect.fail(error)
				}),
			),
		)
})

export const recordTransactionalEmailDeliveryEvent = Effect.fn(
	'verification-delivery.recordTransactionalEmailDeliveryEvent',
)(function* (input: {
	db: D1Database
	providerMessageId: string
	deliveryStatus: EmailDeliveryStatus
	eventTimestamp: string
	smtpResponse?: string | null
	smtpEnhancedStatusCode?: string | null
}) {
	const index = yield* lookupTransactionalEmailDelivery({
		db: input.db,
		providerMessageId: input.providerMessageId,
	})
	if (!index) {
		return { outcome: 'unmatched' } satisfies
			| { outcome: 'unmatched' }
			| { outcome: 'stale' }
			| { outcome: 'recorded'; event: RecordedTransactionalDelivery }
	}
	if (!isEmailVerificationDeliveryStatus(input.deliveryStatus)) {
		return { outcome: 'unmatched' } satisfies
			| { outcome: 'unmatched' }
			| { outcome: 'stale' }
			| { outcome: 'recorded'; event: RecordedTransactionalDelivery }
	}

	if (transactionalKindUsesDeliveryCursor(index.kind)) {
		// Index-only kinds must not write users.email_verification_delivery_*.
		// Those columns are signup identity verification. A per-message
		// delivery cursor still rejects out-of-order provider events so a
		// late bounce after delivered cannot re-arm recipient cooldowns or
		// rejecting-provider holds.
		const claim = yield* claimTransactionalDeliveryCursor({
			db: input.db,
			providerMessageId: input.providerMessageId,
			status: input.deliveryStatus,
			at: input.eventTimestamp,
		})
		if (claim === 'stale') {
			return { outcome: 'stale' } satisfies
				| { outcome: 'unmatched' }
				| { outcome: 'stale' }
				| { outcome: 'recorded'; event: RecordedTransactionalDelivery }
		}
		return {
			outcome: 'recorded',
			event: {
				userId: index.user_id,
				kind: index.kind,
				recipient: index.recipient,
				status: input.deliveryStatus,
				class: classifyVerificationDeliveryFailure({
					status: input.deliveryStatus,
					smtpResponse: input.smtpResponse,
					smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
				}),
				alreadyTerminal: false,
			},
		} satisfies
			| { outcome: 'unmatched' }
			| { outcome: 'stale' }
			| { outcome: 'recorded'; event: RecordedTransactionalDelivery }
	}
	if (index.kind !== transactionalEmailVerificationKind) {
		return { outcome: 'unmatched' } satisfies
			| { outcome: 'unmatched' }
			| { outcome: 'stale' }
			| { outcome: 'recorded'; event: RecordedTransactionalDelivery }
	}

	const existing = yield* loadUserEmailVerificationDelivery(
		input.db,
		index.user_id,
	)
	// `accepted` is stamped on the worker clock after the send API
	// returns. Immediate provider bounces often carry an earlier SMTP
	// timestamp, so comparing those clocks would drop the bounce and
	// leave the account silently pending. Only ignore out-of-order
	// provider lifecycle events against other provider statuses.
	if (existing?.at && existing.status !== 'accepted') {
		const existingAtMs = Date.parse(existing.at)
		const eventAtMs = Date.parse(input.eventTimestamp)
		if (
			Number.isFinite(existingAtMs) &&
			Number.isFinite(eventAtMs) &&
			eventAtMs < existingAtMs
		) {
			// Older than the status already on the user row — do not
			// rewrite delivery state or re-arm deliverability holds.
			return { outcome: 'stale' } satisfies
				| { outcome: 'unmatched' }
				| { outcome: 'stale' }
				| { outcome: 'recorded'; event: RecordedTransactionalDelivery }
		}
	}
	const alreadyTerminal = Boolean(
		existing && terminalFailureStatuses.has(existing.status),
	)
	const classified = classifyVerificationDeliveryFailure({
		status: input.deliveryStatus,
		smtpResponse: input.smtpResponse,
		smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
	})
	const deliveryClass =
		existing?.class === 'sender_block' && input.deliveryStatus !== 'delivered'
			? 'sender_block'
			: classified
	yield* setUserEmailVerificationDelivery({
		db: input.db,
		userId: index.user_id,
		status: input.deliveryStatus,
		class: deliveryClass,
		at: input.eventTimestamp,
		detail: input.smtpResponse ?? input.smtpEnhancedStatusCode ?? null,
	})
	return {
		outcome: 'recorded',
		event: {
			userId: index.user_id,
			kind: index.kind,
			recipient: index.recipient,
			status: input.deliveryStatus,
			class: deliveryClass,
			alreadyTerminal,
		},
	} satisfies
		| { outcome: 'unmatched' }
		| { outcome: 'stale' }
		| { outcome: 'recorded'; event: RecordedTransactionalDelivery }
})
