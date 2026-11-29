import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'

import { isFeatureEnabled } from '#worker/feature-flags/service.ts'

export const executionContextsFlagKey = 'execution-contexts'

/**
 * Fails closed: an unknown person or a flag read error means off. `orgId` is
 * the request's org context, so a per-org row for that org applies.
 */
export const isExecutionContextsEnabledFor = Effect.fn(
	'flag.isExecutionContextsEnabledFor',
)(function* (db: D1Database, personId: string, orgId: string | null) {
	{
		const attempt1 = yield* Effect.exit(
			Effect.gen(function* () {
				const row = yield* d1('flag.isExecutionContextsEnabledFor.first', () =>
					db
						.prepare(
							`SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
						)
						.bind(personId)
						.first<{ id: number }>(),
				).pipe(Effect.mapError(outboundCause))
				if (!row) return false
				return yield* legacy(
					'flag.isExecutionContextsEnabledFor.isFeatureEnabled',
					() =>
						isFeatureEnabled(
							db,
							executionContextsFlagKey,
							row.id,
							orgId ? { orgId } : null,
						),
				)
			}),
		)
		if (Exit.isFailure(attempt1)) {
			return false
		}
		return attempt1.value
	}
})
