// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { buildCredentialCreateHref } from '#universal/credential-contracts.ts'
import type { OrgBillingCheckoutLoaderData } from '#universal/loader-data.ts'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { notFound, redirect } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { readJsonRecord } from './json-value.ts'

export const loadSecretsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			selectedSecretId: z.string().nullable(),
			create: z.boolean(),
			creation: z.object({
				name: z.string().nullable(),
				provider: z.string().nullable(),
				description: z.string().nullable(),
				allowedHosts: z.array(z.string()),
				packageKodyId: z.string().nullable(),
				needKey: z.string().nullable(),
				packageScopedTo: z.string().nullable(),
				packageScopeMissingId: z.boolean(),
				expiresAt: z.string().nullable(),
				allowedPackages: z.array(z.string()),
			}),
			approval: z.object({
				hosts: z.array(z.string()),
				names: z.array(z.string()),
				packageId: z.string().optional(),
				scope: z.enum(['user', 'package', 'session']),
				storagePackageId: z.string().optional(),
				sessionId: z.string().optional(),
			}),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountSecretsSelection },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-secrets-data.ts',
							() => import('../../src/app/account-secrets-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = routes.orgSecrets.href({ orgSlug: data.orgSlug })
				if (data.create && data.creation.name) {
					return yield* Effect.fail(
						redirect({
							href:
								buildCredentialCreateHref({
									...data.creation,
									orgSlug: data.orgSlug,
									kind: 'secret',
								}) +
								(data.creation.packageScopeMissingId ? '&scope=package' : ''),
							statusCode: 302,
						}),
					)
				}
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'secrets',
					returnTo: pathname,
				})
				const payload = yield* legacy('loadAccountSecretsSelection', () =>
					loadAccountSecretsSelection({
						env: bindings,
						user,
						selectedSecretId: data.selectedSecretId,
						approval: data.approval,
					}),
				)
				return {
					payload,
					head: loadDocumentHead('orgSecrets', pathname, {
						accountSecrets: payload,
					}),
				}
			}),
		),
	)

export const loadMemoriesPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			memoryId: z.string().trim().min(1).optional(),
			selected: z.string().trim().min(1).optional(),
			query: z.string().default(''),
			includeDeleted: z.boolean().default(false),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountMemoriesData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-memories-data.ts',
							() => import('../../src/app/account-memories-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname =
					routes.orgMemories.href({ orgSlug: data.orgSlug }) +
					(data.memoryId ? `/${encodeURIComponent(data.memoryId)}` : '')
				const params = new URLSearchParams()
				if (data.selected) params.set('selected', data.selected)
				if (data.query) params.set('q', data.query)
				if (data.includeDeleted) params.set('includeDeleted', 'true')
				const search = params.size ? `?${params}` : ''
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'memories',
					returnTo: pathname + search,
				})
				const payload = yield* legacy('loadAccountMemoriesData', () =>
					loadAccountMemoriesData({
						env: bindings,
						user,
						query: data.query,
						includeDeleted: data.includeDeleted,
						selectedMemoryId: data.memoryId ?? data.selected ?? null,
					}),
				)
				return {
					payload,
					head: loadDocumentHead(
						'orgMemories',
						pathname,
						{ accountMemories: payload },
						search,
					),
				}
			}),
		),
	)
export const loadJobsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			jobId: z.string().optional(),
			selected: z.string().optional(),
		}),
	)
	.handler(({ data: input }) =>
		runEdge(
			Effect.gen(function* () {
				const { loadScopedCollection } = yield* loadServerModule(
					'./collection-context.ts',
					() => import('./collection-context.ts'),
				)
				const pathname =
					routes.orgJobs.href({ orgSlug: input.orgSlug }) +
					(input.jobId ? `/${encodeURIComponent(input.jobId)}` : '')
				const search = input.selected
					? `?${new URLSearchParams({ selected: input.selected })}`
					: ''
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: input.orgSlug,
					section: 'jobs',
					returnTo: pathname + search,
				})
				const [{ loadAccountJobsData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/account-jobs-data.ts',
								() => import('../../src/app/account-jobs-data.ts'),
							),
							loadServerModule(
								'./document-head.ts',
								() => import('./document-head.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const data = yield* legacy('loadAccountJobsData', () =>
					loadAccountJobsData({
						env: bindings,
						user,
						selectedJobId:
							input.jobId?.trim() || input.selected?.trim() || null,
					}),
				)
				const payload = {
					...data,
					selectedJob: data.selectedJob
						? {
								...data.selectedJob,
								params: data.selectedJob.params
									? readJsonRecord(data.selectedJob.params)
									: null,
							}
						: null,
				}
				return {
					payload,
					head: loadDocumentHead(
						'orgJobs',
						pathname,
						{ accountJobs: payload },
						search,
					),
				}
			}),
		),
	)

