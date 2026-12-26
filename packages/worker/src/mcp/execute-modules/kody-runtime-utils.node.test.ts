import { expect, test } from 'vitest'
import { http, HttpResponse } from 'msw'
import {
	type CapabilityArgs,
	type KodyNamespace,
	type ExecuteRequestInput,
	createAuthenticatedFetch,
	createExecuteHelperPrelude,
	oauthClientCredentials,
	type secretHeaders,
	INTEGRATION_RUNTIME_CONFIG_TOOL_NAME,
} from './kody-runtime-utils.ts'
import type { AuthFailureDetectionRule } from '#worker/integrations/auth-failure-detection-match.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import { buildBasicAuthSecretPlaceholder } from '#worker/secrets/placeholders.ts'
import { hostAuthorityFromKody } from '#worker/test-support/host-integration-authority.ts'
import { oauthGrantHeaderName } from '#mcp/oauth-grant-response.ts'

type SandboxHelpers = {
	createAuthenticatedFetch: (
		providerName: string,
	) => Promise<
		(input: ExecuteRequestInput, init?: RequestInit) => Promise<Response>
	>
	secretHeaders: typeof secretHeaders
	oauthClientCredentials: typeof oauthClientCredentials
}

type RecordedRequest = Pick<Request, 'url' | 'headers'>

type ApiResponseSpec = {
	status: number
	body?: Record<string, unknown> | string
	contentType?: string
	url?: string
}

type TestIntegration = {
	name: string
	tokenUrl: string
	apiBaseUrl: string
	flow: 'pkce' | 'confidential'
	clientId: string
	requiredHosts: Array<string>
	platform?: boolean
	editHostsHref?: string | null
	authFailureDetection?: AuthFailureDetectionRule | null
}

const spotifyIntegration: TestIntegration = {
	name: 'spotify',
	tokenUrl: 'https://accounts.spotify.test/api/token',
	apiBaseUrl: 'https://api.spotify.test/v1',
	flow: 'pkce',
	clientId: 'spotify-client-id',
	requiredHosts: ['api.spotify.test'],
}

const slackLookalikeIntegration: TestIntegration = {
	name: 'chat',
	tokenUrl: 'https://notslack.com/oauth/token',
	apiBaseUrl: 'https://slack.com.chat.test/api',
	flow: 'pkce',
	clientId: 'chat-client-id',
	requiredHosts: ['notslack.com', 'slack.com.chat.test'],
}

const githubPlatformIntegration: TestIntegration = {
	name: 'github',
	tokenUrl: 'https://github.test/login/oauth/access_token',
	apiBaseUrl: 'https://api.github.test',
	flow: 'confidential',
	clientId: 'platform-github-client-id',
	requiredHosts: ['api.github.test'],
	platform: true,
}

const declaredRuleIntegration: TestIntegration = {
	name: 'chat-api',
	tokenUrl: 'https://chat.example.test/oauth/token',
	apiBaseUrl: 'https://api.chat.example.test/v1',
	flow: 'confidential',
	clientId: 'chat-client',
	requiredHosts: ['api.chat.example.test', 'files.chat.example.test'],
	authFailureDetection: {
		json: {
			equals: { ok: false },
			field: 'error',
			values: ['token_expired', 'token_revoked', 'invalid_auth', 'not_authed'],
		},
		htmlResponseHosts: ['files.chat.example.test'],
	},
}

const unconfiguredSlackNamedIntegration: TestIntegration = {
	name: 'slack',
	tokenUrl: 'https://slack.test/api/oauth.v2.access',
	apiBaseUrl: 'https://slack.com/api',
	flow: 'confidential',
	clientId: 'slack-client',
	requiredHosts: ['slack.com', 'files.slack.com'],
}

function createKody(
	integration: TestIntegration,
	refreshResult: Record<string, unknown> = {
		ok: true,
		refreshed: true,
		skippedReason: null,
		refreshedAt: new Date().toISOString(),
		refreshTokenRotated: false,
	},
) {
	const tokenRefreshCalls: Array<CapabilityArgs> = []
	const kody = {
		async [INTEGRATION_RUNTIME_CONFIG_TOOL_NAME](args: CapabilityArgs) {
			expect(args.name).toBe(integration.name)
			return { integration }
		},
		async integrationTokenRefresh(args: CapabilityArgs) {
			tokenRefreshCalls.push(args)
			return refreshResult
		},
	} satisfies KodyNamespace
	return { kody, tokenRefreshCalls }
}

