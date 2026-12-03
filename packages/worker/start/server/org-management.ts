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

		return loadOrgMembersData({ ...input, org: access.org })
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

export const loadOrgSessionInsights = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'settings/session-insights')
		const [{ resolveOrgManagementAccess }, { loadOrgSessionInsightsData }] =
			await Promise.all([
				import('../../src/app/org-management-access.ts'),
				import('../../src/app/handlers/session-insights.ts'),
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

		return loadOrgSessionInsightsData({ ...input, org: access.org })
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

		return loadOrgTeamsData({ ...input, org: access.org })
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

		return loadOrgGrantsData({ ...input, org: access.org })
	})

export const loadOrgSubjectAccess = createServerFn({ method: 'GET' })
	.validator(
		slugInput.extend({
			/** `user:<id>`, `team:<id>`, or `org`. */
			subject: z.string().trim().min(1).max(220),
		}),
	)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'grants')
		const [
			{ resolveOrgManagementAccess },
			{ loadOrgSubjectAccessData, parseOrgAccessSubjectKey },
		] = await Promise.all([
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
		const loaded = await loadOrgSubjectAccessData({
			...input,
			org: access.org,
			subject,
		})
		if (!loaded) throw notFound()
		return loaded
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

async function overviewContext(slug: string) {
	const input = await orgContext(slug, 'overview')
	if (input.binding.role === null) throw notFound()
	return { ...input, slug: input.binding.org.slug ?? slug }
}

/** Overview data awaited by the route loader: repositories, upcoming jobs, and run history. */
export const loadOrgOverview = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await overviewContext(data.slug)
		const [
			{ loadOrgRepositoriesData },
			{
				loadOverviewRunHistory,
				loadOverviewUpcomingJobs,
				overviewRepositoriesLimit,
			},
			{ canReadOrgRunHistory },
			{ canReadOrgBilling },
			{ recordServerTiming },
		] = await Promise.all([
			import('../../src/app/org-repositories-data.ts'),
			import('../../src/app/workspace-overview-data.ts'),
			import('#app/run-history-access.ts'),
			import('../../src/app/handlers/org-usage.ts'),
			import('../../src/request-context.ts'),
		])
		const orgId = input.user.request.org.id
		const [repositories, upcomingJobs, runHistory, canReadBilling] =
			await recordServerTiming(
				'page',
				() =>
					Promise.all([
						loadOrgRepositoriesData({
							...input,
							query: '',
							limit: overviewRepositoriesLimit,
						}),
						loadOverviewUpcomingJobs({ env: input.env, userId: orgId }),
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
			repositories: repositories.packages,
			upcomingJobs,
			canReadBilling,
		}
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
		}),
	)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'repositories')
		const [{ orgSectionDenial }, { loadOrgRepositoriesData }] =
			await Promise.all([
				import('../../src/app/org-request-binding.ts'),
				import('../../src/app/org-repositories-data.ts'),
			])
		if (orgSectionDenial(input.binding, 'repositories')) throw notFound()
		return loadOrgRepositoriesData({
			...input,
			query: data.query,
			limit: data.limit,
		})
	})

export const loadOrgApps = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(async ({ data }) => {
		const input = await orgContext(data.slug, 'apps')
		const [
			{ orgSectionDenial },
			{ loadOrgRepositoriesData },
			{ resolvePackageAppLinks },
			{ mapWithConcurrency },
		] = await Promise.all([
			import('../../src/app/org-request-binding.ts'),
			import('../../src/app/org-repositories-data.ts'),
			import('../../src/app/package-repo-actions.ts'),
			import('../../src/concurrency.ts'),
		])
		if (orgSectionDenial(input.binding, 'apps')) throw notFound()
		const payload = await loadOrgRepositoriesData({
			...input,
			query: '',
			includeAppGrants: true,
		})
		const username = payload.profile.username
		const apps = await mapWithConcurrency(
			payload.packages.filter((pkg) => pkg.hasApp),
			6,
			async (pkg) => {
				const links = await resolvePackageAppLinks({
					env: input.env,
					username,
					kodyId: pkg.kodyId,
					viewer: input.user.mcpUser,
					ownerUserId: input.binding.org.id,
					hasPackage: true,
					hasApp: true,
				})
				return { ...pkg, appHref: links?.packageAppHref ?? null }
			},
		)
		return { username, apps }
	})
