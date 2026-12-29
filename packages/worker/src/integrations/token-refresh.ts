import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import {
	integrationAuthFailureCopy,
	type IntegrationAuthFailureReason,
} from '#universal/connection-trouble.ts'
import {
	persistIntegrationTokens,
	resolveIntegrationRefreshTokenForLease,
	resolveUserOauthAppClientSecret,
} from './credentials.ts'
import { integrationTokenRefreshCallerMarker } from './token-refresh-caller-error.ts'
import {
	claimIntegrationTokenRefreshLease,
	releaseIntegrationTokenRefreshLease,
	writeIntegrationAuthFailure,
	getIntegrationCredentialCiphertexts,
} from './repo.ts'
import { resolveDeviceClientAuthFlow } from './device-flow.ts'
import {
	buildOAuthRefreshRequest,
	parseOAuthTokenPayload,
	resolveTokenExchangeStyle,
} from './oauth-token-exchange.ts'
import { tokenResponseGrant } from './granted-scopes.ts'
import { isAccountEmailLabel } from './account-identity.ts'
import { getPlatformOauthAppClientSecret } from './platform-apps.ts'
import {
	apiRouteConfirmed,
	apiRouteRefreshUrl,
	routeRefusal,
} from './platform-api-route.ts'
import { needsServerExchange } from './platform-token-options.ts'
import {
	platformScopeGrantMatches,
	scopeGrantRefusal,
} from './platform-scope-check.ts'
import {
	readOAuthTransferTokens,
	readPendingOAuthSource,
	syncPendingOAuthAccess,
} from './pending-oauth-transfer.ts'
import { isPublicCredentialEndpoint } from './secure-credential-url.ts'
import { getJoinedIntegration } from './service.ts'
import type { JoinedIntegration } from './types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

/**
 * `refreshed: false` is the clear skip for `not_applicable` connections
 * (non-expiring grant, no refresh token issued at connect): no provider call,
 * no failure snapshot, no Waiting card, and no auth events.
 */
export type IntegrationTokenRefreshResult =
	| {
			refreshed: true
			refreshedAt: string
			refreshTokenRotated: boolean
	  }
	| {
			refreshed: false
			skippedReason: 'refresh_not_applicable'
			refreshedAt: null
			refreshTokenRotated: false
	  }

export const integrationAuthFailedReasons = [
	'missing_refresh_token',
	'provider_rejected',
	'missing_secret',
	'host_not_approved',
	'invalid_config',
] as const

export type IntegrationAuthFailedReason =
	(typeof integrationAuthFailedReasons)[number]

export type IntegrationTokenRefreshCallerReason =
	| IntegrationAuthFailedReason
	| 'not_found'

export type IntegrationAuthFailedSnapshot = {
	credentialId: string
	grantVersion?: number
	name: string
	lane: 'user' | 'platform'
	accountLabel: string | null
	description: string | null
	provider: string | null
	platformAppSlug: string | null
	scopes: Array<string>
	connectedAt: string | null
	tokenRefreshedAt: string | null
}

/**
 * Caller-clearable token-refresh failures: missing refresh token on the
 * connection, revoked/expired provider grant (HTTP 4xx), host-approval gaps,
 * and similar reconnectable state. MCP capabilities re-wrap this as
 * `McpCallerError` so agents get a clear next step and Sentry stays quiet.
 */
export class IntegrationTokenRefreshCallerError extends Error {
	readonly reason: IntegrationTokenRefreshCallerReason
	readonly providerError: string | null
	readonly providerErrorDescription: string | null
	readonly httpStatus: number | null
	readonly integration: IntegrationAuthFailedSnapshot | null

	constructor(
		message: string,
		options: ErrorOptions & {
			reason: IntegrationTokenRefreshCallerReason
			providerError?: string | null
			providerErrorDescription?: string | null
			httpStatus?: number | null
			integration?: IntegrationAuthFailedSnapshot | null
		},
	) {
		const {
			reason,
			providerError,
			providerErrorDescription,
			httpStatus,
			integration,
			...errorOptions
		} = options
		super(message, errorOptions)
		this.name = 'IntegrationTokenRefreshCallerError'
		this.reason = reason
		this.providerError = providerError ?? null
		this.providerErrorDescription = providerErrorDescription ?? null
		this.httpStatus = httpStatus ?? null
		this.integration = integration ?? null
	}
}

function callerRefreshError(
	message: string,
	options: ErrorOptions & {
		reason: IntegrationTokenRefreshCallerReason
		providerError?: string | null
		providerErrorDescription?: string | null
		httpStatus?: number | null
		integration?: IntegrationAuthFailedSnapshot | null
	},
) {
	return new IntegrationTokenRefreshCallerError(
		`${message} ${integrationTokenRefreshCallerMarker}`,
		options,
	)
}