const createSandboxHelpers = new Function(
	'__kodyCallDispatcher',
	`${createExecuteHelperPrelude()}; return { createAuthenticatedFetch, secretHeaders, oauthClientCredentials };`,
) as (
	dispatch: (name: string, args: CapabilityArgs) => Promise<unknown>,
) => SandboxHelpers

function dispatchFor(kody: KodyNamespace) {
	return async (name: string, args: CapabilityArgs) => {
		const tool = kody[name]
		if (typeof tool !== 'function') {
			throw new Error(`${name} is not available in this sandbox.`)
		}
		return await tool(args)
	}
}

function createFetchMock(options: {
	fetchCalls: Array<RecordedRequest>
	apiErrors: Array<Error>
	apiResponses: Array<ApiResponseSpec>
}) {
	const apiErrors = [...options.apiErrors]
	const apiResponses = [...options.apiResponses]
	const originalFetch = globalThis.fetch
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init)
		options.fetchCalls.push(request.clone())
		const apiError = apiErrors.shift()
		if (apiError) throw apiError
		const apiResponse = apiResponses.shift()
		const status = apiResponse?.status ?? 200
		const contentType =
			apiResponse?.contentType ??
			(typeof apiResponse?.body === 'string'
				? 'text/plain'
				: 'application/json')
		const body =
			apiResponse?.body === undefined
				? JSON.stringify({ ok: true })
				: typeof apiResponse.body === 'string'
					? apiResponse.body
					: JSON.stringify(apiResponse.body)
		const response = new Response(body, {
			status,
			headers: { 'content-type': contentType },
		})
		if (apiResponse?.url) {
			Object.defineProperty(response, 'url', {
				value: apiResponse.url,
				configurable: true,
			})
		}
		return response
	}
	return {
		[Symbol.dispose]() {
			globalThis.fetch = originalFetch
		},
	}
}

function authenticatedFetchImplementations(
	integration: TestIntegration,
	kody: KodyNamespace,
) {
	return {
		host: () =>
			createAuthenticatedFetch(hostAuthorityFromKody(kody), integration.name),
		sandbox: () =>
			createSandboxHelpers(dispatchFor(kody)).createAuthenticatedFetch(
				integration.name,
			),
	}
}

test('createAuthenticatedFetch uses placeholder auth and refreshes host-side on missing or expired tokens', async () => {
	const expired = [
		{ status: 401, body: { error: 'expired' } },
		{ status: 200, body: { ok: true } },
	]
	// Every attempt uses the placeholder header: the raw token never enters
	// the sandbox even on the post-refresh retry.
	const scenarios = [
		{
			label: 'stored token',
			integration: spotifyIntegration,
			path: '/me/playlists',
			init: { method: 'POST' },
			apiErrors: [],
			apiResponses: [],
			urls: ['https://api.spotify.test/v1/me/playlists'],
		},
		{
			label: 'missing token',
			integration: spotifyIntegration,
			path: '/me?market=US',
			apiErrors: [
				new Error('Integration "spotify" does not have a stored access token.'),
			],
			apiResponses: [],
			urls: Array(2).fill('https://api.spotify.test/v1/me?market=US'),
		},
		{
			label: 'expired token',
			integration: spotifyIntegration,
			path: '/me?market=US',
			apiErrors: [],
			apiResponses: expired,
			urls: Array(2).fill('https://api.spotify.test/v1/me?market=US'),
		},
		{
			label: 'expired platform token',
			integration: githubPlatformIntegration,
			path: '/user',
			apiErrors: [],
			apiResponses: expired,
			urls: Array(2).fill('https://api.github.test/user'),
		},
	]
	for (const scenario of scenarios) {
		const { name } = scenario.integration
		const fetchCalls: Array<RecordedRequest> = []
		const { kody, tokenRefreshCalls } = createKody(scenario.integration)
		{
			// Native Response bodies avoid hanging when 401 retry cancels one.
			using _fetchMock = createFetchMock({ fetchCalls, ...scenario })
			const authenticatedFetch = await createAuthenticatedFetch(
				hostAuthorityFromKody(kody),
				name,
			)
			const response = await authenticatedFetch(scenario.path, scenario.init)
			expect(await response.json()).toEqual({ ok: true })
		}
		expect({
			label: scenario.label,
			tokenRefreshCalls,
			requests: fetchCalls.map((request) => [
				request.url,
				request.headers.get('authorization'),
			]),
		}).toEqual({
			label: scenario.label,
			tokenRefreshCalls: scenario.urls.length > 1 ? [{ name }] : [],
			requests: scenario.urls.map((url) => [
				url,
				`Bearer {{integration-token:${name}}}`,
			]),
		})
	}
})

