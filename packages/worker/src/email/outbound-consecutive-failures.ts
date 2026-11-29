/**
 * Auto-pause user/agent outbound mail after N consecutive terminal delivery
 * failures. Distinct from the abuse pause (spam complaints / bounce burst):
 * owners can resume this pause from account email settings.
 *
 * Counting is keyed by Cloudflare `provider_event_id` in
 * `email_outbound_failure_tracking`, separate from provider-event insert
 * idempotency. A queue retry after a mid-flight crash can still apply the
 * count exactly once.
 */

import * as Effect from 'effect/Effect'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import * as Clock from 'effect/Clock'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type { EmailDeliveryStatus } from './types.ts'

export const outboundConsecutiveFailurePauseThreshold = 5

export const emailOutboundDeliveryPausedMessage =
	'Outbound email is paused after repeated delivery failures. Resume sending from Account → Email once the destination can receive mail from kody.codes again.'

const terminalFailureStatuses = new Set<EmailDeliveryStatus>([
	'bounced',
	'failed',
	'rejected',
	'complained',
])

const ensurePendingFailureTracking = Effect.fn(
	'outbound-consecutive-failures.ensurePendingFailureTracking',
)(function* (input: {
	db: D1Database
	providerEventId: string
	ownerId: OwnerId
	deliveryStatus: EmailDeliveryStatus
	nowIso: string
}) {
	yield* d1(
		'outbound-consecutive-failures.ensurePendingFailureTracking.run',
		() =>
			input.db
				.prepare(
					`INSERT OR IGNORE INTO email_outbound_failure_tracking (
				provider_event_id, user_id, delivery_status, created_at, applied_at
			) VALUES (?, ?, ?, ?, NULL)`,
				)
				.bind(
					input.providerEventId,
					input.ownerId,
					input.deliveryStatus,
					input.nowIso,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	const row = yield* d1(
		'outbound-consecutive-failures.ensurePendingFailureTracking.first',
		() =>
			input.db
				.prepare(
					`SELECT applied_at AS appliedAt
			 FROM email_outbound_failure_tracking
			 WHERE provider_event_id = ?`,
				)
				.bind(input.providerEventId)
				.first<{ appliedAt: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	return (row?.appliedAt == null ? 'pending' : 'applied') satisfies
		| 'pending'
		| 'applied'
})

/**
 * Idempotent pause write. Safe on retries: only transitions NULL → set when
 * the consecutive-failure count is still at the threshold.
 */
const maybePauseOutboundDelivery = Effect.fn(
	'outbound-consecutive-failures.maybePauseOutboundDelivery',
)(function* (input: {
	db: D1Database
	ownerId: OwnerId
	deliveryStatus: EmailDeliveryStatus
	nowIso: string
	consecutiveFailures: number
}) {
	if (input.consecutiveFailures < outboundConsecutiveFailurePauseThreshold) {
		return false satisfies boolean
	}
	const pause = yield* d1(
		'outbound-consecutive-failures.maybePauseOutboundDelivery.run',
		() =>
			input.db
				.prepare(
					`UPDATE orgs
			 SET email_outbound_delivery_paused_at = ?,
			     updated_at = ?
			 WHERE id = ?
			   AND email_outbound_delivery_paused_at IS NULL
			   AND email_outbound_consecutive_failures >= ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.nowIso,
					input.nowIso,
					input.ownerId,
					outboundConsecutiveFailurePauseThreshold,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	const paused = Number(pause.meta.changes ?? 0) > 0
	if (paused) {
		console.warn('email-outbound-delivery-paused', {
			consecutiveFailures: input.consecutiveFailures,
			deliveryStatus: input.deliveryStatus,
		})
	}
	return paused satisfies boolean
})

function pauseStatement(input: {
	db: D1Database
	ownerId: OwnerId
	nowIso: string
}) {
	return input.db
		.prepare(
			`UPDATE orgs
			 SET email_outbound_delivery_paused_at = ?,
			     updated_at = ?
			 WHERE id = ?
			   AND email_outbound_delivery_paused_at IS NULL
			   AND email_outbound_consecutive_failures >= ?${andLiveDeletedAtSql()}`,
		)
		.bind(
			input.nowIso,
			input.nowIso,
			input.ownerId,
			outboundConsecutiveFailurePauseThreshold,
		)
}

/** Instant compare — lexical ISO order fails across with/without-ms forms. */
function isIsoInstantStrictlyNewer(left: string, right: string): boolean {
	const leftMs = Date.parse(left)
	const rightMs = Date.parse(right)
	if (!Number.isFinite(leftMs) || !Number.isFinite(rightMs)) return false
	return leftMs > rightMs
}

function isSupersededDeliveryEvent(input: {
	eventTimestamp: string
	messageDeliveryStatusAt: string | null | undefined
}) {
	const messageAt = input.messageDeliveryStatusAt
	if (messageAt == null || messageAt === '') return false
	// A message status strictly newer than this provider event means a
	// later lifecycle event already won; do not mutate the counter.
	return isIsoInstantStrictlyNewer(messageAt, input.eventTimestamp)
}

/** Canonical UTC ISO so SQL watermark guards match instant order. */
function canonicalIsoTimestamp(value: string): string {
	const ms = Date.parse(value)
	if (!Number.isFinite(ms)) return value
	return new Date(ms).toISOString()
}

const markFailureTrackingApplied = Effect.fn(
	'outbound-consecutive-failures.markFailureTrackingApplied',
)(function* (input: {
	db: D1Database
	providerEventId: string
	nowIso: string
}) {
	yield* d1(
		'outbound-consecutive-failures.markFailureTrackingApplied.run',
		() =>
			input.db
				.prepare(
					`UPDATE email_outbound_failure_tracking
			 SET applied_at = ?
			 WHERE provider_event_id = ? AND applied_at IS NULL`,
				)
				.bind(input.nowIso, input.providerEventId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const applyOutboundConsecutiveFailureTracking = Effect.fn(
	'outbound-consecutive-failures.applyOutboundConsecutiveFailureTracking',
)(function* (input: {
	db: D1Database
	/** Personal-org / mailbox owner id (orgs.id). */
	ownerId: OwnerId
	deliveryStatus: EmailDeliveryStatus
	/**
	 * Cloudflare provider event id. Dedupes consecutive-failure counting
	 * separately from provider-event insert idempotency so a queue retry
	 * after a mid-flight tracking crash still counts the failure once.
	 */
	providerEventId: string
	/** Provider event timestamp (Cloudflare metadata.eventTimestamp). */
	eventTimestamp: string
	/**
	 * Latest delivery status timestamp already on the outbound message.
	 * When this is strictly newer than `eventTimestamp`, drain a pending
	 * ledger row without changing the consecutive-failure counter.
	 */
	messageDeliveryStatusAt?: string | null
	now?: Date
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const nowIso = now.toISOString()
	const eventAt = canonicalIsoTimestamp(input.eventTimestamp)

	const pending = yield* ensurePendingFailureTracking({
		db: input.db,
		providerEventId: input.providerEventId,
		ownerId: input.ownerId,
		deliveryStatus: input.deliveryStatus,
		nowIso,
	})
	if (
		pending === 'pending' &&
		isSupersededDeliveryEvent({
			eventTimestamp: eventAt,
			messageDeliveryStatusAt: input.messageDeliveryStatusAt,
		})
	) {
		yield* markFailureTrackingApplied({
			db: input.db,
			providerEventId: input.providerEventId,
			nowIso,
		})
		const current = yield* loadOutboundDeliveryPause({
			db: input.db,
			ownerId: input.ownerId,
		})
		return {
			paused: Boolean(current?.pausedAt),
			consecutiveFailures: current?.consecutiveFailures ?? 0,
		} satisfies { paused: boolean; consecutiveFailures: number }
	}
	if (pending === 'applied') {
		// Count already landed. Still attempt the pause write so a crash
		// between the applied batch and a later pause statement cannot leave
		// the org at threshold without email_outbound_delivery_paused_at.
		const current = yield* loadOutboundDeliveryPause({
			db: input.db,
			ownerId: input.ownerId,
		})
		const consecutiveFailures = current?.consecutiveFailures ?? 0
		if (current?.pausedAt) {
			return { paused: true, consecutiveFailures } satisfies {
				paused: boolean
				consecutiveFailures: number
			}
		}
		if (
			terminalFailureStatuses.has(input.deliveryStatus) &&
			consecutiveFailures >= outboundConsecutiveFailurePauseThreshold
		) {
			const paused = yield* maybePauseOutboundDelivery({
				db: input.db,
				ownerId: input.ownerId,
				deliveryStatus: input.deliveryStatus,
				nowIso,
				consecutiveFailures,
			})
			return { paused, consecutiveFailures } satisfies {
				paused: boolean
				consecutiveFailures: number
			}
		}
		return { paused: false, consecutiveFailures } satisfies {
			paused: boolean
			consecutiveFailures: number
		}
	}

	if (input.deliveryStatus === 'delivered') {
		// Reset, advance the failure watermark, and mark applied in one
		// batch so a crash leaves the row pending and a retry can still
		// clear the counter. The watermark blocks concurrent older
		// terminal events from re-incrementing after this reset.
		yield* d1(
			'outbound-consecutive-failures.applyOutboundConsecutiveFailureTracking.batch',
			() =>
				input.db.batch([
					input.db
						.prepare(
							`UPDATE orgs
					 SET email_outbound_consecutive_failures = CASE
					       WHEN email_outbound_failure_watermark_at IS NULL
					         THEN 0
					       WHEN email_outbound_failure_watermark_at <= ?
					         THEN 0
					       ELSE email_outbound_consecutive_failures
					     END,
					     email_outbound_failure_watermark_at = CASE
					       WHEN email_outbound_failure_watermark_at IS NULL
					         THEN ?
					       WHEN email_outbound_failure_watermark_at < ?
					         THEN ?
					       ELSE email_outbound_failure_watermark_at
					     END,
					     updated_at = ?
					 WHERE id = ?
					   AND EXISTS (
					     SELECT 1 FROM email_outbound_failure_tracking
					     WHERE provider_event_id = ? AND applied_at IS NULL
					   )${andLiveDeletedAtSql()}`,
						)
						.bind(
							eventAt,
							eventAt,
							eventAt,
							eventAt,
							nowIso,
							input.ownerId,
							input.providerEventId,
						),
					input.db
						.prepare(
							`UPDATE email_outbound_failure_tracking
					 SET applied_at = ?
					 WHERE provider_event_id = ? AND applied_at IS NULL`,
						)
						.bind(nowIso, input.providerEventId),
				]),
		).pipe(Effect.mapError(outboundCause))
		const afterDelivered = yield* loadOutboundDeliveryPause({
			db: input.db,
			ownerId: input.ownerId,
		})
		return {
			paused: Boolean(afterDelivered?.pausedAt),
			consecutiveFailures: afterDelivered?.consecutiveFailures ?? 0,
		} satisfies { paused: boolean; consecutiveFailures: number }
	}

	if (!terminalFailureStatuses.has(input.deliveryStatus)) {
		yield* d1(
			'outbound-consecutive-failures.applyOutboundConsecutiveFailureTracking.run',
			() =>
				input.db
					.prepare(
						`UPDATE email_outbound_failure_tracking
				 SET applied_at = ?
				 WHERE provider_event_id = ? AND applied_at IS NULL`,
					)
					.bind(nowIso, input.providerEventId)
					.run(),
		).pipe(Effect.mapError(outboundCause))
		const current = yield* loadOutboundDeliveryPause({
			db: input.db,
			ownerId: input.ownerId,
		})
		return {
			paused: Boolean(current?.pausedAt),
			consecutiveFailures: current?.consecutiveFailures ?? 0,
		} satisfies { paused: boolean; consecutiveFailures: number }
	}

	const before = yield* loadOutboundDeliveryPause({
		db: input.db,
		ownerId: input.ownerId,
	})

	// Increment (only when strictly newer than the delivered watermark),
	// mark applied, and pause (when at threshold) in one batch so a crash
	// cannot leave applied_at set while skipping the pause write, and a
	// concurrent older bounce cannot re-increment after a delivered reset.
	yield* d1(
		'outbound-consecutive-failures.applyOutboundConsecutiveFailureTracking.batch',
		() =>
			input.db.batch([
				input.db
					.prepare(
						`UPDATE orgs
				 SET email_outbound_consecutive_failures =
				       email_outbound_consecutive_failures + 1,
				     updated_at = ?
				 WHERE id = ?
				   AND (
				     email_outbound_failure_watermark_at IS NULL
				     OR email_outbound_failure_watermark_at < ?
				   )
				   AND EXISTS (
				     SELECT 1 FROM email_outbound_failure_tracking
				     WHERE provider_event_id = ? AND applied_at IS NULL
				   )${andLiveDeletedAtSql()}`,
					)
					.bind(nowIso, input.ownerId, eventAt, input.providerEventId),
				input.db
					.prepare(
						`UPDATE email_outbound_failure_tracking
				 SET applied_at = ?
				 WHERE provider_event_id = ? AND applied_at IS NULL`,
					)
					.bind(nowIso, input.providerEventId),
				pauseStatement({ db: input.db, ownerId: input.ownerId, nowIso }),
			]),
	).pipe(Effect.mapError(outboundCause))

	const after = yield* loadOutboundDeliveryPause({
		db: input.db,
		ownerId: input.ownerId,
	})
	const nextCount = after?.consecutiveFailures ?? 0
	const paused = Boolean(after?.pausedAt)
	if (paused && !before?.pausedAt) {
		console.warn('email-outbound-delivery-paused', {
			consecutiveFailures: nextCount,
			deliveryStatus: input.deliveryStatus,
		})
	}
	return { paused, consecutiveFailures: nextCount } satisfies {
		paused: boolean
		consecutiveFailures: number
	}
})

export const clearOutboundDeliveryPause = Effect.fn(
	'outbound-consecutive-failures.clearOutboundDeliveryPause',
)(function* (input: { db: D1Database; ownerId: OwnerId; now?: Date }) {
	const nowIso = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	const result = yield* d1(
		'outbound-consecutive-failures.clearOutboundDeliveryPause.run',
		() =>
			input.db
				.prepare(
					`UPDATE orgs
			 SET email_outbound_delivery_paused_at = NULL,
			     email_outbound_consecutive_failures = 0,
			     updated_at = ?
			 WHERE id = ? AND email_outbound_delivery_paused_at IS NOT NULL${andLiveDeletedAtSql()}`,
				)
				.bind(nowIso, input.ownerId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return (Number(result.meta.changes ?? 0) > 0) satisfies boolean
})

export const loadOutboundDeliveryPause = Effect.fn(
	'outbound-consecutive-failures.loadOutboundDeliveryPause',
)(function* (input: { db: D1Database; ownerId: OwnerId }) {
	const row = yield* d1(
		'outbound-consecutive-failures.loadOutboundDeliveryPause.first',
		() =>
			input.db
				.prepare(
					`SELECT email_outbound_delivery_paused_at, email_outbound_consecutive_failures
			 FROM orgs
			 WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.ownerId)
				.first<{
					email_outbound_delivery_paused_at: string | null
					email_outbound_consecutive_failures: number
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row)
		return null satisfies {
			pausedAt: string | null
			consecutiveFailures: number
		} | null
	return {
		pausedAt: row.email_outbound_delivery_paused_at,
		consecutiveFailures: Number(row.email_outbound_consecutive_failures ?? 0),
	} satisfies {
		pausedAt: string | null
		consecutiveFailures: number
	} | null
})
