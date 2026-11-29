/**
 * Shared post-token path for authorization_code connect and device poll
 * success. Scope validation, upsert, token persist (ADR 0052), optional BYO
 * client-secret store, and auth.succeeded events.
 */
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { waitUntil } from 'cloudflare:workers'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	orgAuditWriterFromRequest,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { buildConnectOauthNextSteps } from '#worker/integrations/connect-oauth-next-steps.ts'
import {
	canonicalIntegrationName,
	normalizeIntegrationConfig,
	integrationConfigSchema,
} from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	assertScopesAllowedForPlatformApp,
	getJoinedIntegration,
	upsertIntegration,
	upsertPlatformIntegration,
	type LiveConnectionGuard,
} from '#worker/integrations/service.ts'
import type { PlatformOauthApp } from '#worker/integrations/platform-apps.ts'
import {
	listOauthAppsByTokenEndpoint,
	recordIntegrationGrantedScopes,
} from '#worker/integrations/repo.ts'
import {
	compareRequestedAndGrantedScopes,
	readGrantedScopes,
	type GrantedScopesSource,
} from '#worker/integrations/granted-scopes.ts'
import {
	persistIntegrationTokens,
	persistUserOauthAppClientSecret,
	resolveUserOauthAppClientSecret,
} from '#worker/integrations/credentials.ts'
import { dispatchIntegrationAuthSucceededSubscriptionEvents } from '#worker/integrations/package-subscriptions.ts'
import { inferIntegrationRefreshPolicy } from '#worker/integrations/refresh-policy.ts'
import {
	resolveTokenExchangeStyle,
	type TokenExchangeStyle,
} from '#worker/integrations/oauth-token-exchange.ts'

export type ConnectOauthHostApprovalLink = {
	secretName: string
	host: string
	approvalUrl: string
}

export type PersistConnectOauthTokensInput = {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
	provider: string
	platformApp: PlatformOauthApp | null
	tokenUrl: string
	apiBaseUrl: string | null
	authorizeUrl: string | null
	deviceAuthorizationUrl: string | null
	flow: 'pkce' | 'confidential' | 'device'
	usePkce: boolean | null
	clientId: string
	tokenExchangeStyle: string | null
	allowedHosts: Array<string>
	scopes: Array<string>
	scopeSeparator: string | null
	extraAuthorizeParams: Record<string, string>
	tokenRecord: Record<string, unknown>
	clientSecret?: string | null
	liveConnectionGuard?: LiveConnectionGuard
}

export type PersistConnectOauthTokensResult =
	| {
			ok: true
			integrationName: string
			refreshTokenSaved: boolean
			allowedHosts: Array<string>
			hostApprovalLinks: Array<ConnectOauthHostApprovalLink>
			nextSteps: ReturnType<typeof buildConnectOauthNextSteps>
			scopeGrant: ConnectOauthScopeGrant
	  }
	| { ok: false; error: string; status: number }

/** Requested vs actually granted scopes for the token a connect just stored. */
export type ConnectOauthScopeGrant = {
	requested: Array<string>
	/** Null when the provider does not report the grant. */
	granted: Array<string> | null
	source: GrantedScopesSource | null
	missing: Array<string>
	extra: Array<string>
}

/**
 * Reads back what the provider granted on the new token and stores it on the
 * connection. Only reads; it never revokes the token or the app
 * authorization, so sibling connections for the same provider account keep
 * their tokens.
 */
export const recordConnectGrantedScopes = Effect.fn(
	'integrations.connect-oauth-persist.recordConnectGrantedScopes',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	name: string
	app: { provider: string | null; tokenUrl: string }
	accessToken: string
	tokenRecord: Record<string, unknown>
	requestedScopes: Array<string>
	fetchImpl?: typeof fetch
}): Effect.fn.Return<ConnectOauthScopeGrant, unknown> {
	const granted = yield* readGrantedScopes({
		app: input.app,
		accessToken: input.accessToken,
		tokenRecord: input.tokenRecord,
		fetchImpl: input.fetchImpl,
	})
	yield* recordIntegrationGrantedScopes({
		db: input.env.APP_DB,
		userId: input.userId,
		name: input.name,
		granted,
	})
	const requested = Array.from(
		new Set(input.requestedScopes.map((scope) => scope.trim()).filter(Boolean)),
	)
	return {
		requested,
		granted: granted?.scopes ?? null,
		source: granted?.source ?? null,
		...(granted
			? compareRequestedAndGrantedScopes(requested, granted.scopes)
			: { missing: [], extra: [] }),
	}
})