export const loadWorkflowsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			workflowId: z.string().optional(),
			selected: z.string().optional(),
		}),
	)
	.handler(({ data: input }) =>
		runEdge(
			Effect.gen(function* () {
				const { loadScopedCollection } = yield* loadServerModule(
					'./collection-context.ts',
					() => import('./collection-context.ts'),
				)
				const pathname =
					routes.orgWorkflows.href({ orgSlug: input.orgSlug }) +
					(input.workflowId ? `/${encodeURIComponent(input.workflowId)}` : '')
				const search = input.selected
					? `?${new URLSearchParams({ selected: input.selected })}`
					: ''
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: input.orgSlug,
					section: 'workflows',
					returnTo: pathname + search,
				})
				const [{ loadAccountWorkflowsData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/account-workflows-data.ts',
								() => import('../../src/app/account-workflows-data.ts'),
							),
							loadServerModule(
								'./document-head.ts',
								() => import('./document-head.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const payload = yield* legacy('loadAccountWorkflowsData', () =>
					loadAccountWorkflowsData({
						env: bindings,
						user,
						selectedWorkflowId:
							input.workflowId?.trim() || input.selected?.trim() || null,
					}),
				)
				return {
					payload,
					head: loadDocumentHead(
						'orgWorkflows',
						pathname,
						{ accountWorkflows: payload },
						search,
					),
				}
			}),
		),
	)

export const loadWaitingPage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountWaitingData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-waiting-data.ts',
							() => import('../../src/app/account-waiting-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = routes.orgWaiting.href({ orgSlug: data.orgSlug })
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'waiting',
					returnTo: pathname,
				})
				const payload = yield* Effect.gen(function* () {
					const effectValue1 = yield* loadServerModule(
						'cloudflare:workers',
						() => import('cloudflare:workers'),
					)
					return yield* legacy('loadAccountWaitingData', () =>
						loadAccountWaitingData({
							env: bindings,
							user,
							waitUntil: effectValue1.waitUntil,
						}),
					)
				})
				return {
					payload,
					head: loadDocumentHead('orgWaiting', pathname, {
						accountWaiting: payload,
					}),
				}
			}),
		),
	)

export const loadExperimentsPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(() =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ loadAccountExperimentsData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-experiments-data.ts',
							() => import('../../src/app/account-experiments-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = '/account/experiments'
				const { bindings, user } = yield* loadPersonalCollection(pathname)
				const payload = yield* legacy('loadAccountExperimentsData', () =>
					loadAccountExperimentsData({
						db: bindings.APP_DB,
						userId: user.userId,
					}),
				)
				return {
					payload,
					head: loadDocumentHead('accountExperiments', pathname, {
						accountExperiments: payload,
					}),
				}
			}),
		),
	)

export const loadConnectedAppsPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(() =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ loadAccountConnectedAppsData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-connected-apps.ts',
							() => import('../../src/app/handlers/account-connected-apps.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = '/account/connected-apps'
				const { bindings, user } = yield* loadPersonalCollection(pathname)
				const payload = yield* legacy('loadAccountConnectedAppsData', () =>
					loadAccountConnectedAppsData({
						env: bindings,
						user,
					}),
				)
				return {
					payload,
					head: loadDocumentHead('accountConnectedApps', pathname, {
						accountConnectedApps: payload,
					}),
				}
			}),
		),
	)

