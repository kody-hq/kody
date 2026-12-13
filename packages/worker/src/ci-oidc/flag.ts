import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { ciOidcExchangeFlagKey } from '#universal/feature-flags/registry.ts'

/**
 * Fails closed: an unknown person or a flag read error means off. The org's
 * own override applies, so an org can opt in before the person does.
 */
export async function isCiOidcExchangeEnabledFor(
	db: D1Database,
	personId: string,
	orgId: string,
) {
	try {
		const row = await db
			.prepare(
				`SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
			)
			.bind(personId)
			.first<{ id: number }>()
		if (!row) return false
		return await isFeatureEnabled(db, ciOidcExchangeFlagKey, row.id, { orgId })
	} catch (error) {
		reportHandledError('read-ci-oidc-exchange-flag', error)
		return false
	}
}
