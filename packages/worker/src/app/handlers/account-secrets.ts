import { McpCallerError } from '#worker/errors/caller-error.ts'
import { parseTemporaryExpiresAt } from '#worker/credentials/temporary-grants.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	needsServerExchange,
	type PlatformTokenOptions,
} from '#worker/integrations/platform-token-options.ts'
import { routeRefusal } from '#worker/integrations/platform-api-route.ts'
import {
	isPlatformScopeSelection,
	scopeGrantRefusal,
} from '#worker/integrations/platform-scope-check.ts'
import type { IntegrationConnectTarget } from '#worker/integrations/repo.ts'
import { IntegrationConnectConflictError } from '#worker/integrations/credentials.ts'
import {
	persistConnectOauthTokens,
	resolveTokenEndpointClientSecret,
} from '#worker/integrations/connect-oauth-persist.ts'
import {
	resolvePinnedConnectClientSecret,
	resolvePinnedConnectTarget,
	savePinnedConnection,
} from '#worker/integrations/pinned-connect.ts'
import type {
	SaveSecretInput,
	SaveOAuthAppInput,
	ConnectOAuthInput,
	ExchangeOAuthTokenInput,
} from '#universal/secret-mutations.ts'
import {
	fillPlacementOptInFromPlacement,
	readFillPlacementOptIn,
	type FillPlacementOptIn,
} from '#worker/credentials/fill-placement-opt-ins.ts'
import {
	getSecretContextForAccountSecret,
	listAccountSecrets,
	type loadAccountSecretsSelection,
	resolveApprovalRequest,
	toPackageOptions,
} from '#app/account-secrets-data.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	authorizeSecret,
	authorizeSecretSet,
	type SecretAuthorizationContext,
} from '#mcp/capabilities/secrets/authorize-secret.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	planOptInCredentialFieldsForOrg,
	withCredentialAudit,
} from '#mcp/capabilities/secrets/secret-set-opt-in.ts'
import { normalizeAllowedHosts } from '#worker/secrets/allowed-hosts.ts'
import { isPublicCredentialEndpoint } from '#worker/integrations/secure-credential-url.ts'
import { normalizeAllowedPackages } from '#worker/secrets/allowed-packages.ts'
import { classifyBulkApprovalHosts } from '#worker/secrets/host-approval.ts'
import type { StorageContext } from '#worker/storage-context.ts'
import { filterValidApprovalHosts } from '#universal/approval-host-shape.ts'
import { normalizeBulkPackageSecretApprovalNames } from '#worker/secrets/package-approval-url.ts'
import {
	deleteSecret,
	disconnectSecret,
	findSecret,
	listSecrets,
	renameSecret,
	resolveSecret,
	saveSecret,
	type SaveSecretCredential,
	setSecretAllowedHosts,
	setSecretAllowedPackages,
	setSecretsAllowedHosts,
	setSecretsAllowedPackages,
} from '#worker/secrets/service.ts'
import { assertPlaceholderSecretName } from '#worker/secrets/secret-name-references.ts'
import type { SecretScope } from '#worker/secrets/types.ts'
import {
	credentialHostsSchema,
	credentialProviderSchema,
	loginExchangeSchema,
	optInStoredCredentialKinds,
	readStoredCredentialPlacement,
	updateCredentialFields,
} from '#worker/credentials/credential-fields.ts'
import {
	credentialFillPlacementSchema,
	serializeCredentialFillPlacement,
	type CredentialFillPlacement,
} from '#worker/credentials/fill-placement.ts'
import type { CredentialPlacementOrigin } from '#worker/credentials/placement-origin.ts'
import type { LoginExchange } from '#worker/credentials/login-resolver.ts'
import {
	pollIntegrationDeviceConnect,
	startIntegrationDeviceConnect,
} from '#worker/integrations/device-connect.ts'
import {
	buildOAuthTokenExchangeFailurePayload,
	buildOAuthTokenExchangeRequest,
	isOAuthTokenExchangeSoftFailure,
	normalizeOAuthTokenExchangePayload,
	oauthTokenExchangeFailureHttpStatus,
	parseOAuthTokenPayload,
	resolveTokenExchangeStyle,
	type TokenExchangeStyle,
} from '#worker/integrations/oauth-token-exchange.ts'
import { getPlatformOauthAppClientSecret } from '#worker/integrations/platform-apps.ts'
import { oauthTokenEndpointDefaults } from '#universal/oauth-token-endpoint.ts'
import {
	assertSafeDeviceAuthorizationUrl,
	assertSafeTokenUrl,
} from '#worker/integrations/device-flow.ts'
import {
	getAvailablePlatformApp,
	assertOauthAppReplaceConfirmed,
	LiveOauthAppReplaceError,
	OauthConnectionNameTakenError,
	type PlatformOauthApp,
	assertScopesAllowedForPlatformApp,
	upsertOauthAppWithoutConnection,
} from '#worker/integrations/service.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	credentialAuditActions,
	recordCredentialAudit,
} from '#worker/credentials/credential-audit.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import {
	requireWebsitePermission,
	requireWebsiteIntegrationPermission,
	requireWebsiteOauthAppConnectAccess,
	requireWebsiteConnectionAccess,
	recheckWebsitePlatformAccess,
} from '#app/handlers/website-integration-access.ts'
import {
	buildAccountSecretId,
	parseAccountSecretId,
} from '@kody-internal/shared/account-secret-route.ts'
import { normalizeSecretExpiresAt } from '@kody-internal/shared/secret-expires-at.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import { waitUntil } from 'cloudflare:workers'
import { z } from 'zod'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

type AccountEditableSecretScope = Extract<SecretScope, 'package' | 'user'>

type SavedPackageOption = {
	id: string
	title: string
	updatedAt: string
}

type SecretApprovalAction = 'approve' | 'reject'

type SecretRefresh = Pick<
	Parameters<typeof loadAccountSecretsSelection>[0],
	'selectedSecretId' | 'approval'
>

export async function saveAccountOAuthApp(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: SaveOAuthAppInput
}) {
	const provider = input.fields.provider?.trim() || null
	const tokenUrl = input.fields.tokenUrl?.trim() ?? null
	const apiBaseUrl = input.fields.apiBaseUrl?.trim() ?? null
	const authorizeUrl = input.fields.authorizeUrl?.trim() ?? null
	const deviceAuthorizationUrl =
		input.fields.deviceAuthorizationUrl?.trim() ?? null
	const flow = input.fields.flow?.trim() ?? null
	const usePkce = input.fields.usePkce ?? null
	const clientId = input.fields.clientId?.trim() ?? null
	const scopeSeparator = input.fields.scopeSeparator ?? null
	const extraAuthorizeParams = input.fields.extraAuthorizeParams ?? {}

	if (!provider) {
		return operationResult({ ok: false, error: 'Provider is required.' }, 400)
	}
	if (!tokenUrl) {
		return operationResult({ ok: false, error: 'Token URL is required.' }, 400)
	}
	const tokenUrlError = assertSafeTokenUrl(tokenUrl)
	if (tokenUrlError) {
		return operationResult({ ok: false, error: tokenUrlError }, 400)
	}
	if (!clientId) {
		return operationResult({ ok: false, error: 'Client ID is required.' }, 400)
	}
	if (flow && flow !== 'pkce' && flow !== 'confidential' && flow !== 'device') {
		return operationResult({ ok: false, error: 'Invalid OAuth flow.' }, 400)
	}
	const resolvedFlow =
		flow === 'confidential' || flow === 'device' ? flow : 'pkce'
	if (resolvedFlow === 'device' && !deviceAuthorizationUrl) {
		return operationResult(
			{ ok: false, error: 'Device authorization URL is required.' },
			400,
		)
	}
	if (authorizeUrl) {
		const authorizeHost = safeParseHost(authorizeUrl)
		if (!authorizeHost) {
			return operationResult(
				{ ok: false, error: 'Authorize URL is invalid.' },
				400,
			)
		}
	}
	if (deviceAuthorizationUrl) {
		const deviceUrlError = assertSafeDeviceAuthorizationUrl(
			deviceAuthorizationUrl,
		)
		if (deviceUrlError) {
			return operationResult({ ok: false, error: deviceUrlError }, 400)
		}
		const deviceHost = safeParseHost(deviceAuthorizationUrl)
		if (!deviceHost) {
			return operationResult(
				{ ok: false, error: 'Device authorization URL is invalid.' },
				400,
			)
		}
	}

	await requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'save OAuth apps',
	})
	try {
		const app = await upsertOauthAppWithoutConnection({
			env: input.env,
			appSlug: input.fields.appSlug,
			liveConnectionGuard: {
				confirmed: input.fields.replaceLiveConnection === true,
				newConnection: input.fields.newConnection === true,
			},
			userId: input.user.request.org.id,
			waitUntil,
			clientSecret: input.fields.clientSecret,
			config: {
				name: provider,
				tokenUrl,
				apiBaseUrl,
				flow: resolvedFlow,
				...(usePkce == null ? {} : { usePkce }),
				clientId,
				tokenExchangeStyle: resolveTokenExchangeStyle({
					tokenUrl,
					tokenExchangeStyle: input.fields.tokenExchangeStyle?.trim() ?? null,
				}),
				...(deviceAuthorizationUrl ? { deviceAuthorizationUrl } : {}),
				authorization: authorizeUrl
					? {
							authorizeUrl,
							scopes: [],
							scopeSeparator,
							extraAuthorizeParams,
						}
					: null,
			},
		})
		return operationResult({
			ok: true,
			app: {
				slug: app.slug,
				provider: app.provider,
				clientId: app.clientId,
				hasClientSecret: app.hasClientSecret,
				tokenUrl: app.tokenUrl,
				authorizeUrl: app.authorizeUrl,
				deviceAuthorizationUrl: app.deviceAuthorizationUrl,
				apiBaseUrl: app.apiBaseUrl,
				flow: app.flow,
				usePkce: app.usePkce,
				tokenExchangeStyle: app.tokenExchangeStyle,
			},
		})
	} catch (error) {
		reportHandledError('save-account-oauth-app', error)
		return operationResult(
			{
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Unable to save OAuth app configuration.',
				...(error instanceof LiveOauthAppReplaceError
					? { code: error.code }
					: {}),
			},
			400,
		)
	}
}

