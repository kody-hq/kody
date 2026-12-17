import { waitUntil } from 'cloudflare:workers'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { canReadOrgRunHistory } from '#app/run-history-access.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { auditDatabaseFromEnv } from '#worker/audit-log.ts'
import { loadResourceListScope } from '#worker/authorization/authorize.ts'
import {
	apiTokenLifetimeAliases,
	listApiTokens,
	mintApiToken,
	revokeApiToken,
} from '#worker/api-tokens/service.ts'
import { authenticateApiRequest } from '#worker/open-api/authenticate.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import {
	loadOverviewRecentRuns,
	loadOverviewUpcomingJobs,
} from '../../src/app/workspace-overview-data.ts'
import { runDisplayName } from '../pages/account-activity-shared.ts'
import { getStartRequestEnv } from './request-env.ts'

const headers = { 'Cache-Control': 'private, no-store' }
const widgetTokenName = 'Kody app widget'

/**
 * The signed-in Kody app calls this from its web view (same origin, session
 * cookie) to get a read-only token its Home Screen widget can use in the
 * background. The widget never sees the browser session. Each call revokes the
 * person's earlier widget tokens, so a phone holds at most one.
 */
export async function mobileWidgetTokenHttp({ request }: { request: Request }) {
	const env = getStartRequestEnv()
	if (
		request.headers.get('Content-Type')?.split(';')[0]?.trim() !==
			'application/json' ||
		request.headers.get('Origin') !== new URL(request.url).origin
	)
		return Response.json({ error: 'Forbidden.' }, { status: 403, headers })
	const user = await readAuthenticatedAppUser(request, env)
	if (!user)
		return Response.json({ error: 'Unauthorized.' }, { status: 401, headers })
	if (!(await canReadOrgRunHistory({ env, request: user.request })))
		return Response.json({ error: 'Forbidden.' }, { status: 403, headers })
	const personId = user.mcpUser.userId
	const earlier = await listApiTokens({ db: env.APP_DB, userId: personId })
	await Promise.all(
		earlier
			.filter((token) => token.created_via === 'mobile-widget')
			.map((token) =>
				revokeApiToken({ db: env.APP_DB, userId: personId, tokenId: token.id }),
			),
	)
	const auditDb = auditDatabaseFromEnv(env)
	const minted = await mintApiToken({
		db: env.APP_DB,
		...(auditDb ? { auditDb } : {}),
		userId: personId,
		orgId: user.request.org.id,
		orgBinding: 'org',
		name: widgetTokenName,
		scopes: ['job:read'],
		...apiTokenLifetimeAliases.long,
		createdVia: 'mobile-widget',
	})
	return Response.json(
		{
			token: minted.token,
			expiresAt: minted.expires_at,
			workspace: user.request.org.slug,
		},
		{ headers },
	)
}

/** What the Home Screen widget shows: recent runs and the next jobs. */
export async function mobileWidgetHttp({ request }: { request: Request }) {
	const env = getStartRequestEnv()
	let context
	try {
		context = await authenticateApiRequest({
			request,
			env,
			appOrigin: getAppBaseUrl({ env, requestUrl: request.url }),
			waitUntil,
		})
	} catch (error) {
		if (error instanceof ApiError)
			return Response.json(
				{ error: error.message },
				{ status: error.status, headers },
			)
		throw error
	}
	if (
		context.principal.kind !== 'token' ||
		context.principal.token.created_via !== 'mobile-widget'
	)
		return Response.json({ error: 'Forbidden.' }, { status: 403, headers })
	const callerRequest = context.callerContext.request ?? null
	if (
		!callerRequest ||
		!(await canReadOrgRunHistory({ env, request: callerRequest }))
	)
		return Response.json({ error: 'Forbidden.' }, { status: 403, headers })
	const orgId = callerRequest.org.id
	const jobScope = await loadResourceListScope(
		{ env, request: callerRequest },
		'job:read',
		'job',
	)
	const [runs, jobs] = await Promise.all([
		loadOverviewRecentRuns({ env, userId: orgId }),
		jobScope.kind === 'granted' && jobScope.ids.size === 0
			? []
			: loadOverviewUpcomingJobs({
					env,
					userId: orgId,
					...(jobScope.kind === 'granted'
						? { visibleJobIds: jobScope.ids }
						: {}),
				}),
	])
	return Response.json(
		{
			workspace: callerRequest.org.slug,
			generatedAt: new Date().toISOString(),
			recentRuns: runs.map((run) => ({
				id: run.id,
				name: runDisplayName(run),
				status: run.status,
				startedAt: run.startedAt,
				finishedAt: run.finishedAt,
			})),
			upcomingJobs: jobs.map((job) => ({
				id: job.id,
				name: job.name,
				nextRunAt: job.nextRunAt,
				scheduleSummary: job.scheduleSummary,
			})),
		},
		{ headers },
	)
}
