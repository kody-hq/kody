import { markMcpWorkload } from './usage/workload-trace.ts'
import { acceptQuality } from '@kody-internal/shared/accept-header.ts'
import {
	guestClaimCapabilityName,
	guestClaimFinishCapabilityName,
	readGuestClaimUrl,
	guestPhase,
	readGuestAccountByPerson,
} from '#worker/guest/guest-accounts.ts'
import {
	createGuestErrorResponse,
	guestErrorPayload,
} from '#worker/guest/guest-errors.ts'
import { brandPersonKeyedOwner } from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	insufficientScope,
	type OAuthHelpers,
	type OAuthResourceAuth,
	type TokenSummary,
} from '@cloudflare/workers-oauth-provider'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { auditDatabaseFromEnv, getRequestIp } from '#worker/audit-log.ts'
import { buildMcpAuthContextCachedWithReason } from './mcp-auth-user-context.ts'
import { evictMcpAuthCache } from '#worker/mcp-auth-cache.ts'
import {
	type McpAuthDenialReason,
	recordMcpAuthDenial,
} from './mcp/auth-audit.ts'
import {
	AccountDeletionInProgressError,
	AccountWriteLeaseLostError,
	assertAccountWritableDb,
	withAccountWriteLease,
} from '#worker/account/deletion-state.ts'
import {
	createMcpCallerContext,
	toMcpCallerContextWire,
	type McpServerProps,
} from './mcp/context.ts'
import type * as StatelessLane from './mcp/stateless-lane.ts'
import {
	classifyMcpProtocolRequest,
	recordMcpProtocolEvent,
} from './mcp/protocol-metrics.ts'
import {
	extractJsonRpcRequestIds,
	guardLegacyLaneSseResponse,
} from './mcp/sse-response-guard.ts'
import { mcpOauthScopes } from '#worker/mcp-oauth-scopes.ts'
import { mcpOAuthResourceUri } from '#worker/oauth-provider-options.ts'
import { mcpConnectionStampMayWrite } from '#worker/identity/activation-stamps.ts'
import { recordFirstMcpConnection } from '#worker/identity/first-mcp-connection.ts'
import { recordInboundMcpConnectionLastUsed } from '#worker/inbound-mcp-connection-last-used.ts'
import { filePresenceClientForMcpName } from '#universal/file-presence-client.ts'
import { readOrgSlugFromUrl } from '#universal/org-binding/url.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import {
	grantHasRetiredConnectionProfile,
	readOrgAccessClaim,
	readOrgAccessVersion,
} from '#worker/orgs/oauth-grant.ts'
import { checkSingleWorkspaceConnection } from '#worker/orgs/oauth-connection.ts'
import {
	bindMcpSessionWorkspace,
	mcpWorkspaceRejection,
} from './mcp/call-workspace.ts'
import { isolateMemo } from '#worker/isolate-memo.ts'
import {
	allowReplicaReads,
	runOnD1Primary,
	settleReplicaReadResponse,
} from '#worker/d1-replica-reads.ts'

export const mcpResourcePath = '/mcp'
export const protectedResourceMetadataPath =
	'/.well-known/oauth-protected-resource'

type OAuthEnv = Env & {
	OAUTH_PROVIDER?: OAuthHelpers
}

type OAuthContextProps = McpServerProps & {
	user?: TokenSummary['grant']['props'] | null
}

type OAuthExecutionContext = ExecutionContext & {
	props?: OAuthContextProps
	auth?: OAuthResourceAuth
}

/**
 * RFC 9728 path-aware PRM URL for `<origin>/mcp`
 * (`/.well-known/oauth-protected-resource/mcp`). This is the document the
 * `/mcp` challenge names and the only one whose `resource` is a token audience.
 */
export function mcpProtectedResourceMetadataUrl(
	origin: string,
	resourceSearch?: string,
) {
	const url = new URL(
		`${protectedResourceMetadataPath}${mcpResourcePath}`,
		origin,
	)
	if (resourceSearch) url.search = resourceSearch
	return url.href
}

