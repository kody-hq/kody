import { createServerFn } from '@tanstack/react-start'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { notFound } from '@tanstack/react-router'
import { z } from 'zod'

async function orgContext(slug: string, section: string) {
	const [
		{ loadPersonalCollection },
		{ loadOrgBindingForSlug },
		{ deriveRequestContext },
		{ recordServerTiming },
	] = await Promise.all([
		import('./collection-context.ts'),
		import('#worker/orgs/repo.ts'),
		import('#worker/request-context/request-context.ts'),
		import('../../src/request-context.ts'),
	])
	const {
		bindings,
		request,
		user: authenticated,
	} = await loadPersonalCollection(`/@${encodeURIComponent(slug)}/-/${section}`)
	const binding = await recordServerTiming(
		'org',
		() =>
			loadOrgBindingForSlug(
				bindings.APP_DB,
				authenticated.mcpUser.userId,
				slug,
			),
		request,
	)
	if (!binding) throw notFound()
	const user = {
		...authenticated,
		request: deriveRequestContext({
			user: authenticated.mcpUser,
			source: { kind: 'session' },
			orgBinding: binding,
		}),
	}
	return { env: bindings, request, user, binding, orgSlug: slug }
}
const slugInput = z.object({ slug: z.string().regex(/^[a-zA-Z0-9_-]+$/) })

export const loadOrgMembers = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'members')
		const [{ resolveOrgManagementAccess }, { loadOrgMembersData }] =
			await Promise.all([
				import('../../src/app/org-management-access.ts'),
				import('../../src/app/handlers/org-members.ts'),
			])
		const access = await resolveOrgManagementAccess({
			...input,
			permission: 'member:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(403)
			throw new PermissionDeniedError(access.error)
		}

		return loadOrgMembersData({
			...input,
			org: access.org,
			includeInvites: false,
		})
	})

async function orgMemberInviteContext(slug: string) {
	const [input, { resolveOrgManagementAccess, orgHasPermission }] =
		await Promise.all([
			orgContext(slug, 'members'),
			import('../../src/app/org-management-access.ts'),
		])
	const access = await resolveOrgManagementAccess({
		...input,
		permission: 'member:read',
	})
	if (!access.ok && access.status === 404) throw notFound()
	if (
		!access.ok ||
		access.org.personal ||
		!(await orgHasPermission(input.env, input.user, 'member:write'))
	) {
		const { setResponseStatus } = await import('@tanstack/react-start/server')
		setResponseStatus(403)
		throw new PermissionDeniedError(
			'You do not have permission to invite members to this organization.',
		)
	}
	return {
		...input,
		db: input.env.APP_DB,
		orgId: access.org.id,
		org: access.org,
	}
}

export const loadOrgInviteTeamOptions = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { loadAssignableInviteTeams }] = await Promise.all([
			orgMemberInviteContext(data.slug),
			import('../../src/app/handlers/org-members.ts'),
		])
		return loadAssignableInviteTeams(input)
	})

export const loadOrgInviteAccessOptions = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { loadPendingInviteGrantOptions }] = await Promise.all([
			orgMemberInviteContext(data.slug),
			import('../../src/app/handlers/org-subject-access.ts'),
		])
		return loadPendingInviteGrantOptions(input)
	})

export const loadOrgMemberInviteLinks = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [{ db, orgId }, { loadOrgMemberInviteLinks }] = await Promise.all([
			orgMemberInviteContext(data.slug),
			import('../../src/app/handlers/org-members.ts'),
		])
		return loadOrgMemberInviteLinks(db, orgId)
	})

export const loadOrgPendingMemberInvites = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [{ db, orgId }, { loadOrgPendingMemberInvites }] = await Promise.all([
			orgMemberInviteContext(data.slug),
			import('../../src/app/handlers/org-members.ts'),
		])
		return loadOrgPendingMemberInvites(db, orgId)
	})

export const loadOrgSettings = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'settings')
		const [{ resolveOrgManagementAccess }, { loadOrgSettingsData }] =
			await Promise.all([
				import('../../src/app/org-management-access.ts'),
				import('../../src/app/handlers/org-settings.ts'),
			])
		const access = await resolveOrgManagementAccess({
			...input,
			permission: 'org:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(403)
			throw new PermissionDeniedError(access.error)
		}

		return loadOrgSettingsData({ ...input, org: access.org })
	})

