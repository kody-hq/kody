import { runCapabilityProxyCall } from './capability-proxy.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { capabilityProxyCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import type { ApiInvocationContext } from './context.ts'
import {
	parseCapabilityProxyOauthClientCredentialsArgs,
	runCapabilityProxyOauthClientCredentials,
} from './capability-proxy-oauth-client-credentials.ts'
import { ApiError } from './errors.ts'
import type * as FetchGateway from '#mcp/fetch-gateway.ts'
import type * as Entitlements from '#worker/entitlements/service.ts'
import type * as LegacyGateway from '#worker/secrets/legacy-placeholder-gateway.ts'

const gatewayCalls = vi.hoisted(
	() => [] as Array<{ props: Record<string, unknown>; request: Request }>,
)

vi.mock('#worker/entitlements/service.ts', async (importOriginal) => ({
	...(await importOriginal<typeof Entitlements>()),
	consumeDailyEntitlement: async () => {},
}))

vi.mock(
	'#worker/secrets/legacy-placeholder-gateway.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof LegacyGateway>()),
		expandAsPackageAppAuthority: async ({ request }: { request: Request }) => ({
			request,
			substitutedValues: ['Basic fixture-credentials'],
			bodyFillDone: Promise.resolve(false),
			bodyFillNeedsPreflight: false,
			deferRedirectFollow: false,
			pathSegmentEncodedNames: [],
			mintedWith: [],
			usedLegacyPlaceholders: () => false,
		}),
	}),
)

vi.mock('#mcp/fetch-gateway.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof FetchGateway>()
	return {
		...actual,
		executeGatewayFetch: async (
			input: Parameters<typeof FetchGateway.executeGatewayFetch>[0],
		) => {
			gatewayCalls.push(input)
			return actual.executeGatewayFetch({
				...input,
				globalFetch: async () =>
					new Response(
						new TextEncoder().encode(
							JSON.stringify({
								access_token: 'fixture-only',
								token_type: 'Bearer',
							}),
						),
						{
							headers: input.request.url.endsWith('/mislabeled')
								? { 'content-type': 'text/plain' }
								: input.request.url.endsWith('/omitted')
									? undefined
									: { 'content-type': 'application/json' },
						},
					),
			})
		},
	}
})

function createContext(): ApiInvocationContext {
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.codes',
		executionOrigin: 'interactive',
		user: {
			userId: personIdFromStored('user-local'),
			email: 'caller@example.com',
			displayName: 'Caller',
		},
		storageContext: null,
		repoContext: null,
	})
	if (!callerContext.user) throw new Error('Caller context needs a user')
	return {
		env: { SECRET_STORE_KEY: 'test-secret-store-key' } as Env,
		callerContext: { ...callerContext, user: callerContext.user },
		principal: { kind: 'token' },
	} as unknown as ApiInvocationContext
}

test('--local oauthClientCredentials mints on the host gateway bound to the CapabilityProxy credential', async () => {
	gatewayCalls.length = 0
	const ctx = createContext()
	const result = await runCapabilityProxyOauthClientCredentials({
		ctx,
		args: [
			{
				tokenUrl: 'https://auth.example.com/oauth/token',
				clientIdSecret: 'exampleClientId',
				clientSecretSecret: 'exampleClientSecret',
			},
		],
	})
	expect(result).toEqual({
		access_token: expect.stringMatching(/^\{\{integration-token:kody-sealed\./),
		token_type: 'Bearer',
	})
	expect(gatewayCalls).toHaveLength(1)
	const [call] = gatewayCalls
	expect(call?.request.url).toBe('https://auth.example.com/oauth/token')
	// The same binding local gatewayFetch sends, so the sealed token fills there.
	expect(call?.props.credentialClientBinding).toBe(
		capabilityProxyCredentialClientBinding(
			ctx.callerContext.request as NonNullable<
				ApiInvocationContext['callerContext']['request']
			>,
		),
	)
})

test('--local oauthClientCredentials preserves the structured opt-in', async () => {
	const result = await runCapabilityProxyOauthClientCredentials({
		ctx: createContext(),
		args: [
			{
				tokenUrl: 'https://auth.example.com/oauth/token',
				clientIdSecret: 'exampleClientId',
				clientSecretSecret: 'exampleClientSecret',
				tokenFormat: 'structured',
			},
		],
	})
	expect(result).toEqual({
		access_token: {
			kind: 'sealed-token',
			token: expect.stringMatching(/^kody-sealed\./),
		},
		token_type: 'Bearer',
	})
})

test('parseCapabilityProxyOauthClientCredentialsArgs accepts a valid grant and rejects missing secrets or non-basic auth', () => {
	expect(
		parseCapabilityProxyOauthClientCredentialsArgs([
			{
				tokenUrl: 'https://oauth.example.com/token',
				clientIdSecret: 'client-id',
				clientSecretSecret: 'client-secret',
				authStyle: 'basic',
				body: { audience: 'api' },
				packageId: 'pkg-1',
			},
		]),
	).toEqual({
		tokenUrl: 'https://oauth.example.com/token',
		clientIdSecret: 'client-id',
		clientSecretSecret: 'client-secret',
		authStyle: 'basic',
		body: { audience: 'api' },
		packageId: 'pkg-1',
	})
	expect(() =>
		parseCapabilityProxyOauthClientCredentialsArgs([
			{ tokenUrl: 'https://oauth.example.com/token', clientIdSecret: 'id' },
		]),
	).toThrow(ApiError)
	expect(() =>
		parseCapabilityProxyOauthClientCredentialsArgs([
			{
				tokenUrl: 'https://oauth.example.com/token',
				clientIdSecret: 'id',
				clientSecretSecret: 'secret',
				authStyle: 'post',
			},
		]),
	).toThrow(ApiError)
})

test.each(['mislabeled', 'omitted'])(
	'client credentials seal a %s response once on origin even with unavailable Loader',
	async (mediaType) => {
		const ctx = createContext()
		const get = vi.fn(() => {
			throw new Error('Loader unavailable')
		})
		Object.assign(ctx.env, { LOADER: { get } })
		gatewayCalls.length = 0
		vi.stubGlobal('__KODY_ORG_HOST_SOURCE__', 'fixture')
		try {
			const output = await runCapabilityProxyCall({
				ctx,
				call: {
					path: ['kody', 'oauthClientCredentials'],
					args: [
						{
							tokenUrl: `https://auth.example.com/${mediaType}`,
							clientIdSecret: 'exampleClientId',
							clientSecretSecret: 'exampleClientSecret',
						},
					],
				},
			})
			expect(output).toMatchObject({ result: { token_type: 'Bearer' } })
			const { result } = output as { result: { access_token: string } }
			expect(result.access_token).not.toContain('fixture-only')
			expect(result.access_token).toMatch(
				/^\{\{integration-token:kody-sealed\./,
			)
			expect(gatewayCalls).toHaveLength(1)
			expect(gatewayCalls[0]).not.toHaveProperty('orgHost')
			expect(get).not.toHaveBeenCalled()
		} finally {
			vi.unstubAllGlobals()
		}
	},
)
