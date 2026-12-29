import { generateKeyPairSync } from 'node:crypto'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { buildOpenIdConfiguration } from '#worker/oidc/discovery.ts'
import {
	getOidcJwksDocument,
	signOidcJwt,
	verifyOidcJwtSignature,
} from '#worker/oidc/keys.ts'
import { mintIdToken } from '#worker/oidc/id-token.ts'
import {
	TEST_OIDC_SIGNING_KEY_ID,
	TEST_OIDC_SIGNING_PRIVATE_KEY_PEM,
} from '#worker/oidc/test-signing-key.ts'

function createOidcEnv(
	overrides: Partial<Omit<Env, 'SENTRY_ENVIRONMENT'>> & {
		SENTRY_ENVIRONMENT?: string | undefined
	} = {},
) {
	return {
		SENTRY_ENVIRONMENT: 'test',
		OIDC_SIGNING_KEY_ID: TEST_OIDC_SIGNING_KEY_ID,
		OIDC_SIGNING_PRIVATE_KEY_PEM: TEST_OIDC_SIGNING_PRIVATE_KEY_PEM,
		...overrides,
	} as unknown as Env
}

test('openid-configuration advertises authorization code OIDC only', () => {
	const document = buildOpenIdConfiguration({
		env: createOidcEnv(),
		request: new Request(
			'https://heykody.dev/.well-known/openid-configuration',
		),
	})
	expect(document.response_types_supported).toEqual(['code'])
})

test('jwks accepts PEM secrets stored with literal \\n escapes', async () => {
	resetIsolateState()
	const env = {
		SENTRY_ENVIRONMENT: 'test',
		OIDC_SIGNING_KEY_ID: TEST_OIDC_SIGNING_KEY_ID,
		OIDC_SIGNING_PRIVATE_KEY_PEM: TEST_OIDC_SIGNING_PRIVATE_KEY_PEM.replace(
			/\n/g,
			'\\n',
		),
	} as unknown as Env
	const jwks = await getOidcJwksDocument(env)
	expect(jwks.keys[0]?.kid).toBe(TEST_OIDC_SIGNING_KEY_ID)
	resetIsolateState()
})

test('minted id_token includes expected claims and verifies with JWKS key', async () => {
	const env = createOidcEnv()
	const request = new Request('https://heykody.dev/oauth/token')
	const idToken = await mintIdToken({
		env,
		request,
		clientId: 'client-123',
		scope: ['openid', 'email', 'profile'],
		props: {
			userId: ownerIdFromStored('user-stable-id'),
			email: 'user@example.com',
			username: 'test-user',
			displayName: 'Test User',
			authTime: 1_700_000_000,
			nonce: 'nonce-123',
		},
		includeNonce: true,
	})
	const payload = await verifyOidcJwtSignature(env, idToken)
	expect(payload).toMatchObject({
		iss: 'https://heykody.dev',
		sub: 'user-stable-id',
		aud: 'client-123',
		email: 'user@example.com',
		email_verified: true,
		preferred_username: 'test-user',
		name: 'Test User',
		auth_time: 1_700_000_000,
		nonce: 'nonce-123',
	})
	expect(typeof payload?.exp).toBe('number')
	expect(typeof payload?.iat).toBe('number')
})

const freshPem = generateKeyPairSync('rsa', {
	modulusLength: 2048,
	privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
	publicKeyEncoding: { format: 'pem', type: 'spki' },
}).privateKey

test.each(['production', 'preview', undefined])(
	'fixture ID and key material are rejected in %s, including with a warm cache',
	async (environment) => {
		const local = createOidcEnv({ OIDC_SIGNING_KEY_ID: 'renamed-fixture' })
		const jwt = await signOidcJwt(local, { sub: 'fixture' })
		await getOidcJwksDocument(local)

		const fixtureId = createOidcEnv({
			SENTRY_ENVIRONMENT: environment,
			OIDC_SIGNING_PRIVATE_KEY_PEM: freshPem,
		})
		const renamedFixture = createOidcEnv({
			SENTRY_ENVIRONMENT: environment,
			OIDC_SIGNING_KEY_ID: 'renamed-fixture',
		})
		for (const env of [fixtureId, renamedFixture]) {
			await expect(signOidcJwt(env, {})).rejects.toThrow('OIDC fixture')
			await expect(getOidcJwksDocument(env)).rejects.toThrow('OIDC fixture')
			await expect(verifyOidcJwtSignature(env, jwt)).rejects.toThrow(
				'OIDC fixture',
			)
		}
	},
)

test.each(['production', 'preview'])(
	'a fresh key works in %s',
	async (environment) => {
		const env = createOidcEnv({
			SENTRY_ENVIRONMENT: environment,
			OIDC_SIGNING_KEY_ID: 'fresh-key',
			OIDC_SIGNING_PRIVATE_KEY_PEM: freshPem,
		})
		const jwt = await signOidcJwt(env, { sub: 'fresh' })
		expect((await getOidcJwksDocument(env)).keys[0]?.kid).toBe('fresh-key')
		await expect(verifyOidcJwtSignature(env, jwt)).resolves.toEqual({
			sub: 'fresh',
		})
		const reservedKidJwt = await signOidcJwt(
			{
				...env,
				SENTRY_ENVIRONMENT: 'test',
				OIDC_SIGNING_KEY_ID: TEST_OIDC_SIGNING_KEY_ID,
			},
			{ sub: 'fresh' },
		)
		await expect(
			verifyOidcJwtSignature(env, reservedKidJwt),
		).resolves.toBeNull()
		await expect(
			getOidcJwksDocument({ ...env, OIDC_SIGNING_PRIVATE_KEY_PEM: '' }),
		).rejects.toThrow('Missing OIDC_SIGNING_PRIVATE_KEY_PEM')
	},
)

test('local development can use the fixture with production Wrangler vars', async () => {
	const env = createOidcEnv({
		SENTRY_ENVIRONMENT: 'production',
		WRANGLER_IS_LOCAL_DEV: 'true',
	})
	const jwt = await signOidcJwt(env, { sub: 'local' })
	expect((await getOidcJwksDocument(env)).keys[0]?.kid).toBe(
		TEST_OIDC_SIGNING_KEY_ID,
	)
	await expect(verifyOidcJwtSignature(env, jwt)).resolves.toEqual({
		sub: 'local',
	})
})
