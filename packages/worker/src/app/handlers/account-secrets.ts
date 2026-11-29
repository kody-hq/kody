// effect-edge: device polling invokes a Promise authorization callback
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	http,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	recordConnectGrantedScopes,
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
import { buildConnectOauthNextSteps } from '#worker/integrations/connect-oauth-next-steps.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	authorizeSecret,
	authorizeSecretSet,
	type SecretAuthorizationContext,
} from '#mcp/capabilities/secrets/authorize-secret.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import {
	canonicalIntegrationName,
	integrationConfigSchema,
	normalizeIntegrationConfig,
} from '#mcp/capabilities/integrations/integration-shared.ts'
import {
	planOptInCredentialFieldsForOrg,
	withCredentialAudit,
} from '#mcp/capabilities/secrets/secret-set-opt-in.ts'
import { normalizeAllowedHosts } from '#mcp/secrets/allowed-hosts.ts'
import { isPublicCredentialEndpoint } from '#worker/integrations/secure-credential-url.ts'
import { normalizeAllowedPackages } from '#mcp/secrets/allowed-packages.ts'
import { classifyBulkApprovalHosts } from '#mcp/secrets/host-approval.ts'
import type { StorageContext } from '#mcp/storage.ts'
import { filterValidApprovalHosts } from '#universal/approval-host-shape.ts'
import { normalizeBulkPackageSecretApprovalNames } from '#mcp/secrets/package-approval-url.ts'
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
} from '#mcp/secrets/service.ts'
import { assertPlaceholderSecretName } from '#mcp/secrets/secret-name-references.ts'
import type { SecretScope } from '#mcp/secrets/types.ts'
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
	persistIntegrationTokens,
	persistUserOauthAppClientSecret,
} from '#worker/integrations/credentials.ts'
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
	resolveTokenExchangeStyle,
	type TokenExchangeStyle,
} from '#worker/integrations/oauth-token-exchange.ts'
import { dispatchIntegrationAuthSucceededSubscriptionEvents } from '#worker/integrations/package-subscriptions.ts'
import { getPlatformOauthAppClientSecret } from '#worker/integrations/platform-apps.ts'
import { inferIntegrationRefreshPolicy } from '#worker/integrations/refresh-policy.ts'
import {
	assertSafeDeviceAuthorizationUrl,
	assertSafeTokenUrl,
} from '#worker/integrations/device-flow.ts'
import {
	assertScopesAllowedForPlatformApp,
	getAvailablePlatformApp,
	assertOauthAppReplaceConfirmed,
	getJoinedIntegration,
	LiveOauthAppReplaceError,
	type LiveConnectionGuard,
	upsertIntegration,
	upsertOauthAppWithoutConnection,
	upsertPlatformIntegration,
} from '#worker/integrations/service.ts'
import {
	orgAuditWriterFromRequest,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import {
	credentialAuditActions,
	recordCredentialAudit,
} from '#worker/credentials/credential-audit.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import {
	requireWebsitePermission,
	requireWebsiteIntegrationPermission,
	requireWebsiteOauthAppConnectAccess,
} from '#app/handlers/website-integration-access.ts'
import {
	buildAccountSecretId,
	parseAccountSecretId,
} from '@kody-internal/shared/account-secret-route.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { normalizeSecretExpiresAt } from '@kody-internal/shared/secret-expires-at.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import { waitUntil } from 'cloudflare:workers'
import { z } from 'zod'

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