export const loadActivityPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			selectedRunId: z.string().nullable(),
			viewFilter: z.enum(['errors', 'recent']),
			statusFilter: z.enum(['error', 'all', 'success', 'running']),
			surfaceFilter: z.enum([
				'all',
				'execute',
				'export',
				'subscription',
				'app_fetch',
				'app_realtime',
				'job',
				'workflow',
				'webhook',
			]),
			triageFilter: z.enum(['open', 'ignored', 'resolved', 'all']),
			cursor: z.string().nullable(),
		}),
	)
	.handler(({ data: input }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountActivityData },
					{ canReadOrgRunHistory },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-activity-data.ts',
							() => import('../../src/app/account-activity-data.ts'),
						),
						loadServerModule(
							'../../src/app/run-history-access.ts',
							() => import('../../src/app/run-history-access.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = routes.orgActivity.href({ orgSlug: input.orgSlug })
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: input.orgSlug,
					section: 'activity',
					returnTo: pathname,
				})
				if (
					!(yield* legacy('canReadOrgRunHistory', () =>
						canReadOrgRunHistory({ env: bindings, request: user.request }),
					))
				) {
					return {
						payload: null,
						head: loadDocumentHead('orgActivity', pathname),
					}
				}
				const data = yield* legacy('loadAccountActivityData', () =>
					loadAccountActivityData({
						env: bindings,
						user,
						...input,
					}),
				)
				const payload = {
					...data,
					selectedRun: data.selectedRun
						? {
								...data.selectedRun,
								metadata: readJsonRecord(data.selectedRun.metadata),
								logs: data.selectedRun.logs.map((log) => ({
									...log,
									fields: log.fields ? readJsonRecord(log.fields) : null,
								})),
							}
						: null,
				}

				return {
					payload,
					head: loadDocumentHead('orgActivity', pathname, {
						accountActivity: payload,
					}),
				}
			}),
		),
	)

export const loadBillingPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			billing: z.string().nullable(),
			error: z.string().nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadOrgBillingPageData, resolveOrgBillingAccess },
					{ loadDocumentHead },
					{ orgBillingPath },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-billing.ts',
							() => import('../../src/app/handlers/org-billing.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'../../universal/org-pages.ts',
							() => import('../../universal/org-pages.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = orgBillingPath(data.orgSlug)
				const params = new URLSearchParams()
				if (data.billing !== null) params.set('billing', data.billing)
				if (data.error !== null) params.set('error', data.error)
				const search = params.size ? `?${params}` : ''
				const { bindings, request, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'billing',
					returnTo: pathname + search,
				})
				const access = yield* legacy('resolveOrgBillingAccess', () =>
					resolveOrgBillingAccess({
						orgSlug: data.orgSlug,
						request,
						env: bindings,
						user,
						permission: 'billing:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(access.status)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}
				const payload = yield* legacy('loadOrgBillingPageData', () =>
					loadOrgBillingPageData({
						env: bindings,
						user,
						org: access.org,
						errorCode: data.error,
						noticeCode: data.billing,
					}),
				)
				if (!payload) return yield* Effect.fail(notFound())
				return {
					payload,
					head: loadDocumentHead(
						'orgBilling',
						pathname,
						{ accountBilling: payload },
						search,
					),
				}
			}),
		),
	)

