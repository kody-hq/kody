import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	createGuestAccount,
	guestClaimUrl,
} from '#worker/guest/guest-accounts.ts'
import { jsonResponse } from '#worker/json-response.ts'
import { scheduleUserCreatedEvent } from '#worker/identity/schedule-user-lifecycle-event.ts'
import {
	type AuthRequest,
	CimdFetchError,
	type ClientInfo,
	type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider'
import { createCookie } from 'remix/cookie'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	createAuthCookie,
	destroyAuthCookie,
	isSecureRequest,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import { readLiveAuthSession } from '#app/request-auth-cache.ts'
import {
	createVerifySessionCookie,
	setVerifySessionSecret,
} from '#app/verify-session.ts'
import { isAccountEmailVerified } from '#worker/identity/email-verification-state.ts'
import { getEnv } from '#app/env.ts'
import type {
	OAuthAuthorizeConsentOrg,
	OAuthAuthorizeLoaderData,
} from '#universal/loader-data.ts'
import {
	personalOrgId,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { recordMcpConnectFunnelEvent } from '#worker/identity/onboarding-funnel.ts'
import { createDb, usersTable } from './db.ts'
import { upgradePasswordHashIfNeeded } from './password-upgrade.ts'
import { wantsJson } from './utils.ts'
import { isTwoFactorEnabled } from '#worker/identity/two-factor.ts'
import { verifyPassword } from '@kody-internal/shared/password-hash.ts'
import { invalidClientIdMismatchMessage } from '@kody-internal/shared/oauth-messages.ts'
import {
	getUsernameFormatValidationError,
	resolveStoredDisplayName,
} from '#worker/identity/username.ts'
import { getPkceValidationError } from '#worker/oauth-pkce.ts'
import { oauthPaths } from '#universal/oauth-paths.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { stampAuthorizationResponseIssuer } from '#worker/oauth-authorization-response.ts'
import { mcpOAuthResourceUri } from '#worker/oauth-provider-options.ts'
import {
	listUserOAuthGrantsForClient,
	revokeOAuthGrant,
} from '#worker/oauth-grants.ts'
import { pruneUserClientOAuthGrants } from '#worker/oauth-grant-prune.ts'
import {
	cimdFetchFailureLabel,
	classifyCimdFetchError,
	rememberCimdLastKnownGood,
} from '#worker/oauth-cimd-last-known-good.ts'
import {
	knownCimdClientKind,
	normalizeCimdClientId,
} from '#worker/oauth-known-cimd-clients.ts'
import {
	oauthAuthorizeClientFailureMessage,
	type OAuthAuthorizeClientFailure,
} from '#universal/oauth-authorize-client-failure.ts'
import {
	countConnectedAgentEcosystems,
	hasSecondConnectedMcpClient,
} from '#universal/onboarding-agent-ecosystems.ts'
import { loadInboundMcpConnectionState } from '#worker/connected-mcp-agents.ts'
import { maybeEvaluateSecondAgentStandardGift } from '#worker/entitlements/second-agent-standard-gift.ts'
import {
	markUserMcpOauthClientRevokedByClientId,
	userOwnsMcpOauthClient,
} from '#app/account-mcp-oauth-clients.ts'
import { mcpOauthScopes } from '#worker/mcp-oauth-scopes.ts'
import { deleteMcpEventSubscriptionsForOauthClient } from '#mcp/events/subscriptions-repo.ts'
import {
	isOAuthAuthorizeClobberedResubmit,
	oauthAuthorizeClobberedResubmitMessage,
} from '#worker/oauth-authorize-clobber.ts'
import {
	evaluateOidcAuthorizeGate,
	isOidcAuthorizeParamsParseError,
	parseOidcAuthorizeParams,
} from '#worker/oidc/authorize-oidc.ts'
import {
	readOrgSlugFromUrl,
	stripOrgFromResourceUri,
} from '#universal/org-binding/url.ts'
import { isOrgAuthorizeError } from '#worker/orgs/authorize-error.ts'
import {
	grantBindingFields,
	grantMatchesConsentOrg,
} from '#worker/orgs/oauth-grant.ts'
import {
	readOrgSlugFromForm,
	resolveAuthorizeOrg,
	selectConsentOrg,
	selectConsentOrgsForLoader,
	stripLoginFromAuthorizePrompt,
	type AuthorizeOrg,
} from '#worker/orgs/oauth-authorize.ts'
import { listOrgsForPerson } from '#worker/orgs/repo.ts'

export { oauthPaths }

export const oauthScopes = mcpOauthScopes
const invalidOAuthClientRegistrationMessage =
	'Invalid OAuth client registration.'
export const oauthEmailVerificationRequiredMessage =
	'Verify your account email before authorizing MCP access. Keep this page open, resend or open the verification link from Account in another tab, then continue.'

type OAuthEnv = Env & {
	OAUTH_PROVIDER: OAuthHelpers
}

function getValidOAuthUsername(value: unknown) {
	return typeof value === 'string' &&
		!getUsernameFormatValidationError(value.trim())
		? value.trim()
		: null
}

/** Soft-deleted people cannot authorize or reset OAuth (same as session auth). */
function liveOAuthUserRecord<T extends { deleted_at?: string | null }>(
	row: T | null | undefined,
): T | null {
	if (!row || row.deleted_at) return null
	return row
}

function isAuthorizeBindingError(error: unknown): error is { message: string } {
	return isOrgAuthorizeError(error)
}

const resolveAuthorizeOrgBinding = Effect.fn(
	'oauth-handlers.resolveAuthorizeOrgBinding',
)(function* (input: {
	authorizeUrl?: URL
	env: Env
	request: Request
	authRequest: AuthRequest
	userId: string
	formSlug?: string | null
}): Effect.fn.Return<{ org: AuthorizeOrg }, unknown> {
	const urlOrg = yield* legacy(
		'oauth-handlers.resolveAuthorizeOrgBinding.resolveAuthorizeOrg',
		() =>
			resolveAuthorizeOrg({
				env: input.env,
				request: input.request,
				authorizeUrl: input.authorizeUrl,
				authRequest: input.authRequest,
				userId: input.userId,
			}),
	)
	const org = yield* legacy(
		'oauth-handlers.resolveAuthorizeOrgBinding.selectConsentOrg',
		() =>
			selectConsentOrg({
				db: input.env.APP_DB,
				userId: input.userId,
				formSlug: input.formSlug ?? null,
				urlOrg,
			}),
	)
	return { org }
})

const evaluateSecondAgentGiftAfterAuthorize = Effect.fn(
	'oauth-handlers.evaluateSecondAgentGiftAfterAuthorize',
)(function* (env: Env, stableUserId: OwnerId) {
	const inbound = yield* legacy(
		'oauth-handlers.evaluateSecondAgentGiftAfterAuthorize.loadInboundMcpConnectionState',
		() => loadInboundMcpConnectionState(getOAuthHelpers(env), stableUserId),
	)
	const ecosystemCount = countConnectedAgentEcosystems(inbound.agents)
	if (!inbound.listingFailed && hasSecondConnectedMcpClient(inbound.agents)) {
		yield* legacy(
			'oauth-handlers.evaluateSecondAgentGiftAfterAuthorize.maybeEvaluateSecondAgentStandardGift',
			() =>
				maybeEvaluateSecondAgentStandardGift({
					db: env.APP_DB,
					stableUserId,
					ecosystemCount,
					listingFailed: inbound.listingFailed,
				}),
		)
	}
})

type OAuthClientResetVerification = {
	clientId: string
	reason: 'invalid-client-id-mismatch'
}

const dummyPasswordHash =
	'pbkdf2_sha256$100000$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000'
const oauthClientResetVerificationCookieName = 'kody_oauth_client_reset'
const oauthClientResetVerificationMaxAgeSeconds = 60 * 5
// The website reset uses Start RPCs outside /oauth. Only this signed, short-lived
// verification cookie needs to span both transports.
const oauthClientResetVerificationCookiePath = '/'

let oauthClientResetVerificationCookie: ReturnType<typeof createCookie> | null =
	null
let oauthClientResetVerificationCookieSecret: string | null = null

function standaloneAuthorizeErrorHtmlResponse(message: string, status: number) {
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>OAuth authorization failed</title></head><body><main style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem"><p style="font-size:.8rem;letter-spacing:.08em;text-transform:uppercase;color:#57606a">Kody secure connection</p><h1>Authorize access</h1><p>${message}</p><p><a href="/">Back home</a></p></main></body></html>`,
		{
			status,
			headers: {
				'Cache-Control': 'no-store',
				'Content-Type': 'text/html; charset=utf-8',
			},
		},
	)
}

function getOAuthHelpers(env: Env) {
	const helpers = (env as OAuthEnv).OAUTH_PROVIDER
	if (!helpers) {
		throw new Error('OAuth provider helpers are not available.')
	}
	return helpers
}

function getOAuthClientResetVerificationCookie(secret: string) {
	if (
		oauthClientResetVerificationCookie &&
		oauthClientResetVerificationCookieSecret === secret
	) {
		return oauthClientResetVerificationCookie
	}

	oauthClientResetVerificationCookieSecret = secret
	oauthClientResetVerificationCookie = createCookie(
		oauthClientResetVerificationCookieName,
		{
			httpOnly: true,
			sameSite: 'Lax',
			path: oauthClientResetVerificationCookiePath,
			maxAge: oauthClientResetVerificationMaxAgeSeconds,
			secrets: [secret],
		},
	)
	return oauthClientResetVerificationCookie
}

function isOAuthClientResetVerification(
	value: unknown,
): value is OAuthClientResetVerification {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		typeof record.clientId === 'string' &&
		record.clientId.length > 0 &&
		record.reason === 'invalid-client-id-mismatch'
	)
}

