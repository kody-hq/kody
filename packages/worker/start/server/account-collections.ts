import type { AccountActivityRunDetail } from '../../src/app/account-activity-data.ts'
import { buildCredentialCreateHref } from '#universal/credential-contracts.ts'
import type { OrgBillingCheckoutLoaderData } from '#universal/loader-data.ts'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'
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
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadAccountSecretsSelection },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/account-secrets-data.ts'),
			import('./document-head.ts'),
		])
		const pathname = routes.orgSecrets.href({ orgSlug: data.orgSlug })
		if (data.create && data.creation.name) {
			throw redirect({
				href:
					buildCredentialCreateHref({
						...data.creation,
						orgSlug: data.orgSlug,
						kind: 'secret',
					}) + (data.creation.packageScopeMissingId ? '&scope=package' : ''),
				statusCode: 302,
			})
		}
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'secrets',
			returnTo: pathname,
		})
		const payload = await loadAccountSecretsSelection({
			env: bindings,
			user,
			selectedSecretId: data.selectedSecretId,
			approval: data.approval,
		})
		return {
			payload,
			head: loadDocumentHead('orgSecrets', pathname, {
				accountSecrets: payload,
			}),
		}
	})

export const revealAccountSecret = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			secretId: z.string().min(1),
		}),
	)
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { readAccountSecretValue }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/account-secrets-data.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'secrets',
			returnTo: routes.orgSecrets.href({ orgSlug: data.orgSlug }),
		})
		const value = await readAccountSecretValue({
			env: bindings,
			user,
			secretId: data.secretId,
		})
		if (value === null) throw notFound()
		return value
	})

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
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadAccountMemoriesData },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/account-memories-data.ts'),
			import('./document-head.ts'),
		])
		const pathname =
			routes.orgMemories.href({ orgSlug: data.orgSlug }) +
			(data.memoryId ? `/${encodeURIComponent(data.memoryId)}` : '')
		const params = new URLSearchParams()
		if (data.selected) params.set('selected', data.selected)
		if (data.query) params.set('q', data.query)
		if (data.includeDeleted) params.set('includeDeleted', 'true')
		const search = params.size ? `?${params}` : ''
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'memories',
			returnTo: pathname + search,
		})
		const payload = await loadAccountMemoriesData({
			env: bindings,
			user,
			query: data.query,
			includeDeleted: data.includeDeleted,
			selectedMemoryId: data.memoryId ?? data.selected ?? null,
		})
		return {
			payload,
			head: loadDocumentHead(
				'orgMemories',
				pathname,
				{ accountMemories: payload },
				search,
			),
		}
	})
const jobDetailInput = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	work: z.string().min(1).optional(),
	jobId: z.string().trim().min(1),
})
const jobsPageInput = jobDetailInput.partial({ jobId: true }).extend({
	page: z.number().int().positive().optional(),
})

function jobsReturnTo({ orgSlug, jobId, work }: z.infer<typeof jobsPageInput>) {
	const pathname = routes.orgJobs.href({ orgSlug })
	const target = jobId ? pathname + '/' + encodeURIComponent(jobId) : pathname
	return work ? target + '?' + new URLSearchParams({ work }) : target
}

async function jobsScope(orgSlug: string, returnTo: string) {
	const { loadScopedCollection } = await import('./collection-context.ts')
	const { bindings, user } = await loadScopedCollection({
		orgSlug,
		section: 'jobs',
		returnTo,
	})
	return { env: bindings, user }
}

type JobsScope = Awaited<ReturnType<typeof jobsScope>>

async function authorizeJobRead(scope: JobsScope, jobId: string) {
	const { authorize, orgResource } =
		await import('#worker/authorization/authorize.ts')
	const request = scope.user.request
	await authorize(
		{ env: scope.env, request },
		'job:read',
		orgResource(request, 'job', jobId),
	)
}

async function scopedJobsFor(data: z.infer<typeof jobDetailInput>) {
	const scope = await jobsScope(data.orgSlug, jobsReturnTo(data))
	await authorizeJobRead(scope, data.jobId)
	return scope
}