/**
 * The provider serves the canonical PRM. Scoped discovery advertises the same
 * resource with the org selector, which Kody resolves before issuing a grant.
 */
export function buildProtectedResourceMetadata(
	origin: string,
	resourceSearch?: string,
) {
	const resource = new URL(mcpOAuthResourceUri(origin))
	if (resourceSearch) resource.search = resourceSearch
	return {
		...buildOriginProtectedResourceMetadata(origin),
		resource: resource.href,
	}
}

/**
 * PRM for the origin itself, served at the root well-known path. RFC 9728
 * section 3.3 requires `resource` to be the identifier the well-known URL was
 * built from, so this document names `<origin>`, never `<origin>/mcp`. It
 * tells scanners which authorization server and scopes protect this origin.
 * MCP clients do not reach it: the `/mcp` challenge and the path-aware
 * document both answer first, and tokens stay bound to `<origin>/mcp`.
 */
function buildOriginProtectedResourceMetadata(origin: string) {
	return {
		resource: origin,
		authorization_servers: [origin],
		scopes_supported: mcpOauthScopes,
		bearer_methods_supported: ['header'],
	}
}

export function handleOriginProtectedResourceMetadataRequest(
	request: Request,
	origin: string,
	resourceSearch?: string,
) {
	if (request.method === 'OPTIONS') {
		return new Response(null, {
			status: 204,
			headers: { 'Content-Length': '0' },
		})
	}
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return new Response('Method not allowed', {
			status: 405,
			headers: { Allow: 'GET, HEAD, OPTIONS' },
		})
	}
	return new Response(
		request.method === 'HEAD'
			? null
			: JSON.stringify(
					resourceSearch
						? buildProtectedResourceMetadata(origin, resourceSearch)
						: buildOriginProtectedResourceMetadata(origin),
				),
		{ headers: { 'Content-Type': 'application/json' } },
	)
}

export const mcpInvalidTokenDescription =
	'Authentication required. Obtain an access token via OAuth and retry with Authorization: Bearer.'

type McpUnauthorizedKind = 'missing_credential' | 'invalid_token'

function buildWwwAuthenticateHeader(
	origin: string,
	kind: McpUnauthorizedKind,
	resourceSearch?: string,
) {
	const resourceMetadata = mcpProtectedResourceMetadataUrl(
		origin,
		resourceSearch,
	)
	const scope =
		mcpOauthScopes.length > 0 ? `, scope="${mcpOauthScopes.join(' ')}"` : ''
	const resourceAndScope = `resource_metadata="${resourceMetadata}"${scope}`
	switch (kind) {
		case 'missing_credential':
			// RFC 6750 §3.1: omit error attributes when no credentials were sent.
			return `Bearer ${resourceAndScope}`
		case 'invalid_token':
			// Hosts that refresh on `error="invalid_token"` need that attribute on
			// the wire, not only in the JSON body.
			return `Bearer error="invalid_token", error_description="${mcpInvalidTokenDescription}", ${resourceAndScope}`
		default: {
			const exhaustive: never = kind
			throw new Error(`unexpected MCP unauthorized kind: ${exhaustive}`)
		}
	}
}

function createUnauthorizedBody(kind: McpUnauthorizedKind) {
	switch (kind) {
		case 'missing_credential':
			return { error_description: mcpInvalidTokenDescription }
		case 'invalid_token':
			return {
				error: 'invalid_token',
				error_description: mcpInvalidTokenDescription,
			}
		default: {
			const exhaustive: never = kind
			throw new Error(`unexpected MCP unauthorized kind: ${exhaustive}`)
		}
	}
}