function requestHasOAuthClientResetVerificationCookie(request: Request) {
	const cookieHeader = request.headers.get('Cookie')
	return (
		cookieHeader?.includes(`${oauthClientResetVerificationCookieName}=`) ??
		false
	)
}

const createOAuthClientResetVerificationCookie = Effect.fn(
	'oauth-handlers.createOAuthClientResetVerificationCookie',
)(function* (
	request: Request,
	env: Env,
	verification: OAuthClientResetVerification,
) {
	const appEnv = getEnv(env)
	const cookie = getOAuthClientResetVerificationCookie(appEnv.COOKIE_SECRET)
	return [
		yield* outbound(
			'oauth-handlers.createOAuthClientResetVerificationCookie.serialize',
			() =>
				cookie.serialize(JSON.stringify(verification), {
					secure: isSecureRequest(request),
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause)),
		// Retire the pre-Start path so it cannot shadow the new cookie on /oauth.
		yield* outbound(
			'oauth-handlers.createOAuthClientResetVerificationCookie.serialize',
			() =>
				cookie.serialize('', {
					path: '/oauth',
					secure: isSecureRequest(request),
					maxAge: 0,
					expires: new Date(0),
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause)),
	]
})

const destroyOAuthClientResetVerificationCookie = Effect.fn(
	'oauth-handlers.destroyOAuthClientResetVerificationCookie',
)(function* (request: Request, env: Env) {
	const appEnv = getEnv(env)
	const cookie = getOAuthClientResetVerificationCookie(appEnv.COOKIE_SECRET)
	return yield* Effect.forEach(
		['/', '/oauth'],
		Effect.fn(
			'oauth-handlers.destroyOAuthClientResetVerificationCookie.callback',
		)(function* (path) {
			return yield* outbound(
				'oauth-handlers.destroyOAuthClientResetVerificationCookie.callback.serialize',
				() =>
					cookie.serialize('', {
						path,
						secure: isSecureRequest(request),
						maxAge: 0,
						expires: new Date(0),
					}),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause))
		}),
		{ concurrency: 'unbounded' },
	)
})

const readOAuthClientResetVerification = Effect.fn(
	'oauth-handlers.readOAuthClientResetVerification',
)(function* (
	request: Request,
	env: Env,
): Effect.fn.Return<OAuthClientResetVerification | null, unknown> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null

	const appEnv = getEnv(env)
	const stored = yield* outbound(
		'oauth-handlers.readOAuthClientResetVerification.parse',
		() =>
			getOAuthClientResetVerificationCookie(appEnv.COOKIE_SECRET).parse(
				cookieHeader,
			),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	if (!stored || typeof stored !== 'string') return null

	const result1 = yield* Effect.sync(() => {
		const parsed = JSON.parse(stored)
		return {
			value: isOAuthClientResetVerification(parsed) ? parsed : null,
		} as const
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.sync(() => {
						return { value: null } as const
					}),
		),
	)
	return result1.value
})

function createSetCookieHeaders(cookies: Array<string | null | undefined>) {
	const headers = new Headers()
	let hasCookie = false
	for (const cookie of cookies) {
		if (!cookie) continue
		headers.append('Set-Cookie', cookie)
		hasCookie = true
	}
	return hasCookie ? headers : undefined
}

function defaultMcpResourceForAuthRequest(
	authRequest: AuthRequest,
	request: Request,
	env: Env,
) {
	// Gemini Spark (and some other MCP hosts) omit RFC 8707 `resource` on
	// authorize. Without a grant resource, token exchange can mint a token with
	// no audience, and `/mcp` rejects it. Default to the MCP resource when the
	// client did not send one; explicit `resource` values are left unchanged.
	if (authRequest.resource !== undefined) return
	const origin = getAppBaseUrl({
		env,
		requestUrl: request.url,
	})
	authRequest.resource = mcpOAuthResourceUri(origin)
}

function isCimdMetadataResolutionError(error: unknown) {
	return (
		error instanceof CimdFetchError ||
		(error instanceof Error &&
			error.name === 'CimdFetchError' &&
			'metadataUrl' in error)
	)
}

export type AuthorizeSurface = 'page_load' | 'decision'

/**
 * `parseAuthRequest` throws this when `lookupClient` returns null: a DCR
 * client_id with no stored registration (expired, deleted, or never existed).
 */
function isMissingClientRegistrationError(error: unknown) {
	return (
		error instanceof Error &&
		error.name === 'AuthorizationError' &&
		(error as { description?: unknown }).description === 'Invalid client_id'
	)
}

/** Requests whose unknown-client outcome was already logged (dedupe). */
const loggedAuthorizeClientFailures = new WeakSet<Request>()

function cimdFetchClientFailure(error: {
	metadataUrl: string
	detail?: unknown
}): OAuthAuthorizeClientFailure {
	const failure = classifyCimdFetchError(
		new Error(typeof error.detail === 'string' ? error.detail : ''),
	)
	return {
		kind: 'metadata_fetch',
		host: normalizeCimdClientId(error.metadataUrl).host,
		status: failure.type === 'http' ? failure.status : null,
		errorType: cimdFetchFailureLabel(failure),
		client: knownCimdClientKind(error.metadataUrl),
	}
}

const authorizeFailureContext = Effect.fn(
	'oauth-handlers.authorizeFailureContext',
)(function* (request: Request, env: Env) {
	return {
		kodyOrigin: getAppBaseUrl({ env, requestUrl: request.url }),
		at: new Date(yield* Clock.currentTimeMillis).toISOString(),
	}
})

/**
 * One structured log line and one audit row per request for an authorize
 * request whose client did not resolve. No email or IP; the client_id goes to
 * the audit row only (like authorize successes), the log carries host and a
 * normalized path.
 */
function logAuthorizeClientFailure(input: {
	request: Request
	env: Env
	clientId: string
	failure: OAuthAuthorizeClientFailure
	surface: AuthorizeSurface
}) {
	if (loggedAuthorizeClientFailures.has(input.request)) return
	loggedAuthorizeClientFailures.add(input.request)
	const cimd =
		input.failure.kind === 'metadata_fetch'
			? normalizeCimdClientId(input.clientId)
			: null
	const kind = cimd ? 'cimd' : 'dcr'
	const cimdError =
		input.failure.kind === 'metadata_fetch' ? input.failure.errorType : null
	console.info(
		'oauth-authorize-unknown-client',
		JSON.stringify({
			kind,
			surface: input.surface,
			...(cimd ? { cimdHost: cimd.host, cimdPath: cimd.path, cimdError } : {}),
			...(input.request.headers.get('cf-ray')
				? { requestId: input.request.headers.get('cf-ray') }
				: {}),
		}),
	)
	void logAuditEvent({
		db: auditDatabaseFromEnv(input.env),
		category: 'oauth',
		action: 'authorize',
		result: 'failure',
		// Anonymous page loads reach this, so bound the caller-supplied id.
		clientId: input.clientId.slice(0, 2048),
		path: oauthPaths.authorize,
		reason: cimd
			? `unknown_client:cimd:${cimdError}:${input.surface}`
			: `unknown_client:dcr:${input.surface}`,
	})
}

const resolveAuthRequest = Effect.fn('oauth-handlers.resolveAuthRequest')(
	function* (
		helpers: OAuthHelpers,
		request: Request,
		env: Env,
		authorizeUrl: URL | undefined,
		surface: AuthorizeSurface,
	): Effect.fn.Return<
		| { authRequest: AuthRequest; client: ClientInfo }
		| { error: string; clientFailure?: OAuthAuthorizeClientFailure },
		unknown
	> {
		let clientId: string | undefined
		const result3 = yield* Effect.gen(function* () {
			// The provider parser consumes an HTTP authorize request. Keep this adapter
			// local: sessions, cookies, OIDC and organization checks retain the real request.
			const authRequest = yield* outbound(
				'oauth-handlers.resolveAuthRequest.parseAuthRequest',
				() =>
					helpers.parseAuthRequest(
						authorizeUrl && authorizeUrl.href !== request.url
							? new Request(authorizeUrl, { headers: request.headers })
							: request,
					),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause))
			if (!authRequest.clientId || !authRequest.redirectUri) {
				return {
					value: {
						error:
							'Invalid OAuth request. Client ID and redirect URI are required.',
					},
				} as const
			}
			clientId = authRequest.clientId
			const client = yield* outbound(
				'oauth-handlers.resolveAuthRequest.lookupClient',
				() => helpers.lookupClient(authRequest.clientId),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause))
			if (!client) {
				const clientFailure: OAuthAuthorizeClientFailure = {
					kind: 'missing_registration',
					...(yield* authorizeFailureContext(request, env)),
				}
				logAuthorizeClientFailure({
					request,
					env,
					clientId: authRequest.clientId,
					failure: clientFailure,
					surface,
				})
				return {
					value: {
						error: oauthAuthorizeClientFailureMessage(clientFailure),
						clientFailure,
					},
				} as const
			}
			defaultMcpResourceForAuthRequest(authRequest, request, env)
			// RFC 9207: completeAuthorization only adds `iss` when this field is
			// set. Always use the discovery issuer (`getAppBaseUrl`) so it cannot
			// drift from `/.well-known/openid-configuration`.
			authRequest.issuer = getAppBaseUrl({
				env,
				requestUrl: request.url,
			})
			return { value: { authRequest, client } } as const
		}).pipe(
			Effect.catchCause((cause4) =>
				Cause.hasInterrupts(cause4)
					? Effect.failCause(cause4)
					: Effect.gen(function* () {
							const error = Cause.squash(cause4)
							if (isMissingClientRegistrationError(error)) {
								const missingClientId =
									clientId ??
									readClientIdFromAuthorizeRequest(request, authorizeUrl) ??
									'unknown'
								const clientFailure: OAuthAuthorizeClientFailure = {
									kind: 'missing_registration',
									...(yield* authorizeFailureContext(request, env)),
								}
								logAuthorizeClientFailure({
									request,
									env,
									clientId: missingClientId,
									failure: clientFailure,
									surface,
								})
								return {
									value: {
										error: oauthAuthorizeClientFailureMessage(clientFailure),
										clientFailure,
									},
								} as const
							}
							if (isCimdMetadataResolutionError(error)) {
								const cimdError = error as {
									metadataUrl: string
									detail?: unknown
								}
								const clientFailure = {
									...cimdFetchClientFailure(cimdError),
									...(yield* authorizeFailureContext(request, env)),
								}
								logAuthorizeClientFailure({
									request,
									env,
									clientId: clientId ?? cimdError.metadataUrl,
									failure: clientFailure,
									surface,
								})
								return {
									value: {
										error: oauthAuthorizeClientFailureMessage(clientFailure),
										clientFailure,
									},
								} as const
							}
							const message =
								error instanceof TypeError
									? invalidOAuthClientRegistrationMessage
									: error instanceof Error
										? error.message
										: 'Unable to parse OAuth request.'
							return { value: { error: message } } as const
						}),
			),
		)
		return result3.value
	},
)

