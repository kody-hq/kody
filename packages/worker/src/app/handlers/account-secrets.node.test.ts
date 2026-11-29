import * as Effect from 'effect/Effect'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type * as authenticatedUserModule from '#app/authenticated-user.ts'
import type * as AllowedHosts from '#mcp/secrets/allowed-hosts.ts'
import type * as HostApproval from '#mcp/secrets/host-approval.ts'
import type * as secretsService from '#mcp/secrets/service.ts'
import type * as CredentialFields from '#worker/credentials/credential-fields.ts'
import type * as IntegrationsCredentials from '#worker/integrations/credentials.ts'
import type * as packageSubscriptions from '#worker/integrations/package-subscriptions.ts'
import type * as platformApps from '#worker/integrations/platform-apps.ts'
import type * as IntegrationsRepo from '#worker/integrations/repo.ts'
import type * as IntegrationsService from '#worker/integrations/service.ts'
import type * as packageRepo from '#worker/package-registry/repo.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { generateKeyPairSync } from 'node:crypto'
import { expect, test, vi } from 'vitest'
const mockModule = vi.hoisted(() => ({
	readAuthenticatedAppUser: vi.fn<
		typeof authenticatedUserModule.readAuthenticatedAppUser
	>(() =>
		Effect.succeed({
			sessionUserId: '42',
			userId: 42,
			username: 'test-user',
			email: 'user@example.com',
			emailVerified: true,
			emailVerificationDelivery: null,
			displayName: 'user',
			roles: ['user'],
			permissions: [],
			artifactOwnerIds: [],
			mcpUser: {
				userId: personIdFromStored('stable-user-1'),
				email: 'user@example.com',
				displayName: 'user',
			},
			request: sessionRequestContext('stable-user-1'),
		}),
	),
	readAuthSessionResult: () =>
		Effect.tryPromise({
			try: async () => ({ session: null, setCookie: null }),
			catch: (error) => error as never,
		}),
	saveSecret: vi.fn<typeof secretsService.saveSecret>(() =>
		Effect.succeed({
			name: 'githubAccessToken',
			scope: 'user',
			description: '',
			packageId: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
			disconnected: false,
			createdAt: new Date(0).toISOString(),
			updatedAt: new Date(0).toISOString(),
			expiresAt: null,
			ttlMs: null,
		}),
	),
	setSecretAllowedHosts: vi.fn<typeof secretsService.setSecretAllowedHosts>(
		(input) =>
			Effect.succeed({
				name: input.name,
				scope: input.scope,
				description: '',
				packageId: null,
				allowedHosts: input.allowedHosts,
				allowedPackages: [],
				placement: null,
				disconnected: false,
				createdAt: new Date(0).toISOString(),
				updatedAt: new Date(0).toISOString(),
				expiresAt: null,
				ttlMs: null,
			}),
	),
	setSecretsAllowedHosts: vi.fn<typeof secretsService.setSecretsAllowedHosts>(
		(input) =>
			Effect.succeed(
				input.updates.map((update) => ({
					name: update.name,
					scope: input.scope,
					description: '',
					packageId: null,
					allowedHosts: update.allowedHosts,
					allowedPackages: [],
					placement: null,
					disconnected: false,
					createdAt: new Date(0).toISOString(),
					updatedAt: new Date(0).toISOString(),
					expiresAt: null,
					ttlMs: null,
				})),
			),
	),
	buildSecretHostApprovalUrl: vi.fn<
		typeof HostApproval.buildSecretHostApprovalUrl
	>(
		(input: { name: string; requestedHost: string }) =>
			`https://example.com/account/secrets/user/${input.name}?allowed-host=${input.requestedHost}`,
	),
	listSavedPackagesByUserId: vi.fn<
		typeof packageRepo.listSavedPackagesByUserId
	>(() => Effect.succeed([])),
	listSecrets: vi.fn<typeof secretsService.listSecrets>(() =>
		Effect.succeed([]),
	),
	listPackageSecretsByPackageIds: vi.fn<
		typeof secretsService.listPackageSecretsByPackageIds
	>(() => Effect.succeed(new Map())),
	resolveSecret: vi.fn<typeof secretsService.resolveSecret>(() =>
		Effect.succeed({
			credentialId: null,
			found: false,
			value: null,
			scope: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
			placementOrigin: null,
		}),
	),
	deleteSecret: vi.fn<typeof secretsService.deleteSecret>(() =>
		Effect.succeed(false),
	),
	renameSecret: vi.fn<typeof secretsService.renameSecret>((input) =>
		Effect.succeed({
			name: input.toName,
			scope: input.scope,
			description: '',
			packageId: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
			disconnected: false,
			createdAt: new Date(0).toISOString(),
			updatedAt: new Date(0).toISOString(),
			expiresAt: null,
			ttlMs: null,
		}),
	),
	findSecret: vi.fn<typeof secretsService.findSecret>(() =>
		Effect.succeed({
			found: true,
			credentialId: 'cred-saved',
			scope: 'user',
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
			placementOrigin: null,
		}),
	),
	updateCredentialFields: vi.fn<typeof CredentialFields.updateCredentialFields>(
		() => Effect.succeed({} as never),
	),
	readStoredCredentialPlacement: vi.fn<
		typeof CredentialFields.readStoredCredentialPlacement
	>(() => Effect.succeed(null)),
	setSecretAllowedPackages: vi.fn<
		typeof secretsService.setSecretAllowedPackages
	>((input) =>
		Effect.succeed({
			name: input.name,
			scope: input.scope,
			description: '',
			packageId: null,
			allowedHosts: [],
			allowedPackages: input.allowedPackages,
			placement: null,
			disconnected: false,
			createdAt: new Date(0).toISOString(),
			updatedAt: new Date(0).toISOString(),
			expiresAt: null,
			ttlMs: null,
		}),
	),
	setSecretsAllowedPackages: vi.fn<
		typeof secretsService.setSecretsAllowedPackages
	>((input) =>
		Effect.succeed(
			input.updates.map((update) => ({
				name: update.name,
				scope: input.scope,
				description: '',
				packageId: null,
				allowedHosts: [],
				allowedPackages: update.allowedPackages,
				placement: null,
				disconnected: false,
				createdAt: new Date(0).toISOString(),
				updatedAt: new Date(0).toISOString(),
				expiresAt: null,
				ttlMs: null,
			})),
		),
	),
	upsertIntegration: vi.fn<typeof IntegrationsService.upsertIntegration>(
		(input) =>
			Effect.succeed({
				...input.config,
				name: String(input.config.name).toLowerCase(),
			}),
	),
	upsertOauthAppWithoutConnection: vi.fn<
		typeof IntegrationsService.upsertOauthAppWithoutConnection
	>((input) =>
		Effect.succeed({
			userId: ownerIdFromStored('stable-user-1'),
			slug: String(input.config.name).toLowerCase().replace(/\s+/g, '-'),
			provider:
				String(input.config.name)
					.toLowerCase()
					.replace(/\s+/g, '-')
					.split('-')[0] ?? '',
			label: null,
			clientId: input.config.clientId,
			hasClientSecret: false,
			tokenUrl: input.config.tokenUrl,
			authorizeUrl: null,
			deviceAuthorizationUrl: null,
			apiBaseUrl: input.config.apiBaseUrl ?? null,
			flow: input.config.flow,
			usePkce: input.config.usePkce ?? null,
			tokenExchangeStyle: input.config.tokenExchangeStyle ?? null,
			scopeSeparator: null,
			extraAuthorizeParams: {},
			createdAt: new Date(0).toISOString(),
			updatedAt: new Date(0).toISOString(),
		}),
	),
	getAvailablePlatformApp: vi.fn<
		typeof IntegrationsService.getAvailablePlatformApp
	>(() => Effect.succeed(null)),
	upsertPlatformIntegration: vi.fn<
		typeof IntegrationsService.upsertPlatformIntegration
	>((input) =>
		Effect.succeed({
			name: String(input.name ?? input.platformAppSlug).toLowerCase(),
			tokenUrl: 'https://example.com/oauth/token',
			flow: 'confidential',
			clientId: 'platform-client-id',
			platform: true,
		}),
	),
	getPlatformOauthAppClientSecret: vi.fn<
		typeof platformApps.getPlatformOauthAppClientSecret
	>(() => Effect.succeed(null)),
	dispatchIntegrationAuthSucceededSubscriptionEvents: vi.fn<
		typeof packageSubscriptions.dispatchIntegrationAuthSucceededSubscriptionEvents
	>(() => Effect.succeed([])),
	persistIntegrationTokens: vi.fn<
		typeof IntegrationsCredentials.persistIntegrationTokens
	>(() => Effect.succeed(undefined)),
	persistUserOauthAppClientSecret: vi.fn<
		typeof IntegrationsCredentials.persistUserOauthAppClientSecret
	>(() => Effect.succeed(undefined)),
	resolveUserOauthAppClientSecret: vi.fn<
		typeof IntegrationsCredentials.resolveUserOauthAppClientSecret
	>(() => Effect.succeed(null)),
	getOauthApp: vi.fn<typeof IntegrationsService.getOauthApp>(() =>
		Effect.succeed(null),
	),
	findOauthAppForProviderSetup: vi.fn<
		typeof IntegrationsService.findOauthAppForProviderSetup
	>(() => Effect.succeed(null)),
	getJoinedIntegration: vi.fn<typeof IntegrationsService.getJoinedIntegration>(
		(input) =>
			Effect.sync(() => {
				const name = String(input.name).toLowerCase()
				return {
					lane: 'user',
					app: {
						userId: ownerIdFromStored('stable-user-1'),
						slug: name,
						provider: name,
						label: null,
						clientId: `${name}-client-id`,
						hasClientSecret: false,
						tokenUrl: 'https://example.com/oauth/token',
						authorizeUrl: null,
						deviceAuthorizationUrl: null,
						apiBaseUrl: null,
						flow: 'pkce',
						usePkce: null,
						tokenExchangeStyle: null,
						scopeSeparator: null,
						extraAuthorizeParams: {},
						createdAt: new Date(0).toISOString(),
						updatedAt: new Date(0).toISOString(),
					},
					connection: {
						userId: ownerIdFromStored('stable-user-1'),
						credentialId: 'cred-integration',
						name,
						appSlug: name,
						platformAppSlug: null,
						accountLabel: null,
						description: '',
						scopes: [],
						requiredHosts: [],
						usageMode: 'any',
						allowedPackageIds: [],
						connectedAt: null,
						tokenRefreshedAt: null,
						createdAt: new Date(0).toISOString(),
						updatedAt: new Date(0).toISOString(),
					},
				}
			}),
	),
}))