function connectOauthPath(integrationName: string) {
	return `/connect/oauth?provider=${encodeURIComponent(integrationName)}`
}

function snapshotJoinedIntegration(
	joined: JoinedIntegration,
): IntegrationAuthFailedSnapshot {
	return {
		credentialId: joined.connection.credentialId,
		grantVersion: joined.lane === 'platform' ? joined.grantVersion : undefined,
		name: joined.connection.name,
		lane: joined.lane,
		accountLabel: joined.connection.accountLabel,
		description: joined.connection.description.trim() || null,
		provider: joined.app.provider,
		platformAppSlug: joined.connection.platformAppSlug,
		scopes: joined.connection.scopes,
		connectedAt: joined.connection.connectedAt,
		tokenRefreshedAt: joined.connection.tokenRefreshedAt,
	}
}

async function maybePersistGoogleAccountLabel(input: {
	env: Env
	userId: OwnerId
	name: string
	credentialId: string
	accountLabel: string | null
	requiredHosts: Array<string>
	accessToken: string
}) {
	if (input.accountLabel?.trim()) return
	if (!input.requiredHosts.includes('openidconnect.googleapis.com')) return
	try {
		const response = await fetch(
			'https://openidconnect.googleapis.com/v1/userinfo',
			{
				headers: { Authorization: `Bearer ${input.accessToken}` },
				signal: AbortSignal.timeout(5_000),
			},
		)
		if (!response.ok) return
		const payload = (await response.json().catch((error) => {
			reportHandledError('persist-google-account-label-parse-userinfo', error)
			return null
		})) as {
			email?: unknown
		} | null
		const email = typeof payload?.email === 'string' ? payload.email.trim() : ''
		if (!isAccountEmailLabel(email)) return
		const now = new Date().toISOString()
		await input.env.APP_DB.prepare(
			`UPDATE user_integrations
			SET account_label = ?, updated_at = ?
			WHERE user_id = ? AND name = ? AND id = ?
				AND (account_label IS NULL OR account_label = '')${andLiveDeletedAtSql()}`,
		)
			.bind(email, now, input.userId, input.name, input.credentialId)
			.run()
	} catch (error) {
		reportHandledError('persist-google-account-label-write', error)
		// Identity capture is best-effort and must never fail a successful refresh.
	}
}

function readProviderTokenError(payload: Record<string, unknown> | null) {
	if (!payload) {
		return { error: null, description: null }
	}
	const error =
		typeof payload.error === 'string' ? payload.error.trim().slice(0, 80) : ''
	const description =
		typeof payload.error_description === 'string'
			? payload.error_description.trim().slice(0, 200)
			: ''
	return {
		error: error || null,
		description: description || null,
	}
}

function formatProviderTokenError(payload: Record<string, unknown> | null) {
	const { error, description } = readProviderTokenError(payload)
	if (!error && !description) return null
	if (error && description) return `${error}: ${description}`
	return error || description
}