export const loadJobsPage = createServerFn({ method: 'GET' })
	.validator(jobsPageInput)
	.handler(async ({ data }) => {
		const pathname = routes.orgJobs.href({ orgSlug: data.orgSlug })
		const [
			scope,
			{ loadAccountJobList },
			{ loadDocumentHead },
			{ loadResourceListScope },
		] = await Promise.all([
			jobsScope(data.orgSlug, jobsReturnTo(data)),
			import('../../src/app/account-jobs-data.ts'),
			import('./document-head.ts'),
			import('#worker/authorization/authorize.ts'),
		])
		const [listScope] = await Promise.all([
			loadResourceListScope(
				{ env: scope.env, request: scope.user.request },
				'job:read',
				'job',
			),
			data.jobId ? authorizeJobRead(scope, data.jobId) : null,
		])
		const payload = await loadAccountJobList({
			...scope,
			work: data.work,
			page: data.page,
			jobId: data.jobId,
			...(listScope.kind === 'granted' ? { visibleJobIds: listScope.ids } : {}),
		})
		return {
			payload,
			head: loadDocumentHead('orgJobs', pathname),
		}
	})

export const loadJobDetail = createServerFn({ method: 'GET' })
	.validator(jobDetailInput)
	.handler(async ({ data }) => {
		const [scope, { loadAccountJobDetail }] = await Promise.all([
			scopedJobsFor(data),
			import('../../src/app/account-jobs-data.ts'),
		])
		return loadAccountJobDetail({ ...scope, jobId: data.jobId })
	})

export const loadJobRecentRuns = createServerFn({ method: 'GET' })
	.validator(jobDetailInput)
	.handler(async ({ data }) => {
		const [scope, { loadAccountJobRecentRuns }] = await Promise.all([
			scopedJobsFor(data),
			import('../../src/app/account-jobs-data.ts'),
		])
		return loadAccountJobRecentRuns({ ...scope, jobId: data.jobId })
	})

export const loadJobParams = createServerFn({ method: 'GET' })
	.validator(jobDetailInput)
	.handler(async ({ data }) => {
		const [scope, { loadAccountJobParams }] = await Promise.all([
			scopedJobsFor(data),
			import('../../src/app/account-jobs-data.ts'),
		])
		const result = await loadAccountJobParams({ ...scope, jobId: data.jobId })
		return result ? { ...result, params: readJsonRecord(result.params) } : null
	})

const workflowOrgInput = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
})

async function workflowsScope(orgSlug: string, returnTo: string) {
	const { loadScopedCollection } = await import('./collection-context.ts')
	const { bindings, user } = await loadScopedCollection({
		orgSlug,
		section: 'workflows',
		returnTo,
	})
	const { authorizeOrgWide } =
		await import('#worker/authorization/authorize.ts')
	await authorizeOrgWide({ env: bindings, request: user.request }, 'job:read')
	return { env: bindings, user }
}

export const loadWorkflowsPage = createServerFn({ method: 'GET' })
	.validator(
		workflowOrgInput.extend({
			refreshStatus: z.boolean().optional(),
			returnToWorkflowId: z.string().trim().min(1).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const pathname = routes.orgWorkflows.href({ orgSlug: data.orgSlug })
		const [scope, { loadAccountWorkflowsData }, { loadDocumentHead }] =
			await Promise.all([
				workflowsScope(
					data.orgSlug,
					data.returnToWorkflowId
						? pathname + `/${encodeURIComponent(data.returnToWorkflowId)}`
						: pathname,
				),
				import('../../src/app/account-workflows-data.ts'),
				import('./document-head.ts'),
			])
		const payload = await loadAccountWorkflowsData({
			...scope,
			selectedWorkflowId:
				data.refreshStatus === false ? (data.returnToWorkflowId ?? null) : null,
			refreshStatus: data.refreshStatus,
		})
		return {
			payload,
			head: loadDocumentHead('orgWorkflows', pathname, {
				accountWorkflows: payload,
			}),
		}
	})

export const loadWorkflowDetail = createServerFn({ method: 'GET' })
	.validator(workflowOrgInput.extend({ workflowId: z.string().trim().min(1) }))
	.handler(async ({ data }) => {
		const pathname =
			routes.orgWorkflows.href({ orgSlug: data.orgSlug }) +
			`/${encodeURIComponent(data.workflowId)}`
		const [scope, { loadAccountWorkflowDetail }] = await Promise.all([
			workflowsScope(data.orgSlug, pathname),
			import('../../src/app/account-workflows-data.ts'),
		])
		return loadAccountWorkflowDetail({ ...scope, workflowId: data.workflowId })
	})

export const loadWaitingPage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadAccountWaitingData },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/account-waiting-data.ts'),
			import('./document-head.ts'),
		])
		const pathname = routes.orgWaiting.href({ orgSlug: data.orgSlug })
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'waiting',
			returnTo: pathname,
		})
		const payload = await loadAccountWaitingData({
			includeStatus: false,
			includeOnboarding: false,
			env: bindings,
			user,
			waitUntil: (await import('cloudflare:workers')).waitUntil,
		})
		return {
			payload,
			head: loadDocumentHead('orgWaiting', pathname, {
				accountWaiting: payload,
			}),
		}
	})