function readClientIdFromAuthorizeRequest(
	request: Request,
	authorizeUrl = new URL(request.url),
) {
	const clientId = authorizeUrl.searchParams.get('client_id')?.trim()
	return clientId ? clientId : null
}

function isLoopbackHostname(hostname: string) {
	return (
		hostname === 'localhost' ||
		hostname === '[::1]' ||
		/^127(?:\.\d{1,3}){3}$/.test(hostname)
	)
}

function redirectUriMatchesRegisteredUri(
	requestUri: string,
	registeredUris: Array<string>,
) {
	return registeredUris.some((registeredUri) => {
		const result5 = Result.try({
			try: () => {
				const requestUrl = new URL(requestUri)
				const registeredUrl = new URL(registeredUri)
				if (
					isLoopbackHostname(requestUrl.hostname) &&
					isLoopbackHostname(registeredUrl.hostname)
				) {
					return {
						value:
							requestUrl.protocol === registeredUrl.protocol &&
							requestUrl.hostname === registeredUrl.hostname &&
							requestUrl.pathname === registeredUrl.pathname &&
							requestUrl.search === registeredUrl.search,
					} as const
				}
			},
			catch: (error) => error,
		})
		if (Result.isFailure(result5)) {
			return false
		} else if (result5.success) return result5.success.value
		return requestUri === registeredUri
	})
}

function readRegisteredRedirectUris(client: ClientInfo) {
	const redirectUris = (client as { redirectUris?: unknown }).redirectUris
	return Array.isArray(redirectUris) &&
		redirectUris.every((uri) => typeof uri === 'string')
		? redirectUris
		: null
}

const requestHasRedirectUriMismatch = Effect.fn(
	'oauth-handlers.requestHasRedirectUriMismatch',
)(function* (
	helpers: OAuthHelpers,
	request: Request,
	url = new URL(request.url),
) {
	const clientId = url.searchParams.get('client_id')?.trim()
	const redirectUri = url.searchParams.get('redirect_uri')?.trim()
	if (!clientId || !redirectUri) return false
	let client!: ClientInfo | null
	const result6 = yield* Effect.gen(function* () {
		client = yield* outbound(
			'oauth-handlers.requestHasRedirectUriMismatch.lookupClient',
			() => helpers.lookupClient(clientId),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause7) =>
			Cause.hasInterrupts(cause7)
				? Effect.failCause(cause7)
				: Effect.sync(() => {
						return { value: false } as const
					}),
		),
	)
	if (result6) return result6.value
	if (!client) return false
	const registeredUris = readRegisteredRedirectUris(client)
	if (!registeredUris) return true
	return !redirectUriMatchesRegisteredUri(redirectUri, registeredUris)
})

function resolveScopes(requestedScopes: Array<string>) {
	if (requestedScopes.length === 0) return oauthScopes
	const invalidScopes = requestedScopes.filter(
		(scope) => !oauthScopes.includes(scope),
	)
	if (invalidScopes.length > 0) {
		return {
			error: `Unsupported scopes requested: ${invalidScopes.join(', ')}`,
		}
	}
	return requestedScopes
}

const resolveAuthorizeInfoResetState = Effect.fn(
	'oauth-handlers.resolveAuthorizeInfoResetState',
)(function* (
	request: Request,
	env: Env,
	helpers: OAuthHelpers,
	errorMessage: string,
	authorizeUrl?: URL,
) {
	const shouldClearVerificationCookie =
		requestHasOAuthClientResetVerificationCookie(request)
	const redirectUriMismatch = yield* requestHasRedirectUriMismatch(
		helpers,
		request,
		authorizeUrl,
	)
	if (redirectUriMismatch) {
		return {
			allowClientReset: true,
			setCookies: shouldClearVerificationCookie
				? yield* destroyOAuthClientResetVerificationCookie(request, env)
				: [],
		}
	}

	if (errorMessage === invalidClientIdMismatchMessage) {
		const clientId = readClientIdFromAuthorizeRequest(request, authorizeUrl)
		if (clientId) {
			return {
				allowClientReset: true,
				setCookies: yield* createOAuthClientResetVerificationCookie(
					request,
					env,
					{
						clientId,
						reason: 'invalid-client-id-mismatch',
					},
				),
			}
		}
	}

	return {
		allowClientReset: false,
		setCookies: shouldClearVerificationCookie
			? yield* destroyOAuthClientResetVerificationCookie(request, env)
			: [],
	}
})

export type OAuthDecisionData = {
	ok: boolean
	error?: string
	code?: string
	redirectTo?: string
	message?: string
	requiresOrgChoice?: boolean
	requiresTwoFactor?: boolean
	clientFailure?: OAuthAuthorizeClientFailure
	/** Set after Try it out: the connected screen shows the claim link. */
	guest?: { claimUrl: string; expiresAt: string; clientName: string | null }
}
type OAuthDecisionResult = {
	data: OAuthDecisionData
	status: number
	headers: Headers
}
function decisionResult(
	data: OAuthDecisionData,
	options: { status?: number; headers?: HeadersInit } = {},
): OAuthDecisionResult {
	return {
		data,
		status: options.status ?? 200,
		headers: new Headers(options.headers),
	}
}
function decisionError(
	message: string,
	status = 400,
	code = 'invalid_request',
	headers?: HeadersInit,
): OAuthDecisionResult {
	return decisionResult(
		{ ok: false, error: message, code },
		{ status, headers },
	)
}

const handleResetClientRequest = Effect.fn(
	'oauth-handlers.handleResetClientRequest',
)(function* (
	request: Request,
	env: Env,
	helpers: OAuthHelpers,
	requestIp: string | undefined,
	authorizeUrl: URL,
) {
	const clientId = readClientIdFromAuthorizeRequest(request, authorizeUrl)
	const hasResetVerificationCookie =
		requestHasOAuthClientResetVerificationCookie(request)
	const verifiedClientReset = yield* readOAuthClientResetVerification(
		request,
		env,
	)
	const clearResetVerificationCookie = hasResetVerificationCookie
		? yield* destroyOAuthClientResetVerificationCookie(request, env)
		: []
	const redirectUriMismatch = yield* requestHasRedirectUriMismatch(
		helpers,
		request,
		authorizeUrl,
	)
	const canResetStoredClient =
		redirectUriMismatch ||
		(clientId !== null && verifiedClientReset?.clientId === clientId)
	if (!canResetStoredClient) {
		return decisionError(
			'Stored client cleanup is only available for stale or mismatched client registrations.',
			400,
			'invalid_request',
			createSetCookieHeaders(clearResetVerificationCookie),
		)
	}

	if (!clientId) {
		return decisionError(
			'Missing client ID for stored client cleanup.',
			400,
			'invalid_request',
			createSetCookieHeaders(clearResetVerificationCookie),
		)
	}

	const { email: sessionEmail, setCookie } = yield* resolveSessionEmail(
		request,
		env,
	)
	if (!sessionEmail) {
		yield* Effect.forkDetach(
			legacy('oauth-handlers.handleResetClientRequest.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'reset_client',
					result: 'failure',
					ip: requestIp,
					clientId,
					reason: 'missing_session',
				}),
			),
			{ startImmediately: true },
		)
		return decisionError(
			'Sign in before resetting this connection.',
			401,
			'unauthorized',
			createSetCookieHeaders(clearResetVerificationCookie),
		)
	}

	const result8 = yield* Effect.gen(function* () {
		const db = createDb(env.APP_DB)
		const userRecord = liveOAuthUserRecord(
			yield* outbound(
				'oauth-handlers.handleResetClientRequest.findOne',
				() =>
					db.findOne(usersTable, {
						where: { email: sessionEmail },
					}),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause)),
		)
		if (!userRecord) {
			yield* Effect.forkDetach(
				legacy('oauth-handlers.handleResetClientRequest.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'oauth',
						action: 'reset_client',
						result: 'failure',
						email: sessionEmail,
						ip: requestIp,
						clientId,
						reason: 'user_not_found',
					}),
				),
				{ startImmediately: true },
			)
			return {
				value: decisionError(
					'Signed-in user not found.',
					401,
					'unauthorized',
					createSetCookieHeaders(clearResetVerificationCookie),
				),
			} as const
		}
		const userId = personIdFromStored(userRecord.stable_user_id)
		const grants = yield* listUserOAuthGrantsForClient(
			helpers,
			userId,
			clientId,
		)
		yield* Effect.forEach(
			grants,
			Effect.fn('oauth-handlers.handleResetClientRequest.callback')(
				function* (grant) {
					return yield* revokeOAuthGrant(helpers, grant.id, userId)
				},
			),
			{ concurrency: 'unbounded' },
		)
		const ownsClient = yield* legacy(
			'oauth-handlers.handleResetClientRequest.userOwnsMcpOauthClient',
			() => userOwnsMcpOauthClient(env.APP_DB, userRecord.id, clientId),
		)
		if (ownsClient) {
			yield* outbound(
				'oauth-handlers.handleResetClientRequest.deleteClient',
				() => helpers.deleteClient(clientId),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause))
			yield* legacy(
				'oauth-handlers.handleResetClientRequest.markUserMcpOauthClientRevokedByClientId',
				() =>
					markUserMcpOauthClientRevokedByClientId(
						env.APP_DB,
						userRecord.id,
						clientId,
					),
			)
		}
		yield* legacy(
			'oauth-handlers.handleResetClientRequest.deleteMcpEventSubscriptionsForOauthClient',
			() =>
				deleteMcpEventSubscriptionsForOauthClient({
					db: env.APP_DB,
					oauthClientId: clientId,
					...(ownsClient ? {} : { userId }),
				}),
		)
		yield* Effect.forkDetach(
			legacy('oauth-handlers.handleResetClientRequest.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'reset_client',
					result: 'success',
					email: sessionEmail,
					ip: requestIp,
					clientId,
					reason: ownsClient ? 'deleted_owned_client' : 'revoked_grants_only',
				}),
			),
			{ startImmediately: true },
		)
		return {
			value: decisionResult(
				{
					ok: true,
					message: ownsClient
						? "Deleted your stored client registration and revoked this account's grants. Start the connection again from your client to create a fresh trusted client."
						: "Revoked this account's grants for the client. Shared client registrations stay in place. Start the connection again from your client.",
				},
				{
					headers: createSetCookieHeaders([
						...clearResetVerificationCookie,
						setCookie,
					]),
				},
			),
		} as const
	}).pipe(
		Effect.catchCause((cause9) =>
			Cause.hasInterrupts(cause9)
				? Effect.failCause(cause9)
				: Effect.gen(function* () {
						const error = Cause.squash(cause9)
						yield* Effect.forkDetach(
							legacy(
								'oauth-handlers.handleResetClientRequest.logAuditEvent',
								() =>
									logAuditEvent({
										db: auditDatabaseFromEnv(env),
										category: 'oauth',
										action: 'reset_client',
										result: 'failure',
										email: sessionEmail,
										ip: requestIp,
										clientId,
										reason:
											error instanceof Error ? error.message : 'unknown_error',
									}),
							),
							{ startImmediately: true },
						)
						return {
							value: decisionError(
								'Unable to reset this connection right now.',
								500,
								'server_error',
								createSetCookieHeaders(clearResetVerificationCookie),
							),
						} as const
					}),
		),
	)
	return result8.value
})