function readBearerToken(authorization: string | null) {
	if (!authorization) return null
	const match = authorization.match(/^Bearer(?:\s+(.*))?$/i)
	if (!match) return null
	const token = match[1]?.trim() ?? ''
	return token.length > 0 ? token : null
}

/** True when Authorization carries a non-empty Bearer token. */
export function hasMcpBearerCredential(request: Request) {
	return readBearerToken(request.headers.get('Authorization')) !== null
}

function createUnauthorizedResponse(
	origin: string,
	kind: McpUnauthorizedKind,
	resourceSearch?: string,
	description?: string,
) {
	// Keep a JSON body in addition to WWW-Authenticate. Some remote MCP clients
	// (notably Gemini custom connected apps) treat an empty 401 as a hard
	// connectivity failure and never start OAuth discovery / DCR. The library's
	// missing-bearer challenge is empty-bodied, so origin-handler short-circuits
	// that case through this helper before OAuthProvider runs.
	return Response.json(
		{
			...createUnauthorizedBody(kind),
			...(description ? { error_description: description } : {}),
		},
		{
			status: 401,
			headers: {
				'WWW-Authenticate': buildWwwAuthenticateHeader(
					origin,
					kind,
					resourceSearch,
				),
			},
		},
	)
}

export function createMcpMissingCredentialResponse(
	origin: string,
	resourceSearch?: string,
) {
	return createUnauthorizedResponse(
		origin,
		'missing_credential',
		resourceSearch,
	)
}

function acceptsMediaType(accept: string, mediaType: string) {
	return acceptQuality(accept, mediaType) > 0
}

export function isBrowserMcpNavigation(request: Request) {
	if (request.method !== 'GET' || request.headers.has('Authorization')) {
		return false
	}
	const accept = request.headers.get('Accept')?.toLowerCase()
	if (!accept) return false
	return (
		acceptsMediaType(accept, 'text/html') &&
		!accept.includes('text/event-stream') &&
		!accept.includes('application/json')
	)
}

export function createMcpBrowserLandingResponse(request: Request) {
	const onboardingUrl = new URL('/onboarding', request.url).toString()
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kody MCP endpoint</title></head><body><main style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem"><p style="font-size:.8rem;letter-spacing:.08em;text-transform:uppercase;color:#57606a">Kody secure connection</p><h1>This endpoint is for AI agents</h1><p>You’ve reached Kody’s MCP endpoint. AI agents use this address to connect to Kody, so there isn’t anything to browse here.</p><p><a href="${onboardingUrl}">Follow the guide to connect your agent</a></p></main></body></html>`,
		{
			headers: {
				'Cache-Control': 'no-store',
				'Content-Type': 'text/html; charset=utf-8',
			},
		},
	)
}

/** CORS for browser-hosted MCP clients (Gemini custom apps, etc.). */
export function mcpCorsHeadersForRequest(
	request: Request,
): Record<string, string> | null {
	const origin = request.headers.get('Origin')
	if (!origin) return null
	return {
		'Access-Control-Allow-Origin': origin,
		'Access-Control-Allow-Methods': 'GET, HEAD, POST, DELETE, OPTIONS',
		'Access-Control-Allow-Headers':
			'Authorization, Content-Type, Accept, MCP-Protocol-Version, Last-Event-ID, Mcp-Session-Id',
		'Access-Control-Expose-Headers':
			'WWW-Authenticate, MCP-Session-Id, Content-Type',
		Vary: 'Origin',
	}
}