export const loadWaitingApprovals = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			before: z
				.object({
					createdAt: z.string().datetime(),
					id: z.string().min(1).max(128),
				})
				.nullable(),
		}),
	)
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { listApprovalLinksForPerson }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('#worker/approval-bundles/repo.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'waiting',
			returnTo: routes.orgWaiting.href({ orgSlug: data.orgSlug }),
		})
		const { actor, org } = user.request
		if (!actor) return { links: [], nextCursor: null }
		return listApprovalLinksForPerson(bindings.APP_DB, {
			orgId: org.id,
			personUserId: actor.userId,
			before: data.before,
		})
	})

export const loadWaitingStatus = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { loadAccountWaitingStatus }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/account-waiting-data.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'waiting',
			returnTo: routes.orgWaiting.href({ orgSlug: data.orgSlug }),
		})
		return loadAccountWaitingStatus({ env: bindings, user })
	})

/** The Inbox: what needs the person, across every workspace they can open. */
export const loadInboxPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(async () => {
		const [{ loadPersonalCollection }, { loadPersonWaitingData }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/account-waiting-data.ts'),
			])
		const { bindings, user } = await loadPersonalCollection(
			routes.accountInbox.href(),
		)
		return loadPersonWaitingData({
			env: bindings,
			user,
			waitUntil: (await import('cloudflare:workers')).waitUntil,
		})
	})

export const loadInboxStatus = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(async () => {
		const [{ loadPersonalCollection }, { loadPersonWaitingStatus }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/account-waiting-data.ts'),
			])
		const { bindings, user } = await loadPersonalCollection(
			routes.accountInbox.href(),
		)
		return loadPersonWaitingStatus({ env: bindings, user })
	})

export const loadExperimentsPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(async () => {
		const [
			{ loadPersonalCollection },
			{ loadAccountExperimentsData },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/account-experiments-data.ts'),
			import('./document-head.ts'),
		])
		const pathname = '/account/experiments'
		const { bindings, user } = await loadPersonalCollection(pathname)
		const payload = await loadAccountExperimentsData({
			db: bindings.APP_DB,
			userId: user.userId,
		})
		return {
			payload,
			head: loadDocumentHead('accountExperiments', pathname, {
				accountExperiments: payload,
			}),
		}
	})

export const loadConnectedAppsPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(async () => {
		const [
			{ loadPersonalCollection },
			{ loadConnectedAppRunApprovals },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/account-connected-apps.ts'),
			import('./document-head.ts'),
		])
		const pathname = '/account/connected-apps'
		const { bindings, user } = await loadPersonalCollection(pathname)
		const payload = {
			runApprovals: await loadConnectedAppRunApprovals({ env: bindings, user }),
		}
		return {
			payload,
			head: loadDocumentHead('accountConnectedApps', pathname, {}),
		}
	})

export const loadConnectedAppsSection = createServerFn({ method: 'GET' })
	.validator(z.object({ section: z.enum(['sign-ins', 'agents']) }))
	.handler(async ({ data }) => {
		const [
			{ loadPersonalCollection },
			{ loadConnectedAppSignIns, loadConnectedAppAgents },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/account-connected-apps.ts'),
		])
		const { bindings: env, user } = await loadPersonalCollection(
			'/account/connected-apps',
		)
		return data.section === 'sign-ins'
			? { apps: await loadConnectedAppSignIns({ env, user }) }
			: await loadConnectedAppAgents({ env, user })
	})

export const loadConnectedAppRevokeOptions = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			appKey: z.string().trim().min(1).max(300),
			scope: z.string().trim().min(1).max(260).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [{ loadPersonalCollection }, { loadConnectedAppDisconnectOptions }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/handlers/account-connected-apps.ts'),
			])
		const { bindings: env, user } = await loadPersonalCollection(
			'/account/connected-apps',
		)
		return loadConnectedAppDisconnectOptions({ env, user, ...data })
	})

