import {
	buildProvidersFlagKey,
	publishOffloadFlagKey,
} from '#universal/feature-flags/registry.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Build-provider evaluation errors must abort routing. Treating a lookup failure as off would silently drop the host sandbox.
 */
async function evaluateBuildFlag(
	db: D1Database,
	personId: string,
	orgId: string | null,
	key: typeof buildProvidersFlagKey | typeof publishOffloadFlagKey,
) {
	try {
		const row = await withDeadline(
			{ label: 'users.publish_offload_flag', timeoutMs: outboundTimeoutMs.d1 },
			() =>
				db
					.prepare(
						`SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
					)
					.bind(personId)
					.first<{ id: number }>(),
		)
		if (!row) {
			if (key === buildProvidersFlagKey)
				throw new Error(
					'Cannot evaluate build providers without an active user.',
				)
			return false
		}
		return await withDeadline(
			{
				label: 'feature_flags.publish_offload',
				timeoutMs: outboundTimeoutMs.d1,
			},
			() => isFeatureEnabled(db, key, row.id, orgId ? { orgId } : null),
		)
	} catch (error) {
		if (key === buildProvidersFlagKey) throw error
		reportHandledError('publish_offload_flag', error)
		return false
	}
}

export function buildProvidersEnabled(
	db: D1Database,
	personId: string,
	orgId: string,
) {
	return evaluateBuildFlag(db, personId, orgId, buildProvidersFlagKey)
}

export function isPublishOffloadEnabledFor(
	db: D1Database,
	personId: string,
	orgId: string | null,
) {
	return evaluateBuildFlag(db, personId, orgId, publishOffloadFlagKey)
}
