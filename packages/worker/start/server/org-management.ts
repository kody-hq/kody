// effect-edge: TanStack Start server functions and bounded package link mapper
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { notFound } from '@tanstack/react-router'
import { z } from 'zod'

const orgContext = Effect.fn('org-management.orgContext')(function* (
	slug: string,
	section: string,
) {
	const [
		{ loadPersonalCollection },
		{ loadOrgBindingForSlug },
		{ deriveRequestContext },
	] = yield* Effect.all(
		[
			loadServerModule(
				'./collection-context.ts',
				() => import('./collection-context.ts'),
			),
			loadServerModule(
				'#worker/orgs/repo.ts',
				() => import('#worker/orgs/repo.ts'),
			),
			loadServerModule(
				'#worker/request-context/request-context.ts',
				() => import('#worker/request-context/request-context.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const {
		bindings,
		request,
		user: authenticated,
	} = yield* loadPersonalCollection(
		`/@${encodeURIComponent(slug)}/-/${section}`,
	)
	const binding = yield* legacy('loadOrgBindingForSlug', () =>
		loadOrgBindingForSlug(bindings.APP_DB, authenticated.mcpUser.userId, slug),
	)
	if (!binding) return yield* Effect.fail(notFound())
	const user = {
		...authenticated,
		request: deriveRequestContext({
			user: authenticated.mcpUser,
			source: { kind: 'session' },
			orgBinding: binding,
		}),
	}
	return { env: bindings, request, user, binding, orgSlug: slug }
})
const slugInput = z.object({ slug: z.string().regex(/^[a-zA-Z0-9_-]+$/) })

export const loadOrgMembers = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'members')
				const [{ resolveOrgManagementAccess }, { loadOrgMembersData }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/org-management-access.ts',
								() => import('../../src/app/org-management-access.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/org-members.ts',
								() => import('../../src/app/handlers/org-members.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						...input,
						permission: 'member:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(403)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}

				return yield* legacy('loadOrgMembersData', () =>
					loadOrgMembersData({ ...input, org: access.org }),
				)
			}),
		),
	)

export const loadOrgSettings = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'settings')
				const [{ resolveOrgManagementAccess }, { loadOrgSettingsData }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/org-management-access.ts',
								() => import('../../src/app/org-management-access.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/org-settings.ts',
								() => import('../../src/app/handlers/org-settings.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						...input,
						permission: 'org:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(403)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}

				return yield* legacy('loadOrgSettingsData', () =>
					loadOrgSettingsData({ ...input, org: access.org }),
				)
			}),
		),
	)

export const loadOrgSessionInsights = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'settings/session-insights')
				const [{ resolveOrgManagementAccess }, { loadOrgSessionInsightsData }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/org-management-access.ts',
								() => import('../../src/app/org-management-access.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/session-insights.ts',
								() => import('../../src/app/handlers/session-insights.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						...input,
						permission: 'org:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(403)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}

				return yield* legacy('loadOrgSessionInsightsData', () =>
					loadOrgSessionInsightsData({ ...input, org: access.org }),
				)
			}),
		),
	)

export const loadOrgTeams = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'teams')
				const [{ resolveOrgManagementAccess }, { loadOrgTeamsData }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/org-management-access.ts',
								() => import('../../src/app/org-management-access.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/org-teams.ts',
								() => import('../../src/app/handlers/org-teams.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						...input,
						permission: 'team:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(403)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}

				return yield* legacy('loadOrgTeamsData', () =>
					loadOrgTeamsData({ ...input, org: access.org }),
				)
			}),
		),
	)

export const loadOrgGrants = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'grants')
				const [{ resolveOrgManagementAccess }, { loadOrgGrantsData }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/org-management-access.ts',
								() => import('../../src/app/org-management-access.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/org-grants.ts',
								() => import('../../src/app/handlers/org-grants.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						...input,
						permission: 'member:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(403)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}

				return yield* legacy('loadOrgGrantsData', () =>
					loadOrgGrantsData({ ...input, org: access.org }),
				)
			}),
		),
	)