export function withMcpCors(request: Request, response: Response) {
	const cors = mcpCorsHeadersForRequest(request)
	if (!cors) return response
	const headers = new Headers(response.headers)
	for (const [name, value] of Object.entries(cors)) {
		headers.set(name, value)
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

function createEmailVerificationRequiredResponse(origin: string) {
	return Response.json(
		{
			error: 'email_verification_required',
			error_description:
				'Your account email address is not verified, so MCP access is disabled. ' +
				`Open the verification link sent to your email, or resend it from ${origin}/account.`,
		},
		{ status: 403 },
	)
}

function createAccountSuspendedResponse() {
	return Response.json(
		{
			error: 'account_suspended',
			error_description:
				'This account is suspended, so MCP access is disabled. ' +
				'Contact the operator of this Kody deployment to appeal.',
		},
		{ status: 403 },
	)
}

function createAccountDeletingResponse(status: 409 | 503) {
	return Response.json(
		{
			error: 'account_deleting',
			error_description:
				status === 503
					? 'Account deletion is in progress; retry after the current write finishes.'
					: 'Account deletion is in progress; user-owned writes are disabled.',
		},
		{ status },
	)
}

function audienceMatches(
	audience: string | Array<string> | undefined,
	origin: string,
) {
	if (!audience) return false
	const allowed = Array.isArray(audience) ? audience : [audience]
	const resource = mcpOAuthResourceUri(origin)
	// v1 audiences are exact against resourceMetadata.resource (`<origin>/mcp`).
	return allowed.some((value) => value === resource)
}

function tokenHasRequiredMcpScopes(scope: ReadonlyArray<string>) {
	return mcpOauthScopes.every((required) => scope.includes(required))
}

function resourceAuthFromTokenSummary(
	token: string,
	summary: TokenSummary,
	origin: string,
): OAuthResourceAuth {
	return {
		token,
		audience:
			typeof summary.audience === 'string'
				? summary.audience
				: mcpOAuthResourceUri(origin),
		expiresAt: summary.expiresAt,
		scope: [...(summary.scope ?? summary.grant.scope ?? [])],
		userId: summary.userId,
		clientId: summary.grant.clientId,
	}
}

/**
 * The account write lease fences mutating MCP traffic during deletion. Read-only
 * JSON-RPC (`initialize`, `tools/list`, `ping`, `search`) skips the UserMeter
 * RPCs and checks D1 `users.deleting_at` only. Unclassified bodies, JSON-RPC
 * batches that include a write, and any `tools/call` other than `search` keep
 * the full lease.
 */
export function mcpParsedBodyNeedsAccountWriteLease(parsedBody: unknown) {
	if (parsedBody === undefined) return true
	const messages = Array.isArray(parsedBody)
		? parsedBody.filter(isRecord)
		: isRecord(parsedBody)
			? [parsedBody]
			: []
	if (messages.length === 0) return true
	return messages.some((message) =>
		jsonRpcMessageNeedsAccountWriteLease(message),
	)
}

/**
 * JSON-RPC methods that only read `APP_DB` and may read a D1 replica on the
 * stateless lane. `execute`, `api`, and every other tool may write, so they
 * read the primary.
 */
const replicaReadMethods = new Set(['ping', 'server/discover', 'tools/list'])
const replicaReadTools = new Set(['search'])

export function mcpParsedBodyReadsOnly(parsedBody: unknown) {
	const messages = Array.isArray(parsedBody) ? parsedBody : [parsedBody]
	return (
		messages.length > 0 &&
		messages.every((message) => {
			if (!isRecord(message) || message['id'] === undefined) return false
			const method = message['method']
			if (method !== 'tools/call')
				return typeof method === 'string' && replicaReadMethods.has(method)
			const params = isRecord(message['params']) ? message['params'] : null
			return (
				typeof params?.['name'] === 'string' &&
				replicaReadTools.has(params['name'])
			)
		})
	)
}

function jsonRpcMessageNeedsAccountWriteLease(
	message: Record<string, unknown>,
) {
	if (message['method'] !== 'tools/call') return false
	const params = isRecord(message['params']) ? message['params'] : null
	const name = typeof params?.['name'] === 'string' ? params['name'] : null
	return name !== 'search'
}

// The stateless lane pulls in the MCP server SDK; load it on the first MCP
// request instead of during Worker startup (see startup-budget.md).
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }

// Capture an eagerly started promise so an early return above never leaves an
// unhandled rejection, and rethrow at the point the result is consumed.
function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
	return promise.then(
		(value) => ({ ok: true as const, value }),
		(error: unknown) => ({ ok: false as const, error }),
	)
}