const signingKeyPem = generateKeyPairSync('ec', {
	namedCurve: 'prime256v1',
}).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: mockModule.readAuthenticatedAppUser,
}))

vi.mock('#app/auth-session.ts', () => ({
	readAuthSessionResult: () => mockModule.readAuthSessionResult(),
}))

vi.mock('#app/auth-redirect.ts', () => ({
	redirectToLogin: () => new Response(null, { status: 302 }),
}))

vi.mock('#mcp/secrets/allowed-hosts.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof AllowedHosts>()
	return {
		normalizeAllowedHosts: actual.normalizeAllowedHosts,
		normalizeHost: actual.normalizeHost,
	}
})

vi.mock('#mcp/secrets/host-approval.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof HostApproval>()
	return {
		...actual,
		buildSecretHostApprovalUrl: mockModule.buildSecretHostApprovalUrl,
	}
})

vi.mock('#mcp/secrets/service.ts', () => ({
	saveSecret: mockModule.saveSecret,
	setSecretAllowedHosts: mockModule.setSecretAllowedHosts,
	setSecretsAllowedHosts: mockModule.setSecretsAllowedHosts,
	listSecrets: mockModule.listSecrets,
	listPackageSecretsByPackageIds: mockModule.listPackageSecretsByPackageIds,
	resolveSecret: mockModule.resolveSecret,
	deleteSecret: mockModule.deleteSecret,
	renameSecret: mockModule.renameSecret,
	findSecret: mockModule.findSecret,
	setSecretAllowedPackages: mockModule.setSecretAllowedPackages,
	setSecretsAllowedPackages: mockModule.setSecretsAllowedPackages,
}))

vi.mock('#worker/credentials/credential-fields.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof CredentialFields>()
	return {
		...actual,
		updateCredentialFields: mockModule.updateCredentialFields,
		readStoredCredentialPlacement: mockModule.readStoredCredentialPlacement,
	}
})

vi.mock('#worker/orgs/org-audit.ts', () => ({
	orgAuditWriterFromRequest: () => ({ audit: 'writer' }),
	recordOrgAuditEvent: () =>
		Effect.tryPromise({
			try: async () => {},
			catch: (error) => error as never,
		}),
}))

vi.mock('#worker/integrations/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof IntegrationsService>()
	return {
		upsertIntegration: mockModule.upsertIntegration,
		upsertOauthAppWithoutConnection: mockModule.upsertOauthAppWithoutConnection,
		getAvailablePlatformApp: mockModule.getAvailablePlatformApp,
		upsertPlatformIntegration: mockModule.upsertPlatformIntegration,
		getJoinedIntegration: mockModule.getJoinedIntegration,
		getOauthApp: mockModule.getOauthApp,
		findOauthAppForProviderSetup: mockModule.findOauthAppForProviderSetup,
		findOauthAppReusedByConfig: () =>
			Effect.tryPromise({
				try: async () => null,
				catch: (error) => error as never,
			}),
		// Real scope validation so handler ordering tests exercise the actual
		// allowlist semantics.
		assertScopesAllowedForPlatformApp: actual.assertScopesAllowedForPlatformApp,
	}
})

vi.mock('#worker/integrations/package-subscriptions.ts', () => ({
	dispatchIntegrationAuthSucceededSubscriptionEvents:
		mockModule.dispatchIntegrationAuthSucceededSubscriptionEvents,
	dispatchIntegrationAuthFailedSubscriptionEvents: vi.fn(() =>
		Effect.tryPromise({
			try: async () => [],
			catch: (error) => error as never,
		}),
	),
	integrationAuthFailedTopic: 'integration.auth.failed',
	integrationAuthSucceededTopic: 'integration.auth.succeeded',
}))

vi.mock('#worker/integrations/platform-apps.ts', () => ({
	getPlatformOauthAppClientSecret: mockModule.getPlatformOauthAppClientSecret,
}))

vi.mock('#worker/integrations/credentials.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof IntegrationsCredentials>()
	return {
		...actual,
		persistIntegrationTokens: mockModule.persistIntegrationTokens,
		persistUserOauthAppClientSecret: mockModule.persistUserOauthAppClientSecret,
		resolveUserOauthAppClientSecret: mockModule.resolveUserOauthAppClientSecret,
	}
})

vi.mock('#worker/integrations/repo.ts', async (importOriginal) => ({
	...(await importOriginal<typeof IntegrationsRepo>()),
	listOauthAppsByTokenEndpoint: () =>
		Effect.tryPromise({
			try: async () => [],
			catch: (error) => error as never,
		}),
	recordIntegrationGrantedScopes: () =>
		Effect.tryPromise({
			try: async () => {},
			catch: (error) => error as never,
		}),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	listSavedPackagesByUserId: mockModule.listSavedPackagesByUserId,
}))