export const loadUsagePage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			credits: z.string().nullable(),
			error: z.string().nullable(),
			topup: z.string().nullable(),
			sessionId: z.string().nullable(),
			hash: z.string().optional(),
			navigationSearch: z.array(z.tuple([z.string(), z.string()])).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection, loadPersonalCollection },
					{ loadOrgUsagePageResult },
					{ loadDocumentHead },
					{ orgUsagePath },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-usage.ts',
							() => import('../../src/app/handlers/org-usage.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'../../universal/org-pages.ts',
							() => import('../../universal/org-pages.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = data.orgSlug
					? orgUsagePath(data.orgSlug)
					: '/account/usage'
				const params = new URLSearchParams()
				for (const [key, value] of [
					['credits', data.credits],
					['error', data.error],
					['topup', data.topup],
					['session_id', data.sessionId],
				] as const)
					if (value !== null) params.set(key, value)
				const search = params.size ? `?${params}` : ''
				const hash = data.hash ? `#${data.hash.replace(/^#/, '')}` : ''
				if (!data.orgSlug) {
					const navigationParams = new URLSearchParams(
						data.navigationSearch ?? params,
					)
					const navigationSearch = navigationParams.size
						? `?${navigationParams}`
						: ''
					const { bindings, user } = yield* loadPersonalCollection(
						pathname + navigationSearch + hash,
					)
					const { personalUsageSlug } = yield* loadServerModule(
						'../../src/app/handlers/account-usage.ts',
						() => import('../../src/app/handlers/account-usage.ts'),
					)
					return yield* Effect.fail(
						redirect({
							href:
								orgUsagePath(
									yield* legacy('personalUsageSlug', () =>
										personalUsageSlug(bindings, user),
									),
								) +
								navigationSearch +
								hash,
							statusCode: 302,
						}),
					)
				}
				const { orgSlug } = data
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug,
					section: 'usage',
					returnTo: pathname + search,
				})
				const result = yield* legacy('loadOrgUsagePageResult', () =>
					loadOrgUsagePageResult({
						...data,
						orgSlug,
						env: bindings,
						user,
					}),
				)
				if (result.kind === 'denied') {
					if (result.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(result.status)
					return yield* Effect.fail(new PermissionDeniedError(result.error))
				}
				return {
					payload: result.payload,
					head: loadDocumentHead(
						'orgUsage',
						pathname,
						{ accountUsage: result.payload },
						search,
					),
				}
			}),
		),
	)

export const loadConnectionsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			view: z.enum(['list', 'usage', 'new']),
			agent: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { loadScopedCollection } = yield* loadServerModule(
					'./collection-context.ts',
					() => import('./collection-context.ts'),
				)
				const { isAccountConnectionAgent } = yield* loadServerModule(
					'../../universal/account-connections.ts',
					() => import('../../universal/account-connections.ts'),
				)
				if (
					data.agent &&
					(data.view !== 'new' || !isAccountConnectionAgent(data.agent))
				)
					return yield* Effect.fail(notFound())
				const pathname =
					routes.orgAgents.href({ orgSlug: data.orgSlug }) +
					(data.view === 'list' ? '' : `/${data.view}`) +
					(data.agent ? `/${encodeURIComponent(data.agent)}` : '')
				const { bindings, request, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'agents',
					returnTo: pathname,
				})
				const [{ loadAccountConnectedAgentsData }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/app/handlers/account-connected-agents.ts',
								() =>
									import('../../src/app/handlers/account-connected-agents.ts'),
							),
							loadServerModule(
								'./document-head.ts',
								() => import('./document-head.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const payload = yield* legacy('loadAccountConnectedAgentsData', () =>
					loadAccountConnectedAgentsData({
						env: bindings,
						requestUrl: request.url,
						user,
					}),
				)
				return {
					payload,
					head: loadDocumentHead('orgAgents', pathname, {
						accountConnectedAgents: payload,
					}),
				}
			}),
		),
	)

export const loadMcpOauthClientsPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(() =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ loadClientsPayload },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-oauth-clients.ts',
							() =>
								import('../../src/app/handlers/account-mcp-oauth-clients.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = '/account/mcp-oauth-clients'
				const { bindings, user } = yield* loadPersonalCollection(pathname)
				const payload = yield* legacy('loadClientsPayload', () =>
					loadClientsPayload(bindings.APP_DB, user.userId),
				)
				return {
					payload,
					head: loadDocumentHead('accountMcpOauthClients', pathname, {
						accountMcpOauthClients: payload,
					}),
				}
			}),
		),
	)