function stampClientAuthorizationRedirect(
	redirectTo: string,
	request: Request,
	env: Env,
) {
	return stampAuthorizationResponseIssuer(redirectTo, {
		env,
		requestUrl: request.url,
	})
}

function createAccessDeniedRedirectUrl(
	authRequest: AuthRequest,
	request: Request,
	env: Env,
) {
	if (!authRequest.redirectUri) {
		return null
	}
	const redirectUrl = new URL(authRequest.redirectUri)
	redirectUrl.searchParams.set('error', 'access_denied')
	if (authRequest.state)
		redirectUrl.searchParams.set('state', authRequest.state)
	return stampClientAuthorizationRedirect(redirectUrl.toString(), request, env)
}

function createOidcClientErrorRedirectUrl(
	authRequest: AuthRequest,
	errorCode: string,
	description: string,
	request: Request,
	env: Env,
) {
	if (!authRequest.redirectUri) return null
	const redirectUrl = new URL(authRequest.redirectUri)
	redirectUrl.searchParams.set('error', errorCode)
	redirectUrl.searchParams.set('error_description', description)
	if (authRequest.state)
		redirectUrl.searchParams.set('state', authRequest.state)
	return stampClientAuthorizationRedirect(redirectUrl.toString(), request, env)
}

function createAuthorizeErrorRedirect(
	request: Request,
	error: string,
	description: string,
	headersInit?: HeadersInit,
) {
	const redirectUrl = new URL(request.url)
	redirectUrl.searchParams.set('error', error)
	redirectUrl.searchParams.set('error_description', description)
	const headers = new Headers(headersInit)
	headers.set('Location', redirectUrl.toString())
	return new Response(null, {
		status: 303,
		headers,
	})
}

function respondAuthorizeError(
	request: Request,
	message: string,
	status = 400,
	errorCode = 'invalid_request',
	headers?: HeadersInit,
) {
	if (wantsJson(request)) {
		return jsonResponse(
			{ ok: false, error: message, code: errorCode },
			{ status, headers },
		)
	}
	// GET must not 303 back to /oauth/authorize with the same query string —
	// parse failures like malformed max_age would redirect forever.
	if (request.method === 'GET' || request.method === 'HEAD') {
		const response = standaloneAuthorizeErrorHtmlResponse(message, status)
		if (!headers) return response
		const merged = new Headers(response.headers)
		new Headers(headers).forEach((value, key) => {
			merged.append(key, value)
		})
		return new Response(response.body, {
			status: response.status,
			headers: merged,
		})
	}
	return createAuthorizeErrorRedirect(request, errorCode, message, headers)
}

const resolveSessionEmail = Effect.fn('oauth-handlers.resolveSessionEmail')(
	function* (request: Request, env: Env) {
		const result10 = yield* Effect.gen(function* () {
			const appEnv = getEnv(env)
			setAuthSessionSecret(appEnv.COOKIE_SECRET)
			const { parsed, setCookie } = yield* legacy(
				'oauth-handlers.resolveSessionEmail.readLiveAuthSession',
				() => readLiveAuthSession(request, env),
			)
			const session = parsed?.session ?? null
			const email = session?.email?.trim()
			return {
				value: {
					session,
					email: email ? email.toLowerCase() : null,
					setCookie,
				},
			} as const
		}).pipe(
			Effect.catchCause((cause11) =>
				Cause.hasInterrupts(cause11)
					? Effect.failCause(cause11)
					: Effect.sync(() => {
							return {
								value: {
									session: null,
									email: null,
									setCookie: null,
								},
							} as const
						}),
			),
		)
		return result10.value
	},
)

const resolveAuthorizeSession = Effect.fn(
	'oauth-handlers.resolveAuthorizeSession',
)(function* (request: Request, env: Env) {
	const result12 = yield* Effect.gen(function* () {
		const appEnv = getEnv(env)
		setAuthSessionSecret(appEnv.COOKIE_SECRET)
		const { parsed, setCookie } = yield* legacy(
			'oauth-handlers.resolveAuthorizeSession.readLiveAuthSession',
			() => readLiveAuthSession(request, env),
		)
		if (!parsed) {
			return {
				value: {
					session: null,
					email: null,
					stableUserId: null,
					issuedAt: undefined,
					setCookie,
				},
			} as const
		}
		const email = parsed.session.email.trim().toLowerCase()
		return {
			value: {
				session: parsed.session,
				email,
				stableUserId: parsed.session.stableUserId,
				issuedAt: parsed.issuedAt,
				setCookie,
			},
		} as const
	}).pipe(
		Effect.catchCause((cause13) =>
			Cause.hasInterrupts(cause13)
				? Effect.failCause(cause13)
				: Effect.sync(() => {
						return {
							value: {
								session: null,
								email: null,
								stableUserId: null,
								issuedAt: undefined,
								setCookie: null,
							},
						} as const
					}),
		),
	)
	return result12.value
})

export type OAuthAuthorizeDataResult = {
	data: OAuthAuthorizeLoaderData
	setCookies: Array<string | null>
}

