import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	AuthorizationError,
	authorizeRunHistory,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'

/**
 * Whether the website may show this org's run history (Activity, Overview
 * run summary, charts, and recent runs): the same org-wide `job:read` that
 * `runList` requires. A grant on one job is not enough.
 */
export async function readOrgRunHistoryScope(input: {
	env: Env
	request: RequestContext | null
}) {
	try {
		if (!input.request) return null
		const { includeTargetless } = authorizeRunHistory(
			await computeEffectivePermissions({
				env: input.env,
				request: input.request,
			}),
			'job:read',
		)
		return { excludeTargetless: !includeTargetless }
	} catch (error) {
		if (error instanceof AuthorizationError) return null
		throw error
	}
}
