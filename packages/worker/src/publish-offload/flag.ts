import { buildProvidersFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { readPublishD1 } from './read-d1.ts'

/**
 * Build-provider evaluation errors must abort routing. Treating a lookup failure as off would silently drop the host sandbox.
 */
export async function buildProvidersEnabled(
	db: D1Database,
	personId: string,
	orgId: string,
) {
	const row = await readPublishD1({ label: 'users.build_providers_flag' }, () =>
		db
			.prepare(
				`SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
			)
			.bind(personId)
			.first<{ id: number }>(),
	)
	if (!row)
		throw new Error('Cannot evaluate build providers without an active user.')
	return await isFeatureEnabled(
		db,
		buildProvidersFlagKey,
		row.id,
		{ orgId },
		(load) => readPublishD1({ label: 'feature_flags.build_providers' }, load),
	)
}