async function activityScope(orgSlug: string) {
	const [{ loadScopedCollection }, { canReadOrgRunHistory }] =
		await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/run-history-access.ts'),
		])
	const { bindings, user } = await loadScopedCollection({
		orgSlug,
		section: 'activity',
		returnTo: routes.orgActivity.href({ orgSlug }),
	})
	if (!(await canReadOrgRunHistory({ env: bindings, request: user.request })))
		return null
	return { env: bindings, user }
}

export const loadActivityRanOnChoices = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [scope, { loadActivityExecutionContexts }] = await Promise.all([
			activityScope(data.orgSlug),
			import('../../src/app/account-activity-data.ts'),
		])
		if (!scope) throw notFound()
		return loadActivityExecutionContexts(scope)
	})

export const loadActivitySupplement = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [scope, { loadAccountActivitySupplement }] = await Promise.all([
			activityScope(data.orgSlug),
			import('../../src/app/account-activity-data.ts'),
		])
		if (!scope) throw notFound()
		return loadAccountActivitySupplement(scope)
	})

function serializeActivityRun(run: AccountActivityRunDetail | null) {
	return run
		? {
				...run,
				metadata: readJsonRecord(run.metadata),
				logs: run.logs.map((log) => ({
					...log,
					fields: log.fields ? readJsonRecord(log.fields) : null,
				})),
			}
		: null
}

export const loadActivityRun = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			runId: z.string().trim().min(1),
		}),
	)
	.handler(async ({ data }) => {
		const [scope, { loadAccountActivityRun }] = await Promise.all([
			activityScope(data.orgSlug),
			import('../../src/app/account-activity-data.ts'),
		])
		if (!scope) return null
		return serializeActivityRun(
			await loadAccountActivityRun({ ...scope, runId: data.runId }),
		)
	})

const activityListInput = z.object({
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
	ranOnFilter: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
	cursor: z.string().nullable(),
})

export const loadActivityRows = createServerFn({ method: 'GET' })
	.validator(activityListInput.omit({ selectedRunId: true, viewFilter: true }))
	.handler(async ({ data }) => {
		const [scope, { loadAccountActivityRows }] = await Promise.all([
			activityScope(data.orgSlug),
			import('../../src/app/account-activity-data.ts'),
		])
		return scope ? loadAccountActivityRows({ ...scope, ...data }) : null
	})

export const loadActivitySummary = createServerFn({ method: 'GET' })
	.validator(activityListInput.pick({ orgSlug: true }))
	.handler(async ({ data }) => {
		const [scope, { loadAccountActivitySummary }] = await Promise.all([
			activityScope(data.orgSlug),
			import('../../src/app/account-activity-data.ts'),
		])
		return scope ? loadAccountActivitySummary(scope) : null
	})

export const loadActivityPage = createServerFn({ method: 'GET' })
	.validator(activityListInput)
	.handler(async ({ data: input }) => {
		const [scope, { loadAccountActivityListPage }, { loadDocumentHead }] =
			await Promise.all([
				activityScope(input.orgSlug),
				import('../../src/app/account-activity-data.ts'),
				import('./document-head.ts'),
			])
		return {
			payload: scope
				? await loadAccountActivityListPage({ ...scope, ...input })
				: null,
			head: loadDocumentHead(
				'orgActivity',
				routes.orgActivity.href({ orgSlug: input.orgSlug }),
			),
		}
	})