type AccountOAuthConnectInput = {
	request: Request
	refresh: SecretRefresh
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: ConnectOAuthInput
}

export async function connectAccountOAuth(input: AccountOAuthConnectInput) {
	try {
		return await saveAccountOAuthConnection(input)
	} catch (error) {
		if (
			error instanceof IntegrationConnectConflictError ||
			error instanceof OauthConnectionNameTakenError
		) {
			return operationResult({ ok: false, error: error.message }, 409)
		}
		throw error
	}
}

async function saveAccountOAuthConnection(input: AccountOAuthConnectInput) {
	const pinnedAppSlug = input.fields.pinnedAppSlug?.trim() ?? null
	const platformCode = input.fields.platformCode
	if (
		platformCode &&
		(pinnedAppSlug ||
			!input.fields.platformAppSlug?.trim() ||
			input.fields.tokenPayload !== undefined ||
			input.fields.clientSecret != null)
	) {
		return operationResult(
			{
				ok: false,
				error: 'Use one built-in registration with its authorization code.',
			},
			400,
		)
	}
	if (pinnedAppSlug) {
		const target = await resolvePinnedConnectTarget({
			env: input.env,
			request: input.user.request,
			mcpUser: input.user.mcpUser,
			appSlug: pinnedAppSlug,
		})
		if (!target.ok) {
			return operationResult({ ok: false, error: target.error }, target.status)
		}
		const tokenPayload = input.fields.tokenPayload
		if (!tokenPayload || typeof tokenPayload !== 'object') {
			return operationResult(
				{ ok: false, error: 'Token payload is required.' },
				400,
			)
		}
		const saved = await savePinnedConnection({
			env: input.env,
			request: input.user.request,
			target,
			scopes: input.fields.scopes ?? [],
			allowedHosts: input.fields.allowedHosts ?? [],
			tokenRecord: tokenPayload as Record<string, unknown>,
		})
		if (!saved.ok) {
			return operationResult({ ok: false, error: saved.error }, saved.status)
		}
		return operationResult({
			ok: true,
			accessTokenSaved: true,
			refreshTokenSaved: saved.refreshTokenSaved,
			allowedHosts: saved.allowedHosts,
			integrationName: saved.integrationName,
			nextSteps: null,
		})
	}
	const provider = input.fields.provider?.trim() || null
	const platformAppSlug = input.fields.platformAppSlug?.trim() ?? null
	const platformApp = platformAppSlug
		? await getAvailablePlatformApp({
				env: input.env,
				slug: platformAppSlug,
				connectOrgId: input.user.request.org.id,
			})
		: null
	if (platformAppSlug && !platformApp) {
		return operationResult(
			{ ok: false, error: 'Platform integration is not available.' },
			400,
		)
	}
	// Platform lane: endpoints and hosts come from the operator-provisioned
	// app row, not the request body.
	const tokenUrl = platformApp
		? platformApp.tokenUrl
		: (input.fields.tokenUrl?.trim() ?? null)
	const apiBaseUrl = platformApp
		? platformApp.apiBaseUrl
		: (input.fields.apiBaseUrl?.trim() ?? null)
	const authorizeUrl = platformApp
		? platformApp.authorizeUrl
		: (input.fields.authorizeUrl?.trim() ?? null)
	const deviceAuthorizationUrl = platformApp
		? platformApp.deviceAuthorizationUrl
		: (input.fields.deviceAuthorizationUrl?.trim() ?? null)
	const flow = platformApp
		? platformApp.flow
		: (input.fields.flow?.trim() ?? null)
	const usePkce = platformApp
		? platformApp.usePkce
		: (input.fields.usePkce ?? null)
	const clientId = platformApp
		? platformApp.clientId
		: (input.fields.clientId?.trim() ?? null)
	const allowedHosts = normalizeAllowedHosts(
		platformApp
			? [
					...platformApp.requiredHosts,
					...(platformApp.apiBaseUrl
						? [safeParseHost(platformApp.apiBaseUrl) ?? '']
						: []),
				]
			: (input.fields.allowedHosts ?? []),
	)
	const scopes = input.fields.scopes ?? []
	const scopeSeparator = input.fields.scopeSeparator ?? null
	const extraAuthorizeParams = input.fields.extraAuthorizeParams ?? {}
	let tokenPayload = input.fields.tokenPayload
	let connectTarget: IntegrationConnectTarget | null | undefined
	let platformAccess

	if (!provider) {
		return operationResult({ ok: false, error: 'Provider is required.' }, 400)
	}
	if (!tokenUrl) {
		return operationResult({ ok: false, error: 'Token URL is required.' }, 400)
	}
	const tokenHost = safeParseHost(tokenUrl)
	const normalizedHosts = normalizeAllowedHosts([
		...allowedHosts,
		...(tokenHost ? [tokenHost] : []),
	])
	allowedHosts.splice(0, allowedHosts.length, ...normalizedHosts)
	if (!allowedHosts.length) {
		return operationResult(
			{ ok: false, error: 'Allowed hosts are required.' },
			400,
		)
	}
	if (flow && flow !== 'pkce' && flow !== 'confidential' && flow !== 'device') {
		return operationResult({ ok: false, error: 'Invalid OAuth flow.' }, 400)
	}
	if (!clientId) {
		return operationResult({ ok: false, error: 'Client ID is required.' }, 400)
	}
	if (platformApp) {
		// The platform owns the OAuth client. The workspace still controls the connection.
		const connectionName = canonicalIntegrationName(provider)
		if (!/[a-z0-9]/.test(connectionName))
			return operationResult(
				{ ok: false, error: 'Provider must contain letters or numbers.' },
				400,
			)
		try {
			assertScopesAllowedForPlatformApp(platformApp, scopes)
		} catch (error) {
			return operationResult(
				{
					ok: false,
					error:
						error instanceof McpCallerError
							? error.message
							: 'Requested scopes are not allowed for this integration.',
				},
				400,
			)
		}
		if (!platformCode) {
			const rejection = separatePlatformExchangeError(platformApp)
			if (rejection) return rejection
		}
		if (
			platformApp.tokenOptions?.requireExactScopes &&
			!isPlatformScopeSelection(scopes)
		) {
			return operationResult(
				{
					ok: false,
					error:
						'Choose permissions and sign in again to verify this connection.',
				},
				400,
			)
		}
		connectTarget = await requireWebsiteConnectionAccess({
			env: input.env,
			user: input.user,
			name: connectionName,
		})
		if (
			(platformApp.visibility === 'draft' ||
				needsServerExchange(platformApp.tokenOptions)) &&
			connectTarget &&
			connectTarget.platformAppSlug !== platformApp.slug
		)
			throw new OauthConnectionNameTakenError(connectionName)
		if (platformCode) {
			const redirectUri = new URL('/connect/oauth', input.request.url).href
			const requiresVerifier =
				usePkce ??
				(flow === 'pkce' ||
					oauthTokenEndpointDefaults(tokenUrl).confidentialWithPkce)
			if (
				platformCode.redirectUri !== redirectUri ||
				input.fields.clientId !== clientId ||
				!platformCode.code ||
				flow === 'device' ||
				(requiresVerifier && !platformCode.verifier)
			) {
				return operationResult(
					{
						ok: false,
						error: 'The sign-in details changed. Start the connection again.',
					},
					400,
				)
			}
			const params = new URLSearchParams({
				grant_type: 'authorization_code',
				code: platformCode.code,
				redirect_uri: redirectUri,
			})
			if (platformCode.verifier)
				params.set('code_verifier', platformCode.verifier)
			const exchanged = await exchangeSelectedPlatformCode({
				env: input.env,
				connectOrgId: input.user.request.org.id,
				platformApp,
				paramsRaw: params.toString(),
			})
			if (exchanged.status < 200 || exchanged.status >= 300) {
				const reason = exchanged.data.error
				return operationResult(
					{
						ok: false,
						error:
							typeof reason === 'string'
								? reason
								: 'The provider could not complete sign-in. Start the connection again.',
					},
					exchanged.status,
				)
			}
			platformAccess = await recheckWebsitePlatformAccess({
				env: input.env,
				user: input.user,
				name: connectionName,
				target: connectTarget,
			})
			tokenPayload = exchanged.data
		}
	}
	if (!tokenPayload || typeof tokenPayload !== 'object') {
		return operationResult(
			{ ok: false, error: 'Token payload is required.' },
			400,
		)
	}
	const authorizedReuse = platformApp
		? undefined
		: await requireWebsiteOauthAppConnectAccess({
				env: input.env,
				user: input.user,
				appSlug: input.fields.appSlug,
				writesClientSecret: Boolean(input.fields.clientSecret?.trim()),
				config: {
					name: provider,
					tokenUrl,
					apiBaseUrl,
					flow: flow === 'confidential' || flow === 'device' ? flow : 'pkce',
					usePkce,
					clientId,
					tokenExchangeStyle: resolveTokenExchangeStyle({
						tokenUrl,
						tokenExchangeStyle: input.fields.tokenExchangeStyle?.trim() ?? null,
					}),
					deviceAuthorizationUrl,
					authorization: authorizeUrl
						? { authorizeUrl, scopes, scopeSeparator, extraAuthorizeParams }
						: null,
				},
			})
	const saved = await persistConnectOauthTokens({
		connectTarget,
		platformAccess,
		browserAttemptId: platformCode?.attemptId,
		authorizedReuse,
		env: input.env,
		request: input.user.request,
		mcpUser: input.user.mcpUser,
		provider,
		platformApp,
		tokenUrl,
		apiBaseUrl,
		authorizeUrl,
		deviceAuthorizationUrl,
		appSlug: input.fields.appSlug,
		flow: flow === 'confidential' || flow === 'device' ? flow : 'pkce',
		usePkce,
		clientId,
		clientSecret: input.fields.clientSecret,
		tokenExchangeStyle: input.fields.tokenExchangeStyle?.trim() ?? null,
		allowedHosts,
		scopes,
		scopeSeparator,
		extraAuthorizeParams,
		tokenRecord: tokenPayload as Record<string, unknown>,
		liveConnectionGuard: {
			confirmed: input.fields.replaceLiveConnection === true,
		},
	})
	if (!saved.ok)
		return operationResult({ ok: false, error: saved.error }, saved.status)
	return operationResult({
		ok: true,
		accessTokenSaved: true,
		refreshTokenSaved: saved.refreshTokenSaved,
		allowedHosts: saved.allowedHosts,
		integrationName: saved.integrationName,
		nextSteps: saved.nextSteps,
		scopeGrant: saved.scopeGrant,
		...(saved.reviewPreviousGrant ? { reviewPreviousGrant: true } : {}),
	})
}