async function emitIntegrationAuthFailedEvent(input: {
	env: Env
	userId: OwnerId
	error: IntegrationTokenRefreshCallerError
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const snapshot = input.error.integration
	if (!snapshot) return
	if (input.error.reason === 'not_found') return
	try {
		const { dispatchIntegrationAuthFailedSubscriptionEvents } =
			await import('./package-subscriptions.ts')
		await dispatchIntegrationAuthFailedSubscriptionEvents({
			env: input.env,
			userId: input.userId,
			eventId: crypto.randomUUID(),
			occurredAt: new Date().toISOString(),
			integration: {
				name: snapshot.name,
				lane: snapshot.lane,
				account_label: snapshot.accountLabel,
				description: snapshot.description,
				provider: snapshot.provider,
				platform_app_slug: snapshot.platformAppSlug,
				scopes: snapshot.scopes,
				connected_at: snapshot.connectedAt,
				token_refreshed_at: snapshot.tokenRefreshedAt,
			},
			reason: input.error.reason,
			provider: {
				error: input.error.providerError,
				error_description: input.error.providerErrorDescription,
				http_status: input.error.httpStatus,
			},
			waitUntil: input.waitUntil,
		})
	} catch (error) {
		console.warn(
			'integration.auth.failed package subscription dispatch failed',
			{
				integrationName: snapshot.name,
				error,
			},
		)
	}
}

async function emitIntegrationAuthSucceededEvent(input: {
	env: Env
	userId: OwnerId
	integration: IntegrationAuthFailedSnapshot
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	try {
		const { dispatchIntegrationAuthSucceededSubscriptionEvents } =
			await import('./package-subscriptions.ts')
		await dispatchIntegrationAuthSucceededSubscriptionEvents({
			env: input.env,
			userId: input.userId,
			eventId: crypto.randomUUID(),
			occurredAt: new Date().toISOString(),
			integration: {
				name: input.integration.name,
				lane: input.integration.lane,
				account_label: input.integration.accountLabel,
				description: input.integration.description,
				provider: input.integration.provider,
				platform_app_slug: input.integration.platformAppSlug,
				scopes: input.integration.scopes,
				connected_at: input.integration.connectedAt,
				token_refreshed_at: input.integration.tokenRefreshedAt,
			},
			source: 'refresh',
			waitUntil: input.waitUntil,
		})
	} catch (error) {
		console.warn(
			'integration.auth.succeeded package subscription dispatch failed',
			{
				integrationName: input.integration.name,
				error,
			},
		)
	}
}

function scheduleSubscriptionEmit(
	waitUntil: ((promise: Promise<unknown>) => void) | undefined,
	pending: Promise<unknown>,
) {
	if (waitUntil) {
		waitUntil(pending)
		return
	}
	return pending
}

/**
 * Host-side OAuth token refresh. Runs entirely in the Worker: the refresh
 * token and client secret are materialized here (never in the sandbox), the
 * provider response is parsed here, and only fresh token *values* are written
 * back to the user's secret store. Callers receive metadata, never tokens.
 *
 * This is the only refresh path for platform-app connections, whose shared
 * client secret has no user-facing secret name by design. User-lane
 * connections may also refresh here (`integrationTokenRefresh`).
 *
 * Connections whose refresh policy is `not_applicable` return
 * `refreshed: false` without touching the provider, even if a stale refresh
 * token is still stored from an earlier grant.
 *
 * Reconnectable caller-errors emit `integration.auth.failed` once per attempt
 * and persist a last-failure snapshot for Waiting / Integrations. Provider
 * HTTP 5xx and timeouts persist `provider_unavailable` without emitting
 * failed or inventing a Waiting row. Provider HTTP 429 persists a
 * non-reconnectable `provider_rejected` snapshot without emitting failed
 * (subscribers would otherwise treat `reconnect_url` as actionable). Successful
 * refreshes clear the snapshot and emit `integration.auth.succeeded`. Sequential
 * attempts each emit;
 * notifier packages edge-detect working ↔ failed. Concurrent in-flight
 * refreshes of the same connection in one isolate share one attempt, and
 * across isolates the `user_integrations` refresh lease lets one provider POST
 * run while the others return the token it stored, so a 401 stampede cannot
 * rotate the refresh token out from under itself.
 */
/**
 * Attempts settle to an outcome, so concurrent callers share a provider
 * rejection instead of each retrying the POST; only an attempt whose request
 * ended (a rejected promise) is rebuilt.
 */
const inFlightIntegrationTokenRefreshes = new PromiseLruCache<
	| { ok: true; result: IntegrationTokenRefreshResult }
	| { ok: false; error: unknown }
>({ retainSettled: false })

function integrationTokenRefreshDedupeKey(userId: OwnerId, name: string) {
	return `${userId}\0${name}`
}

type RefreshIntegrationTokensInput = {
	env: Env
	userId: OwnerId
	userEmail?: string | undefined
	name: string
	waitUntil?: (promise: Promise<unknown>) => void
	expectedCredentialId?: string
	expectedGrant?: { id: string; version: number; access: string }
}

export async function refreshIntegrationTokens(
	input: RefreshIntegrationTokensInput,
): Promise<IntegrationTokenRefreshResult> {
	if (input.expectedGrant) return refreshIntegrationTokensAttempt(input)
	const expectedId = input.expectedCredentialId
	const key = expectedId
		? `${integrationTokenRefreshDedupeKey(input.userId, input.name)}\0${expectedId}`
		: integrationTokenRefreshDedupeKey(input.userId, input.name)
	const outcome = await inFlightIntegrationTokenRefreshes.getOrCreate({
		cacheKey: key,
		create: () =>
			refreshIntegrationTokensAttempt(input).then(
				(result) => ({ ok: true as const, result }),
				(error: unknown) => ({ ok: false as const, error }),
			),
	})
	if (!outcome.ok) throw outcome.error
	return outcome.result
}

async function refreshIntegrationTokensAttempt(
	input: RefreshIntegrationTokensInput,
): Promise<IntegrationTokenRefreshResult> {
	try {
		return await refreshIntegrationTokensOrThrow(input)
	} catch (error) {
		if (error instanceof IntegrationTokenRefreshCallerError) {
			const written = await persistAuthFailureSnapshot({
				env: input.env,
				userId: input.userId,
				error,
			})
			// Token-endpoint 429 is a provider limit, not a dead grant. Persist
			// the snapshot for Integrations UI, but do not emit
			// `integration.auth.failed` (that topic carries reconnect_url and
			// is for notifier packages that ask someone to reconnect).
			if (!written || error.httpStatus === 429) throw error
			const pending = emitIntegrationAuthFailedEvent({
				env: input.env,
				userId: input.userId,
				error,
				waitUntil: input.waitUntil,
			})
			await scheduleSubscriptionEmit(input.waitUntil, pending)
		}
		throw error
	}
}

async function refreshIntegrationTokensOrThrow(
	input: RefreshIntegrationTokensInput,
): Promise<IntegrationTokenRefreshResult> {
	// Read before the connection: a reconnect after this point changes the
	// access token, which the lease-fenced refresh-token read then refuses.
	const observedGrant = await getIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	if (
		(input.expectedCredentialId !== undefined &&
			observedGrant?.credentialId !== input.expectedCredentialId) ||
		(input.expectedGrant &&
			(!observedGrant ||
				observedGrant.pendingSourceId ||
				observedGrant.credentialId !== input.expectedGrant.id ||
				observedGrant.grantVersion !== input.expectedGrant.version ||
				observedGrant.accessTokenEncrypted !== input.expectedGrant.access))
	) {
		throw callerRefreshError(
			'The original OAuth grant changed during refresh.',
			{
				reason: 'not_found',
			},
		)
	}
	if (observedGrant?.pendingSourceId) {
		return refreshPendingOAuthCopy(input, observedGrant.credentialId)
	}
	const joined = await getJoinedIntegration({
		env: input.env,
		userId: input.userId,
		name: input.name,
	})
	if (
		!joined ||
		(observedGrant &&
			joined.connection.credentialId !== observedGrant.credentialId)
	) {
		throw callerRefreshError(`Integration "${input.name}" was not found.`, {
			reason: 'not_found',
		})
	}
	const { app, connection } = joined
	if (connection.refreshPolicy === 'not_applicable') {
		return {
			refreshed: false,
			skippedReason: 'refresh_not_applicable',
			refreshedAt: null,
			refreshTokenRotated: false,
		}
	}
	const integration = snapshotJoinedIntegration(joined)
	const reconnectPath = connectOauthPath(connection.name)
	const fail = (
		message: string,
		options: {
			reason: IntegrationAuthFailedReason
			providerError?: string | null
			providerErrorDescription?: string | null
			httpStatus?: number | null
		},
	) =>
		callerRefreshError(message, {
			...options,
			integration,
		})
	if (
		joined.lane === 'platform' &&
		joined.app.tokenOptions?.requireExactScopes &&
		(!joined.app.enabled ||
			!connection.scopes.every((scope) =>
				joined.app.allowedScopes.includes(scope),
			) ||
			!platformScopeGrantMatches({
				requested: connection.scopes,
				payload: {},
				renewal: connection.grantedScopes ?? null,
			}))
	) {
		throw fail(scopeGrantRefusal, { reason: 'provider_rejected' })
	}
	const clientId = app.clientId.trim()
	if (!clientId) {
		throw fail(
			`Integration "${connection.name}" does not define a client id. Reconnect at ${reconnectPath}.`,
			{ reason: 'invalid_config' },
		)
	}
	const tokenHost = safeParseHost(app.tokenUrl)
	if (!tokenHost) {
		throw fail(`Integration "${connection.name}" has an invalid token URL.`, {
			reason: 'invalid_config',
		})
	}
	if (joined.lane === 'user' && !connection.requiredHosts.includes(tokenHost)) {
		throw fail(
			`Integration "${connection.name}" is not approved for host "${tokenHost}".`,
			{ reason: 'host_not_approved' },
		)
	}
	if (!isPublicCredentialEndpoint(app.tokenUrl)) {
		throw fail(
			`Integration "${connection.name}" token URL must use https and a public host. Reconnect at ${reconnectPath}.`,
			{ reason: 'invalid_config' },
		)
	}

	const lease = await acquireTokenRefreshLease({
		env: input.env,
		userId: input.userId,
		name: connection.name,
		credentialId: connection.credentialId,
		observedTokenRefreshedAt: connection.tokenRefreshedAt,
	})
	if (lease.status === 'refreshed') {
		return {
			refreshed: true,
			refreshedAt: lease.tokenRefreshedAt,
			refreshTokenRotated: false,
		}
	}
	if (lease.status === 'stale') return refreshIntegrationTokensOrThrow(input)
	try {
		return await exchangeRefreshTokenWithLease({
			input,
			joined,
			integration,
			fail,
			clientId,
			reconnectPath,
			lease,
			observedAccessTokenEncrypted: observedGrant?.accessTokenEncrypted ?? null,
		})
	} finally {
		await releaseIntegrationTokenRefreshLease({
			db: input.env.APP_DB,
			userId: input.userId,
			name: connection.name,
			leaseId: lease.leaseId,
			rotationUncertain: lease.rotationUncertain,
		})
	}
}

// Outlasts the 30s provider POST so a live holder keeps its lease; if a holder
// still overruns it, the lease-fenced token write refuses its stale tokens.
const tokenRefreshLeaseMs = 60_000
const tokenRefreshLeasePollMs = 250

async function refreshPendingOAuthCopy(
	input: {
		env: Env
		userId: OwnerId
		waitUntil?: (promise: Promise<unknown>) => void
	},
	targetId: string,
): Promise<IntegrationTokenRefreshResult> {
	const { env, userId } = input
	const unavailable = () =>
		callerRefreshError(
			'The original OAuth grant is unavailable or has changed. Review the pending transfer or reconnect the target.',
			{ reason: 'not_found' },
		)
	for (let attempt = 0; attempt < 3; attempt++) {
		const target = await readOAuthTransferTokens(env.APP_DB, userId, targetId)
		if (!target) throw unavailable()
		const source = await readPendingOAuthSource(env.APP_DB, target)
		const access = source?.access_token_encrypted
		if (!source || !access) throw unavailable()
		if ((await sha256Hex(access)) !== target.pending_source_access_revision) {
			if (await syncPendingOAuthAccess({ env, target, source })) {
				return {
					refreshed: true,
					refreshedAt: source.token_refreshed_at ?? new Date().toISOString(),
					refreshTokenRotated: false,
				}
			}
			continue
		}
		if (source.refresh_policy === 'not_applicable') {
			return {
				refreshed: false,
				skippedReason: 'refresh_not_applicable',
				refreshedAt: null,
				refreshTokenRotated: false,
			}
		}
		try {
			await refreshIntegrationTokens({
				env,
				userId: ownerIdFromStored(source.user_id),
				name: source.name,
				waitUntil: input.waitUntil,
				expectedGrant: {
					id: source.id,
					version: source.oauth_grant_version,
					access,
				},
			})
		} catch {
			const current = await readPendingOAuthSource(env.APP_DB, target)
			if (!current) throw unavailable()
			if (current.access_token_encrypted !== access) continue
			throw callerRefreshError(
				'The original OAuth connection could not refresh. Check it in the source organization before retrying.',
				{ reason: 'provider_rejected' },
			)
		}
	}
	throw unavailable()
}

/**
 * One refresh per connection at a time across isolates. Rotating providers
 * invalidate the old refresh token on use, so a second concurrent POST would
 * either be rejected or persist a stale token over the winner's. A caller that
 * finds the connection already refreshed since it read the row returns the
 * stored token instead of calling the provider again.
 */
async function acquireTokenRefreshLease(input: {
	env: Env
	userId: OwnerId
	name: string
	credentialId: string
	observedTokenRefreshedAt: string | null
}): Promise<
	| ({ status: 'claimed' } & HeldRefreshLease)
	| { status: 'refreshed'; tokenRefreshedAt: string }
	| { status: 'stale' }
> {
	const leaseId = crypto.randomUUID()
	const deadline = Date.now() + tokenRefreshLeaseMs * 2
	for (;;) {
		const claim = await claimIntegrationTokenRefreshLease({
			db: input.env.APP_DB,
			userId: input.userId,
			name: input.name,
			expectedCredentialId: input.credentialId,
			leaseId,
			expectedTokenRefreshedAt: input.observedTokenRefreshedAt,
			now: new Date(),
			leaseMs: tokenRefreshLeaseMs,
		})
		switch (claim.status) {
			case 'claimed':
				return { status: 'claimed', leaseId, rotationUncertain: false }
			case 'refreshed':
			case 'stale':
				return claim
			case 'missing':
				throw callerRefreshError(`Integration "${input.name}" was not found.`, {
					reason: 'not_found',
				})
			case 'held':
				break
			default: {
				const exhaustiveCheck: never = claim
				throw new Error(
					`Unhandled token refresh lease claim: ${String(exhaustiveCheck)}`,
				)
			}
		}
		if (Date.now() >= deadline) {
			throw new Error(
				`Timed out waiting for another token refresh of integration "${input.name}" to finish.`,
			)
		}
		await new Promise((resolve) => setTimeout(resolve, tokenRefreshLeasePollMs))
	}
}

type HeldRefreshLease = {
	leaseId: string
	rotationUncertain: boolean
}

async function exchangeRefreshTokenWithLease({
	input,
	joined,
	integration,
	fail,
	clientId,
	reconnectPath,
	lease,
	observedAccessTokenEncrypted,
}: {
	input: {
		env: Env
		userId: OwnerId
		name: string
		waitUntil?: (promise: Promise<unknown>) => void
	}
	joined: JoinedIntegration
	integration: IntegrationAuthFailedSnapshot
	fail: (
		message: string,
		options: {
			reason: IntegrationAuthFailedReason
			providerError?: string | null
			providerErrorDescription?: string | null
			httpStatus?: number | null
		},
	) => IntegrationTokenRefreshCallerError
	clientId: string
	reconnectPath: string
	lease: HeldRefreshLease
	observedAccessTokenEncrypted: string | null
}): Promise<IntegrationTokenRefreshResult> {
	const { app, connection } = joined
	const { leaseId } = lease
	const platform = joined.lane === 'platform' ? joined.app : null
	const tokenOptions = platform?.tokenOptions
	const route = tokenOptions?.apiRoute
	const refreshUrl = route
		? apiRouteRefreshUrl(route, connection.requiredHosts, app.tokenUrl)
		: app.tokenUrl
	if (
		!refreshUrl ||
		(route && (!platform?.enabled || platform.flow !== 'confidential'))
	)
		throw fail(routeRefusal, { reason: 'invalid_config' })
	const leased = await resolveIntegrationRefreshTokenForLease({
		env: input.env,
		userId: input.userId,
		name: connection.name,
		leaseId,
		accessTokenEncrypted: observedAccessTokenEncrypted,
	})
	if (!leased.held) {
		// Reconnected since this refresh read the connection: the stored tokens
		// are newer than anything refreshing the old grant would return.
		return {
			refreshed: true,
			refreshedAt: leased.savedAt ?? new Date().toISOString(),
			refreshTokenRotated: false,
		}
	}
	const refreshToken = leased.refreshToken
	if (!refreshToken) {
		throw fail(
			`Integration "${connection.name}" does not have a stored refresh token, but its sign-in expires. Reconnect at ${reconnectPath} so the provider issues a refresh token.`,
			{ reason: 'missing_refresh_token' },
		)
	}

	let clientSecret: string | null = null
	const shouldLoadClientSecret =
		app.flow === 'confidential' || app.flow === 'device'
	if (shouldLoadClientSecret) {
		switch (joined.lane) {
			case 'platform': {
				clientSecret = await getPlatformOauthAppClientSecret({
					db: input.env.APP_DB,
					env: input.env,
					slug: joined.app.slug,
					expectedApp: joined.app,
					renewalScopes: connection.scopes,
				})
				break
			}
			case 'user': {
				// The app's owner: an org for a connection pinned to its app.
				clientSecret = await resolveUserOauthAppClientSecret({
					env: input.env,
					userId: ownerIdFromStored(joined.app.userId),
					app: joined.app,
				})
				break
			}
			default: {
				const exhaustiveCheck: never = joined
				throw new Error(
					`Unhandled integration lane: ${String(exhaustiveCheck)}`,
				)
			}
		}
		if (app.flow === 'confidential' && !clientSecret) {
			throw fail(
				`Client secret for integration "${connection.name}" was not found.`,
				{ reason: 'missing_secret' },
			)
		}
	}

	const exchangeRequest = buildOAuthRefreshRequest({
		tokenUrl: refreshUrl,
		tokenExchangeStyle: resolveTokenExchangeStyle(app),
		tokenOptions,
		clientId,
		refreshToken,
		flow: resolveDeviceClientAuthFlow({
			flow: app.flow,
			clientSecret,
		}),
		clientSecret,
	})

	// Bound the provider round trip: every integrationTokenRefresh caller
	// (including createAuthenticatedFetch's automatic 401 retry) inherits this
	// latency, so a stalled token endpoint must not hold the invocation open.
	let response: Response
	// Once sent, a renewal may rotate even if we cannot accept its
	// result. Release records this under the same lease as the token write.
	const verify = needsServerExchange(tokenOptions)
	lease.rotationUncertain = verify
	try {
		response = await fetch(exchangeRequest.url, {
			method: 'POST',
			headers: exchangeRequest.headers,
			body: exchangeRequest.body,
			// The body carries the refresh token and maybe client_secret; a
			// 307/308 would resend it to an unvalidated Location.
			redirect: 'manual',
			signal: AbortSignal.timeout(30_000),
		})
	} catch (error) {
		if (isProviderTimeoutError(error)) {
			await persistProviderUnavailableSnapshot({
				env: input.env,
				userId: input.userId,
				joined,
			})
			throw new Error(
				`Token refresh timed out for integration "${connection.name}".`,
				{ cause: error },
			)
		}
		throw error
	}
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel()
		await persistProviderUnavailableSnapshot({
			env: input.env,
			userId: input.userId,
			joined,
			providerError: 'redirect',
			httpStatus: response.status,
		})
		throw new Error(
			`Token refresh for integration "${connection.name}" got HTTP ${response.status} redirect from the token endpoint; credential-bearing requests do not follow redirects.`,
		)
	}
	const readPayload = verify
		? response.text().then((text) => parseOAuthTokenPayload(text, true))
		: response.json()
	const payload = (await readPayload.catch((error) => {
		reportHandledError('exchange-refresh-token-parse-json', error)
		return null
	})) as Record<string, unknown> | null
	if (!response.ok) {
		const provider = readProviderTokenError(payload)
		const providerDetail = formatProviderTokenError(payload)
		const detailSuffix = providerDetail ? ` (${providerDetail})` : ''
		// Provider 4xx is almost always revoked/expired grant or bad client
		// state the user (or operator) clears by reconnecting — not a platform
		// defect worth a Sentry issue. 5xx / timeout persist
		// `provider_unavailable` for Integrations without emitting failed.
		if (response.status >= 400 && response.status < 500) {
			lease.rotationUncertain = false
			const reconnectHint =
				response.status === 429
					? 'Wait and retry; reconnecting usually does not help.'
					: `Reconnect at ${reconnectPath}.`
			throw fail(
				`Token refresh was rejected for integration "${connection.name}" with HTTP ${response.status}${detailSuffix}. ${reconnectHint}`,
				{
					reason: 'provider_rejected',
					providerError: provider.error,
					providerErrorDescription: provider.description,
					httpStatus: response.status,
				},
			)
		}
		await persistProviderUnavailableSnapshot({
			env: input.env,
			userId: input.userId,
			joined,
			providerError: provider.error,
			providerErrorDescription: provider.description,
			httpStatus: response.status,
		})
		throw new Error(
			`Token refresh failed for integration "${connection.name}" with HTTP ${response.status}${detailSuffix}.`,
		)
	}
	if (
		tokenOptions?.requireExactScopes &&
		(!payload ||
			!platformScopeGrantMatches({
				requested: connection.scopes,
				payload,
				renewal: connection.grantedScopes ?? null,
			}))
	) {
		throw fail(scopeGrantRefusal, { reason: 'provider_rejected' })
	}
	if (
		route &&
		(!payload || !apiRouteConfirmed(route, connection.requiredHosts, payload))
	) {
		throw fail(routeRefusal, { reason: 'provider_rejected' })
	}
	if (
		!payload ||
		typeof payload.access_token !== 'string' ||
		payload.access_token.length === 0
	) {
		throw fail(
			`Token refresh for integration "${connection.name}" did not return an access_token. Reconnect at ${reconnectPath}.`,
			{ reason: 'provider_rejected' },
		)
	}

	// Refresh-token-before-access-token stays load-bearing for rotating
	// providers: if the process dies mid-write, keeping the new refresh token
	// is preferable to keeping only the new access token.
	const refreshTokenRotated =
		typeof payload.refresh_token === 'string' &&
		payload.refresh_token.length > 0
	await persistIntegrationTokens({
		env: input.env,
		userId: input.userId,
		name: connection.name,
		accessToken: payload.access_token,
		refreshToken: refreshTokenRotated
			? (payload.refresh_token as string)
			: null,
		refreshPolicy: 'required',
		refreshLeaseId: leaseId,
		// We send no scope on refresh. RFC 6749 §§5.1 and 6 allow an
		// unchanged grant to omit the field. Keep the original check time.
		grantedScopes: Object.hasOwn(payload, 'scope')
			? tokenResponseGrant(payload.scope)
			: undefined,
		audit: null,
	})
	lease.rotationUncertain = false

	const refreshedAt = new Date().toISOString()
	const updated = await input.env.APP_DB.prepare(
		`UPDATE user_integrations
		SET token_refreshed_at = ?,
			updated_at = ?,
			auth_failed_at = NULL,
			auth_failed_reason = NULL,
			auth_failed_provider_error = NULL,
			auth_failed_provider_description = NULL,
			auth_failed_http_status = NULL,
			auth_failed_reconnectable = NULL
		WHERE user_id = ? AND name = ? AND id = ? AND token_refresh_lease_id = ?${andLiveDeletedAtSql()}`,
	)
		.bind(
			refreshedAt,
			refreshedAt,
			input.userId,
			connection.name,
			connection.credentialId,
			leaseId,
		)
		.run()
	if (updated.meta.changes !== 1)
		throw callerRefreshError(
			'The original OAuth grant changed during refresh.',
			{
				reason: 'not_found',
			},
		)

	await maybePersistGoogleAccountLabel({
		env: input.env,
		userId: input.userId,
		name: connection.name,
		credentialId: connection.credentialId,
		accountLabel: connection.accountLabel,
		requiredHosts: connection.requiredHosts,
		accessToken: payload.access_token,
	})

	const pending = emitIntegrationAuthSucceededEvent({
		env: input.env,
		userId: input.userId,
		integration,
		waitUntil: input.waitUntil,
	})
	await scheduleSubscriptionEmit(input.waitUntil, pending)

	return { refreshed: true, refreshedAt, refreshTokenRotated }
}

async function persistAuthFailureSnapshot(input: {
	env: Env
	userId: OwnerId
	error: IntegrationTokenRefreshCallerError
}) {
	const reason = input.error.reason
	if (reason === 'not_found') return false
	const snapshot = input.error.integration
	if (!snapshot) return false
	return persistAuthFailureRow({
		env: input.env,
		userId: input.userId,
		name: snapshot.name,
		credentialId: snapshot.credentialId,
		grantVersion: snapshot.grantVersion,
		lane: snapshot.lane,
		accountLabel: snapshot.accountLabel,
		reason,
		provider: snapshot.provider,
		providerError: input.error.providerError,
		providerErrorDescription: input.error.providerErrorDescription,
		httpStatus: input.error.httpStatus,
		expectedTokenRefreshedAt: snapshot.tokenRefreshedAt,
	})
}

async function persistProviderUnavailableSnapshot(input: {
	env: Env
	userId: OwnerId
	joined: JoinedIntegration
	providerError?: string | null
	providerErrorDescription?: string | null
	httpStatus?: number | null
}) {
	await persistAuthFailureRow({
		env: input.env,
		userId: input.userId,
		name: input.joined.connection.name,
		credentialId: input.joined.connection.credentialId,
		grantVersion:
			input.joined.lane === 'platform' ? input.joined.grantVersion : undefined,
		lane: input.joined.lane,
		accountLabel: input.joined.connection.accountLabel,
		reason: 'provider_unavailable',
		provider: input.joined.app.provider,
		providerError: input.providerError ?? null,
		providerErrorDescription: input.providerErrorDescription ?? null,
		httpStatus: input.httpStatus ?? null,
		expectedTokenRefreshedAt: input.joined.connection.tokenRefreshedAt,
	})
}

async function persistAuthFailureRow(input: {
	env: Env
	userId: OwnerId
	name: string
	credentialId: string
	grantVersion?: number
	lane: 'user' | 'platform'
	accountLabel: string | null
	reason: IntegrationAuthFailureReason
	provider?: string | null
	providerError?: string | null
	providerErrorDescription?: string | null
	httpStatus?: number | null
	expectedTokenRefreshedAt: string | null
}) {
	const copy = integrationAuthFailureCopy({
		name: input.name,
		accountLabel: input.accountLabel,
		lane: input.lane,
		reason: input.reason,
		httpStatus: input.httpStatus ?? null,
		provider: input.provider ?? null,
	})
	try {
		return await writeIntegrationAuthFailure({
			db: input.env.APP_DB,
			userId: input.userId,
			name: input.name,
			expectedCredentialId: input.credentialId,
			expectedGrantVersion: input.grantVersion,
			reason: input.reason,
			providerError: input.providerError,
			providerErrorDescription: input.providerErrorDescription,
			httpStatus: input.httpStatus,
			reconnectable: copy.reconnectable,
			expectedTokenRefreshedAt: input.expectedTokenRefreshedAt,
		})
	} catch (error) {
		console.warn('integration auth failure snapshot persist failed', {
			integrationName: input.name,
			error,
		})
		return false
	}
}

function isProviderTimeoutError(error: unknown) {
	if (!(error instanceof Error)) return false
	if (error.name === 'TimeoutError' || error.name === 'AbortError') return true
	const message = error.message.toLowerCase()
	return message.includes('timeout') || message.includes('timed out')
}
