// effect-edge: waitUntil background task boundary for subscription event dispatch
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	d1,
	outbound,
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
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
import {
	claimIntegrationTokenRefreshLease,
	releaseIntegrationTokenRefreshLease,
	writeIntegrationAuthFailure,
	getIntegrationCredentialCiphertexts,
} from './repo.ts'
import { resolveDeviceClientAuthFlow } from './device-flow.ts'
import {
	buildOAuthTokenExchangeRequest,
	resolveTokenExchangeStyle,
} from './oauth-token-exchange.ts'
import { isAccountEmailLabel } from './account-identity.ts'
import { getPlatformOauthAppClientSecret } from './platform-apps.ts'
import { isPublicCredentialEndpoint } from './secure-credential-url.ts'
import { getJoinedIntegration } from './service.ts'
import type { JoinedIntegration } from './types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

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

/**
 * Trailing marker on every `IntegrationTokenRefreshCallerError` message. MCP
 * observability and Sentry `beforeSend` match this so reconnectable OAuth
 * state stays on structured `mcp-event` logs and out of Sentry — without
 * over-matching unrelated "Integration …" strings elsewhere.
 */
export const integrationTokenRefreshCallerMarker =
	'(integrationTokenRefresh caller state)'

export function isIntegrationTokenRefreshCallerMessage(message: string) {
	return message.includes(integrationTokenRefreshCallerMarker)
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

const maybePersistGoogleAccountLabel = Effect.fn(
	'integrations.token-refresh.maybePersistGoogleAccountLabel',
)(function* (input: {
	env: Env
	userId: OwnerId
	name: string
	accountLabel: string | null
	requiredHosts: Array<string>
	accessToken: string
}) {
	if (input.accountLabel?.trim()) return
	if (!input.requiredHosts.includes('openidconnect.googleapis.com')) return
	yield* Effect.gen(function* () {
		const response = yield* outbound(
			'integrations.token-refresh.google-userinfo',
			(signal) =>
				fetch('https://openidconnect.googleapis.com/v1/userinfo', {
					headers: { Authorization: `Bearer ${input.accessToken}` },
					signal,
				}),
			{ timeout: Duration.seconds(5) },
		)
		if (!response.ok) return
		const payload = (yield* outbound(
			'integrations.token-refresh.google-userinfo.json',
			() => response.json(),
			{ timeout: Duration.seconds(5) },
		).pipe(Effect.catch(() => Effect.succeed(null)))) as {
			email?: unknown
		} | null
		const email = typeof payload?.email === 'string' ? payload.email.trim() : ''
		if (!isAccountEmailLabel(email)) return
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		yield* d1('integrations.token-refresh.persistGoogleAccountLabel', () =>
			input.env.APP_DB.prepare(
				`UPDATE user_integrations
			SET account_label = ?, updated_at = ?
			WHERE user_id = ? AND name = ?
				AND (account_label IS NULL OR account_label = '')${andLiveDeletedAtSql()}`,
			)
				.bind(email, now, input.userId, input.name)
				.run(),
		)
	}).pipe(
		// Identity capture is best-effort and must never fail a successful refresh.
		Effect.catch(() => Effect.void),
	)
})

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

const emitIntegrationAuthFailedEvent = Effect.fn(
	'integrations.token-refresh.emitIntegrationAuthFailedEvent',
)(function* (input: {
	env: Env
	userId: OwnerId
	error: IntegrationTokenRefreshCallerError
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const snapshot = input.error.integration
	if (!snapshot) return
	const reason = input.error.reason
	if (reason === 'not_found') return
	const occurredAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* Effect.gen(function* () {
		const { dispatchIntegrationAuthFailedSubscriptionEvents } = yield* outbound(
			'integrations.token-refresh.import-package-subscriptions',
			() => import('./package-subscriptions.ts'),
			{ timeout: Duration.seconds(10) },
		)
		yield* dispatchIntegrationAuthFailedSubscriptionEvents({
			env: input.env,
			userId: input.userId,
			eventId: crypto.randomUUID(),
			occurredAt,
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
			reason,
			provider: {
				error: input.error.providerError,
				error_description: input.error.providerErrorDescription,
				http_status: input.error.httpStatus,
			},
			waitUntil: input.waitUntil,
		})
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn(
					'integration.auth.failed package subscription dispatch failed',
					{
						integrationName: snapshot.name,
						error,
					},
				)
			}),
		),
	)
})