/**
 * Device connects persist after the poll, so refuse to start one that would
 * swap a live connection's app before the user confirmed it.
 */
async function refuseUnconfirmedDeviceReplace(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: Parameters<typeof startAccountDeviceConnect>[0]['fields']
}) {
	const { fields } = input
	const tokenUrl = fields.tokenUrl?.trim()
	const clientId = fields.clientId?.trim()
	if (fields.platformAppSlug?.trim() || !tokenUrl || !clientId) return null
	try {
		await assertOauthAppReplaceConfirmed({
			env: input.env,
			userId: input.user.request.org.id,
			guard: { confirmed: fields.replaceLiveConnection === true },
			config: {
				name: fields.provider,
				tokenUrl,
				apiBaseUrl: fields.apiBaseUrl?.trim() || null,
				flow: 'device',
				clientId,
				deviceAuthorizationUrl: fields.deviceAuthorizationUrl?.trim() || null,
				authorization: fields.authorizeUrl?.trim()
					? { authorizeUrl: fields.authorizeUrl.trim() }
					: null,
			},
		})
		return null
	} catch (error) {
		if (error instanceof LiveOauthAppReplaceError) {
			return operationResult(
				{ ok: false, error: error.message, code: error.code },
				400,
			)
		}
		// The device connect re-checks the live connection guard when it persists.
		reportHandledError('refuse-unconfirmed-device-replace-check', error)
		return null
	}
}

export async function startAccountDeviceConnect(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: {
		provider: string
		appSlug?: string | null
		platformAppSlug?: string | null
		tokenUrl?: string | null
		apiBaseUrl?: string | null
		authorizeUrl?: string | null
		deviceAuthorizationUrl?: string | null
		clientId?: string | null
		clientSecret?: string | null
		usePkce?: boolean | null
		scopes?: Array<string>
		scopeSeparator?: string | null
		extraAuthorizeParams?: Record<string, string>
		allowedHosts?: Array<string>
		tokenExchangeStyle?: string | null
		replaceLiveConnection?: boolean
	}
}) {
	const deviceTokenUrl = input.fields.tokenUrl?.trim()
	const deviceClientId = input.fields.clientId?.trim()
	if (input.fields.platformAppSlug?.trim()) {
		await requireWebsiteConnectionAccess({
			env: input.env,
			user: input.user,
			name: input.fields.provider,
		})
	} else if (deviceTokenUrl && deviceClientId) {
		const authorizeUrl = input.fields.authorizeUrl?.trim() || null
		await requireWebsiteOauthAppConnectAccess({
			env: input.env,
			user: input.user,
			appSlug: input.fields.appSlug,
			writesClientSecret: Boolean(input.fields.clientSecret?.trim()),
			config: {
				name: input.fields.provider,
				tokenUrl: deviceTokenUrl,
				apiBaseUrl: input.fields.apiBaseUrl?.trim() || null,
				flow: 'device',
				usePkce: input.fields.usePkce ?? null,
				clientId: deviceClientId,
				tokenExchangeStyle: resolveTokenExchangeStyle({
					tokenUrl: deviceTokenUrl,
					tokenExchangeStyle: input.fields.tokenExchangeStyle ?? null,
				}),
				deviceAuthorizationUrl:
					input.fields.deviceAuthorizationUrl?.trim() || null,
				authorization: authorizeUrl
					? {
							authorizeUrl,
							scopes: input.fields.scopes ?? [],
							scopeSeparator: input.fields.scopeSeparator ?? null,
							extraAuthorizeParams: input.fields.extraAuthorizeParams ?? {},
						}
					: null,
			},
		})
	}
	const guardFailure = await refuseUnconfirmedDeviceReplace(input)
	if (guardFailure) return guardFailure
	const started = await startIntegrationDeviceConnect({
		env: input.env,
		request: input.user.request,
		mcpUser: input.user.mcpUser,
		liveConnectionGuard: {
			confirmed: input.fields.replaceLiveConnection === true,
		},
		provider: input.fields.provider ?? '',
		appSlug: input.fields.appSlug,
		platformAppSlug: input.fields.platformAppSlug,
		tokenUrl: input.fields.tokenUrl,
		apiBaseUrl: input.fields.apiBaseUrl,
		authorizeUrl: input.fields.authorizeUrl,
		deviceAuthorizationUrl: input.fields.deviceAuthorizationUrl,
		clientId: input.fields.clientId,
		clientSecret: input.fields.clientSecret,
		usePkce: input.fields.usePkce,
		scopes: input.fields.scopes,
		scopeSeparator: input.fields.scopeSeparator,
		extraAuthorizeParams: input.fields.extraAuthorizeParams,
		allowedHosts: input.fields.allowedHosts,
		tokenExchangeStyle: input.fields.tokenExchangeStyle,
	})
	if (!started.ok) {
		return operationResult(
			{ ok: false, error: started.error },
			started.status === 429 && started.retryAfterSeconds
				? {
						status: started.status,
						headers: {
							'Retry-After': String(started.retryAfterSeconds),
						},
					}
				: started.status,
		)
	}
	return operationResult({
		ok: true,
		sessionId: started.sessionId,
		userCode: started.userCode,
		verificationUri: started.verificationUri,
		verificationUriComplete: started.verificationUriComplete,
		expiresIn: started.expiresIn,
		interval: started.interval,
	})
}

export async function pollAccountDeviceConnect(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: { sessionId: string }
}) {
	const sessionId = input.fields.sessionId?.trim() ?? ''
	if (!sessionId) {
		return operationResult({ ok: false, error: 'Session id is required.' }, 400)
	}
	const polled = await pollIntegrationDeviceConnect({
		waitUntil,
		env: input.env,
		request: input.user.request,
		mcpUser: input.user.mcpUser,
		sessionId,
		authorizePersist: async (session) => {
			if (session.platformAppSlug) {
				return {
					platformAccess: await recheckWebsitePlatformAccess({
						env: input.env,
						user: input.user,
						name: session.provider,
						target: session.connectTarget,
					}),
				}
			}
			return requireWebsiteOauthAppConnectAccess({
				env: input.env,
				user: input.user,
				appSlug: session.appSlug,
				writesClientSecret: session.clientSecretFromInput === true,
				config: {
					name: session.provider,
					tokenUrl: session.tokenUrl,
					apiBaseUrl: session.apiBaseUrl,
					flow: 'device',
					usePkce: session.usePkce,
					clientId: session.clientId,
					tokenExchangeStyle: resolveTokenExchangeStyle({
						tokenUrl: session.tokenUrl,
						tokenExchangeStyle: session.tokenExchangeStyle,
					}),
					deviceAuthorizationUrl: session.deviceAuthorizationUrl,
					authorization: session.authorizeUrl
						? {
								authorizeUrl: session.authorizeUrl,
								scopes: session.scopes,
								scopeSeparator: session.scopeSeparator,
								extraAuthorizeParams: session.extraAuthorizeParams,
							}
						: null,
				},
			})
		},
	})
	if (!polled.ok) {
		return operationResult(
			{
				ok: false,
				status: polled.status,
				error: polled.error,
			},
			polled.httpStatus,
		)
	}
	if (polled.status !== 'approved') {
		return operationResult({
			ok: true,
			status: polled.status,
			interval: polled.interval,
			expiresIn: polled.expiresIn,
		})
	}
	return operationResult({
		ok: true,
		status: 'approved',
		accessTokenSaved: true,
		refreshTokenSaved: polled.refreshTokenSaved,
		allowedHosts: polled.allowedHosts,
		hostApprovalLinks: polled.hostApprovalLinks,
		integrationName: polled.integrationName,
		nextSteps: polled.nextSteps,
	})
}

