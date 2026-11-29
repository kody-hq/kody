// effect-edge: email integrations retain Promise callbacks
/**
 * Record of mail sent from reserved system senders (`kody@` transactional
 * mail through `sendGatedTransactionalEmail`, and operator correspondence
 * through `sendSystemEmail`). Cloudflare reports delivery status for every
 * message the account sends; this table is what lets reports for system mail
 * match a send instead of arriving unmatched. Matched hard bounces feed
 * `email_recipient_suppressions` (see `recipient-suppression.ts`).
 */

import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { EmailDeliveryStatus } from './types.ts'
import {
	canonicalSuppressionRecipient,
	hardBounceDetail,
	isHardBounce,
	isMissingSuppressionStore,
	systemEmailHardBounceSuppressionThreshold,
} from './recipient-suppression.ts'

export const systemEmailSendRetentionDays = 90

/** Operator correspondence sent with `adminSystemEmailSend`. */
export const systemEmailOperatorSendKind = 'operator'

export type SystemEmailSend = {
	providerMessageId: string
	recipient: string
	sender: string
	kind: string
}

/** Canonical UTC ISO so lexical and instant order match. */
function canonicalIsoTimestamp(value: string): string {
	const ms = Date.parse(value)
	if (!Number.isFinite(ms)) return value
	return new Date(ms).toISOString()
}

/**
 * Best effort: the message is already sent, so a failed write only costs
 * report matching for it. Never throws.
 */
