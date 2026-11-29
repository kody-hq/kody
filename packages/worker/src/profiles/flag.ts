import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { profilesFlagKey } from '#universal/feature-flags/registry.ts'

/**
 * Fails closed: an unknown person or a flag read error means off. `orgId` is
 * the request's org context, so a per-org row for that org applies.
 */
export const isProfilesEnabledFor = Effect.fn(
	'profiles/flag.isProfilesEnabledFor',
)(function* (db: D1Database, personId: string, orgId: string | null) {
	return yield* Effect.gen(function* () {
		const row = yield* d1('profiles/flag.isProfilesEnabledFor.first', () =>
			db
				.prepare(
					`SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
				)
				.bind(personId)
				.first<{ id: number }>(),
		).pipe(Effect.mapError(outboundCause))
		if (!row) return false
		return yield* legacy(
			'profiles/flag.isProfilesEnabledFor.isFeatureEnabled',
			() =>
				isFeatureEnabled(db, profilesFlagKey, row.id, orgId ? { orgId } : null),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(function () {
				void cause

				return false
			}),
		),
	)
})