export async function exchangeAccountOAuthToken(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: ExchangeOAuthTokenInput
}) {
	const paramsRaw = input.fields.params?.trim() ?? null
	if (!paramsRaw) {
		return operationResult(
			{ ok: false, error: 'Token params are required.' },
			400,
		)
	}
	const pinnedAppSlug = input.fields.pinnedAppSlug?.trim() ?? null
	if (pinnedAppSlug) {
		return handlePinnedOAuthExchange({
			env: input.env,
			user: input.user,
			paramsRaw,
			appSlug: pinnedAppSlug,
		})
	}
	const platformAppSlug = input.fields.platformAppSlug?.trim() ?? null
	if (platformAppSlug) {
		return handlePlatformOAuthExchange({
			env: input.env,
			user: input.user,
			connectionName: input.fields.provider?.trim() || platformAppSlug,
			paramsRaw,
			platformAppSlug,
		})
	}

	const tokenUrl = input.fields.tokenUrl?.trim() ?? null
	const flow = input.fields.flow?.trim() ?? 'pkce'
	const allowedHosts = normalizeAllowedHosts(input.fields.allowedHosts ?? [])
	let clientSecret: string | null = null

	if (!tokenUrl) {
		return operationResult({ ok: false, error: 'Token URL is required.' }, 400)
	}
	if (flow !== 'pkce' && flow !== 'confidential') {
		return operationResult({ ok: false, error: 'Invalid OAuth flow.' }, 400)
	}
	const tokenHost = safeParseHost(tokenUrl)
	if (!tokenHost) {
		return operationResult({ ok: false, error: 'Token URL is invalid.' }, 400)
	}
	if (allowedHosts.length > 0 && !allowedHosts.includes(tokenHost)) {
		return operationResult(
			{ ok: false, error: 'Token host is not in allowed hosts.' },
			400,
		)
	}

	const tokenExchangeStyle = resolveTokenExchangeStyle({
		tokenUrl,
		tokenExchangeStyle: input.fields.tokenExchangeStyle?.trim() ?? null,
	})

	if (
		flow === 'confidential' &&
		!input.fields.clientSecret?.trim() &&
		new URLSearchParams(paramsRaw).get('grant_type') !== 'authorization_code'
	) {
		// A saved client secret only ever backs the browser code exchange.
		return operationResult(
			{ ok: false, error: 'Only the authorization_code grant is allowed.' },
			400,
		)
	}
	if (flow === 'confidential') {
		clientSecret = await resolveTokenEndpointClientSecret({
			env: input.env,
			userId: input.user.request.org.id,
			provider: input.fields.provider?.trim() ?? '',
			appSlug: input.fields.appSlug,
			clientId: new URLSearchParams(paramsRaw).get('client_id'),
			tokenUrl,
			tokenExchangeStyle,
			clientSecret: input.fields.clientSecret?.trim() ?? null,
		})
		if (!clientSecret) {
			return operationResult(
				{
					ok: false,
					error:
						'No saved client secret matches this OAuth app configuration. Go back to setup and enter the client secret.',
				},
				400,
			)
		}
	}

	return exchangeOAuthToken({
		tokenUrl,
		params: new URLSearchParams(paramsRaw),
		flow,
		clientSecret,
		style: tokenExchangeStyle,
	})
}

/**
 * A member connecting their own account through the scoped org's app: the
 * token URL, client id, and client secret come from the org's app row, never
 * from the request body (ADR 0068 amendment 2026-10-29).
 */
async function handlePinnedOAuthExchange(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	paramsRaw: string
	appSlug: string
}) {
	const target = await resolvePinnedConnectTarget({
		env: input.env,
		request: input.user.request,
		mcpUser: input.user.mcpUser,
		appSlug: input.appSlug,
	})
	if (!target.ok) {
		return operationResult({ ok: false, error: target.error }, target.status)
	}
	const clientSecret = await resolvePinnedConnectClientSecret({
		env: input.env,
		target,
	})
	if (target.app.flow === 'confidential' && !clientSecret) {
		return operationResult(
			{ ok: false, error: "The org's OAuth app has no client secret saved." },
			400,
		)
	}
	const params = new URLSearchParams(input.paramsRaw)
	// Host-side client credentials only ever back the browser code exchange.
	if (params.get('grant_type') !== 'authorization_code') {
		return operationResult(
			{ ok: false, error: 'Only the authorization_code grant is allowed.' },
			400,
		)
	}
	params.set('client_id', target.app.clientId)
	params.delete('client_secret')
	return exchangeOAuthToken({
		tokenUrl: target.app.tokenUrl,
		params,
		flow: target.app.flow === 'confidential' ? 'confidential' : 'pkce',
		clientSecret,
		style: resolveTokenExchangeStyle({
			tokenUrl: target.app.tokenUrl,
			tokenExchangeStyle: target.app.tokenExchangeStyle,
		}),
	})
}

/**
 * Every exchange input comes from the operator-provisioned app row, never
 * from the request body, so a caller cannot point the decrypted shared client
 * secret at an arbitrary token URL. A private preview also requires the
 * authenticated workspace, at both app selection and secret resolution.
 */
async function handlePlatformOAuthExchange(input: {
	env: Env
	user: WebsiteUser
	connectionName: string
	paramsRaw: string
	platformAppSlug: string
}) {
	const platformApp = await getAvailablePlatformApp({
		env: input.env,
		slug: input.platformAppSlug,
		connectOrgId: input.user.request.org.id,
	})
	if (!platformApp) {
		return operationResult(
			{ ok: false, error: 'Platform integration is not available.' },
			400,
		)
	}
	const rejection = separatePlatformExchangeError(platformApp)
	if (rejection) return rejection
	await requireWebsiteConnectionAccess({
		env: input.env,
		user: input.user,
		name: input.connectionName,
	})
	return exchangeSelectedPlatformCode({
		env: input.env,
		connectOrgId: input.user.request.org.id,
		paramsRaw: input.paramsRaw,
		platformApp,
	})
}

// Older tabs exchange and save separately. Only the combined callback has
// the selected permissions and the provider response in the same request.
function separatePlatformExchangeError(app: PlatformOauthApp) {
	if (
		needsServerExchange(app.tokenOptions) ||
		app.tokenOptions?.requireScopeSelection
	)
		return operationResult(
			{
				ok: false,
				error: 'Reload Kody and restart sign-in to save this connection.',
			},
			400,
		)
	if (app.visibility !== 'draft') return null
	return operationResult(
		{
			ok: false,
			error: 'Reload Kody and restart sign-in to use this private preview.',
		},
		409,
	)
}

async function exchangeSelectedPlatformCode(input: {
	env: Env
	connectOrgId: string
	platformApp: PlatformOauthApp
	paramsRaw: string
}) {
	const { platformApp } = input
	let clientSecret: string | null = null
	if (platformApp.flow === 'confidential') {
		if (!platformApp.hasClientSecret) {
			return operationResult(
				{ ok: false, error: 'Platform client secret is not configured.' },
				500,
			)
		}
		clientSecret = await getPlatformOauthAppClientSecret({
			db: input.env.APP_DB,
			env: input.env,
			slug: platformApp.slug,
			expectedApp: platformApp,
			connectOrgId: input.connectOrgId,
		})
		if (!clientSecret) {
			return operationResult(
				{
					ok: false,
					error:
						'Platform integration is no longer available. Please restart sign-in.',
				},
				409,
			)
		}
	}
	if (platformApp.flow === 'device') {
		return operationResult(
			{
				ok: false,
				error: 'Device flow does not use authorization code exchange.',
			},
			400,
		)
	}
	const params = new URLSearchParams(input.paramsRaw)
	// Host-side client credentials only ever back the browser code exchange.
	if (params.get('grant_type') !== 'authorization_code') {
		return operationResult(
			{ ok: false, error: 'Only the authorization_code grant is allowed.' },
			400,
		)
	}
	// Collapse duplicate grant fields before JSON serialization.
	params.set('grant_type', 'authorization_code')
	params.set('client_id', platformApp.clientId)
	params.delete('client_secret')
	return exchangeOAuthToken({
		tokenUrl: platformApp.tokenUrl,
		params,
		flow: platformApp.flow === 'confidential' ? 'confidential' : 'pkce',
		clientSecret,
		tokenOptions: platformApp.tokenOptions,
		style: resolveTokenExchangeStyle({
			tokenUrl: platformApp.tokenUrl,
			tokenExchangeStyle: platformApp.tokenExchangeStyle,
		}),
	})
}