export const loadOrgSettingsCustomDomains = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { resolveOrgManagementAccess }, { loadCustomDomainsView }] =
			await Promise.all([
				orgContext(data.slug, 'settings'),
				import('../../src/app/org-management-access.ts'),
				import('../../src/app/handlers/org-settings.ts'),
			])
		const access = await resolveOrgManagementAccess({
			...input,
			permission: 'org:write',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(403)
			throw new PermissionDeniedError(access.error)
		}
		return loadCustomDomainsView(input.env, access.org.id)
	})

async function sessionInsightsContext(
	slug: string,
	permission: 'org:read' | 'org:write',
) {
	const [input, { resolveOrgManagementAccess }] = await Promise.all([
		orgContext(slug, 'settings/session-insights'),
		import('../../src/app/org-management-access.ts'),
	])
	const access = await resolveOrgManagementAccess({ ...input, permission })
	if (!access.ok) {
		if (access.status === 404) throw notFound()
		const { setResponseStatus } = await import('@tanstack/react-start/server')
		setResponseStatus(403)
		throw new PermissionDeniedError(access.error)
	}
	return { ...input, org: access.org }
}

export const loadOrgSessionInsights = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { loadOrgSessionInsightsData }] = await Promise.all([
			sessionInsightsContext(data.slug, 'org:read'),
			import('../../src/app/handlers/session-insights.ts'),
		])
		return loadOrgSessionInsightsData(input)
	})

export const loadOrganizationWideSessionInsights = createServerFn({
	method: 'GET',
})
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { loadSessionInsights }] = await Promise.all([
			sessionInsightsContext(data.slug, 'org:write'),
			import('#worker/session-analytics/insights.ts'),
		])
		return loadSessionInsights(input.env.APP_DB, {
			owner: { orgId: input.org.id },
			now: new Date(),
		})
	})

export const loadOrgTeams = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'teams')
		const [{ resolveOrgManagementAccess }, { loadOrgTeamsData }] =
			await Promise.all([
				import('../../src/app/org-management-access.ts'),
				import('../../src/app/handlers/org-teams.ts'),
			])
		const access = await resolveOrgManagementAccess({
			...input,
			permission: 'team:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(403)
			throw new PermissionDeniedError(access.error)
		}

		return loadOrgTeamsData({
			...input,
			org: access.org,
			includeMemberOptions: false,
			includeInviteLinks: false,
		})
	})

async function orgTeamManagementContext(
	slug: string,
	requireMemberWrite = false,
) {
	const [input, { resolveOrgManagementAccess, orgHasPermission }] =
		await Promise.all([
			orgContext(slug, 'teams'),
			import('../../src/app/org-management-access.ts'),
		])
	const access = await resolveOrgManagementAccess({
		...input,
		permission: 'team:read',
	})
	if (!access.ok && access.status === 404) throw notFound()
	if (
		!access.ok ||
		access.org.personal ||
		!(await orgHasPermission(input.env, input.user, 'team:write')) ||
		(requireMemberWrite &&
			!(await orgHasPermission(input.env, input.user, 'member:write')))
	) {
		const { setResponseStatus } = await import('@tanstack/react-start/server')
		setResponseStatus(403)
		throw new PermissionDeniedError(
			'You do not have permission to manage teams in this organization.',
		)
	}
	return { ...input, orgId: access.org.id }
}

export const loadOrgTeamMemberOptions = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [{ env, orgId }, { listOrgMembers }] = await Promise.all([
			orgTeamManagementContext(data.slug),
			import('../../src/orgs/org-members-list.ts'),
		])
		const members = await listOrgMembers(env.APP_DB, orgId)
		return members.map(({ userId, username, displayName }) => ({
			userId,
			username,
			displayName,
		}))
	})

export const loadOrgTeamInviteLinks = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [{ env, orgId }, { listActiveOrgInviteLinks }] = await Promise.all([
			orgTeamManagementContext(data.slug, true),
			import('../../src/orgs/invite-links.ts'),
		])
		const links = await listActiveOrgInviteLinks(env.APP_DB, orgId, undefined, {
			kind: 'team',
		})
		return links.flatMap(
			({
				target,
				id,
				maxUses,
				useCount,
				expiresAt,
				createdByUsername,
				createdByDisplayName,
			}) =>
				target.kind === 'team'
					? [
							{
								id,
								teamId: target.teamId,
								maxUses,
								useCount,
								expiresAt,
								createdByUsername,
								createdByDisplayName,
							},
						]
					: [],
		)
	})