export const loadWebhooksPage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountWebhooksData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/package-webhooks-data.ts',
							() => import('../../src/app/package-webhooks-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = routes.orgWebhooks.href({ orgSlug: data.orgSlug })
				const { bindings, user, request } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'webhooks',
					returnTo: pathname,
				})
				const payload = yield* legacy('loadAccountWebhooksData', () =>
					loadAccountWebhooksData({
						env: bindings,
						user,
						requestUrl: request.url,
					}),
				)
				return {
					payload,
					head: loadDocumentHead('orgWebhooks', pathname, {
						accountWebhooks: payload,
					}),
				}
			}),
		),
	)

export const loadSecretProvidersPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			approve: z.boolean().optional(),
			provider: z.string().optional(),
			ref: z.string().optional(),
			packageId: z.string().optional(),
			packageName: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountSecretProvidersData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-secret-providers-data.ts',
							() => import('../../src/app/account-secret-providers-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname =
					routes.orgSecretProviders.href({ orgSlug: data.orgSlug }) +
					(data.approve ? '/approve' : '')
				const params = new URLSearchParams()
				if (data.provider) params.set('provider', data.provider)
				if (data.ref) params.set('ref', data.ref)
				if (data.packageId) params.set('package_id', data.packageId)
				if (data.packageName) params.set('package', data.packageName)
				const search = params.size ? `?${params}` : ''
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'secret-providers',
					returnTo: pathname + search,
				})
				const payload = yield* legacy('loadAccountSecretProvidersData', () =>
					loadAccountSecretProvidersData({
						env: bindings,
						userId: ownerIdFromCaller({
							request: user.request,
							user: user.mcpUser,
						}),
						email: user.email,
						approval: data,
					}),
				)
				return {
					payload,
					head: loadDocumentHead(
						'orgSecretProviders',
						pathname,
						{ accountSecretProviders: payload },
						search,
					),
				}
			}),
		),
	)

export const loadMcpServersPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			serverId: z.string().optional(),
			packageId: z.string().optional(),
			packageName: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { loadScopedCollection } = yield* loadServerModule(
					'./collection-context.ts',
					() => import('./collection-context.ts'),
				)
				const pathname =
					routes.orgMcpServers.href({ orgSlug: data.orgSlug }) +
					(data.serverId ? `/${encodeURIComponent(data.serverId)}` : '')
				const params = new URLSearchParams()
				if (data.packageId) params.set('package_id', data.packageId)
				if (data.packageName) params.set('package', data.packageName)
				const search = params.size ? `?${params}` : ''
				const { bindings, request, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'mcp-servers',
					returnTo: pathname + search,
				})
				const [
					{ loadAccountMcpServersData },
					{ loadDocumentHead },
					{ waitUntil },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/app/account-mcp-servers-data.ts',
							() => import('../../src/app/account-mcp-servers-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const payload = yield* legacy('loadAccountMcpServersData', () =>
					loadAccountMcpServersData({
						env: bindings,
						user,
						requestUrl: request.url,
						waitUntil,
					}),
				)
				return {
					payload,
					head: loadDocumentHead('orgMcpServers', pathname, {
						accountMcpServers: payload,
					}),
				}
			}),
		),
	)

export const loadIntegrationsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			integrationName: z.string().optional(),
			appSlug: z.string().optional(),
			approve: z.boolean().optional(),
			name: z.string().optional(),
			packageId: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadAccountIntegrationsData },
					{ loadDocumentHead },
					{ waitUntil },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-integrations-data.ts',
							() => import('../../src/app/account-integrations-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname =
					routes.orgIntegrations.href({ orgSlug: data.orgSlug }) +
					(data.appSlug
						? `/apps/${encodeURIComponent(data.appSlug)}`
						: data.approve
							? '/approve'
							: data.integrationName
								? `/${encodeURIComponent(data.integrationName)}`
								: '')
				const params = new URLSearchParams()
				if (data.name) params.set('name', data.name)
				if (data.packageId) params.set('package_id', data.packageId)
				const search = params.size ? `?${params}` : ''
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'integrations',
					returnTo: pathname + search,
				})
				const payload = yield* legacy('loadAccountIntegrationsData', () =>
					loadAccountIntegrationsData(bindings, user, {
						waitUntil,
						approvalName: data.name,
						approvalPackageId: data.packageId,
					}),
				)
				return {
					payload,
					head: loadDocumentHead(
						'orgIntegrations',
						pathname,
						{ accountIntegrations: payload },
						search,
					),
				}
			}),
		),
	)