const { testAccountSecretsApiHandler } =
	await import('./account-secrets.test-support.ts')

const secretsUrl = 'https://example.com/account/secrets.json'
const epoch = new Date(0).toISOString()
const userStorage = { sessionId: null, appId: null, packageId: null }

function createHandler() {
	const { execute } = testAccountSecretsApiHandler({
		APP_DB: {} as D1Database,
		COOKIE_SECRET: 'secret',
	} as Env)
	return (request: Request) => execute({ request, params: {} } as never)
}

function getRequest(search: string) {
	return new Request(`${secretsUrl}${search}`, { method: 'GET' })
}

function postRequest(body: Record<string, unknown>, search = '') {
	return new Request(`${secretsUrl}${search}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	})
}

function makeSecret(name: string, overrides: Record<string, unknown> = {}) {
	return {
		credentialId: `cred-${name}`,
		name,
		scope: 'user' as const,
		description: '',
		packageId: null,
		allowedHosts: [] as Array<string>,
		allowedPackages: [] as Array<string>,
		placement: null,
		disconnected: false,
		createdAt: epoch,
		updatedAt: epoch,
		expiresAt: null,
		ttlMs: null,
		...overrides,
	}
}

function mockSecretsListing(secrets: Array<unknown>) {
	mockModule.listSecrets.mockReturnValue(Effect.succeed(secrets as never))
	mockModule.listSavedPackagesByUserId.mockReturnValue(Effect.succeed([]))
	mockModule.listPackageSecretsByPackageIds.mockReturnValue(
		Effect.succeed(new Map()),
	)
}

test('save_oauth_app refuses a missing token URL, an unsafe token URL, or a missing client id', async () => {
	const call = createHandler()
	const valid = {
		action: 'save_oauth_app',
		provider: 'GitHub',
		authorizeUrl: 'https://github.com/login/oauth/authorize',
		tokenUrl: 'https://github.com/login/oauth/access_token',
		flow: 'pkce',
		clientId: 'github-client-id-value',
	}
	for (const [fields, error] of [
		[{ tokenUrl: '' }, 'Token URL is required.'],
		[{ tokenUrl: 'http://169.254.169.254/token' }, expect.any(String)],
		[{ clientId: '  ' }, 'Client ID is required.'],
	] as const) {
		const response = await call(postRequest({ ...valid, ...fields }))
		expect(response.status).toBe(400)
		expect(response.data).toEqual({ ok: false, error })
	}
	expect(mockModule.upsertOauthAppWithoutConnection).not.toHaveBeenCalled()
})

test('save_oauth_app persists the app (client id + endpoints) before authorize redirect', async () => {
	const call = createHandler()

	const response = await call(
		postRequest({
			action: 'save_oauth_app',
			provider: 'GitHub',
			authorizeUrl: 'https://github.com/login/oauth/authorize',
			tokenUrl: 'https://github.com/login/oauth/access_token',
			apiBaseUrl: 'https://api.github.com',
			flow: 'pkce',
			usePkce: true,
			clientId: 'github-client-id-value',
			scopeSeparator: ' ',
			extraAuthorizeParams: { prompt: 'consent' },
		}),
	)

	expect(response.status).toBe(200)
	expect(response.data).toMatchObject({
		ok: true,
		app: {
			slug: 'github',
			clientId: 'github-client-id-value',
			tokenUrl: 'https://github.com/login/oauth/access_token',
			flow: 'pkce',
		},
	})
	expect(mockModule.upsertOauthAppWithoutConnection).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('stable-user-1'),
			config: expect.objectContaining({
				name: 'GitHub',
				clientId: 'github-client-id-value',
				tokenUrl: 'https://github.com/login/oauth/access_token',
				apiBaseUrl: 'https://api.github.com',
				flow: 'pkce',
				usePkce: true,
				authorization: {
					authorizeUrl: 'https://github.com/login/oauth/authorize',
					scopes: [],
					scopeSeparator: ' ',
					extraAuthorizeParams: { prompt: 'consent' },
				},
			}),
		}),
	)
	expect(mockModule.upsertIntegration).not.toHaveBeenCalled()
	expect(mockModule.saveSecret).not.toHaveBeenCalled()

	const slackResponse = await call(
		postRequest({
			action: 'save_oauth_app',
			provider: 'slack',
			authorizeUrl: 'https://slack.com/oauth/v2/authorize',
			tokenUrl: 'https://slack.com/api/oauth.v2.access',
			apiBaseUrl: 'https://slack.com/api',
			flow: 'confidential',
			clientId: 'slack-client-id',
			clientSecret: 'slack-client-secret',
		}),
	)

	expect(slackResponse.status).toBe(200)
	expect(mockModule.persistUserOauthAppClientSecret).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('stable-user-1'),
			slug: 'slack',
			value: 'slack-client-secret',
		}),
	)
	expect(mockModule.deleteSecret).not.toHaveBeenCalled()
})

test('connect oauth saves tokens via the secret store and persists app+connection through the integrations service', async () => {
	const call = createHandler()

	const githubResponse = await call(
		postRequest({
			action: 'connect_oauth',
			provider: 'GitHub',
			authorizeUrl: 'https://github.com/login/oauth/authorize',
			tokenUrl: 'https://github.com/login/oauth/access_token',
			apiBaseUrl: 'https://api.github.com',
			scopes: ['repo', 'read:user'],
			scopeSeparator: ' ',
			extraAuthorizeParams: { prompt: 'consent' },
			flow: 'pkce',
			clientId: 'github-client-id-value',
			accessTokenSecretName: 'githubAccessToken',
			refreshTokenSecretName: 'githubRefreshToken',
			allowedHosts: ['api.github.com'],
			tokenPayload: {
				access_token: 'access-token',
				refresh_token: 'refresh-token',
			},
		}),
	)

	expect(githubResponse.status).toBe(200)
	expect(githubResponse.data).toMatchObject({
		ok: true,
		accessTokenSaved: true,
		refreshTokenSaved: true,
		allowedHosts: ['api.github.com', 'github.com'],
		integrationName: 'github',
		nextSteps: expect.objectContaining({
			service: 'github',
			connectionName: 'github',
		}),
	})
	expect(mockModule.buildSecretHostApprovalUrl).not.toHaveBeenCalled()
	expect(mockModule.setSecretAllowedHosts).not.toHaveBeenCalled()
	expect(mockModule.saveSecret).not.toHaveBeenCalled()
	expect(mockModule.persistIntegrationTokens).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('stable-user-1'),
			name: 'github',
			accessToken: 'access-token',
			refreshToken: 'refresh-token',
			refreshPolicy: 'required',
		}),
	)
	expect(mockModule.upsertIntegration).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('stable-user-1'),
			config: expect.objectContaining({
				name: 'github',
				tokenUrl: 'https://github.com/login/oauth/access_token',
				apiBaseUrl: 'https://api.github.com',
				flow: 'pkce',
				clientId: 'github-client-id-value',
				requiredHosts: ['api.github.com', 'github.com'],
				authorization: {
					authorizeUrl: 'https://github.com/login/oauth/authorize',
					scopes: ['repo', 'read:user'],
					scopeSeparator: null,
					extraAuthorizeParams: { prompt: 'consent' },
				},
			}),
		}),
	)
	expect(
		mockModule.dispatchIntegrationAuthSucceededSubscriptionEvents,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('stable-user-1'),
			source: 'oauth_connect',
			integration: expect.objectContaining({ name: 'github', lane: 'user' }),
		}),
	)

	mockModule.upsertIntegration.mockClear()
	const spotifyConnect = {
		action: 'connect_oauth',
		provider: 'spotify',
		authorizeUrl: 'https://accounts.spotify.com/authorize',
		tokenUrl: 'https://accounts.spotify.com/api/token',
		apiBaseUrl: 'https://api.spotify.com/v1',
		flow: 'pkce',
		clientId: 'spotify-client-id-value',
		accessTokenSecretName: 'spotifyAccessToken',
		refreshTokenSecretName: 'spotifyRefreshToken',
		allowedHosts: ['api.spotify.com'],
	}
	const spotifyResponse = await call(
		postRequest({
			...spotifyConnect,
			scopes: ['user-read-playback-state', 'playlist-modify-private'],
			scopeSeparator: ' ',
			extraAuthorizeParams: { show_dialog: 'true' },
			tokenPayload: {
				access_token: 'newly-scoped-access-token',
				scope: 'user-read-playback-state playlist-modify-private',
			},
		}),
	)

	expect(spotifyResponse.status).toBe(200)
	expect(spotifyResponse.data).toMatchObject({
		ok: true,
		accessTokenSaved: true,
		refreshTokenSaved: false,
		integrationName: 'spotify',
	})
	expect(mockModule.upsertIntegration).toHaveBeenCalledWith(
		expect.objectContaining({
			config: expect.objectContaining({
				name: 'spotify',
				clientId: 'spotify-client-id-value',
			}),
		}),
	)
	expect(mockModule.persistIntegrationTokens).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('stable-user-1'),
			name: 'spotify',
			accessToken: 'newly-scoped-access-token',
			refreshPolicy: 'not_applicable',
		}),
	)

	const spotifyHosts = ['api.spotify.com', 'accounts.spotify.com']
	mockModule.listSecrets.mockReturnValueOnce(
		Effect.succeed([
			makeSecret('spotifyAccessToken', { allowedHosts: spotifyHosts }),
			makeSecret('spotifyRefreshToken', { allowedHosts: spotifyHosts }),
		] as never),
	)
	mockModule.upsertIntegration.mockClear()
	const spotifyReconnect = await call(
		postRequest({
			...spotifyConnect,
			scopes: ['user-read-playback-state'],
			tokenPayload: { access_token: 'rotated-access-token', expires_in: 3600 },
		}),
	)
	expect(spotifyReconnect.status).toBe(200)
	expect(mockModule.upsertIntegration).toHaveBeenCalledWith(
		expect.objectContaining({
			config: expect.objectContaining({ name: 'spotify' }),
		}),
	)
	expect(mockModule.persistIntegrationTokens).toHaveBeenCalledWith(
		expect.objectContaining({
			name: 'spotify',
			accessToken: 'rotated-access-token',
			refreshPolicy: 'required',
		}),
	)

	const teslaHosts = [
		'auth.tesla.com',
		'fleet-api.prd.na.vn.cloud.tesla.com',
		'fleet-auth.prd.vn.cloud.tesla.com',
	]
	mockModule.listSecrets.mockReturnValueOnce(
		Effect.succeed([
			makeSecret('teslaAccessToken', { allowedHosts: teslaHosts }),
			makeSecret('teslaRefreshToken', { allowedHosts: teslaHosts }),
		] as never),
	)

	const teslaResponse = await call(
		postRequest({
			action: 'connect_oauth',
			provider: 'Tesla',
			tokenUrl: 'https://auth.tesla.com/oauth2/v3/token',
			apiBaseUrl: 'https://fleet-api.prd.na.vn.cloud.tesla.com',
			flow: 'pkce',
			clientId: 'tesla-client-id-value',
			accessTokenSecretName: 'teslaAccessToken',
			refreshTokenSecretName: 'teslaRefreshToken',
			allowedHosts: teslaHosts.slice(1),
			tokenPayload: {
				access_token: 'access-token',
				refresh_token: 'refresh-token',
			},
		}),
	)

	expect(teslaResponse.status).toBe(200)
	const teslaPayload = teslaResponse.data as {
		allowedHosts: Array<string>
	}
	expect(teslaPayload).toMatchObject({
		ok: true,
		accessTokenSaved: true,
		refreshTokenSaved: true,
		integrationName: 'tesla',
	})
	expect(teslaPayload.allowedHosts).toEqual(expect.arrayContaining(teslaHosts))
})

test('connect oauth rejects invalid authorization metadata', async () => {
	await expect(
		createHandler()(
			postRequest({
				action: 'connect_oauth',
				provider: 'GitHub',
				authorizeUrl: 'ftp://github.com/login/oauth/authorize',
				tokenUrl: 'https://github.com/login/oauth/access_token',
				apiBaseUrl: 'https://api.github.com',
				scopes: ['repo'],
				flow: 'pkce',
				clientId: 'github-client-id-value',
				accessTokenSecretName: 'githubAccessToken',
				refreshTokenSecretName: 'githubRefreshToken',
				allowedHosts: ['api.github.com'],
				tokenPayload: {
					access_token: 'access-token',
					refresh_token: 'refresh-token',
				},
			}),
		),
	).rejects.toThrow('OAuth integration configuration is invalid.')
	expect(mockModule.upsertIntegration).not.toHaveBeenCalled()
})

test('account secrets API loads selected secret values and deletes the selected user secret', async () => {
	mockModule.listSecrets.mockReturnValueOnce(
		Effect.succeed([
			makeSecret('myApiKey', { description: 'API key' }),
		] as never),
	)
	mockModule.listSavedPackagesByUserId.mockReturnValueOnce(Effect.succeed([]))
	mockModule.listPackageSecretsByPackageIds.mockReturnValueOnce(
		Effect.succeed(new Map()),
	)
	mockModule.resolveSecret.mockReturnValueOnce(
		Effect.succeed({
			found: true,
			value: 'seeded-secret-value',
		} as never),
	)

	const call = createHandler()
	const getResponse = await call(getRequest('?selected=user::::myApiKey'))

	expect(getResponse.status).toBe(200)
	const getPayload = getResponse.data as {
		ok: boolean
		selectedSecret: unknown
	}
	expect(getPayload.ok).toBe(true)
	expect(getPayload.selectedSecret).toMatchObject({
		name: 'myApiKey',
		description: 'API key',
		value: 'seeded-secret-value',
	})
	expect(mockModule.resolveSecret).toHaveBeenCalledWith(
		expect.objectContaining({
			name: 'myApiKey',
			scope: 'user',
			storageContext: userStorage,
		}),
	)

	mockModule.deleteSecret.mockReturnValueOnce(Effect.succeed(true))
	mockModule.listSavedPackagesByUserId.mockReturnValueOnce(Effect.succeed([]))
	mockModule.listSecrets.mockReturnValueOnce(Effect.succeed([]))
	mockModule.listPackageSecretsByPackageIds.mockReturnValueOnce(
		Effect.succeed(new Map()),
	)

	const deleteResponse = await call(
		postRequest({ action: 'delete', currentId: 'user::::myApiKey' }),
	)

	expect(deleteResponse.status).toBe(200)
	expect(deleteResponse.data).toMatchObject({
		ok: true,
		deleted: true,
		secretId: 'user::::myApiKey',
	})
	expect(mockModule.deleteSecret).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('stable-user-1'),
			name: 'myApiKey',
			scope: 'user',
			storageContext: userStorage,
		}),
	)
})

test('account secrets save returns the new secret after a successful write', async () => {
	mockModule.listSavedPackagesByUserId.mockReturnValue(Effect.succeed([]))
	mockModule.listPackageSecretsByPackageIds.mockReturnValue(
		Effect.succeed(new Map()),
	)
	mockModule.listSecrets
		.mockReturnValueOnce(Effect.succeed([]))
		.mockReturnValueOnce(Effect.succeed([makeSecret('newApiKey')]))
	mockModule.resolveSecret.mockReturnValueOnce(
		Effect.succeed({
			found: true,
			value: 'fresh-secret',
		} as never),
	)

	const call = createHandler()
	const response = await call(
		postRequest({
			action: 'save',
			name: 'newApiKey',
			scope: 'user',
			value: 'fresh-secret',
			description: 'API key',
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
		}),
	)

	expect(response.status).toBe(200)
	expect(response.data).toMatchObject({
		ok: true,
		selectedSecret: {
			id: 'user::::newApiKey',
			name: 'newApiKey',
			value: 'fresh-secret',
		},
	})
	expect(mockModule.saveSecret).toHaveBeenCalledWith(
		expect.objectContaining({
			name: 'newApiKey',
			value: 'fresh-secret',
			scope: 'user',
		}),
	)
})

test('account secrets save sets the provider from a creation link on org Keys only', async () => {
	mockSecretsListing([])
	const call = createHandler()
	const save = (body: Record<string, unknown>) =>
		call(
			postRequest({
				action: 'save',
				name: 'resend',
				value: 'fresh-secret',
				allowedHosts: [],
				allowedPackages: [],
				placement: null,
				...body,
			}),
		)

	mockModule.updateCredentialFields.mockReturnValueOnce(
		Effect.fail(new Error('credential provider update failed')),
	)
	const linkFailed = await save({ scope: 'user', provider: 'resend' })
	expect(linkFailed.status).toBe(200)
	expect(linkFailed.data).toMatchObject({
		ok: true,
		providerLinkError: 'credential provider update failed',
	})

	expect(mockModule.listSecrets).toHaveBeenCalledOnce()

	mockModule.updateCredentialFields.mockClear()
	expect((await save({ scope: 'user', provider: 'resend' })).status).toBe(200)
	expect(mockModule.findSecret).toHaveBeenCalledWith(
		expect.objectContaining({ name: 'resend', scope: 'user' }),
	)
	expect(mockModule.updateCredentialFields).toHaveBeenCalledWith(
		expect.objectContaining({
			credentialId: 'cred-saved',
			update: { provider: 'resend' },
			audit: { audit: 'writer' },
		}),
	)

	mockModule.updateCredentialFields.mockClear()
	expect((await save({ scope: 'user', provider: '' })).status).toBe(200)
	expect(mockModule.updateCredentialFields).toHaveBeenCalledWith(
		expect.objectContaining({ update: { provider: null } }),
	)

	mockModule.updateCredentialFields.mockClear()
	expect((await save({ scope: 'user' })).status).toBe(200)
	expect((await save({ scope: 'user', provider: null })).status).toBe(200)
	expect(mockModule.updateCredentialFields).not.toHaveBeenCalled()
	mockModule.listSavedPackagesByUserId.mockReturnValueOnce(
		Effect.succeed([
			{
				id: 'pkg-1',
				userId: ownerIdFromStored('stable-user-1'),
				name: '@kentcdodds/mailer',
				kodyId: 'mailer',
				description: '',
				tags: [],
				searchText: null,
				sourceId: 'source-1',
				hasApp: false,
				hidden: false,
				isPrivate: false,
				isInternetVisible: false,
				createdAt: epoch,
				updatedAt: epoch,
			},
		] as never),
	)
	expect(
		(await save({ scope: 'package', packageId: 'pkg-1', provider: 'resend' }))
			.status,
	).toBe(200)
	expect(mockModule.updateCredentialFields).not.toHaveBeenCalled()

	const invalid = await save({ scope: 'user', provider: 'Not A Slug' })
	expect(invalid.status).toBe(400)
	expect(invalid.data).toMatchObject({
		ok: false,
		error: expect.stringContaining('A provider is a slug'),
	})
	expect(mockModule.updateCredentialFields).not.toHaveBeenCalled()
})

test('account secrets save stores url, login, and signing credentials with their hosts', async () => {
	mockSecretsListing([])
	const call = createHandler()
	const save = (body: Record<string, unknown>) =>
		call(
			postRequest({
				action: 'save',
				name: 'webhook',
				scope: 'user',
				allowedHosts: [],
				allowedPackages: [],
				placement: null,
				...body,
			}),
		)
	const savedCredential = () =>
		mockModule.saveSecret.mock.lastCall?.[0].credential ?? null

	mockModule.saveSecret.mockClear()
	mockModule.setSecretAllowedHosts.mockClear()
	expect(
		(
			await save({
				kind: 'url',
				hosts: ['Hooks.Example.com'],
				value: 'https://hooks.example.com/abc',
				provider: 'slack',
			})
		).status,
	).toBe(200)
	expect(savedCredential()).toMatchObject({
		kind: 'url',
		allowedHosts: ['hooks.example.com'],
		configJson: null,
		provider: 'slack',
	})
	expect(mockModule.setSecretAllowedHosts).not.toHaveBeenCalled()
	expect(mockModule.updateCredentialFields).not.toHaveBeenCalled()

	const loginExchange = {
		url: 'https://api.example.com/login',
		bodyFormat: 'json',
		body: { user: '{username}', pass: '{password}' },
		tokenPath: 'token',
	}
	expect(
		(
			await save({
				kind: 'login',
				hosts: ['api.example.com'],
				loginExchange,
				value: JSON.stringify({ username: 'me', password: 'pw' }),
			})
		).status,
	).toBe(200)
	expect(savedCredential()).toMatchObject({
		kind: 'login',
		allowedHosts: ['api.example.com'],
	})
	expect(JSON.parse(savedCredential()?.configJson ?? 'null')).toMatchObject({
		url: loginExchange.url,
		method: 'POST',
		ttlSeconds: 3600,
	})

	expect(
		(
			await save({
				kind: 'signing',
				hosts: ['*.example.com'],
				value: signingKeyPem,
			})
		).status,
	).toBe(200)
	expect(savedCredential()).toMatchObject({
		kind: 'signing',
		allowedHosts: ['*.example.com'],
	})
})

test('account secrets save clears an opt-in credential provider sent empty', async () => {
	mockSecretsListing([makeSecret('webhook')])
	mockModule.readStoredCredentialPlacement.mockReturnValue(
		Effect.succeed({
			id: 'cred-webhook',
			kind: 'url',
			allowedHosts: ['hooks.example.com'],
			loginExchange: null,
			provider: 'slack',
			inject: {
				kind: 'header',
				name: 'Authorization',
				format: 'Bearer {value}',
			},
			placement: null,
		}),
	)
	const save = (provider?: string) =>
		createHandler()(
			postRequest({
				action: 'save',
				currentId: 'user::::webhook',
				name: 'webhook',
				scope: 'user',
				kind: 'url',
				hosts: ['hooks.example.com'],
				value: 'https://hooks.example.com/new',
				allowedHosts: [],
				allowedPackages: [],
				placement: null,
				...(provider === undefined ? {} : { provider }),
			}),
		)
	try {
		expect((await save('')).status).toBe(200)
		expect(mockModule.saveSecret.mock.lastCall?.[0].credential).toMatchObject({
			provider: null,
		})
		mockSecretsListing([makeSecret('webhook')])
		expect((await save()).status).toBe(200)
		expect(mockModule.saveSecret.mock.lastCall?.[0].credential).toMatchObject({
			provider: 'slack',
		})
	} finally {
		mockModule.readStoredCredentialPlacement.mockImplementation(() =>
			Effect.succeed(null),
		)
	}
})

test('account secrets save refuses opt-in kinds without a typed value, hosts, or a fitting value', async () => {
	mockSecretsListing([])
	const call = createHandler()
	const save = async (body: Record<string, unknown>) => {
		const response = await call(
			postRequest({
				action: 'save',
				name: 'webhook',
				scope: 'user',
				allowedHosts: [],
				allowedPackages: [],
				placement: null,
				...body,
			}),
		)
		return {
			status: response.status,
			error: (response.data as { error?: string }).error,
		}
	}
	mockModule.saveSecret.mockClear()

	await expect(
		save({
			currentId: 'user::::webhook',
			kind: 'url',
			hosts: ['hooks.example.com'],
		}),
	).resolves.toMatchObject({
		status: 400,
		error: expect.stringContaining('Enter the value again'),
	})
	await expect(
		save({ kind: 'url', value: 'https://hooks.example.com/abc' }),
	).resolves.toMatchObject({
		status: 400,
		error: expect.stringContaining('needs hosts'),
	})
	await expect(
		save({
			kind: 'url',
			hosts: ['hooks.example.com'],
			value: 'https://elsewhere.example.org/abc',
		}),
	).resolves.toMatchObject({
		status: 400,
		error: expect.stringContaining('must be one of its hosts'),
	})
	await expect(
		save({
			kind: 'url',
			hosts: ['https://hooks.example.com/'],
			value: 'https://hooks.example.com/abc',
		}),
	).resolves.toMatchObject({
		status: 400,
		error: expect.stringContaining('is not a bare host'),
	})
	await expect(
		save({
			kind: 'login',
			hosts: ['api.example.com'],
			value: '{"username":"me"}',
		}),
	).resolves.toMatchObject({
		status: 400,
		error: expect.stringContaining('needs login_exchange'),
	})
	await expect(
		save({
			kind: 'url',
			hosts: ['hooks.example.com'],
			allowedHosts: ['hooks.example.com'],
			value: 'https://hooks.example.com/abc',
		}),
	).resolves.toMatchObject({
		status: 400,
		error: expect.stringContaining('not approved hosts'),
	})
	await expect(
		save({
			kind: 'url',
			hosts: ['hooks.example.com'],
			value: 'https://hooks.example.com/abc',
			scope: 'package',
		}),
	).resolves.toMatchObject({ status: 400 })
	expect(mockModule.saveSecret).not.toHaveBeenCalled()
})

test('account secrets save keeps an opt-in credential hosts when the form sends no kind', async () => {
	mockSecretsListing([makeSecret('webhook')])
	mockModule.readStoredCredentialPlacement.mockReturnValueOnce(
		Effect.succeed({
			id: 'cred-webhook',
			kind: 'url',
			allowedHosts: ['hooks.example.com'],
			loginExchange: null,
			provider: null,
			inject: {
				kind: 'header',
				name: 'Authorization',
				format: 'Bearer {value}',
			},
			placement: null,
		}),
	)
	mockModule.setSecretAllowedHosts.mockClear()
	const response = await createHandler()(
		postRequest({
			action: 'save',
			currentId: 'user::::webhook',
			name: 'webhook',
			scope: 'user',
			value: 'https://hooks.example.com/new',
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
		}),
	)
	expect(response.status).toBe(200)
	expect(mockModule.saveSecret.mock.lastCall?.[0].credential).toBeUndefined()
	expect(mockModule.setSecretAllowedHosts).not.toHaveBeenCalled()
})

test('account secrets save refuses to re-host an opt-in credential without its kind', async () => {
	const placement = {
		id: 'cred-webhook',
		kind: 'url' as const,
		allowedHosts: ['hooks.example.com'],
		loginExchange: null,
		provider: null,
		inject: {
			kind: 'header' as const,
			name: 'Authorization',
			format: 'Bearer {value}',
		},
		placement: null,
	}
	const save = (body: Record<string, unknown>) =>
		createHandler()(
			postRequest({
				action: 'save',
				currentId: 'user::::webhook',
				scope: 'user',
				value: 'https://hooks.example.com/new',
				allowedPackages: [],
				...body,
			}),
		)

	mockModule.saveSecret.mockClear()

	mockSecretsListing([makeSecret('webhook')])
	mockModule.readStoredCredentialPlacement.mockReturnValueOnce(
		Effect.succeed(placement),
	)
	const rehosted = await save({
		name: 'webhook',
		allowedHosts: ['other.example.com'],
	})
	expect(rehosted.status).toBe(400)
	expect(rehosted.data).toMatchObject({
		error: expect.stringContaining('take hosts, not approved hosts'),
	})
	expect(mockModule.saveSecret).not.toHaveBeenCalled()

	mockSecretsListing([makeSecret('webhook')])
	mockModule.readStoredCredentialPlacement.mockReturnValueOnce(
		Effect.succeed(placement),
	)
	const unchanged = await save({
		name: 'webhook',
		allowedHosts: ['HOOKS.example.com'],
	})
	expect(unchanged.status).toBe(200)
})

test('account secrets save does not reload metadata after write', async () => {
	mockModule.listSavedPackagesByUserId.mockReturnValue(Effect.succeed([]))
	mockModule.listPackageSecretsByPackageIds.mockReturnValue(
		Effect.succeed(new Map()),
	)
	mockModule.listSecrets
		.mockReturnValueOnce(Effect.succeed([]))
		.mockReturnValueOnce(Effect.fail(new Error('metadata reload failed')))

	const call = createHandler()
	const response = await call(
		postRequest({
			action: 'save',
			name: 'newApiKey',
			scope: 'user',
			value: 'fresh-secret',
			description: 'API key',
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
		}),
	)

	expect(response.status).toBe(200)
	expect(response.data).toMatchObject({
		ok: true,
		selectedSecret: {
			id: 'user::::newApiKey',
			name: 'newApiKey',
			value: 'fresh-secret',
		},
	})
	expect(mockModule.saveSecret).toHaveBeenCalled()
	expect(mockModule.listSecrets).toHaveBeenCalledTimes(1)
	expect(response.data).not.toHaveProperty('secrets')
})

test('account secrets save outcome uses the saved record metadata', async () => {
	const existing = makeSecret('oldApiKey', {
		ttlMs: 60_000,
		expiresAt: '2026-10-06T00:00:00.000Z',
	})
	const savedAt = '2026-10-05T12:00:00.000Z'
	const expiresAt = new Date(
		Date.now() + 30 * 24 * 60 * 60 * 1000,
	).toISOString()
	mockModule.listSavedPackagesByUserId.mockReturnValue(Effect.succeed([]))
	mockModule.listPackageSecretsByPackageIds.mockReturnValue(
		Effect.succeed(new Map()),
	)
	mockModule.listSecrets
		.mockReturnValueOnce(Effect.succeed([existing]))
		.mockReturnValueOnce(Effect.fail(new Error('metadata reload failed')))
	mockModule.saveSecret.mockReturnValueOnce(
		Effect.succeed({
			name: 'renamedApiKey',
			scope: 'user',
			description: '',
			packageId: null,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
			disconnected: false,
			createdAt: savedAt,
			updatedAt: savedAt,
			expiresAt,
			ttlMs: 2_592_000_000,
		} as never),
	)

	const call = createHandler()
	const response = await call(
		postRequest({
			action: 'save',
			currentId: 'user::::oldApiKey',
			name: 'renamedApiKey',
			scope: 'user',
			value: 'fresh-secret',
			expiresAt,
			allowedHosts: [],
			allowedPackages: [],
			placement: null,
		}),
	)

	expect(response.status).toBe(200)
	expect(response.data).toMatchObject({
		ok: true,
		selectedSecret: {
			id: 'user::::renamedApiKey',
			createdAt: savedAt,
			expiresAt,
			ttlMs: 2_592_000_000,
		},
	})
})

test('oauth_exchange maps provider failures and forwards exchange styles', async () => {
	const fetchMock = vi.fn()
	vi.stubGlobal('fetch', fetchMock)
	const call = createHandler()
	const jsonResponse = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), {
			status,
			headers: { 'Content-Type': 'application/json' },
		})
	const exchange = (
		tokenUrl: string,
		params: Record<string, string>,
		extra: Record<string, unknown>,
	) =>
		call(
			postRequest({
				action: 'oauth_exchange',
				tokenUrl,
				params: new URLSearchParams({
					grant_type: 'authorization_code',
					redirect_uri: 'https://example.com/connect/oauth',
					...params,
				}).toString(),
				flow: 'confidential',
				...extra,
			}),
		)
	const notion = {
		clientSecret: 'notion-client-secret',
		allowedHosts: ['api.notion.com'],
	}
	const notionTokenUrl = 'https://api.notion.com/v1/oauth/token'

	fetchMock.mockResolvedValueOnce(
		jsonResponse({
			access_token: 'notion-access',
			refresh_token: 'notion-refresh',
		}),
	)
	const notionSuccess = await exchange(
		notionTokenUrl,
		{ client_id: 'notion-client-id', code: 'auth-code' },
		notion,
	)
	expect(notionSuccess.status).toBe(200)
	expect(notionSuccess.data).toMatchObject({
		access_token: 'notion-access',
		refresh_token: 'notion-refresh',
	})
	expect(fetchMock).toHaveBeenCalledTimes(1)

	fetchMock.mockResolvedValueOnce(
		jsonResponse({ access_token: 'slack-access' }),
	)
	const formSuccess = await exchange(
		'https://slack.com/api/oauth.v2.access',
		{ client_id: 'slack-client-id', code: 'slack-code' },
		{
			tokenExchangeStyle: 'form',
			clientSecret: 'slack-client-secret',
			allowedHosts: ['slack.com'],
		},
	)
	expect(formSuccess.status).toBe(200)
	expect(formSuccess.data).toMatchObject({
		access_token: 'slack-access',
	})

	fetchMock.mockResolvedValueOnce(
		jsonResponse({
			access_token: 'canva-access',
			refresh_token: 'canva-refresh',
		}),
	)
	const canvaSuccess = await exchange(
		'https://api.canva.com/rest/v1/oauth/token',
		{
			client_id: 'canva-client-id',
			code: 'canva-code',
			code_verifier: 'pkce-verifier',
		},
		{ clientSecret: 'canva-client-secret', allowedHosts: ['api.canva.com'] },
	)
	expect(canvaSuccess.status).toBe(200)
	expect(canvaSuccess.data).toMatchObject({
		access_token: 'canva-access',
		refresh_token: 'canva-refresh',
	})
	expect(fetchMock).toHaveBeenCalledTimes(3)

	fetchMock.mockResolvedValueOnce(
		jsonResponse(
			{
				error: 'invalid_client',
				error_description: 'Client authentication failed',
			},
			401,
		),
	)
	consoleWarn.mockImplementation(() => {})
	const notionFailure = await exchange(
		notionTokenUrl,
		{ client_id: 'notion-client-id', code: 'bad-code' },
		notion,
	)
	expect(notionFailure.status).toBe(502)
	const notionFailureBody = JSON.stringify(notionFailure.data)
	expect(JSON.parse(notionFailureBody)).toEqual({
		ok: false,
		error:
			'Token exchange failed: invalid_client (Client authentication failed)',
		providerError: 'invalid_client',
		error_description: 'Client authentication failed',
		providerStatus: 401,
	})
	expect(notionFailureBody).not.toContain('notion-client-secret')
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain(
		'notion-client-secret',
	)

	vi.unstubAllGlobals()
})

test('connect oauth persists usePkce for confidential + PKCE providers like Canva', async () => {
	const canvaResponse = await createHandler()(
		postRequest({
			action: 'connect_oauth',
			provider: 'canva',
			authorizeUrl: 'https://www.canva.com/api/oauth/authorize',
			tokenUrl: 'https://api.canva.com/rest/v1/oauth/token',
			apiBaseUrl: 'https://api.canva.com/rest/v1',
			scopes: ['design:content:read'],
			scopeSeparator: ' ',
			flow: 'confidential',
			usePkce: true,
			tokenExchangeStyle: 'basic-form',
			clientId: 'canva-client-id-value',
			allowedHosts: ['api.canva.com'],
			tokenPayload: {
				access_token: 'access-token',
				refresh_token: 'refresh-token',
			},
		}),
	)

	expect(canvaResponse.status).toBe(200)
	expect(canvaResponse.data).toMatchObject({
		ok: true,
		accessTokenSaved: true,
		refreshTokenSaved: true,
		integrationName: 'canva',
		nextSteps: expect.objectContaining({
			service: 'canva',
			connectionName: 'canva',
		}),
	})
	expect(mockModule.deleteSecret).not.toHaveBeenCalled()
	expect(mockModule.upsertIntegration).toHaveBeenCalledWith(
		expect.objectContaining({
			config: expect.objectContaining({
				name: 'canva',
				tokenUrl: 'https://api.canva.com/rest/v1/oauth/token',
				apiBaseUrl: 'https://api.canva.com/rest/v1',
				flow: 'confidential',
				usePkce: true,
				clientId: 'canva-client-id-value',
				requiredHosts: ['api.canva.com'],
				tokenExchangeStyle: 'basic-form',
				authorization: {
					authorizeUrl: 'https://www.canva.com/api/oauth/authorize',
					scopes: ['design:content:read'],
					scopeSeparator: null,
					extraAuthorizeParams: {},
				},
			}),
		}),
	)
})

const publishedGithubPlatformApp = {
	slug: 'github-platform',
	provider: 'github',
	label: 'GitHub',
	description: null,
	clientId: 'platform-client-id',
	hasClientSecret: true,
	tokenUrl: 'https://github.com/login/oauth/access_token',
	authorizeUrl: 'https://github.com/login/oauth/authorize',
	deviceAuthorizationUrl: null,
	apiBaseUrl: 'https://api.github.com',
	flow: 'confidential' as const,
	usePkce: true,
	tokenExchangeStyle: null,
	scopeSeparator: null,
	extraAuthorizeParams: {},
	allowedScopes: ['read:user', 'repo'],
	defaultScopes: ['read:user'],
	requiredHosts: ['github.com'],
	enabled: true,
	visibility: 'published' as const,
	logoKey: null,
	logoContentType: null,
	createdAt: epoch,
	updatedAt: epoch,
}

test('platform oauth exchange reports the reason the provider gave and logs it without the secret', async () => {
	const fetchMock = vi.fn()
	vi.stubGlobal('fetch', fetchMock)
	consoleWarn.mockImplementation(() => {})
	mockModule.getAvailablePlatformApp.mockReturnValue(
		Effect.succeed(publishedGithubPlatformApp),
	)
	mockModule.getPlatformOauthAppClientSecret.mockReturnValue(
		Effect.succeed('shared-platform-secret'),
	)
	const call = createHandler()
	const exchange = () =>
		call(
			postRequest({
				action: 'oauth_exchange',
				platformAppSlug: 'github-platform',
				params: new URLSearchParams({
					grant_type: 'authorization_code',
					code: 'auth-code',
					redirect_uri: 'https://example.com/connect/oauth',
				}).toString(),
			}),
		)

	// GitHub refuses with HTTP 200 and an OAuth error body.
	fetchMock.mockResolvedValueOnce(
		new Response(
			JSON.stringify({
				error: 'incorrect_client_credentials',
				error_description:
					'The client_id and/or client_secret passed are incorrect.',
				error_uri: 'https://docs.github.com/',
			}),
			{ status: 200, headers: { 'Content-Type': 'application/json' } },
		),
	)
	const refused = await exchange()
	expect(refused.status).toBe(502)
	expect(refused.data).toEqual({
		ok: false,
		error:
			'Token exchange failed: incorrect_client_credentials (The client_id and/or client_secret passed are incorrect.)',
		providerError: 'incorrect_client_credentials',
		error_description:
			'The client_id and/or client_secret passed are incorrect.',
		providerStatus: 200,
	})

	fetchMock.mockResolvedValueOnce(
		new Response('<html>Too many requests shared-platform-secret</html>', {
			status: 429,
			headers: { 'Content-Type': 'text/html' },
		}),
	)
	const notJson = await exchange()
	expect(notJson.status).toBe(502)
	expect(notJson.data).toEqual({
		ok: false,
		error:
			'Token exchange failed: the provider returned HTTP 429 with a response that was not JSON',
		providerStatus: 429,
	})

	const logged = consoleWarn.mock.calls
		.filter(([label]) => label === 'oauth-token-exchange-failed')
		.map(([, detail]) => JSON.parse(String(detail)))
	expect(logged).toEqual([
		{
			tokenHost: 'github.com',
			providerStatus: 200,
			providerError: 'incorrect_client_credentials',
			providerErrorDescription:
				'The client_id and/or client_secret passed are incorrect.',
			contentType: 'application/json',
		},
		{
			tokenHost: 'github.com',
			providerStatus: 429,
			providerError: null,
			providerErrorDescription: null,
			contentType: 'text/html',
		},
	])
	expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain(
		'shared-platform-secret',
	)

	vi.unstubAllGlobals()
})

test('platform-lane oauth exchange and connect reject apps that are not discoverable', async () => {
	const fetchMock = vi.fn()
	vi.stubGlobal('fetch', fetchMock)
	mockModule.getAvailablePlatformApp.mockReturnValue(Effect.succeed(null))
	mockModule.persistIntegrationTokens.mockClear()
	const call = createHandler()
	const unavailable = {
		ok: false,
		error: 'Platform integration is not available.',
	}

	const exchangeResponse = await call(
		postRequest({
			action: 'oauth_exchange',
			platformAppSlug: 'google-platform',
			params: 'grant_type=authorization_code',
		}),
	)
	expect(exchangeResponse.status).toBe(400)
	expect(exchangeResponse.data).toEqual(unavailable)
	expect(fetchMock).not.toHaveBeenCalled()
	expect(mockModule.getPlatformOauthAppClientSecret).not.toHaveBeenCalled()

	const connectResponse = await call(
		postRequest({
			action: 'connect_oauth',
			provider: 'google-platform',
			platformAppSlug: 'google-platform',
			scopes: ['openid'],
			tokenPayload: { access_token: 'google-access-token' },
		}),
	)
	expect(connectResponse.status).toBe(400)
	expect(connectResponse.data).toEqual(unavailable)
	expect(mockModule.upsertPlatformIntegration).not.toHaveBeenCalled()
	expect(mockModule.persistIntegrationTokens).not.toHaveBeenCalled()

	vi.unstubAllGlobals()
})

test('published platform apps exchange with the app row credentials and connect in the platform lane', async () => {
	const fetchMock = vi.fn(
		async (_url: string, _init?: RequestInit) =>
			new Response(JSON.stringify({ access_token: 'gh-access-token' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			}),
	)
	vi.stubGlobal('fetch', fetchMock)
	mockModule.getAvailablePlatformApp.mockReturnValue(
		Effect.succeed(publishedGithubPlatformApp),
	)
	mockModule.getPlatformOauthAppClientSecret.mockReturnValue(
		Effect.succeed('shared-platform-secret'),
	)
	mockModule.persistIntegrationTokens.mockClear()
	mockModule.persistUserOauthAppClientSecret.mockClear()
	mockModule.upsertPlatformIntegration.mockClear()
	mockModule.upsertIntegration.mockClear()
	mockModule.dispatchIntegrationAuthSucceededSubscriptionEvents.mockClear()
	const call = createHandler()

	const exchangeResponse = await call(
		postRequest({
			action: 'oauth_exchange',
			platformAppSlug: 'github-platform',
			tokenUrl: 'https://attacker.example/token',
			flow: 'pkce',
			params: new URLSearchParams({
				grant_type: 'authorization_code',
				code: 'auth-code',
				client_id: 'attacker-client-id',
				client_secret: 'attacker-secret',
			}).toString(),
		}),
	)
	expect(exchangeResponse.status).toBe(200)
	expect(fetchMock).toHaveBeenCalledTimes(1)
	const [exchangeUrl, exchangeInit] = fetchMock.mock.calls[0] ?? []
	expect(exchangeUrl).toBe('https://github.com/login/oauth/access_token')
	const exchangeBody = new URLSearchParams(String(exchangeInit?.body))
	expect(exchangeBody.get('client_id')).toBe('platform-client-id')
	expect(exchangeBody.get('client_secret')).toBe('shared-platform-secret')
	expect(exchangeBody.get('code')).toBe('auth-code')

	const rejectedScopes = await call(
		postRequest({
			action: 'connect_oauth',
			provider: 'github-platform',
			platformAppSlug: 'github-platform',
			scopes: ['admin:org'],
			tokenPayload: { access_token: 'gh-access-token' },
		}),
	)
	expect(rejectedScopes.status).toBe(400)
	expect(mockModule.persistIntegrationTokens).not.toHaveBeenCalled()

	const connectResponse = await call(
		postRequest({
			action: 'connect_oauth',
			provider: 'github-platform',
			platformAppSlug: 'github-platform',
			tokenUrl: 'https://attacker.example/token',
			clientId: 'attacker-client-id',
			clientSecret: 'attacker-secret',
			scopes: ['read:user'],
			tokenPayload: {
				access_token: 'gh-access-token',
				refresh_token: 'gh-refresh-token',
			},
		}),
	)
	expect(connectResponse.status).toBe(200)
	expect(connectResponse.data).toMatchObject({
		ok: true,
		integrationName: 'github-platform',
		refreshTokenSaved: true,
		allowedHosts: ['api.github.com', 'github.com'],
	})
	expect(mockModule.upsertPlatformIntegration).toHaveBeenCalledWith(
		expect.objectContaining({
			platformAppSlug: 'github-platform',
			name: 'github-platform',
			scopes: ['read:user'],
		}),
	)
	expect(mockModule.upsertIntegration).not.toHaveBeenCalled()
	expect(connectResponse.data).toHaveProperty('scopeGrant')
	expect(
		fetchMock.mock.calls.some(([url]) =>
			String(url).includes('/applications/'),
		),
	).toBe(false)
	expect(mockModule.persistIntegrationTokens).toHaveBeenCalledWith(
		expect.objectContaining({
			name: 'github-platform',
			accessToken: 'gh-access-token',
			refreshToken: 'gh-refresh-token',
		}),
	)
	expect(mockModule.persistUserOauthAppClientSecret).not.toHaveBeenCalled()
	expect(
		mockModule.dispatchIntegrationAuthSucceededSubscriptionEvents,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			integration: expect.objectContaining({
				lane: 'platform',
				provider: 'github',
				platform_app_slug: 'github-platform',
			}),
		}),
	)

	mockModule.getAvailablePlatformApp.mockReturnValue(Effect.succeed(null))
	mockModule.getPlatformOauthAppClientSecret.mockReturnValue(
		Effect.succeed(null),
	)
	vi.unstubAllGlobals()
})