test('createAuthenticatedFetch returns the original 401 without a retry when the connection has nothing to refresh', async () => {
	const implementations = {
		host: (kody: KodyNamespace) =>
			createAuthenticatedFetch(hostAuthorityFromKody(kody), 'spotify'),
		sandbox: (kody: KodyNamespace) =>
			createSandboxHelpers(dispatchFor(kody)).createAuthenticatedFetch(
				'spotify',
			),
	}
	for (const [label, create] of Object.entries(implementations)) {
		const fetchCalls: Array<Request> = []
		const { kody, tokenRefreshCalls } = createKody(spotifyIntegration, {
			ok: true,
			refreshed: false,
			skippedReason: 'refresh_not_applicable',
			refreshedAt: null,
			refreshTokenRotated: false,
		})
		{
			using _fetchMock = createFetchMock({
				fetchCalls,
				apiErrors: [],
				apiResponses: [{ status: 401, body: { error: 'bad_credentials' } }],
			})
			const authenticatedFetch = await create(kody)
			const response = await authenticatedFetch('/me')
			expect({ label, status: response.status }).toEqual({
				label,
				status: 401,
			})
			expect(await response.json()).toEqual({ error: 'bad_credentials' })
		}
		expect({ label, tokenRefreshCalls, requests: fetchCalls.length }).toEqual({
			label,
			tokenRefreshCalls: [{ name: 'spotify' }],
			requests: 1,
		})
	}
})

