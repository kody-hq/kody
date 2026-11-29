import * as Effect from 'effect/Effect'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import { systemEmailOwnerId } from './email-owner.ts'

export type UserEmailGraphAuthorityMarker = {
	ownerCount: number
	frozenAt: string
	droppedAt: string | null
}

export const loadUserEmailGraphAuthorityMarker = Effect.fn(
	'user-email-graph-authority.loadUserEmailGraphAuthorityMarker',
)(function* (db: D1Database) {
	const row = yield* d1(
		'user-email-graph-authority.loadUserEmailGraphAuthorityMarker.first',
		() =>
			db
				.prepare(
					`SELECT *
			FROM email_user_graph_authority
			WHERE singleton = 1
			LIMIT 1`,
				)
				.first<{
					owner_count: number
					frozen_at: string
					dropped_at?: string | null
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null satisfies UserEmailGraphAuthorityMarker | null
	return {
		ownerCount: Number(row.owner_count),
		frozenAt: row.frozen_at,
		droppedAt: row.dropped_at ?? null,
	} satisfies UserEmailGraphAuthorityMarker | null
})

export const assertUserEmailGraphAuthority = Effect.fn(
	'user-email-graph-authority.assertUserEmailGraphAuthority',
)(function* (input: { db: D1Database; ownerId: string }) {
	if (input.ownerId === systemEmailOwnerId) return
	const marker = yield* loadUserEmailGraphAuthorityMarker(input.db)
	if (!marker) {
		return yield* Effect.fail(
			new Error(
				'USER Mailbox write rejected: email_user_graph_authority cutover marker is missing.',
			),
		)
	}
})