export const loadBillingPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			billing: z.string().nullable(),
			error: z.string().nullable(),
			code: z.string().max(64).nullish(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadOrgBillingPageData, resolveOrgBillingAccess },
			{ loadDocumentHead },
			{ orgBillingPath },
			{ checkoutLinkReasons },
			{ subscriptionSwitchAvailability },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/org-billing.ts'),
			import('./document-head.ts'),
			import('../../universal/org-pages.ts'),
			import('../../src/billing/checkout-link.ts'),
			import('../../src/billing/subscription-switch.ts'),
		])
		const pathname = orgBillingPath(data.orgSlug)
		const params = new URLSearchParams()
		if (data.billing !== null) params.set('billing', data.billing)
		if (data.error !== null) params.set('error', data.error)
		if (data.code) params.set('code', data.code)
		const search = params.size ? `?${params}` : ''
		const { bindings, request, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'billing',
			returnTo: pathname + search,
		})
		const access = await resolveOrgBillingAccess({
			orgSlug: data.orgSlug,
			request,
			env: bindings,
			user,
			permission: 'billing:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(access.status)
			throw new PermissionDeniedError(access.error)
		}
		const loaded = await loadOrgBillingPageData({
			env: bindings,
			user,
			org: access.org,
			errorCode: data.error,
			noticeCode: data.billing,
		})
		if (!loaded) throw notFound()
		// The refresh above can settle a pending cancellation.
		const switchAvailability = await subscriptionSwitchAvailability({
			env: bindings,
			orgId: access.org.id,
			actorUserId: user.mcpUser.userId,
		})
		const payload =
			data.code && !loaded.notice
				? { ...loaded, notice: checkoutLinkReasons.codeNotApplied }
				: loaded
		return {
			payload: { ...payload, switchAvailability },
			head: loadDocumentHead(
				'orgBilling',
				pathname,
				{ accountBilling: payload },
				search,
			),
		}
	})

export const loadBillingReferrals = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ resolveOrgBillingAccess },
			{ loadAccountBillingReferrals },
			{ orgBillingPath },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/org-billing.ts'),
			import('../../src/app/account-billing-data.ts'),
			import('../../universal/org-pages.ts'),
		])
		const { bindings, request, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'billing',
			returnTo: orgBillingPath(data.orgSlug),
		})
		const access = await resolveOrgBillingAccess({
			orgSlug: data.orgSlug,
			request,
			env: bindings,
			user,
			permission: 'billing:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(access.status)
			throw new PermissionDeniedError(access.error)
		}
		return loadAccountBillingReferrals({
			env: bindings,
			userId: user.userId,
			username: user.username,
			stableUserId: user.mcpUser.userId,
			org: access.org,
		})
	})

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
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection, loadPersonalCollection },
			{ loadOrgUsagePageResult },
			{ loadDocumentHead },
			{ orgUsagePath },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/org-usage.ts'),
			import('./document-head.ts'),
			import('../../universal/org-pages.ts'),
		])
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
			const { bindings, user } = await loadPersonalCollection(
				pathname + navigationSearch + hash,
			)
			const { personalUsageSlug } =
				await import('../../src/app/handlers/account-usage.ts')
			throw redirect({
				href:
					orgUsagePath(await personalUsageSlug(bindings, user)) +
					navigationSearch +
					hash,
				statusCode: 302,
			})
		}
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'usage',
			returnTo: pathname + search,
		})
		const result = await loadOrgUsagePageResult({
			...data,
			includeAttribution: false,
			includeLimits: false,
			orgSlug: data.orgSlug,
			env: bindings,
			user,
		})
		if (result.kind === 'denied') {
			if (result.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(result.status)
			throw new PermissionDeniedError(result.error)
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
	})

export const loadUsageAttribution = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadOrgUsageAttribution },
			{ orgUsagePath },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/org-usage.ts'),
			import('../../universal/org-pages.ts'),
		])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'usage',
			returnTo: orgUsagePath(data.orgSlug),
		})
		const result = await loadOrgUsageAttribution({
			...data,
			env: bindings,
			user,
		})
		if (result.ok) return result.breakdown
		if (result.status === 404) throw notFound()
		const { setResponseStatus } = await import('@tanstack/react-start/server')
		setResponseStatus(result.status)
		throw new PermissionDeniedError(result.error)
	})

export const loadUsageLimits = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { loadOrgUsageLimits }, { orgUsagePath }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/handlers/org-usage.ts'),
				import('../../universal/org-pages.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'usage',
			returnTo: orgUsagePath(data.orgSlug),
		})
		const result = await loadOrgUsageLimits({ ...data, env: bindings, user })
		if (result.ok) return result.limits
		if (result.status === 404) throw notFound()
		const { setResponseStatus } = await import('@tanstack/react-start/server')
		setResponseStatus(result.status)
		throw new PermissionDeniedError(result.error)
	})

