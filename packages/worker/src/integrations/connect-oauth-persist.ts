/**
 * Shared post-token path for authorization_code connect and device poll
 * success. Scope validation, upsert, token persist (ADR 0052), optional BYO
 * client-secret store, and auth.succeeded events.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { waitUntil } from 'cloudflare:workers'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	orgAuditWriterFromRequest,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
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
import type {
	PlatformDeviceRegistration,
	PlatformOauthApp,
} from '#worker/integrations/platform-apps.ts'
import {
	getJoinedIntegrationByName,
	readIntegrationConnectTarget,
	type IntegrationConnectTarget,
	getOauthAppBySlug,
} from '#worker/integrations/repo.ts'
import {
	compareRequestedAndGrantedScopes,
	readGrantedScopes,
	tokenResponseGrant,
	type GrantedScopesSource,
} from '#worker/integrations/granted-scopes.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { needsServerExchange } from './platform-token-options.ts'
import {
	apiRouteBaseUrl,
	apiRouteHost,
	routeRefusal,
} from './platform-api-route.ts'
import {
	type AuthorizedAppReuse,
	type ConnectionSignIn,
	IntegrationConnectConflictError,
} from './connection-sign-in.ts'
import {
	platformScopeGrantMatches,
	scopeGrantRefusal,
} from './platform-scope-check.ts'
import {
	persistIntegrationTokens,
	requireIntegrationConnectTarget,
	resolveUserOauthAppClientSecret,
} from '#worker/integrations/credentials.ts'
import {
	dispatchIntegrationAuthSucceededSubscriptionEvents,
	type IntegrationAuthConnection,
} from '#worker/integrations/package-subscriptions.ts'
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
	appSlug?: string | null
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
	/** Device flows snapshot at start, built-in browser callbacks before exchange. */
	connectTarget?: IntegrationConnectTarget | null
	deviceCompletionKey?: string
	deviceRegistration?: PlatformDeviceRegistration
	platformAccess?: ConnectionSignIn['platformAccess']
	browserAttemptId?: string
	onDeviceCommitted?: (refreshTokenSaved: boolean) => void
	authorizedReuse?: AuthorizedAppReuse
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
			reviewPreviousGrant?: true
	  }
	| { ok: false; error: string; status: number }

/** Requested vs actually granted scopes for the token a connect just stored. */
type ConnectOauthScopeGrant = {
	requested: Array<string>
	/** Null when the provider does not report the grant. */
	granted: Array<string> | null
	source: GrantedScopesSource | null
	missing: Array<string>
	extra: Array<string>
}

/**
 * Store the token and the provider's observation in one write. A separate
 * post-connect write could label a later refresh with the previous grant.
 */
export async function persistConnectedGrant(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	userId: OwnerId
	name: string
	app: { provider: string | null; tokenUrl: string }
	accessToken: string
	refreshToken: string | null
	tokenRecord: Record<string, unknown>
	requestedScopes: Array<string>
	/** Never send a verified grant to another endpoint for a scope lookup. */
	tokenResponseOnly?: boolean
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
	connectTarget?: IntegrationConnectTarget | null
	writeConnection?: (signIn: ConnectionSignIn) => Promise<unknown>
}) {
	const { env, userId, name } = input
	const connectTarget =
		input.connectTarget !== undefined
			? input.connectTarget
			: input.writeConnection
				? await readIntegrationConnectTarget({ db: env.APP_DB, userId, name })
				: await requireIntegrationConnectTarget(input)
	const provider = input.app.provider ?? connectTarget?.provider ?? null
	const granted = input.tokenResponseOnly
		? tokenResponseGrant(input.tokenRecord.scope)
		: await readGrantedScopes({
				app: { provider, tokenUrl: input.app.tokenUrl },
				accessToken: input.accessToken,
				tokenRecord: input.tokenRecord,
				fetchImpl: input.fetchImpl,
			})
	await persistIntegrationTokens({
		env,
		userId,
		name,
		accessToken: input.accessToken,
		refreshToken: input.refreshToken,
		refreshPolicy: inferIntegrationRefreshPolicy(input.tokenRecord),
		grantedScopes: granted,
		connectTarget,
		writeConnection: input.writeConnection,
		audit: input.audit,
	})
	const requested = Array.from(
		new Set(input.requestedScopes.map((scope) => scope.trim()).filter(Boolean)),
	)
	const scopeGrant: ConnectOauthScopeGrant = {
		requested,
		granted: granted?.scopes ?? null,
		source: granted?.source ?? null,
		...(granted
			? compareRequestedAndGrantedScopes(requested, granted.scopes)
			: { missing: [], extra: [] }),
	}
	return { scopeGrant }
}