async function exchangeOAuthToken(input: {
	tokenUrl: string
	params: URLSearchParams
	flow: 'pkce' | 'confidential'
	clientSecret: string | null
	style: TokenExchangeStyle
	tokenOptions?: PlatformTokenOptions | null
}) {
	let exchangeRequest: { headers: Record<string, string>; body: string }
	try {
		exchangeRequest = buildOAuthTokenExchangeRequest({
			params: input.params,
			flow: input.flow,
			clientSecret: input.clientSecret,
			style: input.style,
			jsonBody: input.tokenOptions?.jsonBody,
		})
	} catch (error) {
		return operationResult(
			{
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Unable to build token exchange request.',
			},
			400,
		)
	}

	if (!isPublicCredentialEndpoint(input.tokenUrl)) {
		return operationResult(
			{ ok: false, error: 'Token URL must use https and a public host.' },
			400,
		)
	}
	const response = await withDeadline(
		{ label: 'credential_token.exchange', timeoutMs: outboundTimeoutMs.http },
		(signal) =>
			fetch(input.tokenUrl, {
				method: 'POST',
				headers: exchangeRequest.headers,
				body: exchangeRequest.body,
				// The body carries the code, PKCE verifier and maybe client_secret;
				// a 307/308 would resend it to an unvalidated Location.
				redirect: 'manual',
				signal,
			}),
	)
	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel()
		console.warn(
			'oauth-token-exchange-failed',
			JSON.stringify({
				tokenHost: safeParseHost(input.tokenUrl),
				providerStatus: response.status,
				providerError: 'redirect',
			}),
		)
		return operationResult(
			{
				ok: false,
				error:
					'Token endpoint returned a redirect; credential-bearing requests do not follow redirects.',
				providerStatus: response.status,
			},
			oauthTokenExchangeFailureHttpStatus(),
		)
	}
	const verify = needsServerExchange(input.tokenOptions)
	const payloadRecord = parseOAuthTokenPayload(await response.text(), verify)
	if (response.ok && verify && !payloadRecord) {
		const error = input.tokenOptions?.apiRoute
			? routeRefusal
			: scopeGrantRefusal
		return operationResult({ ok: false, error }, 400)
	}
	if (
		!response.ok ||
		!payloadRecord ||
		isOAuthTokenExchangeSoftFailure(payloadRecord)
	) {
		const failure = buildOAuthTokenExchangeFailurePayload({
			providerStatus: response.status,
			payload: payloadRecord,
			sentCredentials: [
				input.clientSecret,
				input.params.get('client_secret'),
				input.params.get('code'),
				input.params.get('code_verifier'),
				input.params.get('refresh_token'),
			],
		})
		// The only record of why a provider refused an exchange.
		console.warn(
			'oauth-token-exchange-failed',
			JSON.stringify({
				tokenHost: safeParseHost(input.tokenUrl),
				providerStatus: failure.providerStatus,
				providerError: failure.providerError ?? null,
				providerErrorDescription: failure.error_description ?? null,
				contentType: response.headers.get('content-type'),
			}),
		)
		return operationResult(failure, oauthTokenExchangeFailureHttpStatus())
	}
	return operationResult(
		z
			.record(z.string(), z.json())
			// The verified access token, host and scope must come from
			// the same top-level response. Nested grants can differ.
			.parse(
				verify
					? payloadRecord
					: normalizeOAuthTokenExchangePayload(payloadRecord),
			),
		response.status,
	)
}

type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

function websiteSecretAuthorization(input: {
	env: Env
	user: WebsiteUser
}): SecretAuthorizationContext {
	return {
		env: input.env,
		callerContext: { request: input.user.request, user: input.user.mcpUser },
	}
}

/** Runs the shared credential checks; a denial becomes a 403 result. */
async function refuseUnauthorized(check: () => Promise<void>) {
	try {
		await check()
		return null
	} catch (error) {
		if (!(error instanceof AuthorizationError)) throw error
		return operationResult({ ok: false, error: credentialDenial(error) }, 403)
	}
}

function credentialDenial(error: AuthorizationError) {
	const access = error.permission === 'secret:delete' ? 'Delete' : 'Write'
	return `You need ${access} on this credential to do that. Ask an org Owner for ${access} on it. Nothing was changed.`
}

/**
 * Approving hosts or packages widens where a credential's value can go, so it
 * needs Write on every credential it changes, checked by the same
 * `authorizeSecret` the capabilities use. A bulk approval with any credential
 * lacking Write is refused whole. Personal-org owners hold Write on their own.
 */
async function refuseApprovalWithoutWrite(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	names: ReadonlyArray<string>
	scope: SecretScope
	storageContext: StorageContext | null
}) {
	const ctx = websiteSecretAuthorization(input)
	const denied: Array<string> = []
	for (const name of input.names) {
		try {
			await authorizeSecret(ctx, 'secret:write', {
				name,
				scope: input.scope,
				storageContext: input.storageContext,
			})
		} catch (error) {
			if (!(error instanceof AuthorizationError)) throw error
			denied.push(name)
		}
	}
	if (denied.length === 0) return null
	const list = denied.map((name) => `"${name}"`).join(', ')
	return operationResult(
		{
			ok: false,
			error:
				input.names.length === 1
					? `You need Write on the credential ${list} to approve this. Ask an org Owner for Write on it. Nothing was changed.`
					: `You need Write on every listed credential to approve this, and you don't have it on ${list}. Ask an org Owner for Write on ${denied.length === 1 ? 'it' : 'them'}. Nothing was changed.`,
		},
		403,
	)
}

async function handleApprovalAction(input: {
	request: Request
	refresh: SecretRefresh
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	action: SecretApprovalAction
	/** When set, the hosts or packages this approval adds expire then. */
	expiresAt?: string | null
}) {
	try {
		const expiresAt =
			input.action === 'approve'
				? parseTemporaryExpiresAt(input.expiresAt)
				: null
		const temporary = expiresAt
			? {
					expiresAt,
				}
			: null
		const fields = input.refresh.approval
		const classifiedHosts = classifyBulkApprovalHosts(
			fields.hosts.flatMap((value) => value.split(',')),
		)
		const scope = fields.scope
		const storageContext: StorageContext | null =
			scope === 'package' && fields.storagePackageId?.trim()
				? {
						packageId: fields.storagePackageId.trim(),
						sessionId: null,
						appId: null,
					}
				: scope === 'session' && fields.sessionId?.trim()
					? { sessionId: fields.sessionId.trim(), packageId: null, appId: null }
					: null
		const approval = resolveApprovalRequest({
			secretId: input.refresh.selectedSecretId,
			requestedHosts: classifiedHosts.valid,
			rejectedHosts: classifiedHosts.rejected,
			requestedPackageId: fields.packageId?.trim() || null,
			requestedSecretNames: normalizeBulkPackageSecretApprovalNames(
				fields.names.flatMap((value) => value.split(',')),
			),
			requestedHostScope: scope,
			requestedHostStorageContext: storageContext,
		})
		if (
			input.action === 'approve' &&
			(approval.kind === 'host' || approval.kind === 'host_bulk') &&
			approval.scope === 'package'
		) {
			const packages = await listSavedPackagesByUserId(input.env.APP_DB, {
				userId: input.user.request.org.id,
			})
			if (
				!packages.some(
					(entry) =>
						entry.id === approval.storageContext?.packageId && entry.name,
				)
			) {
				return operationResult(
					{ ok: false, error: 'Owning package not found for approval.' },
					404,
				)
			}
		}

		if (approval.kind === 'package_bulk') {
			if (input.action === 'approve') {
				const savedPackages = await listSavedPackagesByUserId(
					input.env.APP_DB,
					{
						userId: input.user.request.org.id,
					},
				)
				if (!savedPackages.some((entry) => entry.id === approval.packageId)) {
					return operationResult(
						{ ok: false, error: 'Package not found for approval.' },
						404,
					)
				}
				const current = await listSecrets({
					env: input.env,
					userId: input.user.request.org.id,
					scope: 'user',
				})
				const byName = new Map(
					current
						.filter((item) => item.scope === 'user')
						.map((item) => [item.name, item]),
				)
				const missingNames: Array<string> = []
				const updates: Array<{
					name: string
					allowedPackages: Array<string>
					previousPackages: Array<string>
				}> = []
				for (const name of approval.names) {
					const secret = byName.get(name)
					if (!secret) {
						missingNames.push(name)
						continue
					}
					if (secret.allowedPackages.includes(approval.packageId)) continue
					updates.push({
						name,
						allowedPackages: Array.from(
							new Set([...secret.allowedPackages, approval.packageId]),
						),
						previousPackages: secret.allowedPackages,
					})
				}
				if (missingNames.length === approval.names.length) {
					return operationResult(
						{ ok: false, error: 'None of the listed secrets were found.' },
						404,
					)
				}
				const refused = await refuseApprovalWithoutWrite({
					env: input.env,
					user: input.user,
					names: updates.map((update) => update.name),
					scope: 'user',
					storageContext: null,
				})
				if (refused) return refused
				if (updates.length > 0) {
					await setSecretsAllowedPackages({
						env: input.env,
						temporary,
						audit: orgAuditWriterFromRequest(input.env, input.user.request),
						userId: input.user.request.org.id,
						scope: 'user',
						updates,
						storageContext: null,
					})
				}
			}
			return operationResult({
				ok: true,
				action: input.action,
				approvalKind: approval.kind,
			})
		}

		if (approval.kind === 'package') {
			if (input.action === 'approve') {
				const savedPackages = await listSavedPackagesByUserId(
					input.env.APP_DB,
					{
						userId: input.user.request.org.id,
					},
				)
				if (!savedPackages.some((entry) => entry.id === approval.packageId)) {
					return operationResult(
						{ ok: false, error: 'Package not found for approval.' },
						404,
					)
				}
				const current = await listSecrets({
					env: input.env,
					userId: input.user.request.org.id,
					scope: approval.scope,
					storageContext: approval.storageContext,
				})
				const secret = current.find(
					(item) =>
						item.name === approval.name && item.scope === approval.scope,
				)
				if (!secret) {
					return operationResult({ ok: false, error: 'Secret not found.' }, 404)
				}
				const refused = await refuseApprovalWithoutWrite({
					env: input.env,
					user: input.user,
					names: [approval.name],
					scope: approval.scope,
					storageContext: approval.storageContext,
				})
				if (refused) return refused
				await setSecretAllowedPackages({
					env: input.env,
					temporary,
					audit: orgAuditWriterFromRequest(input.env, input.user.request),
					userId: input.user.request.org.id,
					name: approval.name,
					scope: approval.scope,
					allowedPackages: Array.from(
						new Set([...secret.allowedPackages, approval.packageId]),
					),
					storageContext: approval.storageContext,
				})
			}
			return operationResult({
				ok: true,
				action: input.action,
				approvalKind: approval.kind,
			})
		}

		if (approval.kind === 'host') {
			if (input.action === 'approve') {
				const hostsToGrant = filterValidApprovalHosts([approval.requestedHost])
				if (hostsToGrant.length === 0) {
					return operationResult(
						{
							ok: false,
							error:
								'None of the requested hosts are valid. The approval link may have been truncated. Copy it again.',
						},
						400,
					)
				}
				const current = await listSecrets({
					env: input.env,
					userId: input.user.request.org.id,
					scope: approval.scope,
					storageContext: approval.storageContext,
				})
				const secret = current.find(
					(item) =>
						item.name === approval.name && item.scope === approval.scope,
				)
				if (!secret) {
					return operationResult({ ok: false, error: 'Secret not found.' }, 404)
				}
				const refused = await refuseApprovalWithoutWrite({
					env: input.env,
					user: input.user,
					names: [approval.name],
					scope: approval.scope,
					storageContext: approval.storageContext,
				})
				if (refused) return refused
				await setSecretAllowedHosts({
					env: input.env,
					temporary,
					audit: orgAuditWriterFromRequest(input.env, input.user.request),
					userId: input.user.request.org.id,
					name: approval.name,
					scope: approval.scope,
					allowedHosts: hostsToGrant,
					removedHosts: [],
					storageContext: approval.storageContext,
				})
			}

			return operationResult({
				ok: true,
				action: input.action,
				approvalKind: approval.kind,
			})
		}

		if (approval.kind === 'host_bulk') {
			if (input.action === 'approve') {
				const hostsToGrant = filterValidApprovalHosts(approval.hosts)
				if (hostsToGrant.length === 0) {
					return operationResult(
						{
							ok: false,
							error:
								'None of the requested hosts are valid. The approval link may have been truncated. Copy it again.',
						},
						400,
					)
				}
				const current = await listSecrets({
					env: input.env,
					userId: input.user.request.org.id,
					scope: approval.scope,
					storageContext: approval.storageContext,
				})
				const byName = new Map(
					current
						.filter((item) => item.scope === approval.scope)
						.map((item) => [item.name, item]),
				)
				const missingNames: Array<string> = []
				const updates: Array<{
					name: string
					allowedHosts: Array<string>
					removedHosts: Array<string>
				}> = []
				for (const name of approval.names) {
					const secret = byName.get(name)
					if (!secret) {
						missingNames.push(name)
						continue
					}
					updates.push({
						name,
						allowedHosts: hostsToGrant,
						removedHosts: [],
					})
				}
				if (missingNames.length === approval.names.length) {
					return operationResult(
						{ ok: false, error: 'None of the listed secrets were found.' },
						404,
					)
				}
				const refused = await refuseApprovalWithoutWrite({
					env: input.env,
					user: input.user,
					names: updates.map((update) => update.name),
					scope: approval.scope,
					storageContext: approval.storageContext,
				})
				if (refused) return refused
				if (updates.length > 0) {
					await setSecretsAllowedHosts({
						env: input.env,
						temporary,
						audit: orgAuditWriterFromRequest(input.env, input.user.request),
						userId: input.user.request.org.id,
						scope: approval.scope,
						updates,
						storageContext: approval.storageContext,
					})
				}
			}
			return operationResult({
				ok: true,
				action: input.action,
				approvalKind: approval.kind,
			})
		}

		const _exhaustive: never = approval
		throw new Error(`Unsupported approval kind: ${String(_exhaustive)}`)
	} catch (error) {
		reportHandledError('handle-approval-action', error)
		return operationResult(
			{
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Unable to process approval request.',
			},
			400,
		)
	}
}