export const loadOrgSubjectAccess = createServerFn({ method: 'GET' })
	.validator(
		slugInput.extend({
			/** `user:<id>`, `team:<id>`, or `org`. */
			subject: z.string().trim().min(1).max(220),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'grants')
				const [
					{ resolveOrgManagementAccess },
					{ loadOrgSubjectAccessData, parseOrgAccessSubjectKey },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/app/org-management-access.ts',
							() => import('../../src/app/org-management-access.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-subject-access.ts',
							() => import('../../src/app/handlers/org-subject-access.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						...input,
						permission: 'member:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(403)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}
				const subject = parseOrgAccessSubjectKey(data.subject)
				if (!subject) return yield* Effect.fail(notFound())
				const loaded = yield* legacy('loadOrgSubjectAccessData', () =>
					loadOrgSubjectAccessData({
						...input,
						org: access.org,
						subject,
					}),
				)
				if (!loaded) return yield* Effect.fail(notFound())
				return loaded
			}),
		),
	)

export const loadOrgCollaborators = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'collaborators')
				const [{ resolveOrgManagementAccess }, { loadOrgCollaboratorsData }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/org-management-access.ts',
								() => import('../../src/app/org-management-access.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/org-collaborators.ts',
								() => import('../../src/app/handlers/org-collaborators.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const access = yield* legacy('resolveOrgManagementAccess', () =>
					resolveOrgManagementAccess({
						...input,
						permission: 'member:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(403)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}

				return yield* legacy('loadOrgCollaboratorsData', () =>
					loadOrgCollaboratorsData({ ...input, org: access.org }),
				)
			}),
		),
	)

export const loadOrgInvite = createServerFn({ method: 'GET' })
	.validator(z.object({ token: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ loadJoinPageData },
					{ setAuthSessionSecret },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/handlers/org-invite-join.ts',
							() => import('../../src/app/handlers/org-invite-join.ts'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				setResponseHeader('Cache-Control', 'no-store')
				return yield* legacy('loadJoinPageData', () =>
					loadJoinPageData({
						env: bindings,
						request: getRequest(),
						token: data.token,
					}),
				)
			}),
		),
	)

export const loadOrgOverview = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'overview')
				const { personalOrgIdForPerson } = yield* loadServerModule(
					'../../src/orgs/personal-org-id.ts',
					() => import('../../src/orgs/personal-org-id.ts'),
				)
				const resolution = input.binding
				const slug = resolution.org.slug ?? data.slug
				if (resolution.role === null) return yield* Effect.fail(notFound())

				const [
					{ loadProfileData },
					{ loadOrgRepositoriesData },
					{ loadAccountActivityData },
					{ loadAccountJobsData },
					{ loadWorkspaceRunCharts },
					{ loadOrgUsagePageResult },
					{ overviewExecutionTotals },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/app/profile-data.ts',
							() => import('../../src/app/profile-data.ts'),
						),
						loadServerModule(
							'../../src/app/org-repositories-data.ts',
							() => import('../../src/app/org-repositories-data.ts'),
						),
						loadServerModule(
							'../../src/app/account-activity-data.ts',
							() => import('../../src/app/account-activity-data.ts'),
						),
						loadServerModule(
							'../../src/app/account-jobs-data.ts',
							() => import('../../src/app/account-jobs-data.ts'),
						),
						loadServerModule(
							'../../src/run-records/service.ts',
							() => import('../../src/run-records/service.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-usage.ts',
							() => import('../../src/app/handlers/org-usage.ts'),
						),
						loadServerModule(
							'../../universal/workspace-charts.ts',
							() => import('../../universal/workspace-charts.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { loadSkillMetrics } = yield* loadServerModule(
					'#app/skill-metrics.ts',
					() => import('#app/skill-metrics.ts'),
				)
				const { createMcpCallerContext } = yield* loadServerModule(
					'#mcp/context.ts',
					() => import('#mcp/context.ts'),
				)
				const { canReadOrgRunHistory } = yield* loadServerModule(
					'#app/run-history-access.ts',
					() => import('#app/run-history-access.ts'),
				)
				const canReadRuns = yield* legacy('canReadOrgRunHistory', () =>
					canReadOrgRunHistory({
						env: input.env,
						request: input.user.request,
					}),
				)
				const [skillMetrics, repositories, activity, jobs, charts, usage] =
					yield* Effect.all(
						[
							legacy('loadSkillMetrics', () =>
								loadSkillMetrics({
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
							),
							resolution.org.id === personalOrgIdForPerson(input.user.mcpUser)
								? legacy('loadProfileData', () =>
										loadProfileData(
											input.env,
											input.request,
											input.user.username,
											undefined,
											{ query: '', limit: 5 },
										),
									)
								: legacy('loadOrgRepositoriesData', () =>
										loadOrgRepositoriesData({ ...input, query: '', limit: 5 }),
									),
							canReadRuns
								? legacy('loadAccountActivityData', () =>
										loadAccountActivityData({
											...input,
											selectedRunId: null,
											viewFilter: 'recent',
											statusFilter: 'all',
											surfaceFilter: 'all',
											triageFilter: 'all',
											cursor: null,
										}),
									)
								: Effect.sync(() => null),
							legacy('loadAccountJobsData', () =>
								loadAccountJobsData({ ...input, selectedJobId: null }),
							),
							canReadRuns
								? legacy('loadWorkspaceRunCharts', () =>
										loadWorkspaceRunCharts({
											env: input.env,
											userId: input.user.request.org.id,
										}),
									)
								: Effect.sync(() => null),
							legacy('loadOrgUsagePageResult', () =>
								loadOrgUsagePageResult({
									...input,
									orgSlug: slug,
									credits: null,
									error: null,
									topup: null,
									sessionId: null,
								}),
							),
						],
						{ concurrency: 'unbounded' },
					)
				if (!repositories) return yield* Effect.fail(notFound())
				// Total runs and Running match the chart window/filters. Open errors
				// stays Activity's untriaged count (live "is anything broken?") and is
				// labeled separately in the UI so it does not contradict Error bars.
				const runHistory =
					activity && charts
						? (() => {
								const chartTotals = overviewExecutionTotals(charts)
								return {
									charts,
									summary: {
										...activity.summary,
										since: charts.since,
										total: chartTotals.total,
										running: chartTotals.running,
										errors: activity.summary.errors,
									},
									runs: activity.runs.slice(0, 6),
								}
							})()
						: null
				return {
					slug,
					skillMetrics,
					runHistory,
					billing:
						usage.kind === 'data'
							? {
									whereItWent: usage.payload.whereItWent,
									includedCompute: usage.payload.includedCompute,
									creditsAlarm: usage.payload.creditsAlarm,
								}
							: null,
					repositories: repositories.packages,
					upcomingJobs: jobs.jobs
						.filter(
							(job) => job.enabled && !job.killSwitchEnabled && !job.expired,
						)
						.sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))
						.slice(0, 4),
				}
			}),
		),
	)