export const loadConnectionsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			view: z.enum(['list', 'usage', 'new']),
			agent: z.string().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { loadScopedCollection } = await import('./collection-context.ts')
		const { isAccountConnectionAgent } =
			await import('../../universal/account-connections.ts')
		if (
			data.agent &&
			(data.view !== 'new' || !isAccountConnectionAgent(data.agent))
		)
			throw notFound()
		const pathname =
			routes.orgAgents.href({ orgSlug: data.orgSlug }) +
			(data.view === 'list' ? '' : `/${data.view}`) +
			(data.agent ? `/${encodeURIComponent(data.agent)}` : '')
		const { bindings, request, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'agents',
			returnTo: pathname,
		})
		const [{ loadAccountConnectedAgentsData }, { loadDocumentHead }] =
			await Promise.all([
				import('../../src/app/handlers/account-connected-agents.ts'),
				import('./document-head.ts'),
			])
		const payload = await loadAccountConnectedAgentsData({
			env: bindings,
			requestUrl: request.url,
			user,
			instructionsOnly: data.view === 'new',
		})
		return {
			payload,
			head: loadDocumentHead('orgAgents', pathname, {
				accountConnectedAgents: payload,
			}),
		}
	})

export const loadMcpOauthClientsPage = createServerFn({ method: 'GET' })
	.validator(z.object({}))
	.handler(async () => {
		const [
			{ loadPersonalCollection },
			{ loadClientsPayload },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/account-mcp-oauth-clients.ts'),
			import('./document-head.ts'),
		])
		const pathname = '/account/mcp-oauth-clients'
		const { bindings, user } = await loadPersonalCollection(pathname)
		const payload = await loadClientsPayload(bindings.APP_DB, user.userId)
		return {
			payload,
			head: loadDocumentHead('accountMcpOauthClients', pathname, {
				accountMcpOauthClients: payload,
			}),
		}
	})

export const loadWebhooksPage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadAccountWebhooksData },
			{ loadDocumentHead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/package-webhooks-data.ts'),
			import('./document-head.ts'),
		])
		const pathname = routes.orgWebhooks.href({ orgSlug: data.orgSlug })
		const { bindings, user, request } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'webhooks',
			returnTo: pathname,
		})
		const payload = await loadAccountWebhooksData({
			env: bindings,
			user,
			requestUrl: request.url,
		})
		return {
			payload,
			head: loadDocumentHead('orgWebhooks', pathname, {
				accountWebhooks: payload,
			}),
		}
	})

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
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadAccountSecretProvidersData },
			{ loadDocumentHead },
			{ canReadOrgSecretProviders },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/account-secret-providers-data.ts'),
			import('./document-head.ts'),
			import('../../src/app/secret-provider-access.ts'),
		])
		const pathname =
			routes.orgSecretProviders.href({ orgSlug: data.orgSlug }) +
			(data.approve ? '/approve' : '')
		const params = new URLSearchParams()
		if (data.provider) params.set('provider', data.provider)
		if (data.ref) params.set('ref', data.ref)
		if (data.packageId) params.set('package_id', data.packageId)
		if (data.packageName) params.set('package', data.packageName)
		const search = params.size ? `?${params}` : ''
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'secret-providers',
			returnTo: pathname + search,
		})
		if (
			!(await canReadOrgSecretProviders({
				env: bindings,
				request: user.request,
			}))
		)
			throw notFound()
		const payload = await loadAccountSecretProvidersData({
			env: bindings,
			userId: user.request.org.id,
			email: user.email,
			includeBindingOptions: false,
			approval: data,
		})
		return {
			payload,
			head: loadDocumentHead(
				'orgSecretProviders',
				pathname,
				{ accountSecretProviders: payload },
				search,
			),
		}
	})

export const loadSecretProviderBindingOptions = createServerFn({
	method: 'GET',
})
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			kind: z.enum(['package', 'door-secret']),
		}),
	)
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { canReadOrgSecretProviders }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/secret-provider-access.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'secret-providers',
			returnTo: routes.orgSecretProviders.href(data),
		})
		if (
			!(await canReadOrgSecretProviders({
				env: bindings,
				request: user.request,
			}))
		)
			throw notFound()
		const userId = user.request.org.id
		if (data.kind === 'door-secret') {
			const { listProviderDoorSecrets } =
				await import('../../src/app/account-secret-providers-data.ts')
			const secrets = await listProviderDoorSecrets({ env: bindings, userId })
			return secrets.map(({ id, name }) => ({ id, label: name }))
		}
		const { listSavedPackagesByUserId } =
			await import('#worker/package-registry/repo.ts')
		const packages = await listSavedPackagesByUserId(bindings.APP_DB, {
			userId,
		})
		return packages.map(({ id, kodyId }) => ({ id, label: kodyId }))
	})