export async function saveAccountSecretAccess(input: {
	env: Env
	user: WebsiteUser
	credentialId: string
	name: string
	allowedPackages: Array<string>
	/** When set, the packages this save adds expire then. */
	expiresAt?: string | null
}) {
	let expiresAt: string | null
	try {
		expiresAt = parseTemporaryExpiresAt(input.expiresAt)
	} catch (error) {
		if (error instanceof McpCallerError) {
			return operationResult({ ok: false, error: error.message }, 400)
		}
		throw error
	}
	const target = {
		name: input.name,
		scope: 'user' as const,
		storageContext: null,
	}
	const refused = await refuseUnauthorized(() =>
		authorizeSecret(websiteSecretAuthorization(input), 'secret:write', target),
	)
	if (refused) return refused
	await setSecretsAllowedPackages({
		env: input.env,
		userId: input.user.request.org.id,
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
		scope: 'user',
		temporary: expiresAt
			? {
					expiresAt,
				}
			: null,
		expectedCredentialId: input.credentialId,
		updates: [
			{
				name: input.name,
				allowedPackages: normalizeAllowedPackages(input.allowedPackages),
			},
		],
	})
	return operationResult({ ok: true })
}

export async function saveAccountSecret(input: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: SaveSecretInput
}) {
	const currentId = input.fields.currentId?.trim() ?? null
	const name = input.fields.name?.trim() || null
	let value = input.fields.value?.trim() || null
	const scope =
		input.fields.scope === 'user' || input.fields.scope === 'package'
			? input.fields.scope
			: null
	const description = input.fields.description?.trim() ?? ''
	const expiresAt = readOptionalExpiresAt(input.fields)
	if (expiresAt === false) {
		return operationResult(
			{
				ok: false,
				error:
					'Expiry must be a UTC ISO timestamp (for example 2026-12-01T00:00:00Z), a YYYY-MM-DD date, or empty.',
			},
			400,
		)
	}
	const allowedHosts = normalizeAllowedHosts(input.fields.allowedHosts ?? [])
	const allowedPackages = normalizeAllowedPackages(
		input.fields.allowedPackages ?? [],
	)
	const providerText = input.fields.provider?.trim() ?? null
	const provider = providerText
		? credentialProviderSchema.safeParse(providerText)
		: null
	// An empty string clears the provider; null or a missing field keeps it.
	const clearProvider = providerText === ''
	if (provider && !provider.success) {
		return operationResult(
			{ ok: false, error: provider.error.issues[0]?.message },
			400,
		)
	}
	const optIn = readOptInCredentialInput(input.fields)
	if (!optIn.ok) {
		return operationResult({ ok: false, error: optIn.error }, 400)
	}
	let requestedPlacement: CredentialFillPlacement | null | undefined
	if (input.fields.placement !== undefined) {
		if (input.fields.placement === null) {
			requestedPlacement = null
		} else {
			const parsedPlacement = credentialFillPlacementSchema.safeParse(
				input.fields.placement,
			)
			if (!parsedPlacement.success) {
				return operationResult(
					{
						ok: false,
						error:
							parsedPlacement.error.issues[0]?.message ??
							'Placement must allow at least one request part.',
					},
					400,
				)
			}
			requestedPlacement = parsedPlacement.data
		}
	}
	const touchesKind =
		optIn.kind !== undefined ||
		optIn.hosts !== undefined ||
		optIn.loginExchange !== undefined
	if (touchesKind && !value) {
		return operationResult(
			{
				ok: false,
				error:
					'Enter the value again to set its kind or hosts: whoever supplies the value decides where it may go.',
			},
			400,
		)
	}
	if (touchesKind && optIn.kind !== 'secret' && allowedHosts.length > 0) {
		return operationResult(
			{
				ok: false,
				error:
					'URL, login, and signing credentials take hosts, not approved hosts.',
			},
			400,
		)
	}

	if (!name) {
		return operationResult(
			{ ok: false, error: 'Secret name is required.' },
			400,
		)
	}
	if (!scope) {
		return operationResult(
			{ ok: false, error: 'Secret scope is required.' },
			400,
		)
	}
	if (scope === 'package' && allowedPackages.length > 0) {
		return operationResult(
			{
				ok: false,
				error: 'Package secrets are accessible only to their owning package.',
			},
			400,
		)
	}

	if (!value && currentId) {
		const parsed = parseAccountSecretId(currentId)
		if (parsed) {
			const existing = await resolveSecret({
				env: input.env,
				userId: input.user.request.org.id,
				name: parsed.name,
				scope: parsed.scope,
				includeExpired: true,
				storageContext: getSecretContextForAccountSecret(parsed),
			})
			if (existing.found && existing.value != null) {
				value = existing.value
			}
		}
	}

	if (!value) {
		return operationResult(
			{ ok: false, error: 'Secret value is required.' },
			400,
		)
	}

	const savedPackages = await listSavedPackagesByUserId(input.env.APP_DB, {
		userId: input.user.request.org.id,
	})
	const packageOptions = toPackageOptions(savedPackages)
	const packageId = readPackageIdForScope({
		packageId: input.fields.packageId,
		scope,
		packageOptions,
	})
	if (scope === 'package' && !packageId) {
		return operationResult(
			{ ok: false, error: 'Choose a package for package secrets.' },
			400,
		)
	}

	const secrets = await listAccountSecrets({
		env: input.env,
		user: input.user,
		packageOptions,
	})
	const secretById = new Map(secrets.map((secret) => [secret.id, secret]))
	const currentSecret = currentId ? (secretById.get(currentId) ?? null) : null
	if (currentId && !currentSecret) {
		return operationResult({ ok: false, error: 'Secret not found.' }, 404)
	}

	const nextId = buildAccountSecretId({
		name,
		scope,
		packageId,
	})
	// Uniqueness matches lookup: exact (case-sensitive) name + scope. A
	// case-only rename of the current secret is therefore not a collision.
	if (currentId !== nextId && secretById.has(nextId)) {
		return operationResult(
			{
				ok: false,
				error: 'A secret with that name and scope already exists.',
			},
			409,
		)
	}

	const samePlacement =
		currentSecret != null &&
		currentSecret.scope === scope &&
		(currentSecret.packageId ?? null) === (packageId ?? null)
	const refused = await refuseUnauthorized(async () => {
		const ctx = websiteSecretAuthorization(input)
		if (currentSecret) {
			const current = {
				name: currentSecret.name,
				scope: currentSecret.scope,
				storageContext: getSecretContextForAccountSecret(currentSecret),
			}
			await authorizeSecret(ctx, 'secret:write', current)
			if (!samePlacement) await authorizeSecret(ctx, 'secret:delete', current)
		}
	})
	if (refused) return refused
	// A same-placement rename keeps the credential id, so Write is enough.
	// A new credential or a move lands at a free name, which needs Create.
	if (!currentSecret || !samePlacement) {
		await requireWebsitePermission({
			user: input.user,
			permission: 'secret:create',
			action: 'add credentials',
			check: () =>
				authorizeSecretSet(websiteSecretAuthorization(input), {
					name,
					scope,
					storageContext: getSecretContextForAccountSecret({
						scope,
						packageId,
					}),
				}),
		})
	}

	const nameChanged = currentSecret != null && currentSecret.name !== name
	// Same-scope renames (including Henry → henry) update the row in place so
	// the credential id and opt-in kind stay put. Scope/package moves still use
	// create-under-new + delete-old below. Validate before renaming so a failed
	// save cannot leave the editor pointing at a name that no longer exists.
	const willRenameInPlace = nameChanged && samePlacement

	const orgId = input.user.request.org.id
	let credential: SaveSecretCredential | null = null
	// Without an explicit kind an existing opt-in credential keeps its hosts;
	// Key host approvals below must not overwrite them.
	let keepsOptInHosts = false
	try {
		if (touchesKind) {
			const plan = await planOptInCredentialFieldsForOrg({
				db: input.env.APP_DB,
				orgId,
				input: {
					name,
					scope,
					value,
					kind: optIn.kind,
					hosts: optIn.hosts,
					login_exchange: optIn.loginExchange,
					...(requestedPlacement !== undefined
						? { placement: requestedPlacement }
						: {}),
					...(provider?.success
						? { provider: provider.data }
						: clearProvider
							? { provider: null }
							: {}),
				},
				authorityPackageId: null,
			})
			if (plan.mode === 'with-value') {
				credential = withCredentialAudit(
					plan,
					orgAuditWriterFromRequest(input.env, input.user.request),
				)
			}
		} else if (scope === 'user' || currentSecret?.scope === 'user') {
			const placement = await readStoredCredentialPlacement({
				db: input.env.APP_DB,
				orgId,
				// Still under the prior name until rename commits below.
				name: currentSecret?.scope === 'user' ? currentSecret.name : name,
			})
			keepsOptInHosts = placement != null && placement.kind !== 'secret'
			if (placement && keepsOptInHosts) {
				if (currentSecret && currentId !== nextId && !willRenameInPlace) {
					return operationResult(
						{
							ok: false,
							error:
								'Renaming or moving a URL, login, or signing credential here would drop its kind. Create it again under the new name instead.',
						},
						400,
					)
				}
				if (
					allowedHosts.length > 0 &&
					!sameHostList(allowedHosts, placement.allowedHosts)
				) {
					return operationResult(
						{
							ok: false,
							error:
								'URL, login, and signing credentials take hosts, not approved hosts. Edit its hosts from the credential creation page with its value.',
						},
						400,
					)
				}
			}
		}
	} catch (error) {
		reportHandledError('save-account-secret-validate', error)
		return operationResult(
			{
				ok: false,
				error:
					error instanceof Error ? error.message : 'Unable to save secret.',
			},
			400,
		)
	}

	let renamedInPlace = false
	if (willRenameInPlace && currentSecret) {
		try {
			assertPlaceholderSecretName(name)
			// Audited once below, after the save succeeds, so a rolled back
			// rename leaves no audit row.
			const renamed = await renameSecret({
				env: input.env,
				audit: null,
				userId: input.user.request.org.id,
				scope: currentSecret.scope,
				fromName: currentSecret.name,
				toName: name,
				storageContext: getSecretContextForAccountSecret(currentSecret),
			})
			if (renamed.name !== name) {
				return operationResult(
					{
						ok: false,
						error: 'Secret rename did not persist the new name.',
					},
					500,
				)
			}
			renamedInPlace = true
		} catch (error) {
			reportHandledError('save-account-secret-rename', error)
			return operationResult(
				{
					ok: false,
					error:
						error instanceof Error ? error.message : 'Unable to rename secret.',
				},
				error instanceof Error && error.message.includes('already exists')
					? 409
					: 400,
			)
		}
	}

	const setsKeyHosts =
		credential == null ? !keepsOptInHosts : credential.kind === 'secret'

	// Scope/package moves insert under a new bucket. Preserve the source
	// placement (including null = anywhere) so headers-only default does not
	// narrow an existing credential. An explicit form placement wins. For a
	// new package-scope secret without form placement, saveSecret reads the
	// package declaration (and marks unread when the manifest cannot be read).
	let placementOnInsert: CredentialFillPlacement | null | undefined
	let placementOriginOnInsert: CredentialPlacementOrigin | null | undefined
	let fillPlacementOptInOnInsert: FillPlacementOptIn | undefined
	// A website placement save is the owner's opt-in, whichever path writes it.
	if (requestedPlacement !== undefined) {
		fillPlacementOptInOnInsert =
			fillPlacementOptInFromPlacement(requestedPlacement)
	}
	if (requestedPlacement !== undefined && credential == null) {
		placementOnInsert = requestedPlacement
		placementOriginOnInsert = 'owner'
	} else if (currentSecret && !samePlacement && credential == null) {
		const source = await findSecret({
			env: input.env,
			userId: input.user.request.org.id,
			name: currentSecret.name,
			scope: currentSecret.scope,
			storageContext: getSecretContextForAccountSecret(currentSecret),
			// Moves must preserve placement even when the source is expired.
			includeExpired: true,
		})
		if (source.found) {
			placementOnInsert = source.placement
			placementOriginOnInsert = source.placementOrigin
			// A move keeps the source's opt-in; it never grants a new one.
			if (source.credentialId) {
				fillPlacementOptInOnInsert = await readFillPlacementOptIn(
					input.env.APP_DB,
					source.credentialId,
				)
			}
		}
	}

	const ownerId = input.user.request.org.id
	const secretCaller = {
		request: input.user.request,
		user: input.user.mcpUser,
	}
	let saved: Awaited<ReturnType<typeof saveSecret>>
	let credentialId: string
	try {
		saved = await saveSecret({
			env: input.env,
			audit: orgAuditWriterFromRequest(input.env, input.user.request),
			userId: ownerId,
			userEmail: entitlementEmailForOwner(secretCaller, ownerId),
			name,
			value,
			scope,
			description,
			expiresAt,
			storageContext: getSecretContextForAccountSecret({
				scope,
				packageId,
			}),
			baseUrl: new URL(input.request.url).origin,
			...(credential ? { credential } : {}),
			...(placementOnInsert !== undefined
				? {
						placementOnInsert,
						placementOriginOnInsert: placementOriginOnInsert ?? null,
					}
				: {}),
			...(fillPlacementOptInOnInsert ? { fillPlacementOptInOnInsert } : {}),
		})
		if (
			requestedPlacement !== undefined &&
			credential == null &&
			currentSecret &&
			samePlacement &&
			serializeCredentialFillPlacement(currentSecret.placement) !==
				serializeCredentialFillPlacement(requestedPlacement)
		) {
			const found = await findSecret({
				env: input.env,
				userId: input.user.request.org.id,
				name,
				scope,
				storageContext: getSecretContextForAccountSecret({
					scope,
					packageId,
				}),
				includeExpired: true,
			})
			if (found.found && found.credentialId) {
				await updateCredentialFields({
					db: input.env.APP_DB,
					orgId,
					credentialId: found.credentialId,
					update: { placement: requestedPlacement },
					audit: orgAuditWriterFromRequest(input.env, input.user.request),
					ownerOptIn: true,
				})
			}
		}
		if (setsKeyHosts) {
			const baseline = samePlacement
				? (credential?.allowedHosts ?? currentSecret?.allowedHosts)
				: undefined
			await setSecretAllowedHosts({
				env: input.env,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
				userId: input.user.request.org.id,
				name,
				scope,
				allowedHosts: baseline
					? allowedHosts.filter((host) => !baseline.includes(host))
					: allowedHosts,
				...(baseline && {
					removedHosts: baseline.filter((host) => !allowedHosts.includes(host)),
				}),
				storageContext: getSecretContextForAccountSecret({
					scope,
					packageId,
				}),
			})
		}
		const updated = await setSecretAllowedPackages({
			env: input.env,
			audit: orgAuditWriterFromRequest(input.env, input.user.request),
			userId: input.user.request.org.id,
			name,
			scope,
			allowedPackages,
			storageContext: getSecretContextForAccountSecret({
				scope,
				packageId,
			}),
		})
		credentialId = updated.credentialId
	} catch (error) {
		reportHandledError('save-account-secret-save', error)
		const saveError =
			error instanceof Error ? error.message : 'Unable to save secret.'
		if (renamedInPlace && currentSecret) {
			try {
				await renameSecret({
					env: input.env,
					audit: null,
					userId: input.user.request.org.id,
					scope: currentSecret.scope,
					fromName: name,
					toName: currentSecret.name,
					storageContext: getSecretContextForAccountSecret(currentSecret),
				})
				renamedInPlace = false
			} catch (error) {
				reportHandledError('save-account-secret-rename-rollback', error)
				// Rename stuck at the new name, surface it so the editor can
				// retarget currentId instead of 404ing on the prior casing.
				return operationResult(
					{
						ok: false,
						error: saveError,
						selectedSecret: { id: nextId, name },
					},
					400,
				)
			}
		}
		return operationResult({ ok: false, error: saveError }, 400)
	}

	if (renamedInPlace && currentSecret?.scope === 'user') {
		const orgId = input.user.request.org.id
		const stored = await findSecret({
			env: input.env,
			userId: orgId,
			name,
			scope: currentSecret.scope,
			includeExpired: true,
			storageContext: getSecretContextForAccountSecret(currentSecret),
		})
		if (stored.credentialId) {
			await recordCredentialAudit(
				orgAuditWriterFromRequest(input.env, input.user.request),
				{
					orgId,
					credential: { id: stored.credentialId, kind: 'secret', name },
					action: credentialAuditActions.renamed,
					details: { previousName: currentSecret.name, fields: ['name'] },
				},
			)
		}
	}

	// Post-commit provider link must not claim the save failed — a create retry
	// with currentId null would 409 on the same name (#3725 / #3698).
	let providerLinkError: string | null = null
	let renameCleanupError: string | null = null
	if ((provider?.success || clearProvider) && scope === 'user' && !credential) {
		try {
			const stored = await findSecret({
				env: input.env,
				userId: input.user.request.org.id,
				name,
				scope,
				includeExpired: true,
				storageContext: getSecretContextForAccountSecret({
					scope,
					packageId,
				}),
			})
			if (stored.credentialId) {
				await updateCredentialFields({
					db: input.env.APP_DB,
					orgId: input.user.request.org.id,
					credentialId: stored.credentialId,
					update: { provider: provider?.success ? provider.data : null },
					audit: orgAuditWriterFromRequest(input.env, input.user.request),
				})
			}
		} catch (error) {
			reportHandledError('save-account-secret-provider-link', error)
			providerLinkError =
				error instanceof Error
					? error.message
					: 'Secret saved, but linking the credential provider failed.'
		}
	}

	if (currentSecret && currentSecret.id !== nextId && !renamedInPlace) {
		try {
			await deleteSecret({
				env: input.env,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
				userId: input.user.request.org.id,
				name: currentSecret.name,
				scope: currentSecret.scope,
				storageContext: getSecretContextForAccountSecret(currentSecret),
			})
		} catch (error) {
			reportHandledError('save-account-secret-previous-name-cleanup', error)
			// New secret is already saved; leaving the prior name is recoverable.
			renameCleanupError =
				error instanceof Error
					? error.message
					: 'Secret saved under the new name, but removing the previous secret failed.'
		}
	}

	const selectedSecret = {
		id: nextId,
		name,
		scope,
		description,
		packageId: packageId ?? null,
		packageTitle:
			packageId == null
				? null
				: (packageOptions.find((option) => option.id === packageId)?.title ??
					null),
		// Keys update their sites after saveSecret. Other kinds save them with the value.
		allowedHosts: setsKeyHosts ? allowedHosts : saved.allowedHosts,
		...(!setsKeyHosts ? { sitesBoundToValue: true } : {}),
		allowedPackages,
		createdAt: saved.createdAt,
		updatedAt: saved.updatedAt,
		expiresAt: saved.expiresAt,
		ttlMs: saved.ttlMs,
		// saveSecret returns the pre-update row for existing secrets; when this
		// handler wrote placement (insert or updateCredentialFields), prefer it.
		placement:
			requestedPlacement !== undefined && credential == null
				? requestedPlacement
				: saved.placement,
		// A successful save always stores a value, so the row is connected.
		disconnected: false,
		value,
	}
	return operationResult({
		ok: true,
		credentialId,
		selectedSecret,
		...(providerLinkError ? { providerLinkError } : {}),
		...(renameCleanupError ? { renameCleanupError } : {}),
	})
}