export const recordSystemEmailSends = Effect.fn(
	'system-email-sends.recordSystemEmailSends',
)(function* (input: {
	db: D1Database
	providerMessageId: string | null | undefined
	recipients: ReadonlyArray<string>
	sender: string
	kind: string
	now?: Date
}) {
	if (!input.providerMessageId) return
	const sentAt = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	const recipients = [
		...new Set(
			input.recipients
				.map((recipient) => canonicalSuppressionRecipient(recipient))
				.filter((recipient): recipient is string => Boolean(recipient)),
		),
	]
	if (recipients.length === 0) return
	const attempt1 = yield* Effect.result(
		Effect.gen(function* () {
			yield* d1('system-email-sends.recordSystemEmailSends.batch', () =>
				input.db.batch(
					recipients.map((recipient) =>
						input.db
							.prepare(
								`INSERT INTO system_email_sends (
							provider_message_id, recipient, sender, kind, sent_at
						) VALUES (?, ?, ?, ?, ?)
						ON CONFLICT(provider_message_id, recipient) DO NOTHING`,
							)
							.bind(
								input.providerMessageId,
								recipient,
								input.sender,
								input.kind,
								sentAt,
							),
					),
				),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
	)
	if (attempt1._tag === 'Failure') {
		const error = attempt1.failure
		if (isMissingSuppressionStore(error)) return
		console.warn('system-email-send-record-failed', {
			kind: input.kind,
			error: error instanceof Error ? error.message : String(error),
		})
	}
})

type SendRow = {
	provider_message_id: string
	recipient: string
	sender: string
	kind: string
	last_status: string | null
	last_status_at: string | null
}

const lookupSystemEmailSend = Effect.fn(
	'system-email-sends.lookupSystemEmailSend',
)(function* (input: {
	db: D1Database
	providerMessageId: string
	recipient: string
}) {
	const rows = yield* d1('system-email-sends.lookupSystemEmailSend.all', () =>
		input.db
			.prepare(
				`SELECT provider_message_id, recipient, sender, kind, last_status,
				last_status_at
			FROM system_email_sends
			WHERE provider_message_id = ?
			LIMIT 6`,
			)
			.bind(input.providerMessageId)
			.all<SendRow>(),
	).pipe(Effect.mapError(outboundCause))
	const results = rows.results ?? []
	const recipient = canonicalSuppressionRecipient(input.recipient)
	const exact = results.find((row) => row.recipient === recipient)
	if (exact) return exact satisfies SendRow | null
	// A single-recipient message whose report spells the address differently.
	return (results.length === 1 ? results[0]! : null) satisfies SendRow | null
})

const readSendCursor = Effect.fn('system-email-sends.readSendCursor')(
	function* (input: {
		db: D1Database
		providerMessageId: string
		recipient: string
	}) {
		return yield* d1('system-email-sends.readSendCursor.first', () =>
			input.db
				.prepare(
					`SELECT last_status AS lastStatus, last_status_at AS lastStatusAt
			FROM system_email_sends
			WHERE provider_message_id = ? AND recipient = ?`,
				)
				.bind(input.providerMessageId, input.recipient)
				.first<{ lastStatus: string | null; lastStatusAt: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
	},
)

/**
 * Advance the per-send status cursor when this event is strictly newer.
 * A retry of the event that already holds the cursor counts as recorded so
 * side effects can finish; an equal-instant different status loses.
 */
const claimSendCursor = Effect.fn('system-email-sends.claimSendCursor')(
	function* (input: {
		db: D1Database
		providerMessageId: string
		recipient: string
		status: string
		at: string
	}) {
		const result = yield* d1('system-email-sends.claimSendCursor.run', () =>
			input.db
				.prepare(
					`UPDATE system_email_sends
			SET last_status = ?, last_status_at = ?
			WHERE provider_message_id = ? AND recipient = ?
				AND (last_status_at IS NULL OR last_status_at < ?)`,
				)
				.bind(
					input.status,
					input.at,
					input.providerMessageId,
					input.recipient,
					input.at,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if (Number(result.meta.changes ?? 0) > 0)
			return 'recorded' satisfies 'recorded' | 'stale'
		const cursor = yield* readSendCursor(input)
		return (
			cursor?.lastStatus === input.status && cursor.lastStatusAt === input.at
				? 'recorded'
				: 'stale'
		) satisfies 'recorded' | 'stale'
	},
)

/** Guard for deliverability side effects keyed on one system send. */
export function systemEmailSendCursorGuard(input: {
	db: D1Database
	providerMessageId: string
	recipient: string
	status: string
	at: string
}) {
	const at = canonicalIsoTimestamp(input.at)
	return {
		ownsEvent() {
			return runEdge(
				Effect.gen(function* () {
					const cursor = yield* readSendCursor(input)
					return (
						cursor?.lastStatus === input.status && cursor.lastStatusAt === at
					)
				}),
			)
		},
		deliveredWon() {
			return runEdge(
				Effect.gen(function* () {
					const cursor = yield* readSendCursor(input)
					return cursor?.lastStatus === 'delivered'
				}),
			)
		},
	}
}

/**
 * Count one hard bounce per send (idempotent across queue retries: the
 * count only moves in the batch where `hard_bounced_at` was first set) and
 * suppress the recipient once the count reaches the threshold. A bounce older
 * than a delivery already recorded for the recipient on another send is not
 * counted: reports can arrive out of order across sends, and that delivery
 * already cleared the suppression the bounce would rebuild.
 */
const countSendHardBounce = Effect.fn('system-email-sends.countSendHardBounce')(
	function* (input: {
		db: D1Database
		providerMessageId: string
		recipient: string
		status: EmailDeliveryStatus
		detail: string | null
		at: string
	}) {
		const results = yield* d1(
			'system-email-sends.countSendHardBounce.batch',
			() =>
				input.db.batch([
					input.db
						.prepare(
							`UPDATE system_email_sends SET hard_bounced_at = ?1
				WHERE provider_message_id = ?2 AND recipient = ?3
					AND hard_bounced_at IS NULL
					AND NOT EXISTS (
						SELECT 1 FROM system_email_sends AS later
						WHERE later.recipient = ?3
							AND later.last_status = 'delivered'
							AND later.last_status_at > ?1
					)`,
						)
						.bind(input.at, input.providerMessageId, input.recipient),
					input.db
						.prepare(
							`INSERT INTO email_recipient_suppressions (
					recipient, hard_bounce_count, suppressed_at,
					verification_suppressed_at, last_status, last_detail,
					last_hard_bounce_at, created_at, updated_at
				)
				SELECT ?1, 1, CASE WHEN 1 >= ?2 THEN ?5 END, NULL, ?3, ?4, ?5, ?5, ?5
				WHERE changes() > 0
				ON CONFLICT(recipient) DO UPDATE SET
					hard_bounce_count = hard_bounce_count + 1,
					suppressed_at = COALESCE(
						suppressed_at,
						CASE WHEN hard_bounce_count + 1 >= ?2 THEN excluded.updated_at END
					),
					last_status = excluded.last_status,
					last_detail = excluded.last_detail,
					last_hard_bounce_at = excluded.last_hard_bounce_at,
					updated_at = excluded.updated_at`,
						)
						.bind(
							input.recipient,
							systemEmailHardBounceSuppressionThreshold,
							input.status,
							input.detail,
							input.at,
						),
				]),
		).pipe(Effect.mapError(outboundCause))
		const counted = Number(results[1]?.meta.changes ?? 0) > 0
		if (!counted)
			return { counted, suppressed: false } satisfies {
				counted: boolean
				suppressed: boolean
			}
		const row = yield* d1('system-email-sends.countSendHardBounce.first', () =>
			input.db
				.prepare(
					`SELECT suppressed_at FROM email_recipient_suppressions
			WHERE recipient = ?`,
				)
				.bind(input.recipient)
				.first<{ suppressed_at: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		return { counted, suppressed: row?.suppressed_at != null } satisfies {
			counted: boolean
			suppressed: boolean
		}
	},
)

export type SystemEmailSendDeliveryResult =
	| { outcome: 'unmatched' }
	| { outcome: 'stale'; send: SystemEmailSend }
	| {
			outcome: 'recorded'
			send: SystemEmailSend
			hardBounceCounted: boolean
			suppressed: boolean
	  }

export const recordSystemEmailSendDeliveryEvent = Effect.fn(
	'system-email-sends.recordSystemEmailSendDeliveryEvent',
)(function* (input: {
	db: D1Database
	providerMessageId: string
	recipient: string
	deliveryStatus: EmailDeliveryStatus
	eventTimestamp: string
	smtpResponse?: string | null
	smtpEnhancedStatusCode?: string | null
	smtpStatusCode?: string | null
}) {
	const attempt2 = yield* Effect.result(
		lookupSystemEmailSend(input).pipe(Effect.catchDefect(Effect.fail)),
	)
	if (attempt2._tag === 'Failure') {
		const error = attempt2.failure
		if (isMissingSuppressionStore(error))
			return { outcome: 'unmatched' } satisfies SystemEmailSendDeliveryResult
		return yield* Effect.fail(error)
	}
	const row = attempt2.success
	if (!row)
		return { outcome: 'unmatched' } satisfies SystemEmailSendDeliveryResult
	const send: SystemEmailSend = {
		providerMessageId: row.provider_message_id,
		recipient: row.recipient,
		sender: row.sender,
		kind: row.kind,
	}
	const at = canonicalIsoTimestamp(input.eventTimestamp)
	const claim = yield* claimSendCursor({
		db: input.db,
		providerMessageId: send.providerMessageId,
		recipient: send.recipient,
		status: input.deliveryStatus,
		at,
	})
	if (claim === 'stale')
		return { outcome: 'stale', send } satisfies SystemEmailSendDeliveryResult
	const bounce = {
		status: input.deliveryStatus,
		smtpResponse: input.smtpResponse,
		smtpEnhancedStatusCode: input.smtpEnhancedStatusCode,
		smtpStatusCode: input.smtpStatusCode,
	}
	if (!isHardBounce(bounce)) {
		return {
			outcome: 'recorded',
			send,
			hardBounceCounted: false,
			suppressed: false,
		} satisfies SystemEmailSendDeliveryResult
	}
	const counted = yield* countSendHardBounce({
		db: input.db,
		providerMessageId: send.providerMessageId,
		recipient: send.recipient,
		status: input.deliveryStatus,
		detail: hardBounceDetail(bounce),
		at,
	})
	return {
		outcome: 'recorded',
		send,
		hardBounceCounted: counted.counted,
		suppressed: counted.suppressed,
	} satisfies SystemEmailSendDeliveryResult
})

export const pruneSystemEmailSends = Effect.fn(
	'system-email-sends.pruneSystemEmailSends',
)(function* (input: { db: D1Database; now: Date; limit?: number }) {
	const cutoff = new Date(
		input.now.getTime() - systemEmailSendRetentionDays * 24 * 60 * 60 * 1000,
	).toISOString()
	const result = yield* d1('system-email-sends.pruneSystemEmailSends.run', () =>
		input.db
			.prepare(
				`DELETE FROM system_email_sends
			WHERE rowid IN (
				SELECT rowid FROM system_email_sends
				WHERE sent_at < ?
				ORDER BY sent_at ASC
				LIMIT ?
			)`,
			)
			.bind(cutoff, input.limit ?? 1000)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return Number(result.meta.changes ?? 0) satisfies number
})

export type SystemEmailSendRecord = SystemEmailSend & {
	sentAt: string
	deliveryStatus: string | null
	deliveryStatusAt: string | null
	hardBouncedAt: string | null
}

type SendRecordRow = {
	provider_message_id: string
	recipient: string
	sender: string
	kind: string
	sent_at: string
	last_status: string | null
	last_status_at: string | null
	hard_bounced_at: string | null
}

function toSendRecord(row: SendRecordRow): SystemEmailSendRecord {
	return {
		providerMessageId: row.provider_message_id,
		recipient: row.recipient,
		sender: row.sender,
		kind: row.kind,
		sentAt: row.sent_at,
		deliveryStatus: row.last_status,
		deliveryStatusAt: row.last_status_at,
		hardBouncedAt: row.hard_bounced_at,
	}
}

/**
 * Newest-first system sends with the latest delivery report Cloudflare sent
 * for each. A null status means the provider accepted the message but no
 * delivery or bounce report has matched it yet.
 */
export const listSystemEmailSends = Effect.fn(
	'system-email-sends.listSystemEmailSends',
)(function* (input: {
	db: D1Database
	recipient?: string | null
	kind?: string | null
	providerMessageId?: string | null
	since?: string | null
	limit: number
}) {
	const where: Array<string> = []
	const binds: Array<string | number> = []
	if (input.recipient) {
		where.push('recipient = ?')
		binds.push(
			canonicalSuppressionRecipient(input.recipient) ?? input.recipient,
		)
	}
	if (input.kind) {
		where.push('kind = ?')
		binds.push(input.kind)
	}
	if (input.providerMessageId) {
		where.push('provider_message_id = ?')
		binds.push(input.providerMessageId)
	}
	if (input.since) {
		where.push('sent_at >= ?')
		binds.push(canonicalIsoTimestamp(input.since))
	}
	return yield* Effect.gen(function* () {
		const rows = yield* d1('system-email-sends.listSystemEmailSends.all', () =>
			input.db
				.prepare(
					`SELECT provider_message_id, recipient, sender, kind, sent_at,
					last_status, last_status_at, hard_bounced_at
				FROM system_email_sends
				${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
				ORDER BY sent_at DESC, provider_message_id ASC
				LIMIT ?`,
				)
				.bind(...binds, input.limit + 1)
				.all<SendRecordRow>(),
		).pipe(Effect.mapError(outboundCause))
		const results = rows.results ?? []
		return {
			sends: results.slice(0, input.limit).map(toSendRecord),
			hasMore: results.length > input.limit,
		} satisfies { sends: Array<SystemEmailSendRecord>; hasMore: boolean }
	})
		.pipe(Effect.catchDefect((defect) => Effect.fail(defect)))
		.pipe(
			Effect.catch((error) =>
				Effect.gen(function* () {
					if (isMissingSuppressionStore(error))
						return { sends: [], hasMore: false } satisfies {
							sends: Array<SystemEmailSendRecord>
							hasMore: boolean
						}
					return yield* Effect.fail(error)
				}),
			),
		)
})

/** The most recent recorded send of one kind to one recipient. */
export const readLatestSystemEmailSend = Effect.fn(
	'system-email-sends.readLatestSystemEmailSend',
)(function* (input: { db: D1Database; recipient: string; kind: string }) {
	return yield* Effect.gen(function* () {
		const { sends } = yield* listSystemEmailSends({
			db: input.db,
			recipient: input.recipient,
			kind: input.kind,
			limit: 1,
		})
		return (sends[0] ?? null) satisfies SystemEmailSendRecord | null
	})
		.pipe(Effect.catchDefect((defect) => Effect.fail(defect)))
		.pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('system-email-send-read-failed', {
						kind: input.kind,
						error: error instanceof Error ? error.message : String(error),
					})
					return null satisfies SystemEmailSendRecord | null
				}),
			),
		)
})
