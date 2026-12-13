import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { refreshStoredCredentials } from '../src/auth.js'
import {
	authOidc,
	OidcExchangeError,
	oidcAudienceFor,
} from '../src/oidc-exchange.js'
import {
	loadCredentials,
	type SecretBackend,
	type StoredCredentials,
} from '../src/store.js'

const mcpUrl = 'https://kody.codes/mcp'
const apiUrl = 'https://api.kody.codes'
const ghRequestUrl = 'https://runner.example.test/idtoken?api-version=2.0'

function memoryKeyring(): SecretBackend & { value: string | null } {
	const store: SecretBackend & { value: string | null } = {
		kind: 'keyring',
		value: null,
		get: () => store.value,
		set(value: string) {
			store.value = value
		},
		delete() {
			const had = store.value !== null
			store.value = null
			return had
		},
	}
	return store
}

type Call = { url: string; init: RequestInit | undefined }

function fakeFetch(options: { exchangeStatus?: number } = {}) {
	const calls: Array<Call> = []
	let minted = 0
	const fetchFn = (async (
		input: string | URL | Request,
		init?: RequestInit,
	) => {
		const url = String(input instanceof Request ? input.url : input)
		calls.push({ url, init })
		if (url.startsWith('https://runner.example.test/')) {
			return Response.json({ value: `gh-jwt-${String(calls.length)}` })
		}
		if (url === `${apiUrl}/v1/oidc/token`) {
			if (options.exchangeStatus) {
				return Response.json(
					{
						error: {
							code: 'unauthorized',
							message: 'No trust rule matches.',
							details: { reason: 'no_matching_rule' },
						},
					},
					{ status: options.exchangeStatus },
				)
			}
			minted += 1
			return Response.json({
				access_token: `kody_at_minted${String(minted)}`,
				issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
				token_type: 'Bearer',
				expires_in: 900,
				expires_at: new Date(Date.now() + 900_000).toISOString(),
				token_id: `tok_${String(minted)}`,
				scopes: ['org:execute'],
				profile: { id: 'prf_release', name: 'release-bot' },
				org: { slug: 'acme' },
				audience: 'https://kody.codes/@acme',
			})
		}
		throw new Error(`unexpected fetch ${url}`)
	}) as typeof fetch
	return { fetchFn, calls }
}

const savedEnv = { ...process.env }
afterEach(() => {
	process.env = { ...savedEnv }
})

test('the audience names the Kody origin and the org', () => {
	assert.equal(
		oidcAudienceFor({ mcpUrl, org: 'acme' }),
		'https://kody.codes/@acme',
	)
})

test('auth oidc in GitHub Actions requests an ID token and saves the profile token', async () => {
	const backend = memoryKeyring()
	const { fetchFn, calls } = fakeFetch()
	const env = {
		ACTIONS_ID_TOKEN_REQUEST_URL: ghRequestUrl,
		ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner-request-token',
	}
	const { result, credentials } = await authOidc({
		org: 'acme',
		profile: 'release-bot',
		source: { kind: 'github-actions' },
		apiUrl,
		mcpUrl,
		env,
		fetchFn,
		backend,
	})
	assert.equal(result.profile.id, 'prf_release')
	const ghCall = calls[0]!
	assert.equal(
		new URL(ghCall.url).searchParams.get('audience'),
		'https://kody.codes/@acme',
	)
	assert.equal(
		new Headers(ghCall.init?.headers).get('authorization'),
		'Bearer runner-request-token',
	)
	const exchangeCall = calls[1]!
	assert.equal(
		new Headers(exchangeCall.init?.headers).get('authorization'),
		null,
	)
	assert.deepEqual(JSON.parse(String(exchangeCall.init?.body)), {
		grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
		subject_token: 'gh-jwt-1',
		subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
		org: 'acme',
		profile: 'release-bot',
	})
	assert.equal(credentials.accessToken, 'kody_at_minted1')
	assert.deepEqual(credentials.oidc, {
		profile: 'prf_release',
		apiUrl,
		source: 'github-actions',
	})
	const saved = loadCredentials(mcpUrl, backend, undefined, { org: 'acme' })
	assert.equal(saved?.accessToken, 'kody_at_minted1')
	assert.equal(saved?.org, 'acme')
	assert.deepEqual(saved?.oidc, credentials.oidc)
	assert.equal(saved?.refreshToken, undefined)
})