export async function deleteAccountSecret(input: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: { currentId: string }
}) {
	const currentId = input.fields.currentId?.trim() || null
	if (!currentId) {
		return operationResult({ ok: false, error: 'Secret id is required.' }, 400)
	}

	const secret = parseAccountSecretId(currentId)
	// Authorization trims names, so a padded id must not reach the exact-name write.
	if (
		!secret ||
		secret.scope === 'session' ||
		secret.name !== secret.name.trim()
	) {
		return operationResult({ ok: false, error: 'Invalid secret id.' }, 400)
	}

	const refused = await refuseUnauthorized(() =>
		authorizeSecret(websiteSecretAuthorization(input), 'secret:delete', {
			name: secret.name,
			scope: secret.scope,
			storageContext: getSecretContextForAccountSecret(secret),
		}),
	)
	if (refused) return refused

	const deleted = await deleteSecret({
		env: input.env,
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
		userId: input.user.request.org.id,
		name: secret.name,
		scope: secret.scope,
		storageContext: getSecretContextForAccountSecret(secret),
	})
	if (!deleted) {
		return operationResult({ ok: false, error: 'Secret not found.' }, 404)
	}

	return operationResult({ ok: true, deleted: true, secretId: currentId })
}

export async function disconnectAccountSecret(input: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: { currentId: string }
}) {
	const currentId = input.fields.currentId?.trim() || null
	if (!currentId) {
		return operationResult({ ok: false, error: 'Secret id is required.' }, 400)
	}

	const secret = parseAccountSecretId(currentId)
	// Authorization trims names, so a padded id must not reach the exact-name write.
	if (
		!secret ||
		secret.scope === 'session' ||
		secret.name !== secret.name.trim()
	) {
		return operationResult({ ok: false, error: 'Invalid secret id.' }, 400)
	}

	const refused = await refuseUnauthorized(() =>
		authorizeSecret(websiteSecretAuthorization(input), 'secret:write', {
			name: secret.name,
			scope: secret.scope,
			storageContext: getSecretContextForAccountSecret(secret),
		}),
	)
	if (refused) return refused

	const disconnected = await disconnectSecret({
		env: input.env,
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
		userId: input.user.request.org.id,
		name: secret.name,
		scope: secret.scope,
		storageContext: getSecretContextForAccountSecret(secret),
	})
	if (!disconnected) {
		return operationResult({ ok: false, error: 'Secret not found.' }, 404)
	}

	return operationResult({
		ok: true,
		disconnected: true,
		secretId: currentId,
	})
}