export const saveAccountOAuthApp = Effect.fn(
	'account-secrets.saveAccountOAuthApp',
)(function* (input: {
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
		return operationResult(
			{ ok: false as const, error: 'Provider is required.' as const },
			400,
		)
	}
	if (!tokenUrl) {
		return operationResult(
			{ ok: false as const, error: 'Token URL is required.' as const },
			400,
		)
	}
	const tokenUrlError = assertSafeTokenUrl(tokenUrl)
	if (tokenUrlError) {
		return operationResult({ ok: false as const, error: tokenUrlError }, 400)
	}
	if (!clientId) {
		return operationResult(
			{ ok: false as const, error: 'Client ID is required.' as const },
			400,
		)
	}
	if (flow && flow !== 'pkce' && flow !== 'confidential' && flow !== 'device') {
		return operationResult(
			{ ok: false as const, error: 'Invalid OAuth flow.' as const },
			400,
		)
	}
	const resolvedFlow =
		flow === 'confidential' || flow === 'device' ? flow : 'pkce'
	if (resolvedFlow === 'device' && !deviceAuthorizationUrl) {
		return operationResult(
			{
				ok: false as const,
				error: 'Device authorization URL is required.' as const,
			},
			400,
		)
	}
	if (authorizeUrl) {
		const authorizeHost = safeParseHost(authorizeUrl)
		if (!authorizeHost) {
			return operationResult(
				{ ok: false as const, error: 'Authorize URL is invalid.' as const },
				400,
			)
		}
	}
	if (deviceAuthorizationUrl) {
		const deviceUrlError = assertSafeDeviceAuthorizationUrl(
			deviceAuthorizationUrl,
		)
		if (deviceUrlError) {
			return operationResult({ ok: false as const, error: deviceUrlError }, 400)
		}
		const deviceHost = safeParseHost(deviceAuthorizationUrl)
		if (!deviceHost) {
			return operationResult(
				{
					ok: false as const,
					error: 'Device authorization URL is invalid.' as const,
				},
				400,
			)
		}
	}

	yield* requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'save OAuth apps',
	})
	return yield* Effect.gen(function* () {
		const app = yield* legacy(
			'account-secrets.saveAccountOAuthApp.upsertOauthAppWithoutConnection',
			() =>
				upsertOauthAppWithoutConnection({
					env: input.env,
					liveConnectionGuard: {
						confirmed: input.fields.replaceLiveConnection === true,
						newConnection: input.fields.newConnection === true,
					},
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					waitUntil,
					config: {
						name: provider,
						tokenUrl,
						apiBaseUrl,
						flow: resolvedFlow,
						...(usePkce == null ? {} : { usePkce }),
						clientId,
						tokenExchangeStyle: resolveTokenExchangeStyle({
							tokenUrl,
							tokenExchangeStyle:
								input.fields.tokenExchangeStyle?.trim() ?? null,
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
				}),
		)
		const clientSecret = yield* legacy(
			'account-secrets.saveAccountOAuthApp.resolveTokenEndpointClientSecret',
			() =>
				resolveTokenEndpointClientSecret({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					provider,
					clientId: app.clientId,
					tokenUrl: app.tokenUrl,
					clientSecret: input.fields.clientSecret?.trim() ?? null,
				}),
		)
		if (clientSecret) {
			yield* legacy(
				'account-secrets.saveAccountOAuthApp.persistUserOauthAppClientSecret',
				() =>
					persistUserOauthAppClientSecret({
						env: input.env,
						userId: ownerIdFromCaller({
							request: input.user.request,
							user: input.user.mcpUser,
						}),
						slug: app.slug,
						value: clientSecret,
					}),
			)
		}
		return operationResult({
			ok: true as const,
			app: {
				slug: app.slug,
				provider: app.provider,
				clientId: app.clientId,
				hasClientSecret: Boolean(clientSecret) || app.hasClientSecret,
				tokenUrl: app.tokenUrl,
				authorizeUrl: app.authorizeUrl,
				deviceAuthorizationUrl: app.deviceAuthorizationUrl,
				apiBaseUrl: app.apiBaseUrl,
				flow: app.flow,
				usePkce: app.usePkce,
				tokenExchangeStyle: app.tokenExchangeStyle,
			},
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return operationResult(
					{
						ok: false as const,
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
			}),
		),
	)
})

export const connectAccountOAuth = Effect.fn(
	'account-secrets.connectAccountOAuth',
)(function* (input: {
	request: Request
	refresh: SecretRefresh
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: ConnectOAuthInput
}) {
	const pinnedAppSlug = input.fields.pinnedAppSlug?.trim() ?? null
	if (pinnedAppSlug) {
		const target = yield* legacy(
			'account-secrets.connectAccountOAuth.resolvePinnedConnectTarget',
			() =>
				resolvePinnedConnectTarget({
					env: input.env,
					request: input.user.request,
					mcpUser: input.user.mcpUser,
					appSlug: pinnedAppSlug,
				}),
		)
		if (!target.ok) {
			return operationResult(
				{ ok: false as const, error: target.error },
				target.status,
			)
		}
		const tokenPayload = input.fields.tokenPayload
		if (!tokenPayload || typeof tokenPayload !== 'object') {
			return operationResult(
				{ ok: false as const, error: 'Token payload is required.' as const },
				400,
			)
		}
		const saved = yield* legacy(
			'account-secrets.connectAccountOAuth.savePinnedConnection',
			() =>
				savePinnedConnection({
					env: input.env,
					request: input.user.request,
					target,
					scopes: input.fields.scopes ?? [],
					allowedHosts: input.fields.allowedHosts ?? [],
					tokenRecord: tokenPayload as Record<string, unknown>,
				}),
		)
		if (!saved.ok) {
			return operationResult(
				{ ok: false as const, error: saved.error },
				saved.status,
			)
		}
		return operationResult({
			ok: true as const,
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
		? yield* legacy(
				'account-secrets.connectAccountOAuth.getAvailablePlatformApp',
				() =>
					getAvailablePlatformApp({ env: input.env, slug: platformAppSlug }),
			)
		: null
	if (platformAppSlug && !platformApp) {
		return operationResult(
			{
				ok: false as const,
				error: 'Platform integration is not available.' as const,
			},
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
	const tokenPayload = input.fields.tokenPayload

	if (!provider) {
		return operationResult(
			{ ok: false as const, error: 'Provider is required.' as const },
			400,
		)
	}
	if (!tokenUrl) {
		return operationResult(
			{ ok: false as const, error: 'Token URL is required.' as const },
			400,
		)
	}
	const tokenHost = safeParseHost(tokenUrl)
	const normalizedHosts = normalizeAllowedHosts([
		...allowedHosts,
		...(tokenHost ? [tokenHost] : []),
	])
	allowedHosts.splice(0, allowedHosts.length, ...normalizedHosts)
	if (!allowedHosts.length) {
		return operationResult(
			{ ok: false as const, error: 'Allowed hosts are required.' as const },
			400,
		)
	}
	if (flow && flow !== 'pkce' && flow !== 'confidential' && flow !== 'device') {
		return operationResult(
			{ ok: false as const, error: 'Invalid OAuth flow.' as const },
			400,
		)
	}
	if (!clientId) {
		return operationResult(
			{ ok: false as const, error: 'Client ID is required.' as const },
			400,
		)
	}
	if (!tokenPayload || typeof tokenPayload !== 'object') {
		return operationResult(
			{ ok: false as const, error: 'Token payload is required.' as const },
			400,
		)
	}
	if (!platformApp) {
		yield* requireWebsiteOauthAppConnectAccess({
			env: input.env,
			user: input.user,
			clientSecret: input.fields.clientSecret,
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
	}
	const tokenRecord = tokenPayload as Record<string, unknown>
	const accessToken = readTokenField(tokenRecord, 'access_token')
	const refreshToken = readTokenField(tokenRecord, 'refresh_token')
	if (!accessToken) {
		return operationResult(
			{
				ok: false as const,
				error: 'Token payload did not include an access_token.' as const,
			},
			400,
		)
	}
	// Scope validation must precede token persistence: a rejected scope set
	// must not leave orphan token rows behind.
	if (platformApp) {
		const outcome2 = yield* Effect.sync(() => {
			assertScopesAllowedForPlatformApp(platformApp, scopes)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					return {
						value: operationResult(
							{
								ok: false as const,
								error:
									error instanceof Error
										? error.message
										: 'Requested scopes are not allowed.',
							},
							400,
						),
					}
				}),
			),
		)
		if (outcome2) return outcome2.value
	}
	const integrationName = platformApp
		? (yield* legacy(
				'account-secrets.connectAccountOAuth.upsertPlatformIntegration',
				() =>
					upsertPlatformIntegration({
						env: input.env,
						userId: ownerIdFromCaller({
							request: input.user.request,
							user: input.user.mcpUser,
						}),
						platformAppSlug: platformApp.slug,
						name: provider,
						scopes,
						audit: orgAuditWriterFromRequest(input.env, input.user.request),
					}),
			)).name
		: yield* saveIntegrationConfig({
				env: input.env,
				liveConnectionGuard: {
					confirmed: input.fields.replaceLiveConnection === true,
				},
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				provider,
				tokenUrl,
				apiBaseUrl,
				flow: flow === 'confidential' || flow === 'device' ? flow : 'pkce',
				usePkce,
				clientId,
				tokenExchangeStyle: resolveTokenExchangeStyle({
					tokenUrl,
					tokenExchangeStyle: input.fields.tokenExchangeStyle?.trim() ?? null,
				}),
				allowedHosts,
				...(deviceAuthorizationUrl ? { deviceAuthorizationUrl } : {}),
				authorization: authorizeUrl
					? {
							authorizeUrl,
							scopes,
							scopeSeparator,
							extraAuthorizeParams,
						}
					: null,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			})
	const ownerId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	yield* legacy(
		'account-secrets.connectAccountOAuth.persistIntegrationTokens',
		() =>
			persistIntegrationTokens({
				env: input.env,
				userId: ownerId,
				name: integrationName,
				accessToken,
				refreshToken,
				refreshPolicy: inferIntegrationRefreshPolicy(tokenRecord),
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	const connected = yield* legacy(
		'account-secrets.connectAccountOAuth.getJoinedIntegration',
		() =>
			getJoinedIntegration({
				env: input.env,
				userId: ownerId,
				name: integrationName,
			}),
	)
	const scopeGrant = yield* legacy(
		'account-secrets.connectAccountOAuth.recordConnectGrantedScopes',
		() =>
			recordConnectGrantedScopes({
				env: input.env,
				userId: ownerId,
				name: integrationName,
				app: {
					provider: platformApp?.provider ?? connected?.app.provider ?? null,
					tokenUrl,
				},
				accessToken,
				tokenRecord,
				requestedScopes: connected?.connection.scopes ?? scopes,
			}),
	)
	if (!platformApp && connected?.lane === 'user') {
		const clientSecret = yield* legacy(
			'account-secrets.connectAccountOAuth.resolveTokenEndpointClientSecret',
			() =>
				resolveTokenEndpointClientSecret({
					env: input.env,
					userId: ownerId,
					provider: integrationName,
					clientId: connected.app.clientId,
					tokenUrl: connected.app.tokenUrl,
					clientSecret: input.fields.clientSecret?.trim() ?? null,
				}),
		)
		if (clientSecret) {
			yield* legacy(
				'account-secrets.connectAccountOAuth.persistUserOauthAppClientSecret',
				() =>
					persistUserOauthAppClientSecret({
						env: input.env,
						userId: ownerId,
						slug: connected.app.slug,
						value: clientSecret,
					}),
			)
		}
	}

	const nextSteps = buildConnectOauthNextSteps({
		integrationName,
		integration: {
			name: integrationName,
			tokenUrl,
			apiBaseUrl: apiBaseUrl ?? null,
			requiredHosts: allowedHosts,
			authorization: authorizeUrl
				? {
						authorizeUrl,
						scopes,
					}
				: null,
		},
	})

	yield* emitConnectOauthAuthSucceeded({
		env: input.env,
		userId: ownerId,
		integration: {
			name: integrationName,
			lane: platformApp ? 'platform' : 'user',
			account_label: connected?.connection.accountLabel ?? null,
			description: connected?.connection.description ?? null,
			provider: platformApp?.provider ?? null,
			platform_app_slug: platformApp?.slug ?? null,
			scopes,
			connected_at: connected?.connection.connectedAt ?? null,
			token_refreshed_at: connected?.connection.tokenRefreshedAt ?? null,
		},
	})

	return operationResult({
		ok: true as const,
		accessTokenSaved: true,
		refreshTokenSaved: Boolean(refreshToken),
		allowedHosts,
		integrationName,
		nextSteps,
		scopeGrant,
	})
})

const emitConnectOauthAuthSucceeded = Effect.fn(
	'account-secrets.emitConnectOauthAuthSucceeded',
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
	yield* Effect.gen(function* () {
		yield* Effect.gen(function* () {
			const argument1 = new Date(yield* Clock.currentTimeMillis)
			return yield* legacy(
				'account-secrets.emitConnectOauthAuthSucceeded.dispatchIntegrationAuthSucceededSubscriptionEvents',
				() =>
					dispatchIntegrationAuthSucceededSubscriptionEvents({
						env: input.env,
						userId: input.userId,
						eventId: crypto.randomUUID(),
						occurredAt: argument1.toISOString(),
						integration: input.integration,
						source: 'oauth_connect',
					}),
			)
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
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

/**
 * Device connects persist after the poll, so refuse to start one that would
 * swap a live connection's app before the user confirmed it.
 */
const refuseUnconfirmedDeviceReplace = Effect.fn(
	'account-secrets.refuseUnconfirmedDeviceReplace',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: DeviceConnectFields
}) {
	const { fields } = input
	const tokenUrl = fields.tokenUrl?.trim()
	const clientId = fields.clientId?.trim()
	if (fields.platformAppSlug?.trim() || !tokenUrl || !clientId) return null
	return yield* Effect.gen(function* () {
		yield* legacy(
			'account-secrets.refuseUnconfirmedDeviceReplace.assertOauthAppReplaceConfirmed',
			() =>
				assertOauthAppReplaceConfirmed({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					guard: { confirmed: fields.replaceLiveConnection === true },
					config: {
						name: fields.provider,
						tokenUrl,
						apiBaseUrl: fields.apiBaseUrl?.trim() || null,
						flow: 'device',
						clientId,
						deviceAuthorizationUrl:
							fields.deviceAuthorizationUrl?.trim() || null,
						authorization: fields.authorizeUrl?.trim()
							? { authorizeUrl: fields.authorizeUrl.trim() }
							: null,
					},
				}),
		)
		return null
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (!(error instanceof LiveOauthAppReplaceError)) return null
				return operationResult(
					{ ok: false as const, error: error.message, code: error.code },
					400,
				)
			}),
		),
	)
})

type DeviceConnectFields = {
	provider: string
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

export const startAccountDeviceConnect = Effect.fn(
	'account-secrets.startAccountDeviceConnect',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: DeviceConnectFields
}) {
	const deviceTokenUrl = input.fields.tokenUrl?.trim()
	const deviceClientId = input.fields.clientId?.trim()
	if (
		!input.fields.platformAppSlug?.trim() &&
		deviceTokenUrl &&
		deviceClientId
	) {
		const authorizeUrl = input.fields.authorizeUrl?.trim() || null
		yield* requireWebsiteOauthAppConnectAccess({
			env: input.env,
			user: input.user,
			clientSecret: input.fields.clientSecret,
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
	const guardFailure = yield* refuseUnconfirmedDeviceReplace(input)
	if (guardFailure) return guardFailure
	const started = yield* legacy(
		'account-secrets.startAccountDeviceConnect.startIntegrationDeviceConnect',
		() =>
			startIntegrationDeviceConnect({
				env: input.env,
				request: input.user.request,
				mcpUser: input.user.mcpUser,
				liveConnectionGuard: {
					confirmed: input.fields.replaceLiveConnection === true,
				},
				provider: input.fields.provider ?? '',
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
			}),
	)
	if (!started.ok) {
		return operationResult(
			{ ok: false as const, error: started.error },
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
		ok: true as const,
		sessionId: started.sessionId,
		userCode: started.userCode,
		verificationUri: started.verificationUri,
		verificationUriComplete: started.verificationUriComplete,
		expiresIn: started.expiresIn,
		interval: started.interval,
	})
})

export const pollAccountDeviceConnect = Effect.fn(
	'account-secrets.pollAccountDeviceConnect',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: { sessionId: string }
}) {
	const sessionId = input.fields.sessionId?.trim() ?? ''
	if (!sessionId) {
		return operationResult(
			{ ok: false as const, error: 'Session id is required.' as const },
			400,
		)
	}
	const polled = yield* legacy(
		'account-secrets.pollAccountDeviceConnect.pollIntegrationDeviceConnect',
		() =>
			pollIntegrationDeviceConnect({
				env: input.env,
				request: input.user.request,
				mcpUser: input.user.mcpUser,
				sessionId,
				authorizePersist: (session) =>
					runEdge(
						requireWebsiteOauthAppConnectAccess({
							env: input.env,
							user: input.user,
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
						}),
					),
			}),
	)
	if (!polled.ok) {
		return operationResult(
			{
				ok: false as const,
				status: polled.status,
				error: polled.error,
			},
			polled.httpStatus,
		)
	}
	if (polled.status !== 'approved') {
		return operationResult({
			ok: true as const,
			status: polled.status,
			interval: polled.interval,
			expiresIn: polled.expiresIn,
		})
	}
	return operationResult({
		ok: true as const,
		status: 'approved' as const,
		accessTokenSaved: true,
		refreshTokenSaved: polled.refreshTokenSaved,
		allowedHosts: polled.allowedHosts,
		hostApprovalLinks: polled.hostApprovalLinks,
		integrationName: polled.integrationName,
		nextSteps: polled.nextSteps,
	})
})

export const exchangeAccountOAuthToken = Effect.fn(
	'account-secrets.exchangeAccountOAuthToken',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: ExchangeOAuthTokenInput
}) {
	const paramsRaw = input.fields.params?.trim() ?? null
	if (!paramsRaw) {
		return operationResult(
			{ ok: false as const, error: 'Token params are required.' as const },
			400,
		)
	}
	const pinnedAppSlug = input.fields.pinnedAppSlug?.trim() ?? null
	if (pinnedAppSlug) {
		return yield* handlePinnedOAuthExchange({
			env: input.env,
			user: input.user,
			paramsRaw,
			appSlug: pinnedAppSlug,
		})
	}
	const platformAppSlug = input.fields.platformAppSlug?.trim() ?? null
	if (platformAppSlug) {
		return yield* handlePlatformOAuthExchange({
			env: input.env,
			paramsRaw,
			platformAppSlug,
		})
	}

	const tokenUrl = input.fields.tokenUrl?.trim() ?? null
	const flow = input.fields.flow?.trim() ?? 'pkce'
	const allowedHosts = normalizeAllowedHosts(input.fields.allowedHosts ?? [])
	let clientSecret: string | null = null

	if (!tokenUrl) {
		return operationResult(
			{ ok: false as const, error: 'Token URL is required.' as const },
			400,
		)
	}
	if (flow !== 'pkce' && flow !== 'confidential') {
		return operationResult(
			{ ok: false as const, error: 'Invalid OAuth flow.' as const },
			400,
		)
	}
	const tokenHost = safeParseHost(tokenUrl)
	if (!tokenHost) {
		return operationResult(
			{ ok: false as const, error: 'Token URL is invalid.' as const },
			400,
		)
	}
	if (allowedHosts.length > 0 && !allowedHosts.includes(tokenHost)) {
		return operationResult(
			{
				ok: false as const,
				error: 'Token host is not in allowed hosts.' as const,
			},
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
			{
				ok: false as const,
				error: 'Only the authorization_code grant is allowed.' as const,
			},
			400,
		)
	}
	if (flow === 'confidential') {
		clientSecret = yield* legacy(
			'account-secrets.exchangeAccountOAuthToken.resolveTokenEndpointClientSecret',
			() =>
				resolveTokenEndpointClientSecret({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					provider: input.fields.provider?.trim() ?? '',
					clientId: new URLSearchParams(paramsRaw).get('client_id'),
					tokenUrl,
					clientSecret: input.fields.clientSecret?.trim() ?? null,
				}),
		)
		if (!clientSecret) {
			return operationResult(
				{
					ok: false as const,
					error:
						'No saved client secret matches this client ID and token URL. Go back to setup and enter the client secret.' as const,
				},
				400,
			)
		}
	}

	return yield* exchangeOAuthToken({
		tokenUrl,
		params: new URLSearchParams(paramsRaw),
		flow,
		clientSecret,
		style: tokenExchangeStyle,
	})
})

/**
 * A member connecting their own account through the scoped org's app: the
 * token URL, client id, and client secret come from the org's app row, never
 * from the request body (ADR 0068 amendment 2026-10-29).
 */
const handlePinnedOAuthExchange = Effect.fn(
	'account-secrets.handlePinnedOAuthExchange',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	paramsRaw: string
	appSlug: string
}) {
	const target = yield* legacy(
		'account-secrets.handlePinnedOAuthExchange.resolvePinnedConnectTarget',
		() =>
			resolvePinnedConnectTarget({
				env: input.env,
				request: input.user.request,
				mcpUser: input.user.mcpUser,
				appSlug: input.appSlug,
			}),
	)
	if (!target.ok) {
		return operationResult(
			{ ok: false as const, error: target.error },
			target.status,
		)
	}
	const clientSecret = yield* legacy(
		'account-secrets.handlePinnedOAuthExchange.resolvePinnedConnectClientSecret',
		() =>
			resolvePinnedConnectClientSecret({
				env: input.env,
				target,
			}),
	)
	if (target.app.flow === 'confidential' && !clientSecret) {
		return operationResult(
			{
				ok: false as const,
				error: "The org's OAuth app has no client secret saved." as const,
			},
			400,
		)
	}
	const params = new URLSearchParams(input.paramsRaw)
	// Host-side client credentials only ever back the browser code exchange.
	if (params.get('grant_type') !== 'authorization_code') {
		return operationResult(
			{
				ok: false as const,
				error: 'Only the authorization_code grant is allowed.' as const,
			},
			400,
		)
	}
	params.set('client_id', target.app.clientId)
	params.delete('client_secret')
	return yield* exchangeOAuthToken({
		tokenUrl: target.app.tokenUrl,
		params,
		flow: target.app.flow === 'confidential' ? 'confidential' : 'pkce',
		clientSecret,
		style: resolveTokenExchangeStyle({
			tokenUrl: target.app.tokenUrl,
			tokenExchangeStyle: target.app.tokenExchangeStyle,
		}),
	})
})

/**
 * Every exchange input comes from the operator-provisioned app row, never
 * from the request body, so a caller cannot point the decrypted shared client
 * secret at an arbitrary token URL. Only discoverable (enabled + published)
 * apps exchange; drafts keep refreshing existing connections server-side.
 */
const handlePlatformOAuthExchange = Effect.fn(
	'account-secrets.handlePlatformOAuthExchange',
)(function* (input: { env: Env; paramsRaw: string; platformAppSlug: string }) {
	const platformApp = yield* legacy(
		'account-secrets.handlePlatformOAuthExchange.getAvailablePlatformApp',
		() =>
			getAvailablePlatformApp({
				env: input.env,
				slug: input.platformAppSlug,
			}),
	)
	if (!platformApp) {
		return operationResult(
			{
				ok: false as const,
				error: 'Platform integration is not available.' as const,
			},
			400,
		)
	}
	let clientSecret: string | null = null
	if (platformApp.flow === 'confidential') {
		clientSecret = yield* legacy(
			'account-secrets.handlePlatformOAuthExchange.getPlatformOauthAppClientSecret',
			() =>
				getPlatformOauthAppClientSecret({
					db: input.env.APP_DB,
					env: input.env,
					slug: platformApp.slug,
				}),
		)
		if (!clientSecret) {
			return operationResult(
				{
					ok: false as const,
					error: 'Platform client secret is not configured.' as const,
				},
				500,
			)
		}
	}
	if (platformApp.flow === 'device') {
		return operationResult(
			{
				ok: false as const,
				error: 'Device flow does not use authorization code exchange.' as const,
			},
			400,
		)
	}
	const params = new URLSearchParams(input.paramsRaw)
	// Host-side client credentials only ever back the browser code exchange.
	if (params.get('grant_type') !== 'authorization_code') {
		return operationResult(
			{
				ok: false as const,
				error: 'Only the authorization_code grant is allowed.' as const,
			},
			400,
		)
	}
	params.set('client_id', platformApp.clientId)
	params.delete('client_secret')
	return yield* exchangeOAuthToken({
		tokenUrl: platformApp.tokenUrl,
		params,
		flow: platformApp.flow === 'confidential' ? 'confidential' : 'pkce',
		clientSecret,
		style: resolveTokenExchangeStyle({
			tokenUrl: platformApp.tokenUrl,
			tokenExchangeStyle: platformApp.tokenExchangeStyle,
		}),
	})
})

const exchangeOAuthToken = Effect.fn('account-secrets.exchangeOAuthToken')(
	function* (input: {
		tokenUrl: string
		params: URLSearchParams
		flow: 'pkce' | 'confidential'
		clientSecret: string | null
		style: TokenExchangeStyle
	}) {
		let exchangeRequest!: { headers: Record<string, string>; body: string }
		const outcome5 = yield* Effect.sync(() => {
			exchangeRequest = buildOAuthTokenExchangeRequest({
				params: input.params,
				flow: input.flow,
				clientSecret: input.clientSecret,
				style: input.style,
			})
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					return {
						value: operationResult(
							{
								ok: false as const,
								error:
									error instanceof Error
										? error.message
										: 'Unable to build token exchange request.',
							},
							400,
						),
					}
				}),
			),
		)
		if (outcome5) return outcome5.value

		if (!isPublicCredentialEndpoint(input.tokenUrl)) {
			return operationResult(
				{
					ok: false as const,
					error: 'Token URL must use https and a public host.' as const,
				},
				400,
			)
		}
		const response = yield* http(
			'account-secrets.exchangeOAuthToken.fetch',
			input.tokenUrl,
			{
				method: 'POST',
				headers: exchangeRequest.headers,
				body: exchangeRequest.body,
			},
		).pipe(Effect.mapError(outboundCause))
		const text = yield* outbound(
			'account-secrets.exchangeOAuthToken.text',
			() => response.text(),
			{ timeout: 5_000 },
		).pipe(Effect.mapError(outboundCause))
		let payload: unknown = null
		yield* Effect.sync(() => {
			payload = JSON.parse(text)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					payload = null
				}),
			),
		)
		const payloadRecord =
			payload && typeof payload === 'object' && !Array.isArray(payload)
				? (payload as Record<string, unknown>)
				: null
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
				.parse(normalizeOAuthTokenExchangePayload(payloadRecord)),
			response.status,
		)
	},
)

const saveIntegrationConfig = Effect.fn(
	'account-secrets.saveIntegrationConfig',
)(function* (input: {
	env: Env
	liveConnectionGuard: LiveConnectionGuard
	userId: OwnerId
	provider: string
	tokenUrl: string
	apiBaseUrl: string | null
	flow: 'pkce' | 'confidential' | 'device'
	usePkce: boolean | null
	clientId: string
	tokenExchangeStyle: TokenExchangeStyle | null
	allowedHosts: Array<string>
	deviceAuthorizationUrl?: string | null
	authorization: {
		authorizeUrl: string
		scopes: Array<string>
		scopeSeparator: string | null
		extraAuthorizeParams: Record<string, string>
	} | null
	audit: OrgAuditWriter | null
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
	const integration = yield* legacy(
		'account-secrets.saveIntegrationConfig.upsertIntegration',
		() =>
			upsertIntegration({
				env: input.env,
				userId: input.userId,
				config: normalizeIntegrationConfig(parsed.data),
				liveConnectionGuard: input.liveConnectionGuard,
				waitUntil,
				audit: input.audit,
			}),
	)
	return integration.name
})

function readTokenField(
	payload: Record<string, unknown>,
	field: string,
): string | null {
	const value = payload[field]
	return typeof value === 'string' && value.trim() ? value.trim() : null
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
const refuseUnauthorized = Effect.fn('account-secrets.refuseUnauthorized')(
	function* (check: () => Effect.Effect<void, unknown>) {
		return yield* Effect.gen(function* () {
			yield* check()
			return null
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (!(error instanceof AuthorizationError))
						return yield* Effect.fail(error)
					return operationResult(
						{ ok: false as const, error: credentialDenial(error) },
						403,
					)
				}),
			),
		)
	},
)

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
const refuseApprovalWithoutWrite = Effect.fn(
	'account-secrets.refuseApprovalWithoutWrite',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	names: ReadonlyArray<string>
	scope: SecretScope
	storageContext: StorageContext | null
}) {
	const ctx = websiteSecretAuthorization(input)
	const denied: Array<string> = []
	for (const name of input.names) {
		yield* Effect.gen(function* () {
			yield* legacy(
				'account-secrets.refuseApprovalWithoutWrite.authorizeSecret',
				() =>
					authorizeSecret(ctx, 'secret:write', {
						name,
						scope: input.scope,
						storageContext: input.storageContext,
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (!(error instanceof AuthorizationError))
						return yield* Effect.fail(error)
					denied.push(name)
				}),
			),
		)
	}
	if (denied.length === 0) return null
	const list = denied.map((name) => `"${name}"`).join(', ')
	return operationResult(
		{
			ok: false as const,
			error:
				input.names.length === 1
					? `You need Write on the credential ${list} to approve this. Ask an org Owner for Write on it. Nothing was changed.`
					: `You need Write on every listed credential to approve this, and you don't have it on ${list}. Ask an org Owner for Write on ${denied.length === 1 ? 'it' : 'them'}. Nothing was changed.`,
		},
		403,
	)
})

const handleApprovalAction = Effect.fn('account-secrets.handleApprovalAction')(
	function* (input: {
		request: Request
		refresh: SecretRefresh
		env: Env
		user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
		action: SecretApprovalAction
	}) {
		return yield* Effect.gen(function* () {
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
						? {
								sessionId: fields.sessionId.trim(),
								packageId: null,
								appId: null,
							}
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

			if (approval.kind === 'package_bulk') {
				if (input.action === 'approve') {
					const savedPackages = yield* legacy(
						'account-secrets.handleApprovalAction.listSavedPackagesByUserId',
						() =>
							listSavedPackagesByUserId(input.env.APP_DB, {
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
							}),
					)
					if (!savedPackages.some((entry) => entry.id === approval.packageId)) {
						return operationResult(
							{
								ok: false as const,
								error: 'Package not found for approval.' as const,
							},
							404,
						)
					}
					const current = yield* legacy(
						'account-secrets.handleApprovalAction.listSecrets',
						() =>
							listSecrets({
								env: input.env,
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
								scope: 'user',
							}),
					)
					const byName = new Map(
						current
							.filter((item) => item.scope === 'user')
							.map((item) => [item.name, item]),
					)
					const missingNames: Array<string> = []
					const updates: Array<{
						name: string
						allowedPackages: Array<string>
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
						})
					}
					if (missingNames.length === approval.names.length) {
						return operationResult(
							{
								ok: false as const,
								error: 'None of the listed secrets were found.' as const,
							},
							404,
						)
					}
					const refused = yield* refuseApprovalWithoutWrite({
						env: input.env,
						user: input.user,
						names: updates.map((update) => update.name),
						scope: 'user',
						storageContext: null,
					})
					if (refused) return refused
					if (updates.length > 0) {
						yield* legacy(
							'account-secrets.handleApprovalAction.setSecretsAllowedPackages',
							() =>
								setSecretsAllowedPackages({
									env: input.env,
									audit: orgAuditWriterFromRequest(
										input.env,
										input.user.request,
									),
									userId: ownerIdFromCaller({
										request: input.user.request,
										user: input.user.mcpUser,
									}),
									scope: 'user',
									updates,
									storageContext: null,
								}),
						)
					}
				}
				return operationResult({
					ok: true as const,
					action: input.action,
					approvalKind: approval.kind,
				})
			}

			if (approval.kind === 'package') {
				if (input.action === 'approve') {
					const savedPackages = yield* legacy(
						'account-secrets.handleApprovalAction.listSavedPackagesByUserId',
						() =>
							listSavedPackagesByUserId(input.env.APP_DB, {
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
							}),
					)
					if (!savedPackages.some((entry) => entry.id === approval.packageId)) {
						return operationResult(
							{
								ok: false as const,
								error: 'Package not found for approval.' as const,
							},
							404,
						)
					}
					const current = yield* legacy(
						'account-secrets.handleApprovalAction.listSecrets',
						() =>
							listSecrets({
								env: input.env,
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
								scope: approval.scope,
								storageContext: approval.storageContext,
							}),
					)
					const secret = current.find(
						(item) =>
							item.name === approval.name && item.scope === approval.scope,
					)
					if (!secret) {
						return operationResult(
							{ ok: false as const, error: 'Secret not found.' as const },
							404,
						)
					}
					const refused = yield* refuseApprovalWithoutWrite({
						env: input.env,
						user: input.user,
						names: [approval.name],
						scope: approval.scope,
						storageContext: approval.storageContext,
					})
					if (refused) return refused
					yield* legacy(
						'account-secrets.handleApprovalAction.setSecretAllowedPackages',
						() =>
							setSecretAllowedPackages({
								env: input.env,
								audit: orgAuditWriterFromRequest(input.env, input.user.request),
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
								name: approval.name,
								scope: approval.scope,
								allowedPackages: Array.from(
									new Set([...secret.allowedPackages, approval.packageId]),
								),
								storageContext: approval.storageContext,
							}),
					)
				}
				return operationResult({
					ok: true as const,
					action: input.action,
					approvalKind: approval.kind,
				})
			}

			if (approval.kind === 'host') {
				if (input.action === 'approve') {
					const hostsToGrant = filterValidApprovalHosts([
						approval.requestedHost,
					])
					if (hostsToGrant.length === 0) {
						return operationResult(
							{
								ok: false as const,
								error:
									'None of the requested hosts are valid. The approval link may have been truncated. Copy it again.' as const,
							},
							400,
						)
					}
					const current = yield* legacy(
						'account-secrets.handleApprovalAction.listSecrets',
						() =>
							listSecrets({
								env: input.env,
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
								scope: approval.scope,
								storageContext: approval.storageContext,
							}),
					)
					const secret = current.find(
						(item) =>
							item.name === approval.name && item.scope === approval.scope,
					)
					if (!secret) {
						return operationResult(
							{ ok: false as const, error: 'Secret not found.' as const },
							404,
						)
					}
					const refused = yield* refuseApprovalWithoutWrite({
						env: input.env,
						user: input.user,
						names: [approval.name],
						scope: approval.scope,
						storageContext: approval.storageContext,
					})
					if (refused) return refused
					yield* legacy(
						'account-secrets.handleApprovalAction.setSecretAllowedHosts',
						() =>
							setSecretAllowedHosts({
								env: input.env,
								audit: orgAuditWriterFromRequest(input.env, input.user.request),
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
								name: approval.name,
								scope: approval.scope,
								allowedHosts: normalizeAllowedHosts([
									...secret.allowedHosts,
									...hostsToGrant,
								]),
								storageContext: approval.storageContext,
							}),
					)
				}

				return operationResult({
					ok: true as const,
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
								ok: false as const,
								error:
									'None of the requested hosts are valid. The approval link may have been truncated. Copy it again.' as const,
							},
							400,
						)
					}
					const current = yield* legacy(
						'account-secrets.handleApprovalAction.listSecrets',
						() =>
							listSecrets({
								env: input.env,
								userId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
								scope: approval.scope,
								storageContext: approval.storageContext,
							}),
					)
					const byName = new Map(
						current
							.filter((item) => item.scope === approval.scope)
							.map((item) => [item.name, item]),
					)
					const missingNames: Array<string> = []
					const updates: Array<{
						name: string
						allowedHosts: Array<string>
					}> = []
					for (const name of approval.names) {
						const secret = byName.get(name)
						if (!secret) {
							missingNames.push(name)
							continue
						}
						updates.push({
							name,
							allowedHosts: normalizeAllowedHosts([
								...secret.allowedHosts,
								...hostsToGrant,
							]),
						})
					}
					if (missingNames.length === approval.names.length) {
						return operationResult(
							{
								ok: false as const,
								error: 'None of the listed secrets were found.' as const,
							},
							404,
						)
					}
					const refused = yield* refuseApprovalWithoutWrite({
						env: input.env,
						user: input.user,
						names: updates.map((update) => update.name),
						scope: approval.scope,
						storageContext: approval.storageContext,
					})
					if (refused) return refused
					if (updates.length > 0) {
						yield* legacy(
							'account-secrets.handleApprovalAction.setSecretsAllowedHosts',
							() =>
								setSecretsAllowedHosts({
									env: input.env,
									audit: orgAuditWriterFromRequest(
										input.env,
										input.user.request,
									),
									userId: ownerIdFromCaller({
										request: input.user.request,
										user: input.user.mcpUser,
									}),
									scope: approval.scope,
									updates,
									storageContext: approval.storageContext,
								}),
						)
					}
				}
				return operationResult({
					ok: true as const,
					action: input.action,
					approvalKind: approval.kind,
				})
			}

			const _exhaustive: never = approval
			return yield* Effect.fail(
				new Error(`Unsupported approval kind: ${String(_exhaustive)}`),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					return operationResult(
						{
							ok: false as const,
							error:
								error instanceof Error
									? error.message
									: 'Unable to process approval request.',
						},
						400,
					)
				}),
			),
		)
	},
)