export const persistConnectOauthTokens = Effect.fn(
	'integrations.connect-oauth-persist.persistConnectOauthTokens',
)(function* (
	input: PersistConnectOauthTokensInput,
): Effect.fn.Return<PersistConnectOauthTokensResult, unknown> {
	const accessToken = readTokenField(input.tokenRecord, 'access_token')
	const refreshToken = readTokenField(input.tokenRecord, 'refresh_token')
	if (!accessToken) {
		return {
			ok: false,
			error: 'Token payload did not include an access_token.',
			status: 400,
		}
	}
	// Scope validation must precede token persistence: a rejected scope set
	// must not leave orphan token rows behind.
	if (input.platformApp) {
		const platformApp = input.platformApp
		const scopeCheck = yield* Effect.exit(
			Effect.try(() =>
				assertScopesAllowedForPlatformApp(platformApp, input.scopes),
			),
		)
		if (Exit.isFailure(scopeCheck)) {
			const error = Cause.squash(scopeCheck.cause)
			return {
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Requested scopes are not allowed.',
				status: 400,
			}
		}
	}
	const ownerId = ownerIdFromCaller({
		request: input.request,
		user: input.mcpUser,
	})
	const saveExit = yield* Effect.exit(
		input.platformApp
			? upsertPlatformIntegration({
					env: input.env,
					userId: ownerId,
					platformAppSlug: input.platformApp.slug,
					name: input.provider,
					scopes: input.scopes,
					audit: orgAuditWriterFromRequest(input.env, input.request),
				}).pipe(Effect.map((integration) => integration.name))
			: saveIntegrationConfig({
					env: input.env,
					userId: ownerId,
					provider: input.provider,
					tokenUrl: input.tokenUrl,
					apiBaseUrl: input.apiBaseUrl,
					flow: input.flow,
					usePkce: input.usePkce,
					clientId: input.clientId,
					tokenExchangeStyle: resolveTokenExchangeStyle({
						tokenUrl: input.tokenUrl,
						tokenExchangeStyle: input.tokenExchangeStyle,
					}),
					deviceAuthorizationUrl: input.deviceAuthorizationUrl,
					allowedHosts: input.allowedHosts,
					authorization: input.authorizeUrl
						? {
								authorizeUrl: input.authorizeUrl,
								scopes: input.scopes,
								scopeSeparator: input.scopeSeparator,
								extraAuthorizeParams: input.extraAuthorizeParams,
							}
						: null,
					audit: orgAuditWriterFromRequest(input.env, input.request),
					liveConnectionGuard: input.liveConnectionGuard,
				}),
	)
	if (Exit.isFailure(saveExit)) {
		const error = Cause.squash(saveExit.cause)
		return {
			ok: false,
			error:
				error instanceof Error
					? error.message
					: 'Unable to save OAuth connection.',
			status: 400,
		}
	}
	const integrationName = saveExit.value
	yield* persistIntegrationTokens({
		env: input.env,
		userId: ownerId,
		name: integrationName,
		accessToken,
		refreshToken,
		refreshPolicy: inferIntegrationRefreshPolicy(input.tokenRecord),
		audit: orgAuditWriterFromRequest(input.env, input.request),
	})
	const connected = yield* getJoinedIntegration({
		env: input.env,
		userId: ownerId,
		name: integrationName,
	})
	const scopeGrant = yield* recordConnectGrantedScopes({
		env: input.env,
		userId: ownerId,
		name: integrationName,
		app: {
			provider: input.platformApp?.provider ?? connected?.app.provider ?? null,
			tokenUrl: input.tokenUrl,
		},
		accessToken,
		tokenRecord: input.tokenRecord,
		requestedScopes: connected?.connection.scopes ?? input.scopes,
	})
	if (!input.platformApp && connected?.lane === 'user') {
		const clientSecret = yield* resolveTokenEndpointClientSecret({
			env: input.env,
			userId: ownerId,
			provider: integrationName,
			clientId: connected.app.clientId,
			tokenUrl: connected.app.tokenUrl,
			clientSecret: input.clientSecret,
		})
		if (clientSecret) {
			yield* persistUserOauthAppClientSecret({
				env: input.env,
				userId: ownerId,
				slug: connected.app.slug,
				value: clientSecret,
			})
		}
	}
	const hostApprovalLinks: Array<ConnectOauthHostApprovalLink> = []
	const nextSteps = buildConnectOauthNextSteps({
		integrationName,
		integration: {
			name: integrationName,
			tokenUrl: input.tokenUrl,
			apiBaseUrl: input.apiBaseUrl,
			requiredHosts: input.allowedHosts,
			authorization: input.authorizeUrl
				? {
						authorizeUrl: input.authorizeUrl,
						scopes: input.scopes,
					}
				: null,
		},
	})

	yield* emitConnectOauthAuthSucceeded({
		env: input.env,
		userId: ownerId,
		integration: {
			name: integrationName,
			lane: input.platformApp ? 'platform' : 'user',
			account_label: connected?.connection.accountLabel ?? null,
			description: connected?.connection.description ?? null,
			provider: input.platformApp?.provider ?? null,
			platform_app_slug: input.platformApp?.slug ?? null,
			scopes: input.scopes,
			connected_at: connected?.connection.connectedAt ?? null,
			token_refreshed_at: connected?.connection.tokenRefreshedAt ?? null,
		},
	})

	return {
		ok: true,
		integrationName,
		refreshTokenSaved: Boolean(refreshToken),
		allowedHosts: input.allowedHosts,
		hostApprovalLinks,
		nextSteps,
		scopeGrant,
	}
})