export const loadMcpServersPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			serverId: z.string().optional(),
			packageId: z.string().optional(),
			packageName: z.string().optional(),
			includeStatus: z.boolean().default(false),
			hostedName: z.string().min(1).max(64).optional(),
		}),
	)
	.handler(async ({ data }) => {
		const { loadScopedCollection } = await import('./collection-context.ts')
		const pathname =
			routes.orgMcpServers.href({ orgSlug: data.orgSlug }) +
			(data.serverId ? `/${encodeURIComponent(data.serverId)}` : '')
		const params = new URLSearchParams()
		if (data.packageId) params.set('package_id', data.packageId)
		if (data.packageName) params.set('package', data.packageName)
		const search = params.size ? `?${params}` : ''
		const { bindings, request, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'mcp-servers',
			returnTo: pathname + search,
		})
		const [
			{ loadAccountMcpServersData },
			{ loadDocumentHead },
			{ waitUntil },
			{ supportingRead },
		] = await Promise.all([
			import('../../src/app/account-mcp-servers-data.ts'),
			import('./document-head.ts'),
			import('cloudflare:workers'),
			import('./supporting-read.ts'),
		])
		const { hostedName } = data
		const [payload, hostedPreset] = await Promise.all([
			loadAccountMcpServersData({
				env: bindings,
				user,
				requestUrl: request.url,
				includeStatus: data.includeStatus,
				packageOptions: { approvalPackageId: data.packageId },
				waitUntil,
			}),
			hostedName && !data.includeStatus
				? supportingRead('load-hosted-mcp-preset', async () => {
						const { getPublishedHostedMcpPreset } =
							await import('#worker/integrations/hosted-mcp-catalog.ts')
						const preset = await getPublishedHostedMcpPreset(
							bindings.APP_DB,
							hostedName,
						)
						if (!preset) return null
						const { getHostedMcpSetupName } =
							await import('#worker/mcp-client/settings-repo.ts')
						const suggestedName = await getHostedMcpSetupName({
							db: bindings.APP_DB,
							userId: user.request.org.id,
							name: preset.name,
						})
						return { ...preset, suggestedName }
					})
				: null,
		])
		return {
			payload,
			hostedPreset,
			head: loadDocumentHead('orgMcpServers', pathname, {
				accountMcpServers: payload,
			}),
		}
	})

export const loadMcpServerUsagePackages = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { loadIntegrationPackageOptions }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/account-integrations-data.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'mcp-servers',
			returnTo: routes.orgMcpServers.href(data),
		})
		return loadIntegrationPackageOptions(bindings, user)
	})

export const loadIntegrationsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			integrationName: z.string().optional(),
			appSlug: z.string().optional(),
			builtIn: z.boolean().optional(),
			approve: z.boolean().optional(),
			name: z.string().optional(),
			packageId: z.string().optional(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadAccountIntegrationsData },
			{ loadDocumentHead },
			{ waitUntil },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/account-integrations-data.ts'),
			import('./document-head.ts'),
			import('cloudflare:workers'),
		])
		const pathname =
			routes.orgIntegrations.href({ orgSlug: data.orgSlug }) +
			(data.appSlug
				? `/${data.builtIn ? 'built-in' : 'apps'}/${encodeURIComponent(data.appSlug)}`
				: data.approve
					? '/approve'
					: data.integrationName
						? `/${encodeURIComponent(data.integrationName)}`
						: '')
		const params = new URLSearchParams()
		if (data.name) params.set('name', data.name)
		if (data.packageId) params.set('package_id', data.packageId)
		const search = params.size ? `?${params}` : ''
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'integrations',
			returnTo: pathname + search,
		})
		const payload = await loadAccountIntegrationsData(bindings, user, {
			waitUntil,
			includeSavedPackages: false,
			includePlatformCatalog: false,
			approvalName: data.name,
			approvalPackageId: data.packageId,
		})
		return {
			payload,
			head: loadDocumentHead(
				'orgIntegrations',
				pathname,
				{ accountIntegrations: payload },
				search,
			),
		}
	})

