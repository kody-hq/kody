import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { resolveSavedPackage } from '#worker/package-invocations/module-artifacts.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { loadPackageSessionInsights } from '#worker/session-analytics/insights.ts'

/**
 * Publisher analytics for one package: combined totals from other
 * organizations that turned on session analytics, for people who can read
 * the package in the organization that publishes it.
 */
export const readPackageSessionInsightsData = Effect.fn(
	'package-session-insights.readPackageSessionInsightsData',
)(function* (
	request: Request,
	params: { username: string; kodyId: string },
	env: Env,
) {
	const user = yield* legacy(
		'package-session-insights.readPackageSessionInsightsData.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) return { status: 401 as const }
	const binding = yield* legacy(
		'package-session-insights.readPackageSessionInsightsData.loadOrgBindingForSlug',
		() =>
			loadOrgBindingForSlug(env.APP_DB, user.mcpUser.userId, params.username),
	)
	if (!binding) return { status: 404 as const }
	const savedPackage = yield* legacy(
		'package-session-insights.readPackageSessionInsightsData.resolveSavedPackage',
		() =>
			resolveSavedPackage({
				db: env.APP_DB,
				userId: binding.org.id,
				packageIdOrKodyId: params.kodyId.trim(),
			}),
	)
	if (!savedPackage) return { status: 404 as const }
	const access = yield* legacy(
		'package-session-insights.readPackageSessionInsightsData.computeEffectivePermissions',
		() =>
			computeEffectivePermissions({
				env,
				request: deriveRequestContext({
					user: user.mcpUser,
					source: { kind: 'session' },
					orgBinding: binding,
				}),
			}),
	)
	if (
		!checkPermission(access, 'package:read', packageResource(savedPackage))
			.allowed
	) {
		return { status: 404 as const }
	}
	return {
		status: 200 as const,
		data: yield* Effect.gen(function* () {
			const argument1 = new Date(yield* Clock.currentTimeMillis)
			return yield* legacy(
				'package-session-insights.readPackageSessionInsightsData.loadPackageSessionInsights',
				() =>
					loadPackageSessionInsights(env.APP_DB, {
						packageId: savedPackage.id,
						now: argument1,
					}),
			)
		}),
	}
})