/**
 * The stored secret for a token exchange the caller describes. A stored
 * secret only goes to its own app's token URL with its own client id, so a
 * request naming a provider cannot send that app's secret elsewhere. Matching
 * on the endpoint also finds an app reused under another provider name.
 */
export const resolveTokenEndpointClientSecret = Effect.fn(
	'integrations.connect-oauth-persist.resolveTokenEndpointClientSecret',
)(function* (input: {
	env: Env
	userId: OwnerId
	provider: string
	clientId: string | null
	tokenUrl: string
	clientSecret?: string | null
	/**
	 * Set when the secret also goes to a device authorization endpoint: only
	 * an app stored with this same endpoint may supply it.
	 */
	deviceAuthorizationUrl?: string | null
}): Effect.fn.Return<string | null, unknown> {
	const inline = input.clientSecret?.trim()
	if (inline) return inline
	const clientId = input.clientId?.trim()
	const tokenUrl = input.tokenUrl.trim()
	if (!clientId || !tokenUrl) return null
	const apps = yield* listOauthAppsByTokenEndpoint({
		db: input.env.APP_DB,
		userId: input.userId,
		clientId,
		tokenUrl,
	})
	const deviceAuthorizationUrl = input.deviceAuthorizationUrl?.trim()
	if (deviceAuthorizationUrl) {
		for (let index = apps.length - 1; index >= 0; index -= 1) {
			if (apps[index]!.deviceAuthorizationUrl !== deviceAuthorizationUrl) {
				apps.splice(index, 1)
			}
		}
	}
	const preferred = canonicalIntegrationName(input.provider)
	apps.sort(
		(a, b) => Number(b.slug === preferred) - Number(a.slug === preferred),
	)
	for (const app of apps) {
		const fromApp = yield* resolveUserOauthAppClientSecret({
			env: input.env,
			userId: input.userId,
			slug: app.slug,
		})
		if (fromApp) return fromApp
	}
	return null
})

const saveIntegrationConfig = Effect.fn(
	'integrations.connect-oauth-persist.saveIntegrationConfig',
)(function* (input: {
	env: Env
	userId: OwnerId
	provider: string
	tokenUrl: string
	apiBaseUrl: string | null
	flow: 'pkce' | 'confidential' | 'device'
	usePkce: boolean | null
	clientId: string
	tokenExchangeStyle: TokenExchangeStyle | null
	deviceAuthorizationUrl?: string | null
	allowedHosts: Array<string>
	authorization: {
		authorizeUrl: string
		scopes: Array<string>
		scopeSeparator: string | null
		extraAuthorizeParams: Record<string, string>
	} | null
	audit: OrgAuditWriter | null
	liveConnectionGuard?: LiveConnectionGuard
}) {
	const providerKey = canonicalIntegrationName(input.provider)
	if (!providerKey) {
		return yield* Effect.fail(
			new Error('Provider must contain letters or numbers.'),
		)
	}
	const parsed = integrationConfigSchema.safeParse({
		name: input.provider,
		tokenUrl: input.tokenUrl,
		apiBaseUrl: input.apiBaseUrl,
		flow: input.flow,
		...(input.usePkce == null ? {} : { usePkce: input.usePkce }),
		clientId: input.clientId,
		requiredHosts: input.allowedHosts,
		...(input.tokenExchangeStyle && input.tokenExchangeStyle !== 'form'
			? { tokenExchangeStyle: input.tokenExchangeStyle }
			: {}),
		...(input.deviceAuthorizationUrl
			? { deviceAuthorizationUrl: input.deviceAuthorizationUrl }
			: {}),
		...(input.authorization ? { authorization: input.authorization } : {}),
	})
	if (!parsed.success) {
		return yield* Effect.fail(
			new Error('OAuth integration configuration is invalid.'),
		)
	}
	const integration = yield* upsertIntegration({
		env: input.env,
		userId: input.userId,
		config: normalizeIntegrationConfig(parsed.data),
		waitUntil,
		audit: input.audit,
		liveConnectionGuard: input.liveConnectionGuard,
	})
	return integration.name
})

export const emitConnectOauthAuthSucceeded = Effect.fn(
	'integrations.connect-oauth-persist.emitConnectOauthAuthSucceeded',
)(function* (input: {
	env: Env
	userId: OwnerId
	integration: {
		name: string
		lane: 'user' | 'platform'
		account_label: string | null
		description: string | null
		provider: string | null
		platform_app_slug: string | null
		scopes: Array<string>
		connected_at: string | null
		token_refreshed_at: string | null
	}
}) {
	const occurredAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* dispatchIntegrationAuthSucceededSubscriptionEvents({
		env: input.env,
		userId: input.userId,
		eventId: crypto.randomUUID(),
		occurredAt,
		integration: input.integration,
		source: 'oauth_connect',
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

function readTokenField(
	payload: Record<string, unknown>,
	field: string,
): string | null {
	const value = payload[field]
	return typeof value === 'string' && value.trim() ? value.trim() : null
}