test('createAuthenticatedFetch evaluates declared authFailureDetection rules and ignores unconfigured 200 bodies', async () => {
	const scenarios = [
		{
			label: 'declared JSON auth error triggers refresh and retry',
			integration: declaredRuleIntegration,
			path: '/auth.test',
			apiResponses: [
				{ status: 200, body: { ok: false, error: 'token_revoked' } },
				{ status: 200, body: { ok: true } },
			] satisfies Array<ApiResponseSpec>,
			body: { ok: true },
			refreshCalls: [{ name: 'chat-api' }],
			requestCount: 2,
		},
		{
			label: 'declared HTML host triggers refresh (case-insensitive host)',
			integration: declaredRuleIntegration,
			path: 'https://files.chat.example.test/files-pri/T000/F000/image.png',
			apiResponses: [
				{
					status: 200,
					body: '<html><body>Sign in</body></html>',
					contentType: 'text/html; charset=utf-8',
					url: 'https://FILES.CHAT.EXAMPLE.TEST/files-pri/T000/F000/image.png',
				},
				{ status: 200, body: { ok: true }, contentType: 'application/json' },
			] satisfies Array<ApiResponseSpec>,
			body: { ok: true },
			refreshCalls: [{ name: 'chat-api' }],
			requestCount: 2,
		},
		{
			label:
				'non-auth ok:false does not refresh and keeps original body intact',
			integration: declaredRuleIntegration,
			path: '/conversations.info',
			apiResponses: [
				{ status: 200, body: { ok: false, error: 'channel_not_found' } },
			] satisfies Array<ApiResponseSpec>,
			body: { ok: false, error: 'channel_not_found' },
			refreshCalls: [],
			requestCount: 1,
		},
		{
			label:
				'integration without rule ignores auth-shaped 200 body even when named slack',
			integration: unconfiguredSlackNamedIntegration,
			path: '/auth.test',
			apiResponses: [
				{ status: 200, body: { ok: false, error: 'token_revoked' } },
			] satisfies Array<ApiResponseSpec>,
			body: { ok: false, error: 'token_revoked' },
			refreshCalls: [],
			requestCount: 1,
		},
		{
			label: 'lookalike host without rule ignores auth-shaped 200 body',
			integration: slackLookalikeIntegration,
			path: '/auth.test',
			apiResponses: [
				{ status: 200, body: { ok: false, error: 'token_revoked' } },
			] satisfies Array<ApiResponseSpec>,
			body: { ok: false, error: 'token_revoked' },
			refreshCalls: [],
			requestCount: 1,
		},
		{
			label: 'other integration without rule ignores auth-shaped 200 body',
			integration: spotifyIntegration,
			path: '/me',
			apiResponses: [
				{ status: 200, body: { ok: false, error: 'token_revoked' } },
			] satisfies Array<ApiResponseSpec>,
			body: { ok: false, error: 'token_revoked' },
			refreshCalls: [],
			requestCount: 1,
		},
	]
	for (const scenario of scenarios) {
		const { kody, tokenRefreshCalls } = createKody(scenario.integration)
		const implementations = authenticatedFetchImplementations(
			scenario.integration,
			kody,
		)
		for (const [impl, create] of Object.entries(implementations)) {
			tokenRefreshCalls.length = 0
			const fetchCalls: Array<RecordedRequest> = []
			{
				using _fetchMock = createFetchMock({
					fetchCalls,
					apiErrors: [],
					apiResponses: scenario.apiResponses,
				})
				const authenticatedFetch = await create()
				const response = await authenticatedFetch(scenario.path)
				expect({
					label: `${scenario.label}:${impl}`,
					body: await response.json(),
				}).toEqual({
					label: `${scenario.label}:${impl}`,
					body: scenario.body,
				})
			}
			expect({
				label: `${scenario.label}:${impl}`,
				tokenRefreshCalls,
				requestCount: fetchCalls.length,
			}).toEqual({
				label: `${scenario.label}:${impl}`,
				tokenRefreshCalls: scenario.refreshCalls,
				requestCount: scenario.requestCount,
			})
		}
	}
})

test('createExecuteHelperPrelude exposes sandbox oauth and secret helper bindings', async () => {
	const helpers = createSandboxHelpers(
		dispatchFor(createKody(spotifyIntegration).kody),
	)
	expect(
		helpers.secretHeaders.basic({
			usernameSecret: 'paypalClientId',
			passwordSecret: 'paypalClientSecret',
			scope: 'user',
		}),
	).toBe(
		'{{secret-basic:username=paypalClientId,password=paypalClientSecret|scope=user}}',
	)
	// packageSecrets.get(...) opaque refs pass straight into secretHeaders.basic
	// without package code parsing the placeholder.
	expect(
		helpers.secretHeaders.basic({
			usernameSecret: '{{secret:paypalClientId|scope=user}}',
			passwordSecret: '{{secret:paypalClientSecret|scope=user}}',
		}),
	).toBe(
		'{{secret-basic:username=paypalClientId,password=paypalClientSecret|scope=user}}',
	)

	const platform = createKody(githubPlatformIntegration)
	const platformCalls: Array<string> = []
	const platformHelpers = createSandboxHelpers(async (name, args) => {
		platformCalls.push(name)
		return await dispatchFor(platform.kody)(name, args)
	})
	expect(typeof platformHelpers.createAuthenticatedFetch).toBe('function')
	await platformHelpers.createAuthenticatedFetch('github')
	expect(platformCalls).toEqual([INTEGRATION_RUNTIME_CONFIG_TOOL_NAME])

	const clientCredentialsCalls: Array<RecordedRequest> = []
	{
		using _server = createMswNodeServer([
			http.post(
				'https://api-m.paypal.com/v1/oauth2/token',
				async ({ request }) => {
					clientCredentialsCalls.push(request.clone())
					return HttpResponse.json(
						{
							access_token: 'paypal-access-token',
							token_type: 'Bearer',
						},
						{ headers: { [oauthGrantHeaderName]: '1' } },
					)
				},
			),
		])
		const tokenResponse = await helpers.oauthClientCredentials({
			tokenUrl: 'https://api-m.paypal.com/v1/oauth2/token',
			clientIdSecret: 'paypalClientId',
			clientSecretSecret: 'paypalClientSecret',
			scope: 'user',
			body: {
				scope: 'openid',
			},
		})
		expect(tokenResponse).toEqual({
			access_token: 'paypal-access-token',
			token_type: 'Bearer',
		})
	}
	expect(clientCredentialsCalls).toHaveLength(1)
	expect(clientCredentialsCalls[0]?.headers.get(oauthGrantHeaderName)).toBe('1')
	expect(clientCredentialsCalls[0]?.headers.get('authorization')).toBe(
		'{{secret-basic:username=paypalClientId,password=paypalClientSecret|scope=user}}',
	)
})