const emitIntegrationAuthSucceededEvent = Effect.fn(
	'integrations.token-refresh.emitIntegrationAuthSucceededEvent',
)(function* (input: {
	env: Env
	userId: OwnerId
	integration: IntegrationAuthFailedSnapshot
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const occurredAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* Effect.gen(function* () {
		const { dispatchIntegrationAuthSucceededSubscriptionEvents } =
			yield* outbound(
				'integrations.token-refresh.import-package-subscriptions',
				() => import('./package-subscriptions.ts'),
				{ timeout: Duration.seconds(10) },
			)
		yield* dispatchIntegrationAuthSucceededSubscriptionEvents({
			env: input.env,
			userId: input.userId,
			eventId: crypto.randomUUID(),
			occurredAt,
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
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn(
					'integration.auth.succeeded package subscription dispatch failed',
					{
						integrationName: input.integration.name,
						error,
					},
				)
			}),
		),
	)
})

const scheduleSubscriptionEmit = Effect.fn(
	'integrations.token-refresh.scheduleSubscriptionEmit',
)(function* (
	waitUntil: ((promise: Promise<unknown>) => void) | undefined,
	pending: Effect.Effect<void, unknown>,
) {
	if (waitUntil) {
		waitUntil(runEdge(pending))
		return
	}
	yield* pending
})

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
const inFlightIntegrationTokenRefreshes = new Map<
	string,
	Deferred.Deferred<
		| { ok: true; result: IntegrationTokenRefreshResult }
		| { ok: false; error: unknown }
	>
>()

function integrationTokenRefreshDedupeKey(userId: OwnerId, name: string) {
	return `${userId}\0${name}`
}

export const refreshIntegrationTokens = Effect.fn(
	'integrations.token-refresh.refreshIntegrationTokens',
)(function* (input: {
	env: Env
	userId: OwnerId
	userEmail?: string | undefined
	name: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<IntegrationTokenRefreshResult, unknown> {
	const key = integrationTokenRefreshDedupeKey(input.userId, input.name)
	const existing = inFlightIntegrationTokenRefreshes.get(key)
	if (existing) {
		const outcome = yield* Deferred.await(existing)
		if (!outcome.ok) return yield* Effect.fail(outcome.error)
		return outcome.result
	}
	const deferred = yield* Deferred.make<
		| { ok: true; result: IntegrationTokenRefreshResult }
		| { ok: false; error: unknown }
	>()
	inFlightIntegrationTokenRefreshes.set(key, deferred)
	const outcome = yield* Effect.exit(
		refreshIntegrationTokensAttempt(input),
	).pipe(
		Effect.map((exit) =>
			Exit.isSuccess(exit)
				? { ok: true as const, result: exit.value }
				: { ok: false as const, error: Cause.squash(exit.cause) },
		),
		Effect.ensuring(
			Effect.sync(() => {
				if (inFlightIntegrationTokenRefreshes.get(key) === deferred) {
					inFlightIntegrationTokenRefreshes.delete(key)
				}
			}),
		),
	)
	yield* Deferred.succeed(deferred, outcome)
	if (!outcome.ok) return yield* Effect.fail(outcome.error)
	return outcome.result
})

const refreshIntegrationTokensAttempt = Effect.fn(
	'integrations.token-refresh.refreshIntegrationTokensAttempt',
)(function* (input: {
	env: Env
	userId: OwnerId
	userEmail?: string | undefined
	name: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<IntegrationTokenRefreshResult, unknown> {
	return yield* refreshIntegrationTokensOrThrow(input).pipe(
		Effect.catch((error) =>
			Effect.gen(function* () {
				if (error instanceof IntegrationTokenRefreshCallerError) {
					yield* persistAuthFailureSnapshot({
						env: input.env,
						userId: input.userId,
						error,
					})
					// Token-endpoint 429 is a provider limit, not a dead grant. Persist
					// the snapshot for Integrations UI, but do not emit
					// `integration.auth.failed` (that topic carries reconnect_url and
					// is for notifier packages that ask someone to reconnect).
					if (error.httpStatus === 429) return yield* Effect.fail(error)
					const pending = emitIntegrationAuthFailedEvent({
						env: input.env,
						userId: input.userId,
						error,
						waitUntil: input.waitUntil,
					})
					yield* scheduleSubscriptionEmit(input.waitUntil, pending)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

const refreshIntegrationTokensOrThrow = Effect.fn(
	'integrations.token-refresh.refreshIntegrationTokensOrThrow',
)(function* (input: {
	env: Env
	userId: OwnerId
	userEmail?: string | undefined
	name: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<IntegrationTokenRefreshResult, unknown> {
	// Read before the connection: a reconnect after this point changes the
	// access token, which the lease-fenced refresh-token read then refuses.
	const observedGrant = yield* getIntegrationCredentialCiphertexts({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
	})
	const joined = yield* getJoinedIntegration({
		env: input.env,
		userId: input.userId,
		name: input.name,
	})
	if (!joined) {
		return yield* Effect.fail(
			callerRefreshError(`Integration "${input.name}" was not found.`, {
				reason: 'not_found',
			}),
		)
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
	const clientId = app.clientId.trim()
	if (!clientId) {
		return yield* Effect.fail(
			fail(
				`Integration "${connection.name}" does not define a client id. Reconnect at ${reconnectPath}.`,
				{ reason: 'invalid_config' },
			),
		)
	}
	const tokenHost = safeParseHost(app.tokenUrl)
	if (!tokenHost) {
		return yield* Effect.fail(
			fail(`Integration "${connection.name}" has an invalid token URL.`, {
				reason: 'invalid_config',
			}),
		)
	}
	if (joined.lane === 'user' && !connection.requiredHosts.includes(tokenHost)) {
		return yield* Effect.fail(
			fail(
				`Integration "${connection.name}" is not approved for host "${tokenHost}".`,
				{ reason: 'host_not_approved' },
			),
		)
	}
	if (!isPublicCredentialEndpoint(app.tokenUrl)) {
		return yield* Effect.fail(
			fail(
				`Integration "${connection.name}" token URL must use https and a public host. Reconnect at ${reconnectPath}.`,
				{ reason: 'invalid_config' },
			),
		)
	}

	const lease = yield* acquireTokenRefreshLease({
		env: input.env,
		userId: input.userId,
		name: connection.name,
		observedTokenRefreshedAt: connection.tokenRefreshedAt,
	})
	if (lease.status === 'refreshed') {
		return {
			refreshed: true,
			refreshedAt: lease.tokenRefreshedAt,
			refreshTokenRotated: false,
		}
	}
	if (lease.status === 'stale') {
		return yield* refreshIntegrationTokensOrThrow(input)
	}
	return yield* exchangeRefreshTokenWithLease({
		input,
		joined,
		integration,
		fail,
		clientId,
		reconnectPath,
		leaseId: lease.leaseId,
		observedAccessTokenEncrypted: observedGrant?.accessTokenEncrypted ?? null,
	}).pipe(
		Effect.ensuring(
			releaseIntegrationTokenRefreshLease({
				db: input.env.APP_DB,
				userId: input.userId,
				name: connection.name,
				leaseId: lease.leaseId,
			}).pipe(Effect.orDie),
		),
	)
})

// Outlasts the 30s provider POST so a live holder keeps its lease; if a holder
// still overruns it, the lease-fenced token write refuses its stale tokens.
const tokenRefreshLeaseMs = 60_000
const tokenRefreshLeasePollMs = 250

/**
 * One refresh per connection at a time across isolates. Rotating providers
 * invalidate the old refresh token on use, so a second concurrent POST would
 * either be rejected or persist a stale token over the winner's. A caller that
 * finds the connection already refreshed since it read the row returns the
 * stored token instead of calling the provider again.
 */
const acquireTokenRefreshLease = Effect.fn(
	'integrations.token-refresh.acquireTokenRefreshLease',
)(function* (input: {
	env: Env
	userId: OwnerId
	name: string
	observedTokenRefreshedAt: string | null
}): Effect.fn.Return<
	| { status: 'claimed'; leaseId: string }
	| { status: 'refreshed'; tokenRefreshedAt: string }
	| { status: 'stale' },
	unknown
> {
	const leaseId = crypto.randomUUID()
	const deadline = (yield* Clock.currentTimeMillis) + tokenRefreshLeaseMs * 2
	for (;;) {
		const nowMs = yield* Clock.currentTimeMillis
		const claim = yield* claimIntegrationTokenRefreshLease({
			db: input.env.APP_DB,
			userId: input.userId,
			name: input.name,
			leaseId,
			expectedTokenRefreshedAt: input.observedTokenRefreshedAt,
			now: new Date(nowMs),
			leaseMs: tokenRefreshLeaseMs,
		})
		switch (claim.status) {
			case 'claimed':
				return { status: 'claimed', leaseId }
			case 'refreshed':
			case 'stale':
				return claim
			case 'missing':
				return yield* Effect.fail(
					callerRefreshError(`Integration "${input.name}" was not found.`, {
						reason: 'not_found',
					}),
				)
			case 'held':
				break
			default: {
				const exhaustiveCheck: never = claim
				return yield* Effect.fail(
					new Error(
						`Unhandled token refresh lease claim: ${String(exhaustiveCheck)}`,
					),
				)
			}
		}
		if ((yield* Clock.currentTimeMillis) >= deadline) {
			return yield* Effect.fail(
				new Error(
					`Timed out waiting for another token refresh of integration "${input.name}" to finish.`,
				),
			)
		}
		yield* Effect.sleep(Duration.millis(tokenRefreshLeasePollMs))
	}
})

const exchangeRefreshTokenWithLease = Effect.fn(
	'integrations.token-refresh.exchangeRefreshTokenWithLease',
)(function* ({
	input,
	joined,
	integration,
	fail,
	clientId,
	reconnectPath,
	leaseId,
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
	leaseId: string
	observedAccessTokenEncrypted: string | null
}): Effect.fn.Return<IntegrationTokenRefreshResult, unknown> {
	const { app, connection } = joined
	const leased = yield* resolveIntegrationRefreshTokenForLease({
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
			refreshedAt:
				leased.savedAt ??
				new Date(yield* Clock.currentTimeMillis).toISOString(),
			refreshTokenRotated: false,
		}
	}
	const refreshToken = leased.refreshToken
	if (!refreshToken) {
		return yield* Effect.fail(
			fail(
				`Integration "${connection.name}" does not have a stored refresh token, but its sign-in expires. Reconnect at ${reconnectPath} so the provider issues a refresh token.`,
				{ reason: 'missing_refresh_token' },
			),
		)
	}

	let clientSecret: string | null = null
	const shouldLoadClientSecret =
		app.flow === 'confidential' || app.flow === 'device'
	if (shouldLoadClientSecret) {
		switch (joined.lane) {
			case 'platform': {
				clientSecret = yield* getPlatformOauthAppClientSecret({
					db: input.env.APP_DB,
					env: input.env,
					slug: joined.app.slug,
				})
				break
			}
			case 'user': {
				// The app's owner: an org for a connection pinned to its app.
				clientSecret = yield* resolveUserOauthAppClientSecret({
					env: input.env,
					userId: ownerIdFromStored(joined.app.userId),
					slug: joined.app.slug,
				})
				break
			}
			default: {
				const exhaustiveCheck: never = joined
				return yield* Effect.fail(
					new Error(`Unhandled integration lane: ${String(exhaustiveCheck)}`),
				)
			}
		}
		if (app.flow === 'confidential' && !clientSecret) {
			return yield* Effect.fail(
				fail(
					`Client secret for integration "${connection.name}" was not found.`,
					{ reason: 'missing_secret' },
				),
			)
		}
	}

	const params = new URLSearchParams()
	params.set('grant_type', 'refresh_token')
	params.set('refresh_token', refreshToken)
	params.set('client_id', clientId)
	const style = resolveTokenExchangeStyle({
		tokenUrl: app.tokenUrl,
		tokenExchangeStyle: app.tokenExchangeStyle,
	})
	const exchangeRequest = buildOAuthTokenExchangeRequest({
		params,
		flow: resolveDeviceClientAuthFlow({
			flow: app.flow,
			clientSecret,
		}),
		clientSecret,
		style,
	})

	// Bound the provider round trip: every integrationTokenRefresh caller
	// (including createAuthenticatedFetch's automatic 401 retry) inherits this
	// latency, so a stalled token endpoint must not hold the invocation open.
	const responseExit = yield* Effect.exit(
		outbound(
			'integrations.token-refresh.exchange',
			(signal) =>
				fetch(app.tokenUrl, {
					method: 'POST',
					headers: exchangeRequest.headers,
					body: exchangeRequest.body,
					signal,
				}),
			{ timeout: Duration.seconds(30) },
		),
	)
	if (Exit.isFailure(responseExit)) {
		const rawError = Cause.squash(responseExit.cause)
		const unwrapped =
			rawError instanceof OutboundCallError ? outboundCause(rawError) : rawError
		if (
			(rawError instanceof OutboundCallError &&
				rawError.reason === 'timeout') ||
			isProviderTimeoutError(unwrapped)
		) {
			yield* persistProviderUnavailableSnapshot({
				env: input.env,
				userId: input.userId,
				joined,
			})
			return yield* Effect.fail(
				new Error(
					`Token refresh timed out for integration "${connection.name}".`,
					{ cause: unwrapped },
				),
			)
		}
		return yield* Effect.fail(unwrapped)
	}
	const response = responseExit.value
	const payload = (yield* outbound(
		'integrations.token-refresh.exchange.json',
		() => response.json(),
		{ timeout: Duration.seconds(10) },
	).pipe(Effect.catch(() => Effect.succeed(null)))) as Record<
		string,
		unknown
	> | null
	if (!response.ok) {
		const provider = readProviderTokenError(payload)
		const providerDetail = formatProviderTokenError(payload)
		const detailSuffix = providerDetail ? ` (${providerDetail})` : ''
		// Provider 4xx is almost always revoked/expired grant or bad client
		// state the user (or operator) clears by reconnecting — not a platform
		// defect worth a Sentry issue. 5xx / timeout persist
		// `provider_unavailable` for Integrations without emitting failed.
		if (response.status >= 400 && response.status < 500) {
			const reconnectHint =
				response.status === 429
					? 'Wait and retry; reconnecting usually does not help.'
					: `Reconnect at ${reconnectPath}.`
			return yield* Effect.fail(
				fail(
					`Token refresh was rejected for integration "${connection.name}" with HTTP ${response.status}${detailSuffix}. ${reconnectHint}`,
					{
						reason: 'provider_rejected',
						providerError: provider.error,
						providerErrorDescription: provider.description,
						httpStatus: response.status,
					},
				),
			)
		}
		yield* persistProviderUnavailableSnapshot({
			env: input.env,
			userId: input.userId,
			joined,
			providerError: provider.error,
			providerErrorDescription: provider.description,
			httpStatus: response.status,
		})
		return yield* Effect.fail(
			new Error(
				`Token refresh failed for integration "${connection.name}" with HTTP ${response.status}${detailSuffix}.`,
			),
		)
	}
	if (
		!payload ||
		typeof payload.access_token !== 'string' ||
		payload.access_token.length === 0
	) {
		return yield* Effect.fail(
			fail(
				`Token refresh for integration "${connection.name}" did not return an access_token. Reconnect at ${reconnectPath}.`,
				{ reason: 'provider_rejected' },
			),
		)
	}

	// Refresh-token-before-access-token stays load-bearing for rotating
	// providers: if the process dies mid-write, keeping the new refresh token
	// is preferable to keeping only the new access token.
	const refreshTokenRotated =
		typeof payload.refresh_token === 'string' &&
		payload.refresh_token.length > 0
	yield* persistIntegrationTokens({
		env: input.env,
		userId: input.userId,
		name: connection.name,
		accessToken: payload.access_token,
		refreshToken: refreshTokenRotated
			? (payload.refresh_token as string)
			: null,
		refreshPolicy: 'required',
		refreshLeaseId: leaseId,
		audit: null,
	})

	const refreshedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('integrations.token-refresh.markRefreshed', () =>
		input.env.APP_DB.prepare(
			`UPDATE user_integrations
		SET token_refreshed_at = ?,
			updated_at = ?,
			auth_failed_at = NULL,
			auth_failed_reason = NULL,
			auth_failed_provider_error = NULL,
			auth_failed_provider_description = NULL,
			auth_failed_http_status = NULL,
			auth_failed_reconnectable = NULL
		WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}`,
		)
			.bind(refreshedAt, refreshedAt, input.userId, connection.name)
			.run(),
	)

	yield* maybePersistGoogleAccountLabel({
		env: input.env,
		userId: input.userId,
		name: connection.name,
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
	yield* scheduleSubscriptionEmit(input.waitUntil, pending)

	return { refreshed: true, refreshedAt, refreshTokenRotated }
})

const persistAuthFailureSnapshot = Effect.fn(
	'integrations.token-refresh.persistAuthFailureSnapshot',
)(function* (input: {
	env: Env
	userId: OwnerId
	error: IntegrationTokenRefreshCallerError
}) {
	const reason = input.error.reason
	if (reason === 'not_found') return
	const snapshot = input.error.integration
	if (!snapshot) return
	yield* persistAuthFailureRow({
		env: input.env,
		userId: input.userId,
		name: snapshot.name,
		lane: snapshot.lane,
		accountLabel: snapshot.accountLabel,
		reason,
		provider: snapshot.provider,
		providerError: input.error.providerError,
		providerErrorDescription: input.error.providerErrorDescription,
		httpStatus: input.error.httpStatus,
		expectedTokenRefreshedAt: snapshot.tokenRefreshedAt,
	})
})

const persistProviderUnavailableSnapshot = Effect.fn(
	'integrations.token-refresh.persistProviderUnavailableSnapshot',
)(function* (input: {
	env: Env
	userId: OwnerId
	joined: JoinedIntegration
	providerError?: string | null
	providerErrorDescription?: string | null
	httpStatus?: number | null
}) {
	yield* persistAuthFailureRow({
		env: input.env,
		userId: input.userId,
		name: input.joined.connection.name,
		lane: input.joined.lane,
		accountLabel: input.joined.connection.accountLabel,
		reason: 'provider_unavailable',
		provider: input.joined.app.provider,
		providerError: input.providerError ?? null,
		providerErrorDescription: input.providerErrorDescription ?? null,
		httpStatus: input.httpStatus ?? null,
		expectedTokenRefreshedAt: input.joined.connection.tokenRefreshedAt,
	})
})

const persistAuthFailureRow = Effect.fn(
	'integrations.token-refresh.persistAuthFailureRow',
)(function* (input: {
	env: Env
	userId: OwnerId
	name: string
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
	yield* writeIntegrationAuthFailure({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
		reason: input.reason,
		providerError: input.providerError,
		providerErrorDescription: input.providerErrorDescription,
		httpStatus: input.httpStatus,
		reconnectable: copy.reconnectable,
		expectedTokenRefreshedAt: input.expectedTokenRefreshedAt,
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('integration auth failure snapshot persist failed', {
					integrationName: input.name,
					error,
				})
			}),
		),
	)
})

function isProviderTimeoutError(error: unknown) {
	if (!(error instanceof Error)) return false
	if (error.name === 'TimeoutError' || error.name === 'AbortError') return true
	const message = error.message.toLowerCase()
	return message.includes('timeout') || message.includes('timed out')
}
