import * as Effect from 'effect/Effect'
import { publishOffloadFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	DeadlineExceededError,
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
		const row = yield* withDeadline(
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
		)
		if (!row) return false
		// oxlint-disable-next-line kody-custom/require-outbound-deadline -- The Effect is bounded by the typed timeout below.
		return yield* isFeatureEnabled(
			db,
			publishOffloadFlagKey,
			row.id,
			orgId ? { orgId } : null,
		).pipe(
			Effect.timeoutOrElse({
				duration: outboundTimeoutMs.d1,
				orElse: () =>
					Effect.fail(
						new DeadlineExceededError(
							'feature_flags.publish_offload',
							outboundTimeoutMs.d1,
						),
					),
			}),
		)
	}).pipe(
		Effect.catch((error) => {
			reportHandledError('publish_offload_flag', error)
			return Effect.succeed(false)
		}),
	)
})