export const loadOAuthAuthorizeData = Effect.fn(
	'oauth-handlers.loadOAuthAuthorizeData',
)(function* (
	request: Request,
	env: Env,
	authorizeUrl = new URL(request.url),
): Effect.fn.Return<OAuthAuthorizeDataResult, unknown> {
	if (
		isOAuthAuthorizeClobberedResubmit({
			searchParams: authorizeUrl.searchParams,
		})
	) {
		return {
			data: {
				ok: false,
				error: oauthAuthorizeClobberedResubmitMessage,
				allowClientReset: false,
			},
			setCookies: [],
		}
	}
	const oidcParamsOrError = parseOidcAuthorizeParams(
		request,
		authorizeUrl.searchParams,
	)
	if (isOidcAuthorizeParamsParseError(oidcParamsOrError)) {
		return {
			data: {
				ok: false,
				error: oidcParamsOrError.error,
				allowClientReset: false,
			},
			setCookies: [],
		}
	}
	const oidcParams = oidcParamsOrError
	const helpers = getOAuthHelpers(env)
	const resolution = yield* resolveAuthRequest(
		helpers,
		request,
		env,
		authorizeUrl,
		'page_load',
	)
	if ('error' in resolution) {
		const { allowClientReset, setCookies } =
			yield* resolveAuthorizeInfoResetState(
				request,
				env,
				helpers,
				resolution.error ?? 'Unable to parse OAuth request.',
				authorizeUrl,
			)
		return {
			data: {
				ok: false,
				error: resolution.error ?? 'Unable to parse OAuth request.',
				allowClientReset,
				...(resolution.clientFailure
					? { clientFailure: resolution.clientFailure }
					: {}),
			},
			setCookies,
		}
	}

	const oidcGate = yield* evaluateOidcAuthorizeGate({
		params: oidcParams,
		session: yield* resolveAuthorizeSession(request, env).pipe(
			Effect.flatMap((value) =>
				Effect.sync(() =>
					((session) => ({
						sessionEmail: session.email,
						sessionStableUserId: session.stableUserId,
						sessionIssuedAt: session.issuedAt,
					}))(value),
				),
			),
		),
		request,
		env,
	})
	if (!oidcGate.ok) {
		return {
			data: {
				ok: false,
				error: oidcGate.error,
				allowClientReset: false,
			},
			setCookies: [],
		}
	}

	const { authRequest, client } = resolution
	const clearResetVerificationCookie =
		requestHasOAuthClientResetVerificationCookie(request)
			? yield* destroyOAuthClientResetVerificationCookie(request, env)
			: []
	const resolvedScopes = resolveScopes(authRequest.scope)
	if (!Array.isArray(resolvedScopes)) {
		return {
			data: {
				ok: false,
				error: resolvedScopes.error,
				allowClientReset: false,
			},
			setCookies: clearResetVerificationCookie,
		}
	}
	const authorizeSession = yield* resolveAuthorizeSession(request, env)
	const sessionSetCookie = authorizeSession.setCookie
	const requireCredentials = oidcGate.treatAsSignedOut
	const sessionEmail = requireCredentials ? null : authorizeSession.email
	let emailVerified: boolean | null = null
	if (sessionEmail) {
		emailVerified = yield* isAccountEmailVerified({
			db: env.APP_DB,
			email: sessionEmail,
			stableUserId: authorizeSession.stableUserId ?? undefined,
		})
	}
	if (!requireCredentials && authorizeSession.stableUserId) {
		recordMcpConnectFunnelEvent(env, {
			stage: 'mcp_connect_started',
			userId: authorizeSession.stableUserId,
			clientId: client.clientId,
			clientName: client.clientName,
		})
	}

	let orgs: Array<OAuthAuthorizeConsentOrg> = []
	let selectedOrgSlug: string | null = readOrgSlugFromUrl(authorizeUrl.href)
	let requiredOrgSlug: string | null = null
	if (!requireCredentials && authorizeSession.stableUserId) {
		// Match approve: resolve `?org=` from the authorize URL and resource
		// before auto-selecting. Fail closed when the client named an
		// inaccessible or conflicting org, so the consent screen cannot look
		// ready and then reject on submit.
		let resolvedRequested = null as AuthorizeOrg | null
		const result14 = yield* Effect.gen(function* () {
			resolvedRequested = yield* legacy(
				'oauth-handlers.loadOAuthAuthorizeData.resolveAuthorizeOrg',
				() =>
					resolveAuthorizeOrg({
						authorizeUrl,
						env,
						request,
						authRequest,
						userId: authorizeSession.stableUserId,
					}),
			)
		}).pipe(
			Effect.catchCause((cause15) =>
				Cause.hasInterrupts(cause15)
					? Effect.failCause(cause15)
					: Effect.gen(function* () {
							const error = Cause.squash(cause15)
							if (isOrgAuthorizeError(error)) {
								return {
									value: {
										data: {
											ok: false,
											error: error.message,
											allowClientReset: false,
										},
										setCookies: [
											...clearResetVerificationCookie,
											sessionSetCookie,
										] satisfies OAuthAuthorizeDataResult['setCookies'],
									},
								} as const
							}
							return yield* Effect.fail(error)
						}),
			),
		)
		if (result14) return result14.value
		requiredOrgSlug = resolvedRequested?.slug ?? null
		const accessible = yield* legacy(
			'oauth-handlers.loadOAuthAuthorizeData.listOrgsForPerson',
			() => listOrgsForPerson(env.APP_DB, authorizeSession.stableUserId),
		)
		const consent = selectConsentOrgsForLoader(
			accessible,
			resolvedRequested?.slug ?? null,
		)
		orgs = consent.orgs
		selectedOrgSlug = consent.selectedOrgSlug
	}

	return {
		data: {
			ok: true,
			client: {
				id: client.clientId,
				name: client.clientName ?? client.clientId,
			},
			scopes: resolvedScopes,
			emailVerified,
			requireCredentials,
			orgs,
			selectedOrgSlug,
			requiredOrgSlug,
		},
		setCookies: [...clearResetVerificationCookie, sessionSetCookie],
	}
})

export const handleAuthorizeInfo = Effect.fn(
	'oauth-handlers.handleAuthorizeInfo',
)(function* (request: Request, env: Env): Effect.fn.Return<Response, unknown> {
	const { data, setCookies } = yield* loadOAuthAuthorizeData(request, env)
	if (!data.ok) {
		return jsonResponse(
			{
				ok: false,
				error: data.error,
				allowClientReset: data.allowClientReset,
				...(data.clientFailure ? { clientFailure: data.clientFailure } : {}),
			},
			{
				status: 400,
				headers: createSetCookieHeaders(setCookies),
			},
		)
	}

	return jsonResponse(
		{
			ok: true,
			client: data.client,
			scopes: data.scopes,
			emailVerified: data.emailVerified,
			requireCredentials: data.requireCredentials,
			orgs: data.orgs,
			selectedOrgSlug: data.selectedOrgSlug,
			requiredOrgSlug: data.requiredOrgSlug,
		},
		{
			headers: createSetCookieHeaders(setCookies),
		},
	)
})

export function handleAuthorizeRouteException(
	request: Request,
): Promise<Response> | Response {
	const url = new URL(request.url)
	if (url.pathname === oauthPaths.authorizeInfo) {
		return jsonResponse(
			{
				ok: false,
				error: 'Unable to load authorization details.',
				allowClientReset: false,
			},
			{ status: 500 },
		)
	}

	const message =
		'OAuth authorization failed. Please start the connection again.'
	if (wantsJson(request)) {
		return jsonResponse(
			{ ok: false, error: message, code: 'server_error' },
			{ status: 500 },
		)
	}

	if (request.method === 'POST') {
		return createAuthorizeErrorRedirect(request, 'server_error', message)
	}

	return standaloneAuthorizeErrorHtmlResponse(message, 500)
}

