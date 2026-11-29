import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Shared side effects after a Cloudflare Email Sending lifecycle event:
 * recipient cooldowns, rejecting-provider observations, and clearing both on
 * successful delivery.
 */

import {
	clearEmailRecipientCooldown,
	prepareEmailRecipientCooldownUpsert,
	recordEmailRecipientCooldown,
} from './recipient-cooldown.ts'
import {
	clearRejectingProvidersForRecipient,
	prepareRejectingProviderUpserts,
	recordRejectingProvidersForRecipient,
} from './rejecting-providers.ts'
import type { EmailDeliveryStatus } from './types.ts'
import {
	transactionalDeliveryCursorIsDelivered,
	transactionalDeliveryCursorMatches,
} from './verification-delivery.ts'
import {
	clearRecipientSuppression,
	recordVerificationRecipientHardBounce,
} from './recipient-suppression.ts'

export type DeliveryCursorGuard = {
	/** The cursor still names this event. */
	ownsEvent: () => Effect.Effect<boolean, unknown>
	/** A `delivered` event holds the cursor. */
	deliveredWon: () => Effect.Effect<boolean, unknown>
}

export const deliverabilityEffectsClaimMs = 2 * 60 * 1000

/** Canonical UTC ISO so lexical and instant order match. */
function canonicalIsoTimestamp(value: string): string {
	const ms = Date.parse(value)
	if (!Number.isFinite(ms)) return value
	return new Date(ms).toISOString()
}

/**
 * Advance the per-message mailbox delivery cursor to this event when it is
 * strictly newer than the stored one. `owns` means the cursor names this
 * event (including a retry of it); `stale` means a newer or same-instant
 * different event already holds it. `unavailable` is a pre-migration fixture.
 */
const claimMailboxDeliveryCursor = Effect.fn(
	'deliverability-side-effects.claimMailboxDeliveryCursor',
)(function* (input: {
	db: D1Database
	providerMessageId: string
	userId: string
	status: string
	at: string
	nowIso: string
}): Effect.fn.Return<'owns' | 'stale' | 'unavailable', unknown> {
	return yield* Effect.gen(function* () {
		yield* d1(
			'deliverability-side-effects.claimMailboxDeliveryCursor.run-email_mailbox_delivery_cursors',
			() =>
				input.db
					.prepare(
						`INSERT INTO email_mailbox_delivery_cursors (
					provider_message_id, user_id, last_status, last_status_at, updated_at
				) VALUES (?, ?, ?, ?, ?)
				ON CONFLICT(provider_message_id) DO UPDATE SET
					last_status = excluded.last_status,
					last_status_at = excluded.last_status_at,
					updated_at = excluded.updated_at
				WHERE excluded.last_status_at > email_mailbox_delivery_cursors.last_status_at`,
					)
					.bind(
						input.providerMessageId,
						input.userId,
						input.status,
						input.at,
						input.nowIso,
					)
					.run(),
		).pipe(Effect.mapError(outboundCause))
		const cursor = yield* d1(
			'deliverability-side-effects.claimMailboxDeliveryCursor.first-email_mailbox_delivery_cursors',
			() =>
				input.db
					.prepare(
						`SELECT last_status AS lastStatus, last_status_at AS lastStatusAt
				FROM email_mailbox_delivery_cursors WHERE provider_message_id = ?`,
					)
					.bind(input.providerMessageId)
					.first<{ lastStatus: string; lastStatusAt: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return cursor?.lastStatus === input.status &&
			cursor.lastStatusAt === input.at
			? ('owns' as const)
			: ('stale' as const)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (isMissingPolicyTableError(error)) return 'unavailable' as const
				return yield* Effect.fail(error)
			}),
		),
	)
})

/** Another delivery of the same event holds the ledger claim. */
export class DeliverabilityEffectsClaimHeldError extends Error {
	constructor(providerEventId: string) {
		super(
			`Deliverability side effects for provider event ${providerEventId} are being applied by another delivery`,
		)
		this.name = 'DeliverabilityEffectsClaimHeldError'
	}
}