export const saveAccountSecret = Effect.fn('account-secrets.saveAccountSecret')(
	function* (input: {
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
		const expiresAt = yield* readOptionalExpiresAt(input.fields)
		if (expiresAt === false) {
			return operationResult(
				{
					ok: false as const,
					error:
						'Expiry must be a UTC ISO timestamp (for example 2026-12-01T00:00:00Z), a YYYY-MM-DD date, or empty.' as const,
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
				{ ok: false as const, error: provider.error.issues[0]?.message },
				400,
			)
		}
		const optIn = readOptInCredentialInput(input.fields)
		if (!optIn.ok) {
			return operationResult({ ok: false as const, error: optIn.error }, 400)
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
							ok: false as const,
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
					ok: false as const,
					error:
						'Enter the value again to set its kind or hosts: whoever supplies the value decides where it may go.' as const,
				},
				400,
			)
		}
		if (touchesKind && optIn.kind !== 'secret' && allowedHosts.length > 0) {
			return operationResult(
				{
					ok: false as const,
					error:
						'URL, login, and signing credentials take hosts, not approved hosts.' as const,
				},
				400,
			)
		}

		if (!name) {
			return operationResult(
				{ ok: false as const, error: 'Secret name is required.' as const },
				400,
			)
		}
		if (!scope) {
			return operationResult(
				{ ok: false as const, error: 'Secret scope is required.' as const },
				400,
			)
		}
		if (scope === 'package' && allowedPackages.length > 0) {
			return operationResult(
				{
					ok: false as const,
					error:
						'Package secrets are accessible only to their owning package.' as const,
				},
				400,
			)
		}

		if (!value && currentId) {
			const parsed = parseAccountSecretId(currentId)
			if (parsed) {
				const existing = yield* legacy(
					'account-secrets.saveAccountSecret.resolveSecret',
					() =>
						resolveSecret({
							env: input.env,
							userId: ownerIdFromCaller({
								request: input.user.request,
								user: input.user.mcpUser,
							}),
							name: parsed.name,
							scope: parsed.scope,
							includeExpired: true,
							storageContext: getSecretContextForAccountSecret(parsed),
						}),
				)
				if (existing.found && existing.value != null) {
					value = existing.value
				}
			}
		}

		if (!value) {
			return operationResult(
				{ ok: false as const, error: 'Secret value is required.' as const },
				400,
			)
		}

		const savedPackages = yield* legacy(
			'account-secrets.saveAccountSecret.listSavedPackagesByUserId',
			() =>
				listSavedPackagesByUserId(input.env.APP_DB, {
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
				}),
		)
		const packageOptions = toPackageOptions(savedPackages)
		const packageId = readPackageIdForScope({
			packageId: input.fields.packageId,
			scope,
			packageOptions,
		})
		if (scope === 'package' && !packageId) {
			return operationResult(
				{
					ok: false as const,
					error: 'Choose a package for package secrets.' as const,
				},
				400,
			)
		}

		const secrets = yield* legacy(
			'account-secrets.saveAccountSecret.listAccountSecrets',
			() =>
				listAccountSecrets({
					env: input.env,
					user: input.user,
					packageOptions,
				}),
		)
		const secretById = new Map(secrets.map((secret) => [secret.id, secret]))
		const currentSecret = currentId ? (secretById.get(currentId) ?? null) : null
		if (currentId && !currentSecret) {
			return operationResult(
				{ ok: false as const, error: 'Secret not found.' as const },
				404,
			)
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
					ok: false as const,
					error: 'A secret with that name and scope already exists.' as const,
				},
				409,
			)
		}

		const samePlacement =
			currentSecret != null &&
			currentSecret.scope === scope &&
			(currentSecret.packageId ?? null) === (packageId ?? null)
		const refused = yield* refuseUnauthorized(
			Effect.fnUntraced(function* () {
				const ctx = websiteSecretAuthorization(input)
				if (currentSecret) {
					const current = {
						name: currentSecret.name,
						scope: currentSecret.scope,
						storageContext: getSecretContextForAccountSecret(currentSecret),
					}
					yield* legacy(
						'account-secrets.saveAccountSecret.authorizeSecret',
						() => authorizeSecret(ctx, 'secret:write', current),
					)
					if (!samePlacement)
						yield* legacy(
							'account-secrets.saveAccountSecret.authorizeSecret',
							() => authorizeSecret(ctx, 'secret:delete', current),
						)
				}
			}),
		)
		if (refused) return refused
		// A same-placement rename keeps the credential id, so Write is enough.
		// A new credential or a move lands at a free name, which needs Create.
		if (!currentSecret || !samePlacement) {
			yield* requireWebsitePermission({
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

		const orgId = ownerIdFromCaller({
			request: input.user.request,
			user: input.user.mcpUser,
		})
		let credential!: SaveSecretCredential | null
		// Without an explicit kind an existing opt-in credential keeps its hosts;
		// Key host approvals below must not overwrite them.
		let keepsOptInHosts = false
		const outcome10 = yield* Effect.gen(function* () {
			credential = null
			if (touchesKind) {
				const plan = yield* legacy(
					'account-secrets.saveAccountSecret.planOptInCredentialFieldsForOrg',
					() =>
						planOptInCredentialFieldsForOrg({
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
						}),
				)
				if (plan.mode === 'with-value') {
					credential = withCredentialAudit(
						plan,
						orgAuditWriterFromRequest(input.env, input.user.request),
					)
				}
			} else if (scope === 'user' || currentSecret?.scope === 'user') {
				const placement = yield* legacy(
					'account-secrets.saveAccountSecret.readStoredCredentialPlacement',
					() =>
						readStoredCredentialPlacement({
							db: input.env.APP_DB,
							orgId,
							// Still under the prior name until rename commits below.
							name: currentSecret?.scope === 'user' ? currentSecret.name : name,
						}),
				)
				keepsOptInHosts = placement != null && placement.kind !== 'secret'
				if (placement && keepsOptInHosts) {
					if (currentSecret && currentId !== nextId && !willRenameInPlace) {
						return {
							value: operationResult(
								{
									ok: false as const,
									error:
										'Renaming or moving a URL, login, or signing credential here would drop its kind. Create it again under the new name instead.' as const,
								},
								400,
							),
						}
					}
					if (
						allowedHosts.length > 0 &&
						!sameHostList(allowedHosts, placement.allowedHosts)
					) {
						return {
							value: operationResult(
								{
									ok: false as const,
									error:
										'URL, login, and signing credentials take hosts, not approved hosts. Edit its hosts from the credential creation page with its value.' as const,
								},
								400,
							),
						}
					}
				}
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					return {
						value: operationResult(
							{
								ok: false as const,
								error:
									error instanceof Error
										? error.message
										: 'Unable to save secret.',
							},
							400,
						),
					}
				}),
			),
		)
		if (outcome10) return outcome10.value

		let renamedInPlace = false
		if (willRenameInPlace && currentSecret) {
			const outcome11 = yield* Effect.gen(function* () {
				assertPlaceholderSecretName(name)
				// Audited once below, after the save succeeds, so a rolled back
				// rename leaves no audit row.
				const renamed = yield* legacy(
					'account-secrets.saveAccountSecret.renameSecret',
					() =>
						renameSecret({
							env: input.env,
							audit: null,
							userId: ownerIdFromCaller({
								request: input.user.request,
								user: input.user.mcpUser,
							}),
							scope: currentSecret.scope,
							fromName: currentSecret.name,
							toName: name,
							storageContext: getSecretContextForAccountSecret(currentSecret),
						}),
				)
				if (renamed.name !== name) {
					return {
						value: operationResult(
							{
								ok: false as const,
								error: 'Secret rename did not persist the new name.' as const,
							},
							500,
						),
					}
				}
				renamedInPlace = true
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause))
							return yield* Effect.failCause(cause)
						const error = Cause.squash(cause)
						return {
							value: operationResult(
								{
									ok: false as const,
									error:
										error instanceof Error
											? error.message
											: 'Unable to rename secret.',
								},
								error instanceof Error &&
									error.message.includes('already exists')
									? 409
									: 400,
							),
						}
					}),
				),
			)
			if (outcome11) return outcome11.value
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
			const source = yield* legacy(
				'account-secrets.saveAccountSecret.findSecret',
				() =>
					findSecret({
						env: input.env,
						userId: ownerIdFromCaller({
							request: input.user.request,
							user: input.user.mcpUser,
						}),
						name: currentSecret.name,
						scope: currentSecret.scope,
						storageContext: getSecretContextForAccountSecret(currentSecret),
						// Moves must preserve placement even when the source is expired.
						includeExpired: true,
					}),
			)
			if (source.found) {
				placementOnInsert = source.placement
				placementOriginOnInsert = source.placementOrigin
				// A move keeps the source's opt-in; it never grants a new one.
				if (source.credentialId) {
					fillPlacementOptInOnInsert = yield* legacy(
						'account-secrets.saveAccountSecret.readFillPlacementOptIn',
						() =>
							readFillPlacementOptIn(input.env.APP_DB, source.credentialId!),
					)
				}
			}
		}

		const secretCaller = {
			request: input.user.request,
			user: input.user.mcpUser,
		}
		let saved!: Awaited<ReturnType<typeof saveSecret>>
		const outcome12 = yield* Effect.gen(function* () {
			saved = yield* legacy(
				'account-secrets.saveAccountSecret.saveSecret',
				() =>
					saveSecret({
						env: input.env,
						audit: orgAuditWriterFromRequest(input.env, input.user.request),
						userId: ownerIdFromCaller(secretCaller),
						userEmail: entitlementEmailForOwner(
							secretCaller,
							ownerIdFromCaller(secretCaller),
						),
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
						...(fillPlacementOptInOnInsert
							? { fillPlacementOptInOnInsert }
							: {}),
					}),
			)
			if (
				requestedPlacement !== undefined &&
				credential == null &&
				currentSecret &&
				samePlacement &&
				serializeCredentialFillPlacement(currentSecret.placement) !==
					serializeCredentialFillPlacement(requestedPlacement)
			) {
				const found = yield* legacy(
					'account-secrets.saveAccountSecret.findSecret',
					() =>
						findSecret({
							env: input.env,
							userId: ownerIdFromCaller({
								request: input.user.request,
								user: input.user.mcpUser,
							}),
							name,
							scope,
							storageContext: getSecretContextForAccountSecret({
								scope,
								packageId,
							}),
							includeExpired: true,
						}),
				)
				if (found.found && found.credentialId) {
					yield* legacy(
						'account-secrets.saveAccountSecret.updateCredentialFields',
						() =>
							updateCredentialFields({
								db: input.env.APP_DB,
								orgId,
								credentialId: found.credentialId!,
								update: { placement: requestedPlacement },
								audit: orgAuditWriterFromRequest(input.env, input.user.request),
								ownerOptIn: true,
							}),
					)
				}
			}
			if (setsKeyHosts) {
				yield* legacy(
					'account-secrets.saveAccountSecret.setSecretAllowedHosts',
					() =>
						setSecretAllowedHosts({
							env: input.env,
							audit: orgAuditWriterFromRequest(input.env, input.user.request),
							userId: ownerIdFromCaller({
								request: input.user.request,
								user: input.user.mcpUser,
							}),
							name,
							scope,
							allowedHosts,
							storageContext: getSecretContextForAccountSecret({
								scope,
								packageId,
							}),
						}),
				)
			}
			yield* legacy(
				'account-secrets.saveAccountSecret.setSecretAllowedPackages',
				() =>
					setSecretAllowedPackages({
						env: input.env,
						audit: orgAuditWriterFromRequest(input.env, input.user.request),
						userId: ownerIdFromCaller({
							request: input.user.request,
							user: input.user.mcpUser,
						}),
						name,
						scope,
						allowedPackages,
						storageContext: getSecretContextForAccountSecret({
							scope,
							packageId,
						}),
					}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					const saveError =
						error instanceof Error ? error.message : 'Unable to save secret.'
					if (renamedInPlace && currentSecret) {
						const outcome13 = yield* Effect.gen(function* () {
							yield* legacy(
								'account-secrets.saveAccountSecret.renameSecret',
								() =>
									renameSecret({
										env: input.env,
										audit: null,
										userId: ownerIdFromCaller({
											request: input.user.request,
											user: input.user.mcpUser,
										}),
										scope: currentSecret.scope,
										fromName: name,
										toName: currentSecret.name,
										storageContext:
											getSecretContextForAccountSecret(currentSecret),
									}),
							)
							renamedInPlace = false
						}).pipe(
							Effect.catchCause((cause) =>
								Effect.gen(function* () {
									if (Cause.hasInterrupts(cause))
										return yield* Effect.failCause(cause)
									// Rename stuck at the new name, surface it so the editor can
									// retarget currentId instead of 404ing on the prior casing.
									return {
										value: operationResult(
											{
												ok: false as const,
												error: saveError,
												selectedSecret: { id: nextId, name },
											},
											400,
										),
									}
								}),
							),
						)
						if (outcome13) return { value: outcome13.value }
					}
					return {
						value: operationResult(
							{ ok: false as const, error: saveError },
							400,
						),
					}
				}),
			),
		)
		if (outcome12) return outcome12.value

		if (renamedInPlace && currentSecret?.scope === 'user') {
			const orgId = ownerIdFromCaller({
				request: input.user.request,
				user: input.user.mcpUser,
			})
			const stored = yield* legacy(
				'account-secrets.saveAccountSecret.findSecret',
				() =>
					findSecret({
						env: input.env,
						userId: orgId,
						name,
						scope: currentSecret.scope,
						includeExpired: true,
						storageContext: getSecretContextForAccountSecret(currentSecret),
					}),
			)
			if (stored.credentialId) {
				yield* legacy(
					'account-secrets.saveAccountSecret.recordCredentialAudit',
					() =>
						recordCredentialAudit(
							orgAuditWriterFromRequest(input.env, input.user.request),
							{
								orgId,
								credential: { id: stored.credentialId!, kind: 'secret', name },
								action: credentialAuditActions.renamed,
								details: { previousName: currentSecret.name, fields: ['name'] },
							},
						),
				)
			}
		}

		// Post-commit provider link must not claim the save failed — a create retry
		// with currentId null would 409 on the same name (#3725 / #3698).
		let providerLinkError: string | null = null
		let renameCleanupError: string | null = null
		if (
			(provider?.success || clearProvider) &&
			scope === 'user' &&
			!credential
		) {
			yield* Effect.gen(function* () {
				const stored = yield* legacy(
					'account-secrets.saveAccountSecret.findSecret',
					() =>
						findSecret({
							env: input.env,
							userId: ownerIdFromCaller({
								request: input.user.request,
								user: input.user.mcpUser,
							}),
							name,
							scope,
							includeExpired: true,
							storageContext: getSecretContextForAccountSecret({
								scope,
								packageId,
							}),
						}),
				)
				if (stored.credentialId) {
					yield* legacy(
						'account-secrets.saveAccountSecret.updateCredentialFields',
						() =>
							updateCredentialFields({
								db: input.env.APP_DB,
								orgId: ownerIdFromCaller({
									request: input.user.request,
									user: input.user.mcpUser,
								}),
								credentialId: stored.credentialId!,
								update: { provider: provider?.success ? provider.data : null },
								audit: orgAuditWriterFromRequest(input.env, input.user.request),
							}),
					)
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause))
							return yield* Effect.failCause(cause)
						const error = Cause.squash(cause)
						providerLinkError =
							error instanceof Error
								? error.message
								: 'Secret saved, but linking the credential provider failed.'
					}),
				),
			)
		}

		if (currentSecret && currentSecret.id !== nextId && !renamedInPlace) {
			yield* Effect.gen(function* () {
				yield* legacy('account-secrets.saveAccountSecret.deleteSecret', () =>
					deleteSecret({
						env: input.env,
						audit: orgAuditWriterFromRequest(input.env, input.user.request),
						userId: ownerIdFromCaller({
							request: input.user.request,
							user: input.user.mcpUser,
						}),
						name: currentSecret.name,
						scope: currentSecret.scope,
						storageContext: getSecretContextForAccountSecret(currentSecret),
					}),
				)
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause))
							return yield* Effect.failCause(cause)
						const error = Cause.squash(cause)
						// New secret is already saved; leaving the prior name is recoverable.
						renameCleanupError =
							error instanceof Error
								? error.message
								: 'Secret saved under the new name, but removing the previous secret failed.'
					}),
				),
			)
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
			allowedHosts,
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
			ok: true as const,
			selectedSecret,
			...(providerLinkError ? { providerLinkError } : {}),
			...(renameCleanupError ? { renameCleanupError } : {}),
		})
	},
)