export const loadIntegrationPlatformCatalog = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadPlatformIntegrationCatalog },
			{ supportingRead },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/platform-integration-catalog.ts'),
			import('./supporting-read.ts'),
		])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'integrations',
			returnTo: routes.orgIntegrations.href({ orgSlug: data.orgSlug }),
		})
		const [apps, hosted] = await Promise.all([
			loadPlatformIntegrationCatalog({
				env: bindings,
				userId: user.request.org.id,
				orgSlug: data.orgSlug,
			}),
			supportingRead('load-hosted-mcp-catalog', async () => {
				const { listPublishedHostedMcpPresets } =
					await import('#worker/integrations/hosted-mcp-catalog.ts')
				return listPublishedHostedMcpPresets(bindings.APP_DB)
			}),
		])
		return { apps, hosted }
	})

export const loadIntegrationUsagePackages = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { loadIntegrationPackageOptions }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('../../src/app/account-integrations-data.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'integrations',
			returnTo: routes.orgIntegrations.href(data),
		})
		return loadIntegrationPackageOptions(bindings, user)
	})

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
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ resolveOrgBillingAccess },
			{ loadPlanTransferPageData },
			{ loadDocumentHead },
			{ orgBillingPath },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/app/handlers/org-billing.ts'),
			import('../../src/app/handlers/plan-transfer.ts'),
			import('./document-head.ts'),
			import('../../universal/org-pages.ts'),
		])
		const pathname = `${orgBillingPath(data.orgSlug)}/move-plan`
		const params = new URLSearchParams()
		for (const key of ['to', 'interval', 'billing', 'transfer'] as const) {
			const value = data[key]
			if (value !== null) params.set(key, value)
		}
		const search = params.size ? `?${params}` : ''
		const { bindings, request, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'billing',
			returnTo: pathname + search,
		})
		const access = await resolveOrgBillingAccess({
			orgSlug: data.orgSlug,
			request,
			env: bindings,
			user,
			permission: 'billing:read',
		})
		if (!access.ok) {
			if (access.status === 404) throw notFound()
			const { setResponseStatus } = await import('@tanstack/react-start/server')
			setResponseStatus(access.status)
			throw new PermissionDeniedError(access.error)
		}
		const payload = await loadPlanTransferPageData({
			env: bindings,
			user,
			org: access.org,
			targetSlug: data.to,
			interval: data.interval,
			noticeCode: data.billing,
			transferId: data.transfer,
		})
		return {
			payload,
			head: loadDocumentHead(
				'orgBillingMovePlan',
				pathname,
				{ accountBillingMovePlan: payload },
				search,
			),
		}
	})

export const loadCheckoutLinkPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			plan: z.string().max(64).nullable(),
			interval: z.string().max(64).nullable(),
			code: z.string().max(64).nullish(),
		}),
	)
	.handler(async ({ data }) => {
		const [
			{ loadPersonalCollection },
			{ evaluateCheckoutLinkForSession },
			{ loadDocumentHead },
			{ orgBillingPath },
			{ getRequest },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../../src/billing/checkout-link.ts'),
			import('./document-head.ts'),
			import('../../universal/org-pages.ts'),
			import('@tanstack/react-start/server'),
		])
		const pathname = `${orgBillingPath(data.orgSlug)}/checkout`
		const params = new URLSearchParams()
		if (data.plan !== null) params.set('plan', data.plan)
		if (data.interval !== null) params.set('interval', data.interval)
		if (data.code) params.set('code', data.code)
		const search = params.size ? `?${params}` : ''
		// Signed-out visitors sign in and come back to this same link.
		const { bindings, user } = await loadPersonalCollection(pathname + search)
		const decision = await evaluateCheckoutLinkForSession({
			env: bindings,
			person: user.mcpUser,
			org: data.orgSlug,
			plan: data.plan ?? 'pro',
			interval: data.interval ?? 'month',
			promoCode: data.code,
			baseUrl: getRequest().url,
			now: new Date(),
		})
		const payload: OrgBillingCheckoutLoaderData = decision.ok
			? {
					ok: true,
					org: {
						slug: decision.org.slug,
						displayName: decision.org.displayName,
					},
					interval: decision.interval,
					codeNote: decision.codeNote,
					...(decision.giftTrialCheckout
						? { giftTrialCheckout: decision.giftTrialCheckout }
						: {}),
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
	})
