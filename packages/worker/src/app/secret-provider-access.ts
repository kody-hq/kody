import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	AuthorizationError,
	authorizeOrgWide,
} from '#worker/authorization/authorize.ts'

/**
 * Whether the website may show this org's secret-provider bindings, grants and
 * binding options: the same org-wide `secret:use` that `secretProviderList`
 * requires. A grant on one credential is not enough.
 */
export async function canReadOrgSecretProviders(input: {
	env: Env
	request: RequestContext | null
}) {
	try {
		await authorizeOrgWide(input, 'secret:use')
		return true
	} catch (error) {
		if (error instanceof AuthorizationError) return false
		throw error
	}
}
