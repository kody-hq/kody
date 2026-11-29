import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { operationResult } from '../operation-result.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	orgHasPermission,
	resolveOrgManagementAccess,
	type ManagedOrg,
} from '#app/org-management-access.ts'
import { loadOrgSessionAnalyticsState } from '#worker/session-analytics/consent.ts'
import {
	deleteSessionInsights,
	loadSessionInsights,
	type SessionInsightsEntryKey,
} from '#worker/session-analytics/insights.ts'
import type { OrgSessionInsightsLoaderData } from '#universal/loader-data.ts'
import type { SessionInsightsScope } from '#universal/session-analytics.ts'

type AppUser = NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>

/**
 * The insights Kody staff see, limited to this org: the member's own data,
 * and the whole org for people who can change org settings.
 */
export const loadOrgSessionInsightsData = Effect.fn(
	'session-insights.loadOrgSessionInsightsData',
)(function* (input: {
	env: Env
	user: AppUser
	org: ManagedOrg
}): Effect.fn.Return<OrgSessionInsightsLoaderData, unknown> {
	const db = input.env.APP_DB
	const now = new Date(yield* Clock.currentTimeMillis)
	const canSeeOrg = yield* legacy(
		'session-insights.loadOrgSessionInsightsData.orgHasPermission',
		() => orgHasPermission(input.env, input.user, 'org:write'),
	)
	const [state, mine, org] = yield* Effect.all(
		[
			legacy(
				'session-insights.loadOrgSessionInsightsData.loadOrgSessionAnalyticsState',
				() => loadOrgSessionAnalyticsState(db, input.org.id),
			),
			legacy(
				'session-insights.loadOrgSessionInsightsData.loadSessionInsights',
				() =>
					loadSessionInsights(db, {
						owner: { orgId: input.org.id, userId: input.user.mcpUser.userId },
						now,
					}),
			),
			canSeeOrg
				? legacy(
						'session-insights.loadOrgSessionInsightsData.loadSessionInsights',
						() =>
							loadSessionInsights(db, { owner: { orgId: input.org.id }, now }),
					)
				: Effect.sync(() => null),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		org: {
			slug: input.org.slug,
			displayName: input.org.displayName ?? input.org.slug,
			personal: input.org.personal,
		},
		state,
		mine,
		organization: org,
	}
})

export const deleteOrganizationSessionInsights = Effect.fn(
	'session-insights.deleteOrganizationSessionInsights',
)(function* (input: {
	env: Env
	request: Request
	user: AppUser
	orgSlug?: string
	scope: SessionInsightsScope
	entry?: SessionInsightsEntryKey
}) {
	const { env, request, user } = input
	const access = yield* legacy(
		'session-insights.deleteOrganizationSessionInsights.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: input.scope === 'org' ? 'org:write' : 'org:read',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	const deleted = yield* legacy(
		'session-insights.deleteOrganizationSessionInsights.deleteSessionInsights',
		() =>
			deleteSessionInsights(env.APP_DB, {
				owner:
					input.scope === 'org'
						? { orgId: access.org.id }
						: { orgId: access.org.id, userId: user.mcpUser.userId },
				...(input.entry ? { entry: input.entry } : {}),
			}),
	)
	return operationResult({
		ok: true as const,
		deletedRows: deleted.deletedRows,
	})
})