export const tryHandleSilentOidcAuthorize = Effect.fn(
	'oauth-handlers.tryHandleSilentOidcAuthorize',
)(function* (
	request: Request,
	env: Env,
): Effect.fn.Return<Response | null, unknown> {
	const prompts =
		new URL(request.url).searchParams
			.get('prompt')
			?.trim()
			.split(/\s+/)
			.filter(Boolean) ?? []
	if (!prompts.includes('none')) return null

	const oidcClientErrorRedirect = (
		authRequest: AuthRequest,
		errorCode: string,
		description: string,
	) =>
		createOidcClientErrorRedirectUrl(
			authRequest,
			errorCode,
			description,
			request,
			env,
		)

	const oidcParamsOrError = parseOidcAuthorizeParams(request)
	if (isOidcAuthorizeParamsParseError(oidcParamsOrError)) {
		const helpers = getOAuthHelpers(env)
		const resolution = yield* resolveAuthRequest(
			helpers,
			request,
			env,
			undefined,
			'page_load',
		)
		if (!('error' in resolution)) {
			const redirectTo = oidcClientErrorRedirect(
				resolution.authRequest,
				oidcParamsOrError.errorCode,
				oidcParamsOrError.error,
			)
			if (redirectTo) return Response.redirect(redirectTo, 302)
		}
		return respondAuthorizeError(
			request,
			oidcParamsOrError.error,
			400,
			oidcParamsOrError.errorCode,
		)
	}
	const oidcParams = oidcParamsOrError

	const helpers = getOAuthHelpers(env)
	const resolution = yield* resolveAuthRequest(
		helpers,
		request,
		env,
		undefined,
		'page_load',
	)
	if ('error' in resolution) {
		return respondAuthorizeError(
			request,
			resolution.error ?? 'Unable to process OAuth request.',
		)
	}

	const { authRequest } = resolution
	const authorizeSession = yield* resolveAuthorizeSession(request, env)
	const oidcGate = yield* evaluateOidcAuthorizeGate({
		params: oidcParams,
		session: {
			sessionEmail: authorizeSession.email,
			sessionStableUserId: authorizeSession.stableUserId,
			sessionIssuedAt: authorizeSession.issuedAt,
		},
		request,
		env,
	})
	if (!oidcGate.ok) {
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			oidcGate.errorCode,
			oidcGate.error,
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(
			request,
			oidcGate.error,
			oidcGate.status ?? 400,
			oidcGate.errorCode,
		)
	}
	if (!oidcGate.silentAuthorize) return null

	const pkceError = getPkceValidationError({
		codeChallenge: authRequest.codeChallenge,
		codeChallengeMethod: authRequest.codeChallengeMethod,
	})
	if (pkceError) {
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			'invalid_request',
			pkceError,
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(request, pkceError)
	}

	if (!authorizeSession.email || !authorizeSession.stableUserId) {
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			'login_required',
			'Login required.',
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(
			request,
			'Login required.',
			401,
			'login_required',
		)
	}

	const db = createDb(env.APP_DB)
	const userRecord = liveOAuthUserRecord(
		yield* outbound(
			'oauth-handlers.tryHandleSilentOidcAuthorize.findOne',
			() =>
				db.findOne(usersTable, {
					where: { stable_user_id: authorizeSession.stableUserId },
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause)),
	)
	if (!userRecord) {
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			'login_required',
			'Signed-in user not found.',
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(request, 'Signed-in user not found.', 401)
	}
	const username = getValidOAuthUsername(userRecord.username)
	if (!username) {
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			'interaction_required',
			'Username is required.',
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(request, 'Username is required.', 401)
	}

	const approvedEmail = userRecord.email.trim().toLowerCase()
	const approvedUserId = personIdFromStored(userRecord.stable_user_id)
	recordMcpConnectFunnelEvent(env, {
		stage: 'mcp_connect_started',
		userId: approvedUserId,
		clientId: authRequest.clientId,
	})
	const emailVerified = yield* isAccountEmailVerified({
		db: env.APP_DB,
		email: approvedEmail,
		stableUserId: approvedUserId,
	})
	if (!emailVerified) {
		recordMcpConnectFunnelEvent(env, {
			stage: 'mcp_connect_failed',
			userId: approvedUserId,
			clientId: authRequest.clientId,
			errorClass: 'email_verification_required',
		})
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			'interaction_required',
			oauthEmailVerificationRequiredMessage,
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(
			request,
			oauthEmailVerificationRequiredMessage,
			403,
			'email_verification_required',
		)
	}

	const resolvedScopes = resolveScopes(authRequest.scope)
	if (!Array.isArray(resolvedScopes)) {
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			'invalid_scope',
			resolvedScopes.error,
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(request, resolvedScopes.error)
	}

	const authTime = authorizeSession.issuedAt
		? Math.floor(authorizeSession.issuedAt / 1000)
		: Math.floor((yield* Clock.currentTimeMillis) / 1000)
	let authorizeOrg!: AuthorizeOrg
	const result16 = yield* Effect.gen(function* () {
		const resolved = yield* resolveAuthorizeOrgBinding({
			env,
			request,
			authRequest,
			userId: approvedUserId,
		})
		authorizeOrg = resolved.org
	}).pipe(
		Effect.catchCause((cause17) =>
			Cause.hasInterrupts(cause17)
				? Effect.failCause(cause17)
				: Effect.gen(function* () {
						const error = Cause.squash(cause17)
						if (isAuthorizeBindingError(error)) {
							const redirectTo = oidcClientErrorRedirect(
								authRequest,
								'invalid_request',
								error.message,
							)
							if (redirectTo)
								return { value: Response.redirect(redirectTo, 302) } as const
							return {
								value: respondAuthorizeError(request, error.message),
							} as const
						}
						return yield* Effect.fail(error)
					}),
		),
	)
	if (result16) return result16.value

	const existingGrants = yield* listUserOAuthGrantsForClient(
		helpers,
		approvedUserId,
		authRequest.clientId,
	)
	const hasMatchingConsent = existingGrants.some(
		(grant) =>
			resolvedScopes.every((scope) => grant.scope.includes(scope)) &&
			grantMatchesConsentOrg({
				metadata: grant.metadata,
				userId: approvedUserId,
				orgId: authorizeOrg.orgId,
			}),
	)
	if (!hasMatchingConsent) {
		const redirectTo = oidcClientErrorRedirect(
			authRequest,
			'consent_required',
			'Consent is required for this client.',
		)
		if (redirectTo) return Response.redirect(redirectTo, 302)
		return respondAuthorizeError(
			request,
			'Consent is required for this client.',
			401,
			'consent_required',
		)
	}
	const bindingFields = grantBindingFields({
		orgId: authorizeOrg.orgId,
		personId: approvedUserId,
	})
	const { redirectTo: providerRedirectTo } = yield* outbound(
		'oauth-handlers.tryHandleSilentOidcAuthorize.completeAuthorization',
		() =>
			helpers.completeAuthorization({
				request: authRequest,
				userId: approvedUserId,
				metadata: {
					email: approvedEmail,
					clientId: authRequest.clientId,
					...bindingFields.metadata,
				},
				scope: resolvedScopes,
				props: {
					userId: approvedUserId,
					email: approvedEmail,
					username,
					displayName: resolveStoredDisplayName(
						userRecord.display_name,
						username,
					),
					authTime,
					...(oidcParams.nonce ? { nonce: oidcParams.nonce } : {}),
					...bindingFields.props,
				},
				// Concurrent hosts sharing one client_id (e.g. ChatGPT + Codex CIMD)
				// each keep a grant; pruneUserClientOAuthGrants bounds buildup.
				revokeExistingGrants: false,
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	const redirectTo = stampClientAuthorizationRedirect(
		providerRedirectTo,
		request,
		env,
	)
	const requestIp = getRequestIp(request) ?? undefined
	yield* pruneUserClientOAuthGrants({
		helpers,
		userId: approvedUserId,
		clientId: authRequest.clientId,
		env,
		email: approvedEmail,
		ip: requestIp,
	})
	// An approved CIMD client's live document becomes its last known good copy.
	yield* rememberCimdLastKnownGood({ env, clientId: authRequest.clientId })
	yield* Effect.forkDetach(
		legacy('oauth-handlers.tryHandleSilentOidcAuthorize.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'oauth',
				action: 'authorize',
				result: 'success',
				email: approvedEmail,
				ip: requestIp,
				clientId: authRequest.clientId,
			}),
		),
		{ startImmediately: true },
	)
	recordMcpConnectFunnelEvent(env, {
		stage: 'mcp_connect_succeeded',
		userId: approvedUserId,
		clientId: authRequest.clientId,
	})
	yield* evaluateSecondAgentGiftAfterAuthorize(
		env,
		personalOrgId(approvedUserId),
	)
	return Response.redirect(redirectTo, 302)
})

export const handleAuthorizeRequest = Effect.fn(
	'oauth-handlers.handleAuthorizeRequest',
)(function* (request: Request, env: Env): Effect.fn.Return<Response, unknown> {
	if (request.method !== 'POST')
		return new Response('Method not allowed', { status: 405 })
	const formData = yield* outbound(
		'oauth-handlers.handleAuthorizeRequest.formData',
		() => request.formData(),
		{ timeout: 5000 },
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(Effect.catch(() => Effect.sync(() => (() => null)())))
	const result = yield* decideOAuthAuthorization({
		request,
		env,
		authorizeUrl: new URL(request.url),
		formData,
	})
	if (wantsJson(request) || result.data.message)
		return jsonResponse(result.data, {
			status: result.status,
			headers: result.headers,
		})
	if (result.data.redirectTo) {
		result.headers.set('Location', result.data.redirectTo)
		return new Response(null, { status: 302, headers: result.headers })
	}
	return respondAuthorizeError(
		request,
		result.data.error ?? 'Unable to complete authorization.',
		result.status,
		result.data.code,
		result.headers,
	)
})

/**
 * Try it out: create a guest person and personal org in one write, then
 * complete the same OAuth authorization a signed-in person would get.
 */
const completeGuestAuthorization = Effect.fn(
	'oauth-handlers.completeGuestAuthorization',
)(function* (input: {
	request: Request
	env: Env
	helpers: OAuthHelpers
	authRequest: AuthRequest
	requestIp: string | undefined
	nonce: string | undefined
}): Effect.fn.Return<OAuthDecisionResult, unknown> {
	const { request, env, helpers, authRequest, requestIp } = input
	const session = yield* resolveAuthorizeSession(request, env)
	if (session.email) {
		return decisionError(
			'You are already signed in. Approve the connection instead.',
			400,
			'guest_signed_in',
		)
	}
	const resolvedScopes = resolveScopes(authRequest.scope)
	if (!Array.isArray(resolvedScopes)) return decisionError(resolvedScopes.error)
	const client = yield* outbound(
		'oauth-handlers.completeGuestAuthorization.lookupClient',
		() => helpers.lookupClient(authRequest.clientId),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	const clientName = client?.clientName?.trim() || null
	const created = yield* legacy(
		'oauth-handlers.completeGuestAuthorization.createGuestAccount',
		() =>
			createGuestAccount({
				env,
				requestIp: requestIp ?? null,
				clientName,
			}),
	)
	if (!created.ok) {
		yield* Effect.forkDetach(
			legacy('oauth-handlers.completeGuestAuthorization.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'authorize',
					result: 'failure',
					ip: requestIp,
					clientId: authRequest.clientId,
					reason: 'guest_rate_limited',
				}),
			),
			{ startImmediately: true },
		)
		return decisionError(
			'Too many guest accounts were started from here today. Log in or sign up to keep going.',
			429,
			'guest_rate_limited',
		)
	}
	yield* scheduleUserCreatedEvent({
		env,
		user: {
			id: created.personId,
			username: created.username,
			email: created.email,
		},
		source: 'guest',
		createdAt: created.createdAt,
		guest: {
			client_name: clientName,
			expires_at: created.expiresAt,
			delete_at: created.deleteAt,
		},
	})
	const userId = created.personId
	const bindingFields = grantBindingFields({
		orgId: created.personalOrgId,
		personId: userId,
	})
	const { redirectTo: providerRedirectTo } = yield* Effect.gen(function* () {
		const value18 = yield* Clock.currentTimeMillis
		return yield* outbound(
			'oauth-handlers.completeGuestAuthorization.completeAuthorization',
			() =>
				helpers.completeAuthorization({
					request: authRequest,
					userId,
					metadata: {
						email: created.email,
						clientId: authRequest.clientId,
						guest: true,
						...bindingFields.metadata,
					},
					scope: resolvedScopes,
					props: {
						userId,
						email: created.email,
						username: created.username,
						displayName: 'Guest',
						authTime: Math.floor(value18 / 1000),
						...(input.nonce ? { nonce: input.nonce } : {}),
						...bindingFields.props,
					},
					revokeExistingGrants: false,
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
	})
	const redirectTo = stampClientAuthorizationRedirect(
		providerRedirectTo,
		request,
		env,
	)
	const setCookie = yield* legacy(
		'oauth-handlers.completeGuestAuthorization.createAuthCookie',
		() =>
			createAuthCookie(
				{ stableUserId: userId, email: created.email, rememberMe: true },
				isSecureRequest(request),
			),
	)
	yield* Effect.forkDetach(
		legacy('oauth-handlers.completeGuestAuthorization.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'oauth',
				action: 'authorize',
				result: 'success',
				ip: requestIp,
				clientId: authRequest.clientId,
				reason: 'guest_created',
			}),
		),
		{ startImmediately: true },
	)
	recordMcpConnectFunnelEvent(env, {
		stage: 'mcp_connect_succeeded',
		userId,
		clientId: authRequest.clientId,
	})
	const baseUrl = getAppBaseUrl({ env, requestUrl: new URL(request.url) })
	return decisionResult(
		{
			ok: true,
			redirectTo,
			guest: {
				claimUrl: guestClaimUrl(baseUrl, created.claimCode),
				expiresAt: created.expiresAt,
				clientName,
			},
		},
		{ headers: createSetCookieHeaders([setCookie]) },
	)
})

export const decideOAuthAuthorization = Effect.fn(
	'oauth-handlers.decideOAuthAuthorization',
)(function* ({
	request,
	env,
	authorizeUrl,
	formData,
}: {
	request: Request
	env: Env
	authorizeUrl: URL
	formData: FormData | null
}): Effect.fn.Return<OAuthDecisionResult, unknown> {
	if (
		authorizeUrl.origin !== new URL(request.url).origin ||
		authorizeUrl.pathname !== '/oauth/authorize' ||
		authorizeUrl.hash
	)
		return yield* Effect.fail(new Error('Invalid authorization URL'))
	const requestIp = getRequestIp(request) ?? undefined
	const helpers = getOAuthHelpers(env)
	const oidcParamsOrError = parseOidcAuthorizeParams(
		request,
		authorizeUrl.searchParams,
	)
	if (isOidcAuthorizeParamsParseError(oidcParamsOrError)) {
		return decisionError(
			oidcParamsOrError.error,
			400,
			oidcParamsOrError.errorCode,
		)
	}
	const oidcParams = oidcParamsOrError
	const oidcGate = yield* evaluateOidcAuthorizeGate({
		params: oidcParams,
		session: yield* resolveAuthorizeSession(request, env).pipe(
			Effect.flatMap((value) =>
				Effect.sync(() =>
					((session) => ({
						sessionEmail: session.email,
						sessionStableUserId: session.stableUserId,
						sessionIssuedAt: session.issuedAt,
					}))(value),
				),
			),
		),
		request,
		env,
	})
	if (!oidcGate.ok) {
		return decisionError(
			oidcGate.error,
			oidcGate.status ?? 400,
			oidcGate.errorCode,
		)
	}

	if (!formData) return decisionError('Invalid form data')

	if (
		isOAuthAuthorizeClobberedResubmit({
			searchParams: authorizeUrl.searchParams,
			formData,
		})
	) {
		return decisionError(oauthAuthorizeClobberedResubmitMessage)
	}
	const decision = String(formData.get('decision') ?? 'approve')
	if (decision === 'reset-client') {
		return yield* handleResetClientRequest(
			request,
			env,
			helpers,
			requestIp,
			authorizeUrl,
		)
	}

	const resolution = yield* resolveAuthRequest(
		helpers,
		request,
		env,
		authorizeUrl,
		'decision',
	)
	if ('error' in resolution) {
		const result = decisionError(
			resolution.error ?? 'Unable to process OAuth request.',
		)
		if (resolution.clientFailure) {
			result.data.clientFailure = resolution.clientFailure
		}
		return result
	}

	const { authRequest } = resolution
	// Reading the fields off the typed `AuthRequest` (rather than passing the
	// whole object) makes provider field renames a compile-time error here.
	const pkceError = getPkceValidationError({
		codeChallenge: authRequest.codeChallenge,
		codeChallengeMethod: authRequest.codeChallengeMethod,
	})
	if (pkceError) {
		yield* Effect.forkDetach(
			legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'authorize',
					result: 'failure',
					ip: requestIp,
					clientId: authRequest.clientId,
					reason: 'invalid_pkce_method',
				}),
			),
			{ startImmediately: true },
		)
		return decisionError(pkceError)
	}

	if (decision === 'deny') {
		const redirectTo = createAccessDeniedRedirectUrl(authRequest, request, env)
		if (!redirectTo) {
			return decisionError('Missing redirect URI for access denial.')
		}
		return decisionResult({ ok: true, redirectTo })
	}

	if (decision === 'guest') {
		return yield* completeGuestAuthorization({
			request,
			env,
			helpers,
			authRequest,
			requestIp,
			nonce: oidcParams.nonce,
		})
	}

	const email = String(formData.get('email') ?? '').trim()
	const password = String(formData.get('password') ?? '')
	const normalizedEmail = email.toLowerCase()
	const authorizeSession = yield* resolveAuthorizeSession(request, env)
	let setCookie = authorizeSession.setCookie
	const sessionEmail = oidcGate.treatAsSignedOut ? null : authorizeSession.email
	const session = oidcGate.treatAsSignedOut ? null : authorizeSession.session
	const hasFormCredentials = Boolean(email && password)
	const hasSession = Boolean(sessionEmail)

	if (oidcGate.forbidInlineLogin && hasFormCredentials) {
		return decisionError(
			'Interactive login is not allowed for this authorization request.',
			400,
			'interaction_required',
		)
	}

	if (!hasFormCredentials && !hasSession) {
		yield* Effect.forkDetach(
			legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'authorize',
					result: 'failure',
					email: normalizedEmail || undefined,
					ip: requestIp,
					clientId: authRequest.clientId,
					reason: 'missing_credentials',
				}),
			),
			{ startImmediately: true },
		)
		return decisionError('Email and password are required.')
	}

	let approvedEmail = ''
	let approvedUsername = ''
	let approvedDisplayName = ''
	let approvedUserId = ''
	let requiresOrgChoiceReload = false
	if (hasFormCredentials) {
		const db = createDb(env.APP_DB)
		const userRecord = liveOAuthUserRecord(
			yield* outbound(
				'oauth-handlers.decideOAuthAuthorization.findOne',
				() =>
					db.findOne(usersTable, {
						where: { email: normalizedEmail },
					}),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause)),
		)
		let passwordValid = false
		if (userRecord) {
			passwordValid = yield* legacy(
				'oauth-handlers.decideOAuthAuthorization.verifyPassword',
				() => verifyPassword(password, userRecord.password_hash),
			)
		} else {
			yield* legacy(
				'oauth-handlers.decideOAuthAuthorization.verifyPassword',
				() => verifyPassword(password, dummyPasswordHash),
			)
		}

		if (!userRecord || !passwordValid) {
			yield* Effect.forkDetach(
				legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'oauth',
						action: 'authorize',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						clientId: authRequest.clientId,
						reason: 'invalid_credentials',
					}),
				),
				{ startImmediately: true },
			)
			if (userRecord) {
				recordMcpConnectFunnelEvent(env, {
					stage: 'mcp_connect_started',
					userId: personIdFromStored(userRecord.stable_user_id),
					clientId: authRequest.clientId,
				})
				recordMcpConnectFunnelEvent(env, {
					stage: 'mcp_connect_failed',
					userId: personIdFromStored(userRecord.stable_user_id),
					clientId: authRequest.clientId,
					errorClass: 'invalid_credentials',
				})
			}
			return decisionError('Invalid email or password.')
		}
		yield* Effect.gen(function* () {
			yield* upgradePasswordHashIfNeeded(
				db,
				userRecord.id,
				password,
				userRecord.password_hash,
			)
		}).pipe(
			Effect.catchCause((cause20) =>
				Cause.hasInterrupts(cause20)
					? Effect.failCause(cause20)
					: Effect.sync(() => {
							// A failed hash upgrade must never block an otherwise valid login.
						}),
			),
		)
		const username = getValidOAuthUsername(userRecord.username)
		if (!username) {
			yield* Effect.forkDetach(
				legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'oauth',
						action: 'authorize',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						clientId: authRequest.clientId,
						reason: 'username_missing',
					}),
				),
				{ startImmediately: true },
			)
			return decisionError('Username is required.', 401)
		}
		// Password alone is not enough when 2FA is on: park a pending verify
		// cookie and send the user through /verify (TOTP), then resume authorize
		// without prompt=login / id_token_hint so consent can use the new session.
		if (yield* isTwoFactorEnabled(env.APP_DB, userRecord.id)) {
			const stableUserId = personIdFromStored(userRecord.stable_user_id)
			setVerifySessionSecret(env.COOKIE_SECRET)
			const secure = isSecureRequest(request)
			const verifyCookie = yield* legacy(
				'oauth-handlers.decideOAuthAuthorization.createVerifySessionCookie',
				() =>
					createVerifySessionCookie(
						{
							stableUserId,
							email: normalizedEmail,
							rememberMe: false,
						},
						secure,
					),
			)
			const clearSessionCookie = yield* legacy(
				'oauth-handlers.decideOAuthAuthorization.destroyAuthCookie',
				() => destroyAuthCookie(secure),
			)
			const authorizeResume = stripLoginFromAuthorizePrompt(
				`${authorizeUrl.pathname}${authorizeUrl.search}`,
			)
			const redirectTo = `/verify?redirectTo=${encodeURIComponent(authorizeResume)}`
			yield* Effect.forkDetach(
				legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'oauth',
						action: 'authorize_2fa_challenge',
						result: 'success',
						email: normalizedEmail,
						ip: requestIp,
						clientId: authRequest.clientId,
					}),
				),
				{ startImmediately: true },
			)
			recordMcpConnectFunnelEvent(env, {
				stage: 'mcp_connect_started',
				userId: stableUserId,
				clientId: authRequest.clientId,
			})
			const headers = createSetCookieHeaders([verifyCookie, clearSessionCookie])
			return decisionResult(
				{ ok: true, redirectTo, requiresTwoFactor: true },
				{ headers },
			)
		}
		approvedEmail = normalizedEmail
		approvedUsername = username
		approvedDisplayName = resolveStoredDisplayName(
			userRecord.display_name,
			username,
		)
		approvedUserId = personIdFromStored(userRecord.stable_user_id)
		// Inline login never saw the org picker (loader had no session). After
		// email verification, establish a browser session and reload authorize
		// when the account has several orgs and neither the form, authorize
		// URL, nor OAuth resource named an org, so the picker can render.
		// Peek only — do not call resolveAuthorizeOrg here; it strips `?org=`
		// from authRequest.resource and would hide a resource-only org from
		// the later approval resolve.
		const formOrgSlug = readOrgSlugFromForm(formData)
		const urlOrgSlug = readOrgSlugFromUrl(authorizeUrl.href)
		const resourceOrgSlug =
			typeof authRequest.resource === 'string'
				? stripOrgFromResourceUri(authRequest.resource).orgSlug
				: null
		if (!formOrgSlug && !urlOrgSlug && !resourceOrgSlug) {
			const accessible = yield* legacy(
				'oauth-handlers.decideOAuthAuthorization.listOrgsForPerson',
				() => listOrgsForPerson(env.APP_DB, approvedUserId),
			)
			requiresOrgChoiceReload = accessible.length > 1
		}
	} else if (sessionEmail) {
		const db = createDb(env.APP_DB)
		const userRecord = liveOAuthUserRecord(
			session?.stableUserId
				? yield* outbound(
						'oauth-handlers.decideOAuthAuthorization.findOne',
						() =>
							db.findOne(usersTable, {
								where: { stable_user_id: session.stableUserId },
							}),
						{ timeout: 5000 },
					).pipe(Effect.mapError(outboundCause))
				: yield* outbound(
						'oauth-handlers.decideOAuthAuthorization.findOne',
						() => db.findOne(usersTable, { where: { email: sessionEmail } }),
						{ timeout: 5000 },
					).pipe(Effect.mapError(outboundCause)),
		)
		if (!userRecord) {
			yield* Effect.forkDetach(
				legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'oauth',
						action: 'authorize',
						result: 'failure',
						email: sessionEmail,
						ip: requestIp,
						clientId: authRequest.clientId,
						reason: 'session_user_not_found',
					}),
				),
				{ startImmediately: true },
			)
			return decisionError('Signed-in user not found.', 401)
		}
		const username = getValidOAuthUsername(userRecord.username)
		if (!username) {
			yield* Effect.forkDetach(
				legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'oauth',
						action: 'authorize',
						result: 'failure',
						email: sessionEmail,
						ip: requestIp,
						clientId: authRequest.clientId,
						reason: 'username_missing',
					}),
				),
				{ startImmediately: true },
			)
			return decisionError('Username is required.', 401)
		}
		approvedEmail = userRecord.email.trim().toLowerCase()
		approvedUsername = username
		approvedDisplayName = resolveStoredDisplayName(
			userRecord.display_name,
			username,
		)
		approvedUserId = personIdFromStored(userRecord.stable_user_id)
		if (session && approvedEmail !== sessionEmail) {
			setCookie = yield* legacy(
				'oauth-handlers.decideOAuthAuthorization.createAuthCookie',
				() =>
					createAuthCookie(
						{
							stableUserId: session.stableUserId,
							email: approvedEmail,
							rememberMe: session.rememberMe,
						},
						isSecureRequest(request),
					),
			)
		}
	}

	const emailVerified = yield* isAccountEmailVerified({
		db: env.APP_DB,
		email: approvedEmail,
		stableUserId: approvedUserId,
	})
	recordMcpConnectFunnelEvent(env, {
		stage: 'mcp_connect_started',
		userId: approvedUserId,
		clientId: authRequest.clientId,
	})
	if (!emailVerified) {
		recordMcpConnectFunnelEvent(env, {
			stage: 'mcp_connect_failed',
			userId: approvedUserId,
			clientId: authRequest.clientId,
			errorClass: 'email_verification_required',
		})
		yield* Effect.forkDetach(
			legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'authorize',
					result: 'failure',
					email: approvedEmail,
					ip: requestIp,
					clientId: authRequest.clientId,
					reason: 'email_verification_required',
				}),
			),
			{ startImmediately: true },
		)
		return decisionError(
			oauthEmailVerificationRequiredMessage,
			403,
			'email_verification_required',
			createSetCookieHeaders([setCookie]),
		)
	}

	if (hasFormCredentials) {
		setCookie = yield* legacy(
			'oauth-handlers.decideOAuthAuthorization.createAuthCookie',
			() =>
				createAuthCookie(
					{
						stableUserId: approvedUserId,
						email: approvedEmail,
						rememberMe: false,
					},
					isSecureRequest(request),
				),
		)
		if (requiresOrgChoiceReload) {
			const reloadTo = stripLoginFromAuthorizePrompt(authorizeUrl.href)
			const cookieHeaders = createSetCookieHeaders([setCookie])
			return decisionResult(
				{ ok: true, redirectTo: reloadTo, requiresOrgChoice: true },
				{ headers: cookieHeaders },
			)
		}
	}

	const resolvedScopes = resolveScopes(authRequest.scope)
	if (Array.isArray(resolvedScopes)) {
		const userId = approvedUserId
		const displayName = approvedDisplayName || approvedUsername
		const authTime = hasFormCredentials
			? Math.floor((yield* Clock.currentTimeMillis) / 1000)
			: authorizeSession.issuedAt
				? Math.floor(authorizeSession.issuedAt / 1000)
				: Math.floor((yield* Clock.currentTimeMillis) / 1000)
		let authorizeOrg!: AuthorizeOrg
		const result21 = yield* Effect.gen(function* () {
			const resolved = yield* resolveAuthorizeOrgBinding({
				authorizeUrl,
				env,
				request,
				authRequest,
				userId,
				formSlug: readOrgSlugFromForm(formData),
			})
			authorizeOrg = resolved.org
		}).pipe(
			Effect.catchCause((cause22) =>
				Cause.hasInterrupts(cause22)
					? Effect.failCause(cause22)
					: Effect.gen(function* () {
							const error = Cause.squash(cause22)
							if (isAuthorizeBindingError(error)) {
								const redirectTo = createOidcClientErrorRedirectUrl(
									authRequest,
									'invalid_request',
									error.message,
									request,
									env,
								)
								if (redirectTo) {
									return {
										value: decisionResult({
											ok: false,
											error: error.message,
											redirectTo,
										}),
									} as const
								}
								return {
									value: decisionError(
										error.message,
										400,
										'invalid_request',
										createSetCookieHeaders([setCookie]),
									),
								} as const
							}
							return yield* Effect.fail(error)
						}),
			),
		)
		if (result21) return result21.value
		const bindingFields = grantBindingFields({
			orgId: authorizeOrg.orgId,
			personId: userId,
		})
		const { redirectTo: providerRedirectTo } = yield* outbound(
			'oauth-handlers.decideOAuthAuthorization.completeAuthorization',
			() =>
				helpers.completeAuthorization({
					request: authRequest,
					userId,
					metadata: {
						email: approvedEmail,
						clientId: authRequest.clientId,
						...bindingFields.metadata,
					},
					scope: resolvedScopes,
					props: {
						userId,
						email: approvedEmail,
						username: approvedUsername,
						displayName,
						authTime,
						...(oidcParams.nonce ? { nonce: oidcParams.nonce } : {}),
						...bindingFields.props,
					},
					// Concurrent hosts sharing one client_id (e.g. ChatGPT + Codex CIMD)
					// each keep a grant; pruneUserClientOAuthGrants bounds buildup.
					revokeExistingGrants: false,
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		const redirectTo = stampClientAuthorizationRedirect(
			providerRedirectTo,
			request,
			env,
		)
		yield* pruneUserClientOAuthGrants({
			helpers,
			userId,
			clientId: authRequest.clientId,
			env,
			email: approvedEmail,
			ip: requestIp,
		})
		yield* rememberCimdLastKnownGood({ env, clientId: authRequest.clientId })
		yield* Effect.forkDetach(
			legacy('oauth-handlers.decideOAuthAuthorization.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'authorize',
					result: 'success',
					email: approvedEmail,
					ip: requestIp,
					clientId: authRequest.clientId,
				}),
			),
			{ startImmediately: true },
		)
		recordMcpConnectFunnelEvent(env, {
			stage: 'mcp_connect_succeeded',
			userId,
			clientId: authRequest.clientId,
		})
		yield* evaluateSecondAgentGiftAfterAuthorize(
			env,
			personalOrgId(personIdFromStored(userId)),
		)
		return decisionResult(
			{ ok: true, redirectTo },
			{ headers: createSetCookieHeaders([setCookie]) },
		)
	}

	return decisionError(resolvedScopes.error)
})