export const loadOrgGrants = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'grants')
		const [{ resolveOrgManagementAccess }, { loadOrgGrantsData }] =
			await Promise.all([
				import('../../src/app/org-management-access.ts'),
				import('../../src/app/handlers/org-grants.ts'),
			])
		const access = await resolveOrgManagementAccess({
			...input,
			permission: 'member:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(403)
			throw new PermissionDeniedError(access.error)
		}

		return loadOrgGrantsData({
			...input,
			org: access.org,
			includeOrgWideAccess: false,
		})
	})

export const loadOrgWideAccess = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'grants')
		const [
			{ resolveOrgManagementAccess, orgHasPermission },
			{ loadOrgWideAccessSubjects },
		] = await Promise.all([
			import('../../src/app/org-management-access.ts'),
			import('../../src/app/handlers/org-grants.ts'),
		])
		const access = await resolveOrgManagementAccess({
			...input,
			permission: 'member:read',
		})
		if (!access.ok && access.status === 404) throw notFound()
		if (
			!access.ok ||
			access.org.personal ||
			!(await orgHasPermission(input.env, input.user, 'member:write'))
		) {
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(403)
			throw new PermissionDeniedError(
				'You cannot manage access in this organization.',
			)
		}
		return loadOrgWideAccessSubjects(input.env, input.user)
	})

const orgSubjectInput = slugInput.extend({
	/** `user:<id>`, `team:<id>`, or `org`. */
	subject: z.string().trim().min(1).max(220),
})

async function orgSubjectContext(data: z.infer<typeof orgSubjectInput>) {
	const [input, { resolveOrgManagementAccess }, { parseOrgAccessSubjectKey }] =
		await Promise.all([
			orgContext(data.slug, 'grants'),
			import('../../src/app/org-management-access.ts'),
			import('../../src/app/handlers/org-subject-access.ts'),
		])
	const access = await resolveOrgManagementAccess({
		...input,
		permission: 'member:read',
	})
	if (!access.ok) {
		if (access.status === 404) throw notFound()
		const { setResponseStatus } = await import('@tanstack/react-start/server')
		setResponseStatus(403)
		throw new PermissionDeniedError(access.error)
	}
	const subject = parseOrgAccessSubjectKey(data.subject)
	if (!subject) throw notFound()
	return { ...input, org: access.org, subject }
}

export const loadOrgSubjectAccess = createServerFn({ method: 'GET' })
	.validator(orgSubjectInput)
	.handler(async ({ data }) => {
		const [input, { loadOrgSubjectAccessData }] = await Promise.all([
			orgSubjectContext(data),
			import('../../src/app/handlers/org-subject-access.ts'),
		])
		const loaded = await loadOrgSubjectAccessData({
			...input,
			includeOptions: false,
		})
		if (!loaded) throw notFound()
		return loaded
	})

export const loadOrgSubjectAccessOptions = createServerFn({ method: 'GET' })
	.validator(orgSubjectInput)
	.handler(async ({ data }) => {
		const [input, { loadOrgSubjectGrantOptions }] = await Promise.all([
			orgSubjectContext(data),
			import('../../src/app/handlers/org-subject-access.ts'),
		])
		return loadOrgSubjectGrantOptions(input)
	})

export const loadOrgCollaborators = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'collaborators')
		const [{ resolveOrgManagementAccess }, { loadOrgCollaboratorsData }] =
			await Promise.all([
				import('../../src/app/org-management-access.ts'),
				import('../../src/app/handlers/org-collaborators.ts'),
			])
		const access = await resolveOrgManagementAccess({
			...input,
			permission: 'member:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(403)
			throw new PermissionDeniedError(access.error)
		}

		return loadOrgCollaboratorsData({ ...input, org: access.org })
	})

export const loadOrgInvite = createServerFn({ method: 'GET' })
	.validator(z.object({ token: z.string().min(1) }))
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getEnv },
			{ getRequest, setResponseHeader },
			{ loadJoinPageData },
			{ setAuthSessionSecret },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('../../src/app/env.ts'),
			import('@tanstack/react-start/server'),
			import('../../src/app/handlers/org-invite-join.ts'),
			import('../../src/app/auth-session.ts'),
		])
		const bindings = getEnv(env)
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		setResponseHeader('Cache-Control', 'no-store')
		return loadJoinPageData({
			env: bindings,
			request: getRequest(),
			token: data.token,
		})
	})

