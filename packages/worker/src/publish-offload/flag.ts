import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { publishOffloadFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Fails closed: an unknown person or a flag read error means off.
 */
export const isPublishOffloadEnabledFor = Effect.fn(
	'publish-offload.flag.isPublishOffloadEnabledFor',
)(function* (
	db: D1Database,
	personId: string,
	orgId: string | null,
): Effect.fn.Return<boolean, never> {
	return yield* Effect.gen(function* () {
		const row = yield* legacy('users.publish_offload_flag', () =>
			withDeadline(
				{
					label: 'users.publish_offload_flag',
					timeoutMs: outboundTimeoutMs.d1,
				},
				() =>
					db
						.prepare(
							`SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
						)
						.bind(personId)
						.first<{ id: number }>(),
			),
		)
		if (!row) return false
		return yield* legacy('feature_flags.publish_offload', () =>
			withDeadline(
				{
					label: 'feature_flags.publish_offload',
					timeoutMs: outboundTimeoutMs.d1,
				},
				() =>
					isFeatureEnabled(
						db,
						publishOffloadFlagKey,
						row.id,
						orgId ? { orgId } : null,
					),
			),
		)
	}).pipe(
		Effect.catch((error) => {
			reportHandledError('publish_offload_flag', error)
			return Effect.succeed(false)
		}),
	)
})