/**
 * Legacy OAuth-protected JSON helper for grant props. Remains outside the MCP
 * resource (`/mcp`); callers present a Bearer token minted for this origin's
 * MCP audience. Not the OIDC UserInfo endpoint.
 * Permanent: stored data or clients from before this change still exist.
 */
export const handleOAuthProtectedApiMe = Effect.fn(
	'oauth-handlers.handleOAuthProtectedApiMe',
)(function* (request: Request, env: Env) {
	const url = new URL(request.url)
	if (url.pathname !== '/api/me') {
		return jsonResponse({ error: 'Not found' }, { status: 404 })
	}
	const authorization = request.headers.get('Authorization')
	const match = authorization?.match(/^Bearer(?:\s+(.*))?$/i)
	const token = match?.[1]?.trim() ?? ''
	if (!token) {
		return jsonResponse({ ok: false, error: 'Unauthorized' }, { status: 401 })
	}
	const helpers = (env as Partial<OAuthEnv>).OAUTH_PROVIDER
	if (!helpers) {
		return jsonResponse({ ok: false, error: 'Unauthorized' }, { status: 401 })
	}
	const summary = yield* outbound(
		'oauth-handlers.handleOAuthProtectedApiMe.unwrapToken',
		() => helpers.unwrapToken(token),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	const origin = getAppBaseUrl({ env, requestUrl: request.url })
	const expectedAudience = mcpOAuthResourceUri(origin)
	const audience = summary?.audience
	const audienceOk =
		typeof audience === 'string'
			? audience === expectedAudience
			: Array.isArray(audience) && audience.includes(expectedAudience)
	if (!summary || !audienceOk) {
		return jsonResponse({ ok: false, error: 'Unauthorized' }, { status: 401 })
	}
	return jsonResponse({ ok: true, user: summary.grant.props })
})