test('sandbox and host fetch show support instead of host editing for built-in OAuth', async () => {
	const { kody } = createKody({
		...githubPlatformIntegration,
		editHostsHref: null,
	})
	const sandbox = createSandboxHelpers(dispatchFor(kody))
	const host = await createAuthenticatedFetch(
		hostAuthorityFromKody(kody),
		'github',
	)
	const sandboxFetch = await sandbox.createAuthenticatedFetch('github')
	for (const fetch of [host, sandboxFetch]) {
		await expect(fetch('https://other.example.com/me')).rejects.toThrow(
			'Ask support to add a host.',
		)
	}
})

test('oauthClientCredentials returns the gateway payload and makes no redactor call', async () => {
	const authorizations: Array<string | null> = []
	const payload = await oauthClientCredentials(
		{
			tokenUrl: 'https://oauth.example.com/token',
			clientIdSecret: 'exampleClientId',
			clientSecretSecret: 'exampleClientSecret',
		},
		{
			fetch: async (input, init) => {
				authorizations.push(
					new Request(input, init).headers.get('authorization'),
				)
				return Response.json(
					{
						access_token: 'sealed-by-gateway',
						expires_in: 60,
					},
					{ headers: { [oauthGrantHeaderName]: '1' } },
				)
			},
		},
	)
	expect(payload).toEqual({ access_token: 'sealed-by-gateway', expires_in: 60 })
	expect(authorizations).toEqual([
		buildBasicAuthSecretPlaceholder({
			usernameSecret: 'exampleClientId',
			passwordSecret: 'exampleClientSecret',
		}),
	])
})

test('sandbox oauthClientCredentials calls no host tool', async () => {
	const calls: Array<{ name: string; args: CapabilityArgs }> = []
	using _server = createMswNodeServer([
		http.post('https://oauth.example.com/token', () =>
			HttpResponse.json(
				{
					access_token: 'sealed-by-gateway',
					token_type: 'Bearer',
				},
				{ headers: { [oauthGrantHeaderName]: '1' } },
			),
		),
	])
	const helpers = createSandboxHelpers(async (name, args) => {
		calls.push({ name, args })
		return { ok: true }
	})
	await expect(
		helpers.oauthClientCredentials({
			tokenUrl: 'https://oauth.example.com/token',
			clientIdSecret: 'exampleClientId',
			clientSecretSecret: 'exampleClientSecret',
		}),
	).resolves.toEqual({
		access_token: 'sealed-by-gateway',
		token_type: 'Bearer',
	})
	expect(calls).toEqual([])
})

test('sandbox oauthClientCredentials refuses a response not acknowledged by the gateway', async () => {
	using _server = createMswNodeServer([
		http.post('https://oauth.example.com/token', () =>
			HttpResponse.json({ access_token: 'unsealed-fixture-token' }),
		),
	])
	const helpers = createSandboxHelpers(async () => null)
	await expect(
		helpers.oauthClientCredentials({
			tokenUrl: 'https://oauth.example.com/token',
			clientIdSecret: 'exampleClientId',
			clientSecretSecret: 'exampleClientSecret',
		}),
	).rejects.toThrow('response sealing is unavailable')
})