export const loadOrgRepositories = createServerFn({ method: 'GET' })
	.validator(
		slugInput.extend({
			query: z.string().default(''),
			limit: z.number().int().positive().max(100).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'repositories')
				const [
					{ orgSectionDenial },
					{ personalOrgIdForPerson },
					{ loadOrgRepositoriesData },
					{ loadProfileData },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/app/org-request-binding.ts',
							() => import('../../src/app/org-request-binding.ts'),
						),
						loadServerModule(
							'../../src/orgs/personal-org-id.ts',
							() => import('../../src/orgs/personal-org-id.ts'),
						),
						loadServerModule(
							'../../src/app/org-repositories-data.ts',
							() => import('../../src/app/org-repositories-data.ts'),
						),
						loadServerModule(
							'../../src/app/profile-data.ts',
							() => import('../../src/app/profile-data.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const binding = input.binding
				if (orgSectionDenial(binding, 'repositories'))
					return yield* Effect.fail(notFound())
				const payload =
					binding.org.id === personalOrgIdForPerson(input.user.mcpUser)
						? yield* legacy('loadProfileData', () =>
								loadProfileData(
									input.env,
									input.request,
									input.user.username,
									undefined,
									{ query: data.query, limit: data.limit },
								),
							)
						: yield* legacy('loadOrgRepositoriesData', () =>
								loadOrgRepositoriesData({
									...input,
									binding,
									query: data.query,
									limit: data.limit,
								}),
							)
				if (!payload) return yield* Effect.fail(notFound())
				return payload
			}),
		),
	)

export const loadOrgApps = createServerFn({ method: 'GET' })
	.validator(slugInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const input = yield* orgContext(data.slug, 'apps')
				const [
					{ orgSectionDenial },
					{ personalOrgIdForPerson },
					{ loadOrgRepositoriesData },
					{ loadProfileData },
					{ resolvePackageAppLinks },
					{ mapWithConcurrency },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/app/org-request-binding.ts',
							() => import('../../src/app/org-request-binding.ts'),
						),
						loadServerModule(
							'../../src/orgs/personal-org-id.ts',
							() => import('../../src/orgs/personal-org-id.ts'),
						),
						loadServerModule(
							'../../src/app/org-repositories-data.ts',
							() => import('../../src/app/org-repositories-data.ts'),
						),
						loadServerModule(
							'../../src/app/profile-data.ts',
							() => import('../../src/app/profile-data.ts'),
						),
						loadServerModule(
							'../../src/app/package-repo-actions.ts',
							() => import('../../src/app/package-repo-actions.ts'),
						),
						loadServerModule(
							'../../src/concurrency.ts',
							() => import('../../src/concurrency.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				if (orgSectionDenial(input.binding, 'apps'))
					return yield* Effect.fail(notFound())
				const payload =
					input.binding.org.id === personalOrgIdForPerson(input.user.mcpUser)
						? yield* legacy('loadProfileData', () =>
								loadProfileData(
									input.env,
									input.request,
									input.user.username,
									undefined,
									{ query: '' },
								),
							)
						: yield* legacy('loadOrgRepositoriesData', () =>
								loadOrgRepositoriesData({
									...input,
									query: '',
									includeAppGrants: true,
								}),
							)
				if (!payload) return yield* Effect.fail(notFound())
				const username = payload.profile.username
				const apps = yield* legacy('mapWithConcurrency', () =>
					mapWithConcurrency(
						payload.packages.filter((pkg) => pkg.hasApp),
						6,
						(pkg) =>
							runEdge(
								Effect.gen(function* () {
									const links = yield* legacy('resolvePackageAppLinks', () =>
										resolvePackageAppLinks({
											env: input.env,
											username,
											kodyId: pkg.kodyId,
											viewer: input.user.mcpUser,
											ownerUserId: input.binding.org.id,
											hasPackage: true,
											hasApp: true,
										}),
									)
									return { ...pkg, appHref: links?.packageAppHref ?? null }
								}),
							),
					),
				)
				return { username, apps }
			}),
		),
	)