export const loadMovePlanPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			to: z.string().max(64).nullable(),
			interval: z.string().max(8).nullable(),
			billing: z.string().max(64).nullable(),
			transfer: z.string().max(64).nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ resolveOrgBillingAccess },
					{ loadPlanTransferPageData },
					{ loadDocumentHead },
					{ orgBillingPath },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-billing.ts',
							() => import('../../src/app/handlers/org-billing.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/plan-transfer.ts',
							() => import('../../src/app/handlers/plan-transfer.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'../../universal/org-pages.ts',
							() => import('../../universal/org-pages.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = `${orgBillingPath(data.orgSlug)}/move-plan`
				const params = new URLSearchParams()
				for (const key of ['to', 'interval', 'billing', 'transfer'] as const) {
					const value = data[key]
					if (value !== null) params.set(key, value)
				}
				const search = params.size ? `?${params}` : ''
				const { bindings, request, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'billing',
					returnTo: pathname + search,
				})
				const access = yield* legacy('resolveOrgBillingAccess', () =>
					resolveOrgBillingAccess({
						orgSlug: data.orgSlug,
						request,
						env: bindings,
						user,
						permission: 'billing:read',
					}),
				)
				if (!access.ok) {
					if (access.status === 404) return yield* Effect.fail(notFound())
					const { setResponseStatus } = yield* loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					)
					setResponseStatus(access.status)
					return yield* Effect.fail(new PermissionDeniedError(access.error))
				}
				const payload = yield* legacy('loadPlanTransferPageData', () =>
					loadPlanTransferPageData({
						env: bindings,
						user,
						org: access.org,
						targetSlug: data.to,
						interval: data.interval,
						noticeCode: data.billing,
						transferId: data.transfer,
					}),
				)
				return {
					payload,
					head: loadDocumentHead(
						'orgBillingMovePlan',
						pathname,
						{ accountBillingMovePlan: payload },
						search,
					),
				}
			}),
		),
	)

export const loadCheckoutLinkPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			plan: z.string().max(64).nullable(),
			interval: z.string().max(64).nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ evaluateCheckoutLinkForSession },
					{ loadDocumentHead },
					{ orgBillingPath },
					{ getRequest },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/billing/checkout-link.ts',
							() => import('../../src/billing/checkout-link.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'../../universal/org-pages.ts',
							() => import('../../universal/org-pages.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = `${orgBillingPath(data.orgSlug)}/checkout`
				const params = new URLSearchParams()
				if (data.plan !== null) params.set('plan', data.plan)
				if (data.interval !== null) params.set('interval', data.interval)
				const search = params.size ? `?${params}` : ''
				// Signed-out visitors sign in and come back to this same link.
				const { bindings, user } = yield* loadPersonalCollection(
					pathname + search,
				)
				const decision = yield* Effect.gen(function* () {
					const effectValue2 = yield* Clock.currentTimeMillis
					return yield* legacy('evaluateCheckoutLinkForSession', () =>
						evaluateCheckoutLinkForSession({
							env: bindings,
							person: user.mcpUser,
							org: data.orgSlug,
							plan: data.plan ?? 'pro',
							interval: data.interval ?? 'month',
							baseUrl: getRequest().url,
							now: new Date(effectValue2),
						}),
					)
				})
				const payload: OrgBillingCheckoutLoaderData = decision.ok
					? {
							ok: true,
							org: {
								slug: decision.org.slug,
								displayName: decision.org.displayName,
							},
							interval: decision.interval,
							offer: decision.offer
								? {
										applies: decision.offer.applies,
										message: decision.offer.applies
											? decision.offer.summary
											: decision.offer.reason,
									}
								: null,
						}
					: { ok: false, orgSlug: data.orgSlug, reason: decision.reason }
				return {
					payload,
					head: loadDocumentHead(
						'orgBillingCheckout',
						pathname,
						{ orgBillingCheckout: payload },
						search,
					),
				}
			}),
		),
	)