function isMissingPolicyTableError(
	error: unknown,
	input: { anySqliteError?: boolean } = {},
) {
	const message = error instanceof Error ? error.message : String(error)
	// Pre-migration / stripped workers fixtures omit policy tables.
	return (
		error instanceof TypeError ||
		/no such table/i.test(message) ||
		(input.anySqliteError === true && /SQLITE_ERROR/i.test(message))
	)
}

/**
 * Applies mailbox delivery-event side effects once per provider event across
 * queue retries. A crash after the event row is saved leaves the ledger row
 * unapplied, so the retry (seen as a duplicate event) applies it. Failure
 * holds commit in one batch with the ledger's `applied_at`, guarded by this
 * delivery's claim, so a failed or repeated attempt cannot count twice. The
 * short claim keeps two concurrent deliveries from both applying; the loser
 * throws so the queue retries it after the winner marks the row applied.
 *
 * With `deliveryCursor`, a per-message cursor orders events: an event older
 * than the cursor is marked applied without effects, and failure holds are
 * written only while the cursor still names this event, so a newer delivered
 * event that cleared the holds during this event's MX lookup wins.
 */
export const applyDeliverabilitySideEffectsOnce = Effect.fn(
	'deliverability-side-effects.applyDeliverabilitySideEffectsOnce',
)(function* (input: {
	db: D1Database
	providerEventId: string
	userId: string
	recipient: string
	deliveryStatus: EmailDeliveryStatus
	smtpResponse?: string | null
	smtpEnhancedStatusCode?: string | null
	deliveryCursor?: { providerMessageId: string; at: string }
	now?: Date
	fetchImpl?: typeof fetch
}): Effect.fn.Return<void, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const nowIso = now.toISOString()
	const claimExpiredBefore = new Date(
		now.getTime() - deliverabilityEffectsClaimMs,
	).toISOString()
	yield* d1(
		'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.run-email_deliverability_effects',
		() =>
			input.db
				.prepare(
					`INSERT OR IGNORE INTO email_deliverability_effects (
				provider_event_id, user_id, created_at, claimed_at, applied_at
			) VALUES (?, ?, ?, NULL, NULL)`,
				)
				.bind(input.providerEventId, input.userId, nowIso)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	const claim = yield* d1(
		'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.run-email_deliverability_effects',
		() =>
			input.db
				.prepare(
					`UPDATE email_deliverability_effects SET claimed_at = ?
			WHERE provider_event_id = ? AND applied_at IS NULL
				AND (claimed_at IS NULL OR claimed_at <= ?)`,
				)
				.bind(nowIso, input.providerEventId, claimExpiredBefore)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((claim.meta.changes ?? 0) === 0) {
		const row = yield* d1(
			'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.first-email_deliverability_effects',
			() =>
				input.db
					.prepare(
						`SELECT applied_at FROM email_deliverability_effects
				WHERE provider_event_id = ?`,
					)
					.bind(input.providerEventId)
					.first<{ applied_at: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		if (row?.applied_at != null) return
		return yield* Effect.fail(
			new DeliverabilityEffectsClaimHeldError(input.providerEventId),
		)
	}
	const markApplied = input.db
		.prepare(
			`UPDATE email_deliverability_effects SET applied_at = ?
			WHERE provider_event_id = ? AND claimed_at = ? AND applied_at IS NULL`,
		)
		.bind(nowIso, input.providerEventId, nowIso)
	return yield* Effect.gen(function* () {
		const cursorAt = input.deliveryCursor
			? canonicalIsoTimestamp(input.deliveryCursor.at)
			: null
		const cursor =
			input.deliveryCursor && cursorAt
				? yield* claimMailboxDeliveryCursor({
						db: input.db,
						providerMessageId: input.deliveryCursor.providerMessageId,
						userId: input.userId,
						status: input.deliveryStatus,
						at: cursorAt,
						nowIso,
					})
				: 'unavailable'
		if (cursor === 'stale') {
			yield* d1(
				'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.run',
				() => markApplied.run(),
			).pipe(Effect.mapError(outboundCause))
			return
		}
		if (input.deliveryStatus === 'delivered') {
			// Clearing holds is idempotent, so a retry can repeat it safely.
			yield* applyDeliverabilitySideEffects({
				db: input.db,
				recipient: input.recipient,
				deliveryStatus: input.deliveryStatus,
				now,
				fetchImpl: input.fetchImpl,
				throwOnFailure: true,
			})
			yield* d1(
				'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.run',
				() => markApplied.run(),
			).pipe(Effect.mapError(outboundCause))
			return
		}
		const ledgerGuard = {
			sql: `EXISTS (
				SELECT 1 FROM email_deliverability_effects
				WHERE provider_event_id = ? AND claimed_at = ? AND applied_at = ?
			)`,
			binds: [input.providerEventId, nowIso, nowIso] as Array<unknown>,
		}
		const onlyIf =
			cursor === 'owns' && input.deliveryCursor
				? {
						sql: `${ledgerGuard.sql} AND EXISTS (
							SELECT 1 FROM email_mailbox_delivery_cursors
							WHERE provider_message_id = ? AND last_status = ?
								AND last_status_at = ?
						)`,
						binds: [
							...ledgerGuard.binds,
							input.deliveryCursor.providerMessageId,
							input.deliveryStatus,
							cursorAt,
						],
					}
				: ledgerGuard
		const failure = {
			db: input.db,
			recipient: input.recipient,
			status: input.deliveryStatus,
			smtpResponse: input.smtpResponse,
			smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
			now,
			onlyIf,
		}
		const cooldown = prepareEmailRecipientCooldownUpsert(failure)
		const providers = yield* legacy('prepareRejectingProviderUpserts', () =>
			prepareRejectingProviderUpserts({
				...failure,
				fetchImpl: input.fetchImpl,
			}),
		)
		yield* d1(
			'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.batch',
			() =>
				input.db.batch([
					markApplied,
					...(cooldown ? [cooldown.statement] : []),
					...providers.statements,
				]),
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (isMissingPolicyTableError(error)) {
					yield* d1(
						'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.run',
						() => markApplied.run(),
					)
						.pipe(Effect.mapError(outboundCause))
						.pipe(Effect.catchCause(() => Effect.sync(() => {})))
					return
				}
				yield* d1(
					'deliverability-side-effects.applyDeliverabilitySideEffectsOnce.run-email_deliverability_effects',
					() =>
						input.db
							.prepare(
								`UPDATE email_deliverability_effects SET claimed_at = NULL
				WHERE provider_event_id = ? AND claimed_at = ? AND applied_at IS NULL`,
							)
							.bind(input.providerEventId, nowIso)
							.run(),
				).pipe(Effect.mapError(outboundCause))
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const applyDeliverabilitySideEffects = Effect.fn(
	'deliverability-side-effects.applyDeliverabilitySideEffects',
)(function* (input: {
	db: D1Database
	recipient: string
	deliveryStatus: EmailDeliveryStatus
	smtpResponse?: string | null
	smtpEnhancedStatusCode?: string | null
	smtpStatusCode?: string | null
	/**
	 * Verification mail and password-reset mail (`password_reset`,
	 * `password_reset_confirmed`) set this. Mailbox and forwarding events
	 * must not.
	 */
	recordVerificationSuppression?: boolean
	/** Rethrow real write failures so a ledger-wrapped caller can retry. */
	throwOnFailure?: boolean
	/**
	 * When set, skip (and undo) mutations unless the transactional delivery
	 * cursor still names this exact event. Prevents an older bounce from
	 * re-arming holds after a newer delivered event claimed the cursor.
	 */
	confirmCursor?: {
		providerMessageId: string
		status: string
		at: string
	}
	/** Same contract as `confirmCursor` for a cursor stored elsewhere. */
	cursorGuard?: DeliveryCursorGuard
	now?: Date
	fetchImpl?: typeof fetch
}): Effect.fn.Return<void, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const confirmCursor = input.confirmCursor
	const guard: DeliveryCursorGuard | undefined =
		input.cursorGuard ??
		(confirmCursor
			? {
					ownsEvent: () =>
						legacy('transactionalDeliveryCursorMatches', () =>
							transactionalDeliveryCursorMatches({
								db: input.db,
								providerMessageId: confirmCursor.providerMessageId,
								status: confirmCursor.status,
								at: confirmCursor.at,
							}),
						),
					deliveredWon: () =>
						legacy('transactionalDeliveryCursorIsDelivered', () =>
							transactionalDeliveryCursorIsDelivered({
								db: input.db,
								providerMessageId: confirmCursor.providerMessageId,
							}),
						),
				}
			: undefined)
	const cursorStillOwnsEvent = Effect.fn(
		'deliverability-side-effects.cursorStillOwnsEvent',
	)(function* () {
		if (!guard) return true
		return yield* guard.ownsEvent()
	})
	return yield* Effect.gen(function* () {
		if (!(yield* cursorStillOwnsEvent())) return

		if (input.deliveryStatus === 'delivered') {
			yield* legacy('clearEmailRecipientCooldown', () =>
				clearEmailRecipientCooldown({
					db: input.db,
					recipient: input.recipient,
				}),
			)
			yield* legacy('clearRejectingProvidersForRecipient', () =>
				clearRejectingProvidersForRecipient({
					db: input.db,
					recipient: input.recipient,
					now,
					fetchImpl: input.fetchImpl,
				}),
			)
			yield* legacy('clearRecipientSuppression', () =>
				clearRecipientSuppression({
					db: input.db,
					recipient: input.recipient,
				}),
			)
			return
		}

		yield* legacy('recordEmailRecipientCooldown', () =>
			recordEmailRecipientCooldown({
				db: input.db,
				recipient: input.recipient,
				status: input.deliveryStatus,
				smtpResponse: input.smtpResponse,
				smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
				now,
			}),
		)
		yield* legacy('recordRejectingProvidersForRecipient', () =>
			recordRejectingProvidersForRecipient({
				db: input.db,
				recipient: input.recipient,
				status: input.deliveryStatus,
				smtpResponse: input.smtpResponse,
				smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
				now,
				fetchImpl: input.fetchImpl,
			}),
		)
		if (input.recordVerificationSuppression) {
			yield* legacy('recordVerificationRecipientHardBounce', () =>
				recordVerificationRecipientHardBounce({
					db: input.db,
					recipient: input.recipient,
					status: input.deliveryStatus,
					smtpResponse: input.smtpResponse,
					smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
					smtpStatusCode: input.smtpStatusCode,
					now,
				}),
			)
		}

		// A newer delivered event may have claimed the cursor while we were
		// writing failure holds. Only undo when delivered won — a newer
		// bounce/failed claim must keep its own holds.
		if (
			guard &&
			!(yield* cursorStillOwnsEvent()) &&
			(yield* guard.deliveredWon())
		) {
			yield* legacy('clearEmailRecipientCooldown', () =>
				clearEmailRecipientCooldown({
					db: input.db,
					recipient: input.recipient,
				}),
			)
			yield* legacy('clearRejectingProvidersForRecipient', () =>
				clearRejectingProvidersForRecipient({
					db: input.db,
					recipient: input.recipient,
					now,
					fetchImpl: input.fetchImpl,
				}),
			)
			yield* legacy('clearRecipientSuppression', () =>
				clearRecipientSuppression({
					db: input.db,
					recipient: input.recipient,
				}),
			)
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				// Fail open quietly so delivery-event processing still acks.
				if (isMissingPolicyTableError(error, { anySqliteError: true })) return
				if (input.throwOnFailure) return yield* Effect.fail(error)
				console.warn('email-deliverability-side-effects-failed', error)
			}),
		),
	)
})