export const deleteAccountSecret = Effect.fn(
	'account-secrets.deleteAccountSecret',
)(function* (input: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: { currentId: string }
}) {
	const currentId = input.fields.currentId?.trim() || null
	if (!currentId) {
		return operationResult(
			{ ok: false as const, error: 'Secret id is required.' as const },
			400,
		)
	}

	const secret = parseAccountSecretId(currentId)
	// Authorization trims names, so a padded id must not reach the exact-name write.
	if (
		!secret ||
		secret.scope === 'session' ||
		secret.name !== secret.name.trim()
	) {
		return operationResult(
			{ ok: false as const, error: 'Invalid secret id.' as const },
			400,
		)
	}

	const refused = yield* refuseUnauthorized(() =>
		legacy('account-secrets.deleteAccountSecret.authorizeSecret', () =>
			authorizeSecret(websiteSecretAuthorization(input), 'secret:delete', {
				name: secret.name,
				scope: secret.scope,
				storageContext: getSecretContextForAccountSecret(secret),
			}),
		),
	)
	if (refused) return refused

	const deleted = yield* legacy(
		'account-secrets.deleteAccountSecret.deleteSecret',
		() =>
			deleteSecret({
				env: input.env,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				name: secret.name,
				scope: secret.scope,
				storageContext: getSecretContextForAccountSecret(secret),
			}),
	)
	if (!deleted) {
		return operationResult(
			{ ok: false as const, error: 'Secret not found.' as const },
			404,
		)
	}

	return operationResult({
		ok: true as const,
		deleted: true,
		secretId: currentId,
	})
})