export async function persistConnectOauthTokens(
	input: PersistConnectOauthTokensInput,
): Promise<PersistConnectOauthTokensResult> {
	const accessToken = readTokenField(input.tokenRecord, 'access_token')
	const refreshToken = readTokenField(input.tokenRecord, 'refresh_token')
	if (!accessToken) {
		return {
			ok: false,
			error: 'Token payload did not include an access_token.',
			status: 400,
		}
	}
	const route = input.platformApp?.tokenOptions?.apiRoute
	const accountHost = route ? apiRouteHost(route, input.tokenRecord) : null
	if (
		route &&
		(input.flow !== 'confidential' ||
			input.connectTarget === undefined ||
			!accountHost)
	) {
		return { ok: false, error: routeRefusal, status: 400 }
	}
	// Scope validation must precede token persistence: a rejected scope set
	// must not leave orphan token rows behind.
	if (input.platformApp) {
		if (
			input.platformApp.tokenOptions?.requireExactScopes &&
			(input.flow !== 'confidential' ||
				input.connectTarget === undefined ||
				!platformScopeGrantMatches({
					requested: input.scopes,
					payload: input.tokenRecord,
				}))
		) {
			return { ok: false, error: scopeGrantRefusal, status: 400 }
		}
		try {
			assertScopesAllowedForPlatformApp(input.platformApp, input.scopes)
		} catch (error) {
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
	const ownerId = input.request.org.id
	const integrationName = canonicalIntegrationName(input.provider)
	if (!integrationName) {
		return {
			ok: false,
			status: 400,
			error: 'Provider must contain letters or numbers.',
		}
	}
	const reuse = input.authorizedReuse
	if (
		reuse &&
		(input.platformApp ||
			reuse.app.userId !== ownerId ||
			(input.connectTarget !== undefined &&
				input.connectTarget?.credentialId !== reuse.target?.credentialId))
	)
		throw new IntegrationConnectConflictError()
	const audit = orgAuditWriterFromRequest(input.env, input.request)
	let committedId: string | undefined
	let reviewPreviousGrant = false
	const { scopeGrant } = await persistConnectedGrant({
		env: input.env,
		userId: ownerId,
		name: integrationName,
		app: {
			provider: input.platformApp?.provider ?? null,
			tokenUrl: input.tokenUrl,
		},
		accessToken,
		refreshToken,
		tokenRecord: input.tokenRecord,
		requestedScopes: input.scopes,
		tokenResponseOnly: needsServerExchange(input.platformApp?.tokenOptions),
		audit,
		connectTarget:
			input.connectTarget === undefined ? reuse?.target : input.connectTarget,
		writeConnection: (grant) => {
			const signIn = {
				...grant,
				deviceCompletionKey: input.deviceCompletionKey,
				platformAccess: input.platformAccess,
				browserAttemptId: input.browserAttemptId,
				reuseApp: reuse?.app,
				onCommitted: (id: string, review: boolean) => {
					committedId = id
					reviewPreviousGrant = review
					input.onDeviceCommitted?.(!!grant.refreshTokenEncrypted)
				},
			}
			return input.platformApp
				? upsertPlatformIntegration({
						env: input.env,
						userId: ownerId,
						platformAppSlug: input.platformApp.slug,
						browserApp: input.platformApp,
						accountHost,
						deviceRegistration: input.deviceRegistration,
						name: integrationName,
						scopes: input.scopes,
						audit,
						signIn,
					})
				: saveIntegrationConfig({
						env: input.env,
						userId: ownerId,
						provider: integrationName,
						appSlug: input.appSlug,
						tokenUrl: input.tokenUrl,
						apiBaseUrl: input.apiBaseUrl,
						flow: input.flow,
						usePkce: input.usePkce,
						clientId: input.clientId,
						clientSecret: input.clientSecret,
						tokenExchangeStyle: resolveTokenExchangeStyle({
							tokenUrl: input.tokenUrl,
							tokenExchangeStyle: input.tokenExchangeStyle,
						}),
						deviceAuthorizationUrl: input.deviceAuthorizationUrl,
						allowedHosts: input.allowedHosts,
						deviceScopes: input.flow === 'device' ? input.scopes : undefined,
						authorization: input.authorizeUrl
							? {
									authorizeUrl: input.authorizeUrl,
									scopes: input.scopes,
									scopeSeparator: input.scopeSeparator,
									extraAuthorizeParams: input.extraAuthorizeParams,
								}
							: null,
						audit,
						liveConnectionGuard: input.liveConnectionGuard,
						signIn,
					})
		},
	}).finally(async () => {
		// Only a confirmed grant and its audit can publish success.
		// Device sign-ins deliver from their durable receipt on either path.
		if (!committedId || input.deviceCompletionKey) return
		const connected = await getJoinedIntegration({
			env: input.env,
			userId: ownerId,
			name: integrationName,
			persistPlatformHosts: false,
		}).catch((error: unknown) => {
			reportHandledError('connect-oauth-read-event-metadata', error)
			return null
		})
		// Never enrich a prior event with a successor's account or route it
		// through whoever happens to own this name after the commit.
		if (
			connected &&
			(connected.connection.credentialId !== committedId ||
				connected.connection.lastAuthFailure)
		)
			return
		await emitConnectOauthAuthSucceeded({
			credentialId: committedId,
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
	})

	return {
		ok: true,
		...buildConnectionReceipt(
			route && accountHost
				? {
						...input,
						allowedHosts: [accountHost],
						apiBaseUrl: apiRouteBaseUrl(route, [accountHost]),
					}
				: input,
			Boolean(refreshToken),
		),
		...(reviewPreviousGrant ? { reviewPreviousGrant: true as const } : {}),
		scopeGrant,
	}
}

/** Both a fresh grant and a recovered device completion show the same result. */
export function buildConnectionReceipt(
	input: Pick<
		PersistConnectOauthTokensInput,
		| 'provider'
		| 'tokenUrl'
		| 'apiBaseUrl'
		| 'allowedHosts'
		| 'authorizeUrl'
		| 'scopes'
	>,
	refreshTokenSaved: boolean,
) {
	const integrationName = canonicalIntegrationName(input.provider)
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
	return {
		integrationName,
		refreshTokenSaved,
		allowedHosts: input.allowedHosts,
		hostApprovalLinks,
		nextSteps,
	}
}

/**
 * The stored secret for a token exchange the caller describes. A stored
 * secret only goes to its own app's token URL with its own client id, so a
 * request naming a provider cannot send that app's secret elsewhere. Device
 * authorization also supplies and matches the device URL it will contact.
 */
export async function resolveTokenEndpointClientSecret(input: {
	env: Env
	userId: OwnerId
	provider: string
	appSlug?: string | null
	clientId: string | null
	tokenUrl: string
	clientSecret?: string | null
	tokenExchangeStyle?: TokenExchangeStyle | null
	deviceAuthorizationUrl?: string
}): Promise<string | null> {
	const inline = input.clientSecret?.trim()
	if (inline) return inline
	const clientId = input.clientId?.trim()
	const tokenUrl = input.tokenUrl.trim()
	if (!clientId || !tokenUrl) return null
	const name = canonicalIntegrationName(input.provider)
	const explicitSlug = canonicalIntegrationName(input.appSlug ?? '')
	if (input.appSlug && !explicitSlug) return null
	if (!explicitSlug && !name) return null
	const joined = explicitSlug
		? null
		: await getJoinedIntegrationByName({
				db: input.env.APP_DB,
				userId: input.userId,
				name,
			})
	const app =
		joined?.lane === 'user' && joined.app.userId === input.userId
			? joined.app
			: await getOauthAppBySlug({
					db: input.env.APP_DB,
					userId: input.userId,
					slug: explicitSlug || name,
				})
	if (
		!app ||
		app.clientId !== clientId ||
		app.tokenUrl !== tokenUrl ||
		(input.deviceAuthorizationUrl !== undefined &&
			app.deviceAuthorizationUrl !== input.deviceAuthorizationUrl.trim()) ||
		resolveTokenExchangeStyle(app) !== resolveTokenExchangeStyle(input)
	)
		return null
	return resolveUserOauthAppClientSecret({
		env: input.env,
		userId: input.userId,
		app,
	})
}

async function saveIntegrationConfig(input: {
	signIn: ConnectionSignIn
	env: Env
	userId: OwnerId
	provider: string
	appSlug?: string | null
	tokenUrl: string
	apiBaseUrl: string | null
	flow: 'pkce' | 'confidential' | 'device'
	usePkce: boolean | null
	clientId: string
	clientSecret?: string | null
	tokenExchangeStyle: TokenExchangeStyle | null
	deviceAuthorizationUrl?: string | null
	allowedHosts: Array<string>
	deviceScopes?: Array<string>
	authorization: {
		authorizeUrl: string
		scopes: Array<string>
		scopeSeparator: string | null
		extraAuthorizeParams: Record<string, string>
	} | null
	audit: OrgAuditWriter | null
	liveConnectionGuard?: LiveConnectionGuard
}) {
	const parsed = integrationConfigSchema.safeParse({
		name: input.provider,
		tokenUrl: input.tokenUrl,
		apiBaseUrl: input.apiBaseUrl,
		flow: input.flow,
		...(input.usePkce == null ? {} : { usePkce: input.usePkce }),
		clientId: input.clientId,
		requiredHosts: input.allowedHosts,
		...(input.tokenExchangeStyle
			? { tokenExchangeStyle: input.tokenExchangeStyle }
			: {}),
		...(input.deviceAuthorizationUrl
			? { deviceAuthorizationUrl: input.deviceAuthorizationUrl }
			: {}),
		...(input.authorization ? { authorization: input.authorization } : {}),
	})
	if (!parsed.success) {
		throw new Error('OAuth integration configuration is invalid.')
	}
	const integration = await upsertIntegration({
		env: input.env,
		userId: input.userId,
		config: normalizeIntegrationConfig(parsed.data),
		appSlug: input.appSlug,
		connecting: true,
		signIn: input.signIn,
		deviceScopes: input.deviceScopes,
		clientSecret: input.clientSecret,
		waitUntil,
		audit: input.audit,
		liveConnectionGuard: input.liveConnectionGuard,
	})
	return integration.name
}

export async function emitConnectOauthAuthSucceeded(input: {
	credentialId: string
	env: Env
	userId: OwnerId
	integration: IntegrationAuthConnection
}) {
	try {
		await dispatchIntegrationAuthSucceededSubscriptionEvents({
			credentialId: input.credentialId,
			env: input.env,
			userId: input.userId,
			eventId: crypto.randomUUID(),
			occurredAt: new Date().toISOString(),
			integration: input.integration,
			source: 'oauth_connect',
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

function readTokenField(
	payload: Record<string, unknown>,
	field: string,
): string | null {
	const value = payload[field]
	return typeof value === 'string' && value.trim() ? value.trim() : null
}
