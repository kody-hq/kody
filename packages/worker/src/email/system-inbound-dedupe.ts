import * as Effect from 'effect/Effect'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import * as Clock from 'effect/Clock'
import { nextState } from '@kody-internal/shared/state-machine.ts'
import { inboundDedupePointerState } from './inbound-dedupe-pointer-state.ts'

export const systemInboundProvider = 'cloudflare-email-routing'
export const systemInboundDedupeProvider = 'cloudflare-email-routing-dedupe'
export const systemInboundDeletedRejectionReason = 'Message deleted.'

export function systemInboundDedupePointerId(fingerprint: string) {
	return `email-inbound-dedupe:${fingerprint}`
}

/**
 * Pointer ids currently owned by these messages (`detail_json.messageId`).
 * Do not derive ids from historical charged fingerprints: after the 48h window
 * expires, the same fingerprint pointer can be claimed by a newer delivery.
 */
export const listSystemInboundDedupePointerIdsForMessages = Effect.fn(
	'system-inbound-dedupe.listSystemInboundDedupePointerIdsForMessages',
)(function* (input: { db: D1Database; messageIds: ReadonlyArray<string> }) {
	const owned = yield* listSystemInboundDedupePointersOwnedByMessages(input)
	return [...new Set(owned.map((row) => row.pointerId))] satisfies Array<string>
})

const listSystemInboundDedupePointersOwnedByMessages = Effect.fn(
	'system-inbound-dedupe.listSystemInboundDedupePointersOwnedByMessages',
)(function* (input: { db: D1Database; messageIds: ReadonlyArray<string> }) {
	if (input.messageIds.length === 0)
		return [] satisfies Array<{ pointerId: string; messageId: string }>
	const statements = input.messageIds.map((messageId) =>
		input.db
			.prepare(
				`SELECT id
				FROM system_email_delivery_events
				WHERE provider = ?
					AND json_extract(detail_json, '$.messageId') = ?`,
			)
			.bind(systemInboundDedupeProvider, messageId),
	)
	const batches = yield* d1(
		'system-inbound-dedupe.listSystemInboundDedupePointersOwnedByMessages.batch',
		() => input.db.batch(statements),
	).pipe(Effect.mapError(outboundCause))
	const owned: Array<{ pointerId: string; messageId: string }> = []
	for (let index = 0; index < input.messageIds.length; index += 1) {
		const messageId = input.messageIds[index]
		if (!messageId) continue
		for (const row of (batches[index]?.results ?? []) as Array<{
			id: string
		}>) {
			owned.push({ pointerId: row.id, messageId })
		}
	}
	return owned satisfies Array<{ pointerId: string; messageId: string }>
})

export function tombstoneSystemInboundDedupePointerStatement(input: {
	db: D1Database
	pointerId: string
	messageId: string
	now: string
}) {
	nextState(inboundDedupePointerState, 'pending', { type: 'TOMBSTONE' })
	nextState(inboundDedupePointerState, 'rejected', { type: 'TOMBSTONE' })
	return input.db
		.prepare(
			`UPDATE system_email_delivery_events
			SET event_type = 'rejected',
				state = 'rejected',
				detail_json = json_set(
					detail_json, '$.state', 'rejected', '$.rejectionReason', ?
				),
				updated_at = ?
			WHERE id = ? AND provider = ?
				AND json_extract(detail_json, '$.messageId') = ?`,
		)
		.bind(
			systemInboundDeletedRejectionReason,
			input.now,
			input.pointerId,
			systemInboundDedupeProvider,
			input.messageId,
		)
}

export const systemInboundDedupeTombstoneStatements = Effect.fn(
	'system-inbound-dedupe.systemInboundDedupeTombstoneStatements',
)(function* (input: {
	db: D1Database
	messageIds: ReadonlyArray<string>
	now?: Date
}) {
	const owned = yield* listSystemInboundDedupePointersOwnedByMessages(input)
	if (owned.length === 0) return [] satisfies Array<D1PreparedStatement>
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	return owned.map(({ pointerId, messageId }) =>
		tombstoneSystemInboundDedupePointerStatement({
			db: input.db,
			pointerId,
			messageId,
			now,
		}),
	) satisfies Array<D1PreparedStatement>
})
