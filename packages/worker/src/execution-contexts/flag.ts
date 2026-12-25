import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { evaluateFeatureFlagForPerson } from '#worker/feature-flags/service.ts'

export const executionContextsFlagKey = 'execution-contexts'

/**
 * Fails closed: an unknown person or a flag read error means off. `orgId` is
 * the request's org context, so a per-org row for that org applies.
 */
export async function isExecutionContextsEnabledFor(
	db: D1Database,
	personId: string,
	orgId: string | null,
) {
	try {
		const evaluation = await evaluateFeatureFlagForPerson(
			db,
			executionContextsFlagKey,
			personId,
			orgId ? { orgId } : null,
		)
		return evaluation?.enabled ?? false
	} catch (error) {
		reportHandledError('read-execution-contexts-flag', error)
		return false
	}
}