export const loadWorkspaceLibrary = createServerFn({ method: 'GET' })
	.validator(
		slugInput.extend({
			packageSlugs: z.array(z.string().min(1)).max(50).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [input, { loadWorkspaceWork }, { personalOrgIdForPerson }] =
			await Promise.all([
				orgContext(data.slug, 'library'),
				import('#app/org-repositories-data.ts'),
				import('#worker/orgs/personal-org-id.ts'),
			])
		if (input.binding.role === null) throw notFound()
		const personal =
			input.binding.org.id === personalOrgIdForPerson(input.user.mcpUser)
		const loadItems = () =>
			loadWorkspaceWork({ ...input, packageSlugs: data.packageSlugs })
		if (data.packageSlugs)
			return {
				items: await loadItems(),
				personal,
				inventoryUnavailable: false,
				hasAgent: null,
			}
		const { readWorkspaceLibrary } = await import('./workspace-library-data.ts')
		const library = await readWorkspaceLibrary(loadItems, async () => {
			const { loadAccountConnectedAgentsData } =
				await import('../../src/app/handlers/account-connected-agents.ts')
			const { agents, agentTokens } = await loadAccountConnectedAgentsData({
				env: input.env,
				user: input.user,
				requestUrl: input.request.url,
			})
			return agents.length > 0 || agentTokens.length > 0
		})
		return { ...library, personal }
	})

async function overviewContext(slug: string) {
	const input = await orgContext(slug, 'overview')
	if (input.binding.role === null) throw notFound()
	return { ...input, slug: input.binding.org.slug ?? slug }
}

/** The first Overview panel needs apps, execution totals, charts, and billing visibility. */
export const loadOrgOverview = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [
			input,
			{ loadOrgOpenableAppsData },
			{ loadOverviewRunHistory, overviewAppsLimit },
			{ canReadOrgRunHistory },
			{ canReadOrgBilling },
			{ recordServerTiming },
		] = await Promise.all([
			overviewContext(data.slug),
			import('../../src/app/org-apps-data.ts'),
			import('../../src/app/workspace-overview-data.ts'),
			import('#app/run-history-access.ts'),
			import('../../src/app/handlers/org-usage.ts'),
			import('../../src/request-context.ts'),
		])
		const orgId = input.user.request.org.id
		const [apps, runHistory, canReadBilling] = await recordServerTiming(
			'page',
			() =>
				Promise.all([
					loadOrgOpenableAppsData({ ...input, limit: overviewAppsLimit }),
					// Run history reads only after the org-wide job:read check passes.
					canReadOrgRunHistory({
						env: input.env,
						request: input.user.request,
					}).then((canReadRuns) =>
						canReadRuns
							? loadOverviewRunHistory({ env: input.env, userId: orgId })
							: null,
					),
					canReadOrgBilling({
						env: input.env,
						user: input.user,
						orgSlug: input.slug,
					}).catch((error) => {
						console.error('overview billing access check failed', error)
						return true
					}),
				]),
			input.request,
		)
		return {
			slug: input.slug,
			runHistory,
			apps: apps.apps,
			canReadBilling,
		}
	})

export const loadOrgOverviewRepositories = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { loadOrgRepositoriesData }, { overviewRepositoriesLimit }] =
			await Promise.all([
				overviewContext(data.slug),
				import('../../src/app/org-repositories-data.ts'),
				import('../../src/app/workspace-overview-data.ts'),
			])
		const repositories = await loadOrgRepositoriesData({
			...input,
			query: '',
			limit: overviewRepositoriesLimit,
			includeSignifierCounts: false,
		})
		return repositories.packages
	})

export const loadOrgOverviewUpcomingJobs = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { loadOverviewUpcomingJobs }, { loadResourceListScope }] =
			await Promise.all([
				overviewContext(data.slug),
				import('../../src/app/workspace-overview-data.ts'),
				import('#worker/authorization/authorize.ts'),
			])
		const scope = await loadResourceListScope(
			{ env: input.env, request: input.user.request },
			'job:read',
			'job',
		)
		if (scope.kind === 'granted' && scope.ids.size === 0) return []
		return loadOverviewUpcomingJobs({
			env: input.env,
			userId: input.user.request.org.id,
			...(scope.kind === 'granted' ? { visibleJobIds: scope.ids } : {}),
		})
	})

export const loadOrgOverviewRecentRuns = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { canReadOrgRunHistory }, { loadOverviewRecentRuns }] =
			await Promise.all([
				overviewContext(data.slug),
				import('#app/run-history-access.ts'),
				import('../../src/app/workspace-overview-data.ts'),
			])
		if (
			!(await canReadOrgRunHistory({
				env: input.env,
				request: input.user.request,
			}))
		)
			throw notFound()
		return loadOverviewRecentRuns({
			env: input.env,
			userId: input.user.request.org.id,
		})
	})