export const disconnectAccountSecret = Effect.fn(
	'account-secrets.disconnectAccountSecret',
)(function* (input: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	fields: { currentId: string }
}) {
	const currentId = input.fields.currentId?.trim() || null
	if (!currentId) {
		return operationResult(
			{ ok: false as const, error: 'Secret id is required.' as const },
			400,
		)
	}

	const secret = parseAccountSecretId(currentId)
	// Authorization trims names, so a padded id must not reach the exact-name write.
	if (
		!secret ||
		secret.scope === 'session' ||
		secret.name !== secret.name.trim()
	) {
		return operationResult(
			{ ok: false as const, error: 'Invalid secret id.' as const },
			400,
		)
	}

	const refused = yield* refuseUnauthorized(() =>
		legacy('account-secrets.disconnectAccountSecret.authorizeSecret', () =>
			authorizeSecret(websiteSecretAuthorization(input), 'secret:write', {
				name: secret.name,
				scope: secret.scope,
				storageContext: getSecretContextForAccountSecret(secret),
			}),
		),
	)
	if (refused) return refused

	const disconnected = yield* legacy(
		'account-secrets.disconnectAccountSecret.disconnectSecret',
		() =>
			disconnectSecret({
				env: input.env,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				name: secret.name,
				scope: secret.scope,
				storageContext: getSecretContextForAccountSecret(secret),
			}),
	)
	if (!disconnected) {
		return operationResult(
			{ ok: false as const, error: 'Secret not found.' as const },
			404,
		)
	}

	return operationResult({
		ok: true as const,
		disconnected: true,
		secretId: currentId,
	})
})

const readOptionalExpiresAt = Effect.fn(
	'account-secrets.readOptionalExpiresAt',
)(function* (body: object) {
	if (!Object.hasOwn(body, 'expiresAt')) return undefined
	const value = (body as Record<string, unknown>).expiresAt
	if (value == null) return null
	if (typeof value !== 'string') return false
	return yield* Effect.try(() => normalizeSecretExpiresAt(value)).pipe(
		Effect.catch(() => Effect.succeed(false as const)),
	)
})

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