function readOptionalExpiresAt(body: object) {
	if (!Object.hasOwn(body, 'expiresAt')) return undefined
	const value = (body as Record<string, unknown>).expiresAt
	if (value == null) return null
	if (typeof value !== 'string') return false
	try {
		return normalizeSecretExpiresAt(value)
	} catch {
		return false
	}
}

function sameHostList(left: Array<string>, right: Array<string>) {
	const rightSet = new Set(right.map((host) => host.toLowerCase()))
	return (
		left.length === rightSet.size &&
		left.every((host) => rightSet.has(host.toLowerCase()))
	)
}

const storedCredentialKindSchema = z.enum([
	'secret',
	...optInStoredCredentialKinds,
])

/** The opt-in credential fields (ADR 0068); each is undefined when absent. */
function readOptInCredentialInput(body: object):
	| {
			ok: true
			kind: z.infer<typeof storedCredentialKindSchema> | undefined
			hosts: Array<string> | undefined
			loginExchange: LoginExchange | undefined
	  }
	| { ok: false; error: string } {
	const record = body as Record<string, unknown>
	const fields = z
		.object({
			kind: storedCredentialKindSchema.optional(),
			hosts: credentialHostsSchema.optional(),
			loginExchange: loginExchangeSchema.optional(),
		})
		.safeParse({
			kind: record.kind ?? undefined,
			hosts: record.hosts ?? undefined,
			loginExchange: record.loginExchange ?? undefined,
		})
	if (!fields.success) {
		const issue = fields.error.issues[0]
		const field = issue?.path[0] === 'loginExchange' ? 'Login exchange' : null
		return {
			ok: false,
			error: field
				? `${field}: ${issue?.message ?? 'invalid.'}`
				: (issue?.message ?? 'Invalid credential fields.'),
		}
	}
	return {
		ok: true,
		kind: fields.data.kind,
		hosts: fields.data.hosts,
		loginExchange: fields.data.loginExchange,
	}
}

function readPackageIdForScope(input: {
	packageId?: string | null
	scope: AccountEditableSecretScope
	packageOptions: Array<SavedPackageOption>
}) {
	if (input.scope !== 'package') return null
	const packageId = input.packageId?.trim() || null
	if (!packageId) return null
	return input.packageOptions.some(
		(packageOption) => packageOption.id === packageId,
	)
		? packageId
		: null
}

export function approveAccountSecretAccess(
	input: Omit<Parameters<typeof handleApprovalAction>[0], 'action'>,
) {
	return handleApprovalAction({ ...input, action: 'approve' })
}
export function rejectAccountSecretAccess(
	input: Omit<Parameters<typeof handleApprovalAction>[0], 'action'>,
) {
	return handleApprovalAction({ ...input, action: 'reject' })
}