test('an expired GitHub OIDC credential exchanges again with a fresh ID token', async () => {
	const backend = memoryKeyring()
	const { fetchFn, calls } = fakeFetch()
	process.env.ACTIONS_ID_TOKEN_REQUEST_URL = ghRequestUrl
	process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = 'runner-request-token'
	const { credentials } = await authOidc({
		org: 'acme',
		profile: 'release-bot',
		source: { kind: 'github-actions' },
		apiUrl,
		mcpUrl,
		fetchFn,
		backend,
	})
	const expired: StoredCredentials = {
		...credentials,
		expiresAt: Date.now() - 1,
	}
	const next = await refreshStoredCredentials({
		credentials: expired,
		backend,
		fetchFn,
		apiUrl,
	})
	assert.equal(next.accessToken, 'kody_at_minted2')
	assert.equal(calls.length, 4)
	assert.equal(JSON.parse(String(calls[3]!.init?.body)).profile, 'prf_release')
	assert.equal(
		loadCredentials(mcpUrl, backend, undefined, { org: 'acme' })?.accessToken,
		'kody_at_minted2',
	)
})

test('a one-minute manual exchange stays usable until it actually expires', async () => {
	const backend = memoryKeyring()
	const { fetchFn } = fakeFetch()
	const { credentials } = await authOidc({
		org: 'acme',
		profile: 'release-bot',
		source: { kind: 'env', name: 'CI_OIDC_TOKEN' },
		apiUrl,
		mcpUrl,
		env: { CI_OIDC_TOKEN: 'ci-jwt' },
		fetchFn,
		backend,
	})
	const fresh = { ...credentials, expiresAt: Date.now() + 50_000 }
	const next = await refreshStoredCredentials({
		credentials: fresh,
		backend,
		fetchFn,
		apiUrl,
	})
	assert.equal(next.accessToken, fresh.accessToken)
})

test('a token passed by env cannot be renewed on its own, so expiry is reported', async () => {
	const backend = memoryKeyring()
	const { fetchFn } = fakeFetch()
	const { credentials } = await authOidc({
		org: 'acme',
		profile: 'release-bot',
		source: { kind: 'env', name: 'CI_OIDC_TOKEN' },
		apiUrl,
		mcpUrl,
		env: { CI_OIDC_TOKEN: 'ci-jwt' },
		fetchFn,
		backend,
	})
	assert.equal(credentials.oidc?.source, 'manual')
	await assert.rejects(
		refreshStoredCredentials({
			credentials: { ...credentials, expiresAt: Date.now() - 1 },
			backend,
			fetchFn,
			apiUrl,
		}),
		{ name: 'SavedCredentialExpiredError' },
	)
})

test('a refused exchange names the reason and saves nothing', async () => {
	const backend = memoryKeyring()
	const { fetchFn } = fakeFetch({ exchangeStatus: 401 })
	await assert.rejects(
		authOidc({
			org: 'acme',
			profile: 'release-bot',
			source: { kind: 'env', name: 'CI_OIDC_TOKEN' },
			apiUrl,
			mcpUrl,
			env: { CI_OIDC_TOKEN: 'ci-jwt' },
			fetchFn,
			backend,
		}),
		(error: unknown) =>
			error instanceof OidcExchangeError &&
			error.reason === 'no_matching_rule' &&
			error.message.includes('no_matching_rule'),
	)
	assert.equal(backend.value, null)
})

test('GitHub without id-token permission explains what to add', async () => {
	await assert.rejects(
		authOidc({
			org: 'acme',
			profile: 'release-bot',
			source: { kind: 'github-actions' },
			apiUrl,
			mcpUrl,
			env: {},
			backend: memoryKeyring(),
		}),
		/id-token: write/,
	)
})