function unsettle<T>(settled: Settled<T>): T {
	if (settled.ok) return settled.value
	throw settled.error
}

const loadStatelessLane: () => Promise<typeof StatelessLane> = isolateMemo(
	() => import('./mcp/stateless-lane.ts'),
)

export async function handleMcpRequest({
	request,
	env,
	ctx,
	fetchMcp,
}: {
	request: Request
	env: Env
	ctx: ExecutionContext
	fetchMcp: CustomExportedHandler<OAuthContextProps>['fetch']
}) {
	const url = new URL(request.url)
	const requestedOrgSlug = readOrgSlugFromUrl(url)
	const resourceSearch = requestedOrgSlug ? url.search : undefined
	const origin = getAppBaseUrl({
		env,
		requestUrl: url,
	})
	let tokenSummary: TokenSummary | null = null
	const recordRejection = async (
		reason: McpAuthDenialReason,
		email?: string,
	) => {
		await recordMcpAuthDenial({
			db: auditDatabaseFromEnv(env),
			action: 'mcp_token_rejected',
			reason,
			email,
			clientId: tokenSummary?.grant.clientId || undefined,
			ip: getRequestIp(request),
			path: url.pathname,
		})
	}

	if (isBrowserMcpNavigation(request)) {
		return createMcpBrowserLandingResponse(request)
	}

	const context = ctx as OAuthExecutionContext
	const providerAuth = context.auth
	let accessToken: string | null = null

	if (providerAuth) {
		// OAuthProvider apiHandler already validated the bearer token and audience.
		accessToken = providerAuth.token
		tokenSummary = {
			id: 'provider',
			grantId: 'provider',
			userId: providerAuth.userId ?? '',
			createdAt: 0,
			expiresAt: providerAuth.expiresAt ?? 0,
			audience: providerAuth.audience,
			scope: providerAuth.scope,
			grant: {
				clientId: providerAuth.clientId ?? '',
				scope: providerAuth.scope,
				props: (context.props ?? null) as TokenSummary['grant']['props'],
			},
		}
		if (!tokenHasRequiredMcpScopes(providerAuth.scope)) {
			return insufficientScope(providerAuth, mcpOauthScopes)
		}
	} else {
		// Rejections before a grant resolves are deliberately not audited. They are
		// reachable by any anonymous request, so writing a row per attempt would let
		// a stranger drive unbounded D1 writes, and an unattributable "someone sent
		// a bad token" carries little signal on its own. Flood control for anonymous
		// traffic belongs at the edge; see docs/contributing/security.md.
		const token = readBearerToken(request.headers.get('Authorization'))
		if (token === null) {
			return createUnauthorizedResponse(
				origin,
				'missing_credential',
				resourceSearch,
			)
		}
		accessToken = token

		const helpers = (env as OAuthEnv).OAUTH_PROVIDER
		if (!helpers) {
			return createUnauthorizedResponse(origin, 'invalid_token', resourceSearch)
		}

		tokenSummary = await helpers.unwrapToken(token)
		if (!tokenSummary || !audienceMatches(tokenSummary.audience, origin)) {
			evictMcpAuthCache(token)
			return createUnauthorizedResponse(origin, 'invalid_token', resourceSearch)
		}
		const scopes = tokenSummary.scope ?? tokenSummary.grant.scope ?? []
		if (!tokenHasRequiredMcpScopes(scopes)) {
			return insufficientScope(
				resourceAuthFromTokenSummary(token, tokenSummary, origin),
				mcpOauthScopes,
			)
		}
	}

	const grantProps = tokenSummary.grant.props ?? null
	// The user row, the org access epochs and (on a cache miss) the grant's
	// org binding and roles are read in one D1 batch (one transaction, one
	// round trip; see mcp-auth-cache.ts) and the provider-lane token re-unwrap
	// overlaps that read; every gate below still runs in the same order.
	const providerHelpers = providerAuth ? (env as OAuthEnv).OAUTH_PROVIDER : null
	const providerTokenPromise =
		providerHelpers && accessToken
			? settle(providerHelpers.unwrapToken(accessToken))
			: null
	const authContext = await buildMcpAuthContextCachedWithReason(env, {
		grantProps,
		accessToken,
	})

	// Fail-closed email verification gate: every MCP request must map to an
	// account whose email is verified. Tokens without an identifiable user
	// are rejected too, since verification cannot be established for them. The
	// context loader reads identity, verification, and suspension in one query.
	if ('reason' in authContext) {
		evictMcpAuthCache(accessToken)
		// The audit sink stores a pseudonymous hash of the grant identity to group denials by account.
		const grantIdentity =
			tokenSummary.userId ||
			(typeof grantProps?.userId === 'string' ? grantProps.userId : '') ||
			(typeof grantProps?.email === 'string' ? grantProps.email : undefined)
		await recordRejection(
			`unidentified_grant:${authContext.reason}`,
			grantIdentity,
		)
		return createEmailVerificationRequiredResponse(origin)
	}
	const { user: mcpUser } = authContext.context
	if (!authContext.context.emailVerified) {
		evictMcpAuthCache(accessToken)
		await recordRejection('email_unverified', mcpUser.email)
		return createEmailVerificationRequiredResponse(origin)
	}

	// Fail-closed suspension gate, mirroring email verification: a
	// suspended account keeps its OAuth grants (stateless tokens cannot be
	// revoked individually) but every MCP request is rejected until an
	// admin clears the suspension.
	if (authContext.context.suspended) {
		evictMcpAuthCache(accessToken)
		await recordRejection('account_suspended', mcpUser.email)
		return createAccountSuspendedResponse()
	}

	// Password reset stamps password_changed_at and revokes grants. Already-
	// issued access tokens can still unwrap for up to an hour, so reject them
	// the same way browser cookies die — hosts then refresh, the revoked grant
	// fails, and they start a new OAuth flow.
	let tokenCreatedAtMs = tokenSummary.createdAt * 1000
	let tokenExpiresAtMs = tokenSummary.expiresAt * 1000
	let oauthGrantId = providerAuth ? null : tokenSummary.grantId
	if (providerTokenPromise) {
		const unwrapped = unsettle(await providerTokenPromise)
		if (unwrapped) {
			tokenCreatedAtMs = unwrapped.createdAt * 1000
			if (
				unwrapped.grant.clientId === providerAuth?.clientId &&
				unwrapped.userId === tokenSummary.userId
			) {
				oauthGrantId = unwrapped.grantId
				tokenExpiresAtMs = unwrapped.expiresAt * 1000
			}
		}
	}
	const taskGrantId =
		tokenSummary.userId === mcpUser.userId ? oauthGrantId : null
	if (
		isCredentialInvalidatedByStoredPasswordChange({
			issuedAtMs: tokenCreatedAtMs,
			storedPasswordChangedAt: authContext.context.passwordChangedAt,
		})
	) {
		evictMcpAuthCache(accessToken)
		await recordRejection('password_changed', mcpUser.email)
		return createUnauthorizedResponse(origin, 'invalid_token', resourceSearch)
	}

	const { orgBinding } = authContext
	const stampedClaim = readOrgAccessClaim(grantProps)
	if (!stampedClaim || grantHasRetiredConnectionProfile(grantProps)) {
		evictMcpAuthCache(accessToken)
		await recordRejection('denied', mcpUser.email)
		return createUnauthorizedResponse(origin, 'invalid_token', resourceSearch)
	}
	const version = readOrgAccessVersion(grantProps)
	if (stampedClaim.mode === 'selected' && version === null)
		return createUnauthorizedResponse(origin, 'invalid_token', resourceSearch)
	let profile = null
	if (stampedClaim.mode === 'single') {
		const connection = await checkSingleWorkspaceConnection({
			db: env.APP_DB,
			binding: orgBinding,
			personId: mcpUser.userId,
			grantProps,
			requestedOrgSlug,
		})
		if (connection.kind !== 'connected') {
			await recordRejection('denied', mcpUser.email)
			const rejection = createUnauthorizedResponse(
				origin,
				'invalid_token',
				resourceSearch,
				connection.kind === 'profile_unavailable'
					? connection.description
					: undefined,
			)
			return connection.kind === 'profile_unavailable'
				? rejection
				: withMcpCors(request, rejection)
		}
		profile = connection.profile
	}
	// Lane classification: 2025-era ("legacy") requests keep the sessionful
	// Durable Object McpAgent lane; 2026-07-28 envelope requests are served
	// by the stateless SDK v2 lane. Every authenticated request records a
	// lane data point so legacy-lane retirement is a metrics decision. See
	// ./mcp/protocol-metrics.ts for the readout query.
	// Remove when: MCP protocol metrics show no 2025-era lane traffic.
	const classification = await classifyMcpProtocolRequest(request)
	const unboundCallerContext = createMcpCallerContext({
		baseUrl: origin,
		source: { kind: 'mcp-oauth' },
		executionOrigin: 'interactive',
		user: mcpUser,
		oauthClientId: tokenSummary.grant.clientId,
		orgAccessMode: stampedClaim.mode,
		clientKind: filePresenceClientForMcpName(classification.clientName),
		orgBinding: stampedClaim.mode === 'single' ? orgBinding : null,
		...(stampedClaim.mode !== 'single'
			? {
					orgRouting: {
						mode: stampedClaim.mode,
						...(stampedClaim.mode === 'selected'
							? { orgIds: stampedClaim.orgIds, version: version ?? undefined }
							: {}),
						...(requestedOrgSlug ? { pinnedSlug: requestedOrgSlug } : {}),
					},
				}
			: {}),
		...profile,
	})
	const callerContext = await bindMcpSessionWorkspace(env, unboundCallerContext)
	const workspaceRejection = await mcpWorkspaceRejection(
		env,
		callerContext,
		classification.parsedBody,
		async (operationId) =>
			(await import('#worker/open-api/invoke.ts')).isAccountLevelMcpOperation(
				operationId,
			),
	)
	if (workspaceRejection) return withMcpCors(request, workspaceRejection)
	context.props = toMcpCallerContextWire(callerContext)
	if (callerContext.request) {
		markMcpWorkload(request, callerContext.request.org.id, classification)
	}
	recordMcpProtocolEvent(env, {
		lane: classification.lane,
		method: classification.method,
		protocolVersion: classification.protocolVersion,
		clientName: classification.clientName,
		clientVersion: classification.clientVersion,
		packageIdentityParam: classification.packageIdentityParam,
		eventsSupport: classification.eventsSupport,
		// person-keyed (not personal org)
		userId: brandPersonKeyedOwner(mcpUser.userId),
		requestHost: (() => {
			try {
				return new URL(request.url).hostname
			} catch {
				return ''
			}
		})(),
	})
	// Connection bookkeeping reads and writes the primary, so it never sends
	// a read-only call on a replica back to the primary. The user row read
	// above usually shows that today's stamp is already there.
	if (
		mcpConnectionStampMayWrite(authContext.context.connectionStamps, {
			clientName: classification.clientName,
		})
	) {
		ctx.waitUntil(
			recordFirstMcpConnection({
				env,
				stableUserId: brandPersonKeyedOwner(mcpUser.userId),
				email: mcpUser.email,
				clientName: classification.clientName || null,
			}).catch((error) => {
				console.warn('mcp-first-connected-kit-sync-failed', error)
			}),
		)
	}
	const inboundClientId = tokenSummary.grant.clientId?.trim()
	if (inboundClientId) {
		ctx.waitUntil(
			runOnD1Primary(() =>
				recordInboundMcpConnectionLastUsed({
					env,
					userId: brandPersonKeyedOwner(mcpUser.userId),
					clientId: inboundClientId,
				}),
			).catch((error) => {
				console.warn('mcp-inbound-connection-last-used-failed', error)
			}),
		)
	}

	try {
		const legacyRequestIds =
			classification.lane === 'legacy'
				? extractJsonRpcRequestIds(classification.parsedBody)
				: []

		const serveMcp = async () => {
			// The Durable Object lane reads its own binding, so only the
			// stateless lane reads a replica.
			if (
				classification.lane === 'modern' &&
				mcpParsedBodyReadsOnly(classification.parsedBody)
			)
				allowReplicaReads(request)
			const response =
				classification.lane === 'legacy'
					? await fetchMcp(
							request,
							env,
							context as ExecutionContext<OAuthContextProps>,
						)
					: await (
							await loadStatelessLane()
						).handleStatelessMcpRequest({
							request,
							env,
							ctx,
							callerContext:
								taskGrantId && inboundClientId
									? {
											...callerContext,
											liveOAuthGrant: {
												id: taskGrantId,
												userId: mcpUser.userId,
												clientId: inboundClientId,
												issuedAt: tokenCreatedAtMs,
												expiresAt: tokenExpiresAtMs,
											},
										}
									: callerContext,
							oauthClientId: inboundClientId || null,
							oauthGrantId,
							...(taskGrantId && inboundClientId
								? {
										taskGrant: {
											grantId: taskGrantId,
											userId: mcpUser.userId,
											clientId: inboundClientId,
										},
									}
								: {}),
							...(classification.parsedBody === undefined
								? {}
								: { parsedBody: classification.parsedBody }),
						})
			return guardLegacyLaneSseResponse(
				legacyRequestIds,
				await settleReplicaReadResponse(response),
				{ production: env.SENTRY_ENVIRONMENT === 'production' },
			)
		}
		const guestExpiresAt = authContext.context.guestExpiresAt
		if (
			guestExpiresAt &&
			guestPhase(guestExpiresAt) === 'hold' &&
			mcpParsedBodyNeedsAccountWriteLease(classification.parsedBody) &&
			!mentionsGuestClaimCapability(classification.parsedBody)
		) {
			const guest = await readGuestAccountByPerson(env.APP_DB, mcpUser.userId)
			return createGuestErrorResponse(
				guestErrorPayload({
					code: 'guest_claim_required',
					blocked: 'running code and saving changes',
					claimUrl: guest ? await readGuestClaimUrl(env, origin, guest) : null,
				}),
			)
		}
		if (mcpParsedBodyNeedsAccountWriteLease(classification.parsedBody)) {
			return await withAccountWriteLease({
				db: env.APP_DB,
				ownerId: personalOrgIdForPerson(mcpUser),
				holder: `mcp:${request.method} ${url.pathname}`,
				env,
				write: serveMcp,
			})
		}
		await assertAccountWritableDb(env.APP_DB, personalOrgIdForPerson(mcpUser))
		return await serveMcp()
	} catch (error) {
		if (error instanceof AccountDeletionInProgressError) {
			return createAccountDeletingResponse(409)
		}
		if (error instanceof AccountWriteLeaseLostError) {
			return createAccountDeletingResponse(503)
		}
		throw error
	}
}

/** Held guests may still run code that claims the account. */
function mentionsGuestClaimCapability(parsedBody: unknown) {
	const text = JSON.stringify(parsedBody ?? null)
	return (
		text.includes(guestClaimCapabilityName) ||
		text.includes(guestClaimFinishCapabilityName)
	)
}