export const loadOrgOverviewRunLocations = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const [input, { canReadOrgRunHistory }, { loadOverviewRunLocations }] =
			await Promise.all([
				overviewContext(data.slug),
				import('#app/run-history-access.ts'),
				import('../../src/app/workspace-overview-data.ts'),
			])
		if (
			!(await canReadOrgRunHistory({
				env: input.env,
				request: input.user.request,
			}))
		)
			return null
		return loadOverviewRunLocations({
			env: input.env,
			userId: input.user.request.org.id,
		})
	})

/**
 * Independent Overview billing read. No workspace role yields not-found;
 * the billing summary loader returns null on billing denial or missing data.
 */
export const loadOrgOverviewBilling = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await overviewContext(data.slug)
		const { loadOrgBillingSummary } =
			await import('../../src/app/handlers/org-usage.ts')
		return {
			billing: await loadOrgBillingSummary({
				env: input.env,
				user: input.user,
				orgSlug: input.slug,
			}),
		}
	})

/** Independent Overview read for skill usage metrics. */
export const loadOrgOverviewSkills = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await overviewContext(data.slug)
		const [{ loadSkillMetrics }, { createMcpCallerContext }] =
			await Promise.all([
				import('#app/skill-metrics.ts'),
				import('#mcp/context.ts'),
			])
		return {
			skillMetrics: await loadSkillMetrics({
				env: input.env,
				callerContext: {
					...createMcpCallerContext({
						baseUrl: new URL(input.request.url).origin,
						user: input.user.mcpUser,
						source: { kind: 'session' },
					}),
					request: input.user.request,
				},
				failOnError: false,
			}),
		}
	})

export const loadOrgRepositories = createServerFn({ method: 'GET' })
	.validator(
		slugInput.extend({
			query: z.string().default(''),
			limit: z.number().int().positive().max(100).optional(),
			includeSignifierCounts: z.boolean().optional(),
			includeOpenMergeRequests: z.boolean().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [input, { orgSectionDenial }, { loadOrgRepositoriesData }] =
			await Promise.all([
				orgContext(data.slug, 'repositories'),
				import('../../src/app/org-request-binding.ts'),
				import('../../src/app/org-repositories-data.ts'),
			])
		if (orgSectionDenial(input.binding, 'repositories')) throw notFound()
		return loadOrgRepositoriesData({
			...input,
			query: data.query,
			limit: data.limit,
			includeSignifierCounts: data.includeSignifierCounts,
			includeOpenMergeRequests: data.includeOpenMergeRequests,
		})
	})

export const loadOrgRepositoryCounts = createServerFn({ method: 'GET' })
	.validator(
		slugInput.extend({
			packageSlugs: z.array(z.string().min(1).max(200)).min(1).max(48),
		}),
	)
	.handler(async ({ data }) => {
		const [input, { orgSectionDenial }, { loadOrgRepositoryCounts }] =
			await Promise.all([
				orgContext(data.slug, 'repositories'),
				import('../../src/app/org-request-binding.ts'),
				import('../../src/app/org-repositories-data.ts'),
			])
		if (orgSectionDenial(input.binding, 'repositories')) throw notFound()
		return loadOrgRepositoryCounts({
			...input,
			packageSlugs: data.packageSlugs,
		})
	})

export const loadOrgApps = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'apps')
		const [{ orgSectionDenial }, { loadOrgAppsData }] = await Promise.all([
			import('../../src/app/org-request-binding.ts'),
			import('../../src/app/org-apps-data.ts'),
		])
		if (orgSectionDenial(input.binding, 'apps')) throw notFound()
		return loadOrgAppsData(input)
	})

export const loadOrgDirectInvite = createServerFn({ method: 'GET' })
	.validator(z.object({ token: z.string().min(1) }))
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getEnv },
			{ getRequest, setResponseHeader },
			{ loadDirectInvitePageData },
			{ setAuthSessionSecret },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('../../src/app/env.ts'),
			import('@tanstack/react-start/server'),
			import('../../src/app/handlers/org-direct-invite.ts'),
			import('../../src/app/auth-session.ts'),
		])
		const bindings = getEnv(env)
		setAuthSessionSecret(bindings.COOKIE_SECRET)
		setResponseHeader('Cache-Control', 'no-store')
		return loadDirectInvitePageData({
			env: bindings,
			request: getRequest(),
			token: data.token,
		})
	})
