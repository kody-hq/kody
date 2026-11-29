import * as Effect from 'effect/Effect'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import * as Clock from 'effect/Clock'
import { systemEmailOwnerId } from './email-owner.ts'
import type { MailboxProviderIndexRepairStatus } from './mailbox-provider-index-repair.ts'

export const syncProviderIndexRepairOwnerHealth = Effect.fn(
	'provider-index-repair-health.syncProviderIndexRepairOwnerHealth',
)(function* (input: {
	db: D1Database
	userId: string
	status: MailboxProviderIndexRepairStatus
	now?: Date
}) {
	if (input.userId === systemEmailOwnerId) return
	if (input.status.pendingCount === 0 || input.status.oldestPendingAt == null) {
		yield* d1(
			'provider-index-repair-health.syncProviderIndexRepairOwnerHealth.run',
			() =>
				input.db
					.prepare(
						`DELETE FROM email_outbound_provider_index_repair_owners
				WHERE user_id = ?`,
					)
					.bind(input.userId)
					.run(),
		).pipe(Effect.mapError(outboundCause))
		return
	}
	const updatedAt = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	yield* d1(
		'provider-index-repair-health.syncProviderIndexRepairOwnerHealth.run',
		() =>
			input.db
				.prepare(
					`INSERT INTO email_outbound_provider_index_repair_owners (
				user_id, pending_count, oldest_pending_at, updated_at
			) VALUES (?, ?, ?, ?)
			ON CONFLICT(user_id) DO UPDATE SET
				pending_count = excluded.pending_count,
				oldest_pending_at = excluded.oldest_pending_at,
				updated_at = excluded.updated_at`,
				)
				.bind(
					input.userId,
					input.status.pendingCount,
					input.status.oldestPendingAt,
					updatedAt,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const loadProviderIndexRepairHealth = Effect.fn(
	'provider-index-repair-health.loadProviderIndexRepairHealth',
)(function* (input: { db: D1Database }) {
	const row = yield* d1(
		'provider-index-repair-health.loadProviderIndexRepairHealth.first',
		() =>
			input.db
				.prepare(
					`SELECT
				COUNT(*) AS pending_owners,
				COALESCE(SUM(pending_count), 0) AS pending_count,
				MIN(oldest_pending_at) AS oldest_pending_at
			FROM email_outbound_provider_index_repair_owners`,
				)
				.first<{
					pending_owners: number
					pending_count: number
					oldest_pending_at: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	return {
		pendingOwners: Number(row?.pending_owners ?? 0),
		pendingCount: Number(row?.pending_count ?? 0),
		oldestPendingAt: row?.oldest_pending_at ?? null,
	} satisfies {
		pendingOwners: number
		pendingCount: number
		oldestPendingAt: string | null
	}
})
