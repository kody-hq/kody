import { afterEach, expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type { PackageWebhookOidcJwtVerificationEntry } from '#worker/package-registry/manifest.ts'
import {
	verifyWebhookOidcJwt,
	webhookOidcMaxJwksBytes,
	webhookOidcMinJwksTtlMs,
} from './oidc-jwt.ts'

const issuer = 'https://idp.acme.dev'
const audience = 'https://hooks.acme.dev/pubsub-push'
const nowMs = Date.parse('2026-12-01T12:00:00.000Z')
const nowSeconds = nowMs / 1000

let jwksCounter = 0
function nextJwksUrl() {
	jwksCounter += 1
	return `https://idp.acme.dev/jwks/${String(jwksCounter)}`
}

type SigningKey = { kid: string; privateKey: CryptoKey; publicJwk: JsonWebKey }

async function rsaKey(kid: string): Promise<SigningKey> {
	const pair = (await crypto.subtle.generateKey(
		{
			name: 'RSASSA-PKCS1-v1_5',
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: 'SHA-256',
		},
		true,
		['sign', 'verify'],
	)) as CryptoKeyPair
	return {
		kid,
		privateKey: pair.privateKey,
		publicJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
	}
}

async function ecKey(kid: string): Promise<SigningKey> {
	const pair = (await crypto.subtle.generateKey(
		{ name: 'ECDSA', namedCurve: 'P-256' },
		true,
		['sign', 'verify'],
	)) as CryptoKeyPair
	return {
		kid,
		privateKey: pair.privateKey,
		publicJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
	}
}

function base64Url(bytes: Uint8Array | string) {
	const data =
		typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
	let binary = ''
	for (const byte of data) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function validClaims(overrides: Record<string, unknown> = {}) {
	return {
		iss: issuer,
		aud: audience,
		iat: nowSeconds - 10,
		exp: nowSeconds + 3600,
		email: 'push-sender@acme.dev',
		email_verified: true,
		sub: '1234567890',
		...overrides,
	}
}

async function signJwt(
	key: SigningKey,
	claims: Record<string, unknown>,
	header: Record<string, unknown> = {},
) {
	const alg = key.privateKey.algorithm.name === 'ECDSA' ? 'ES256' : 'RS256'
	const signingInput = `${base64Url(JSON.stringify({ alg, kid: key.kid, typ: 'JWT', ...header }))}.${base64Url(JSON.stringify(claims))}`
	const signature = await crypto.subtle.sign(
		alg === 'ES256'
			? { name: 'ECDSA', hash: 'SHA-256' }
			: { name: 'RSASSA-PKCS1-v1_5' },
		key.privateKey,
		new TextEncoder().encode(signingInput),
	)
	return `${signingInput}.${base64Url(new Uint8Array(signature))}`
}

function jwksBody(keys: Array<SigningKey>) {
	return JSON.stringify({
		keys: keys.map((key) => ({ ...key.publicJwk, kid: key.kid, use: 'sig' })),
	})
}

function stubJwksFetch(
	responses: Array<() => Response>,
): ReturnType<typeof vi.fn> {
	const fetchMock = vi.fn(async () => {
		const next = responses.shift()
		if (!next) throw new Error('unexpected JWKS fetch')
		return next()
	})
	vi.stubGlobal('fetch', fetchMock)
	return fetchMock
}

function jwksResponse(keys: Array<SigningKey>, cacheControl?: string) {
	return () =>
		new Response(jwksBody(keys), {
			headers: {
				'content-type': 'application/json',
				...(cacheControl ? { 'cache-control': cacheControl } : {}),
			},
		})
}

function config(
	jwksUrl: string,
	overrides: Partial<PackageWebhookOidcJwtVerificationEntry> = {},
): PackageWebhookOidcJwtVerificationEntry {
	return { type: 'oidc-jwt', issuer, jwksUrl, audience, ...overrides }
}

afterEach(() => {
	vi.unstubAllGlobals()
})

test('accepts RS256 and ES256 tokens signed by a JWKS key and checks every claim', async () => {
	const rsa = await rsaKey('rsa-1')
	const ec = await ecKey('ec-1')
	const jwksUrl = nextJwksUrl()
	const fetchMock = stubJwksFetch([jwksResponse([rsa, ec], 'max-age=3600')])
	const verification = config(jwksUrl, { email: 'Push-Sender@acme.dev' })
	const verify = async (token: string, at = nowMs) =>
		await verifyWebhookOidcJwt({
			authorization: `Bearer ${token}`,
			verification,
			nowMs: at,
		})

	expect(await verify(await signJwt(rsa, validClaims()))).toMatchObject({
		ok: true,
		claims: { email: 'push-sender@acme.dev' },
	})
	expect((await verify(await signJwt(ec, validClaims()))).ok).toBe(true)
	expect(
		(
			await verify(
				await signJwt(rsa, validClaims({ aud: ['other', audience] })),
			)
		).ok,
	).toBe(true)
	// Within clock skew on both ends.
	expect(
		(
			await verify(
				await signJwt(
					rsa,
					validClaims({ exp: nowSeconds - 30, nbf: nowSeconds + 30 }),
				),
			)
		).ok,
	).toBe(true)
	// Cached: one fetch for all of the above.
	expect(fetchMock).toHaveBeenCalledTimes(1)

	const reject = async (token: string) => (await verify(token)).ok === false
	const failure = async (token: string) => {
		const result = await verify(token)
		return result.ok ? null : result.error
	}
	expect(
		await failure(
			await signJwt(rsa, validClaims({ iss: 'https://evil.acme.dev' })),
		),
	).toBe('oidc_wrong_issuer')
	expect(
		await failure(
			await signJwt(rsa, validClaims({ aud: 'https://other.acme.dev' })),
		),
	).toBe('oidc_wrong_audience')
	expect(
		await failure(await signJwt(rsa, validClaims({ exp: nowSeconds - 120 }))),
	).toBe('oidc_expired')
	expect(
		await failure(await signJwt(rsa, validClaims({ exp: undefined }))),
	).toBe('oidc_expired')
	expect(
		await failure(await signJwt(rsa, validClaims({ nbf: nowSeconds + 120 }))),
	).toBe('oidc_not_yet_valid')
	expect(
		await failure(
			await signJwt(rsa, validClaims({ email: 'someone-else@acme.dev' })),
		),
	).toBe('oidc_email_mismatch')
	expect(
		await failure(await signJwt(rsa, validClaims({ email: undefined }))),
	).toBe('oidc_email_mismatch')
	expect(
		await failure(await signJwt(rsa, validClaims({ email_verified: false }))),
	).toBe('oidc_email_unverified')
	expect(
		await failure(await signJwt(rsa, validClaims({ email_verified: 'false' }))),
	).toBe('oidc_email_unverified')
	expect(
		await reject(
			await signJwt(rsa, validClaims({ email_verified: undefined })),
		),
	).toBe(false)
	expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('matches a pinned sub exactly and requires both claims when both are pinned', async () => {
	const key = await rsaKey('rsa-sub')
	const jwksUrl = nextJwksUrl()
	stubJwksFetch([jwksResponse([key], 'max-age=3600')])
	const subject = 'Acme:Push'
	const verify = async (claims: Record<string, unknown>, email?: string) =>
		verifyWebhookOidcJwt({
			authorization: `Bearer ${await signJwt(key, validClaims(claims))}`,
			verification: config(jwksUrl, { sub: subject, email }),
			nowMs,
		})

	expect(await verify({ sub: subject, email: undefined })).toMatchObject({
		ok: true,
	})
	for (const sub of [undefined, 'acme:push', 'Acme:Push ', 123]) {
		expect(await verify({ sub })).toEqual({
			ok: false,
			error: 'oidc_sub_mismatch',
		})
	}
	const email = 'push-sender@acme.dev'
	expect(await verify({ sub: subject }, email)).toMatchObject({ ok: true })
	expect(await verify({ sub: 'other' }, email)).toEqual({
		ok: false,
		error: 'oidc_sub_mismatch',
	})
	expect(
		await verify({ sub: subject, email: 'other@acme.dev' }, email),
	).toEqual({
		ok: false,
		error: 'oidc_email_mismatch',
	})
})

test('rejects missing, malformed, forged, and disallowed-algorithm tokens', async () => {
	const rsa = await rsaKey('rsa-1')
	const attacker = await rsaKey('rsa-1')
	const jwksUrl = nextJwksUrl()
	stubJwksFetch([jwksResponse([rsa], 'max-age=3600')])
	const verification = config(jwksUrl)
	const failure = async (authorization: string | null) => {
		const result = await verifyWebhookOidcJwt({
			authorization,
			verification,
			nowMs,
		})
		return result.ok ? null : result.error
	}

	expect(await failure(null)).toBe('oidc_missing_token')
	expect(await failure('')).toBe('oidc_missing_token')
	expect(await failure('Basic dXNlcjpwYXNz')).toBe('oidc_missing_token')
	expect(await failure(`Bearer ${'a'.repeat(9000)}`)).toBe('oidc_missing_token')
	expect(await failure('Bearer not-a-jwt')).toBe('oidc_malformed_token')
	expect(await failure('Bearer a.b.c')).toBe('oidc_malformed_token')

	const valid = await signJwt(rsa, validClaims())
	expect(await failure(`Bearer ${valid}`)).toBeNull()

	// Same kid, different private key: forged.
	expect(
		await failure(`Bearer ${await signJwt(attacker, validClaims())}`),
	).toBe('oidc_invalid_signature')
	// Tampered claims under the original signature.
	const [header, , signature] = valid.split('.')
	const tampered = `${header}.${base64Url(JSON.stringify(validClaims({ sub: 'other' })))}.${signature}`
	expect(await failure(`Bearer ${tampered}`)).toBe('oidc_invalid_signature')

	const unsigned = `${base64Url(JSON.stringify({ alg: 'none', kid: 'rsa-1' }))}.${base64Url(JSON.stringify(validClaims()))}.`
	expect(await failure(`Bearer ${unsigned}`)).toBe('oidc_malformed_token')
	const noneWithSig = `${base64Url(JSON.stringify({ alg: 'none', kid: 'rsa-1' }))}.${base64Url(JSON.stringify(validClaims()))}.${signature}`
	expect(await failure(`Bearer ${noneWithSig}`)).toBe('oidc_unsupported_alg')
	const hs256 = `${base64Url(JSON.stringify({ alg: 'HS256', kid: 'rsa-1' }))}.${base64Url(JSON.stringify(validClaims()))}.${signature}`
	expect(await failure(`Bearer ${hs256}`)).toBe('oidc_unsupported_alg')
	const rs384 = `${base64Url(JSON.stringify({ alg: 'RS384', kid: 'rsa-1' }))}.${base64Url(JSON.stringify(validClaims()))}.${signature}`
	expect(await failure(`Bearer ${rs384}`)).toBe('oidc_unsupported_alg')
	// An RSA key cannot verify an ES256 header.
	expect(
		await failure(
			`Bearer ${await signJwt(rsa, validClaims(), { alg: 'ES256' })}`,
		),
	).toBe('oidc_unknown_kid')
	expect(
		await failure(
			`Bearer ${await signJwt(rsa, validClaims(), { crit: ['exp'] })}`,
		),
	).toBe('oidc_malformed_token')
})

test('an unknown kid refreshes the JWKS once, then waits out the cooldown', async () => {
	const oldKey = await rsaKey('old')
	const newKey = await rsaKey('new')
	const jwksUrl = nextJwksUrl()
	const fetchMock = stubJwksFetch([
		jwksResponse([oldKey], 'public, max-age=3600'),
		jwksResponse([oldKey, newKey], 'public, max-age=3600'),
		jwksResponse([oldKey, newKey], 'public, max-age=3600'),
	])
	const verification = config(jwksUrl)
	const verify = async (token: string, at: number) =>
		await verifyWebhookOidcJwt({
			authorization: `Bearer ${token}`,
			verification,
			nowMs: at,
		})

	expect((await verify(await signJwt(oldKey, validClaims()), nowMs)).ok).toBe(
		true,
	)
	expect(fetchMock).toHaveBeenCalledTimes(1)

	// Unknown kid inside the cooldown: no refetch, rejected.
	const rotated = await signJwt(newKey, validClaims())
	expect(await verify(rotated, nowMs + 1_000)).toEqual({
		ok: false,
		error: 'oidc_unknown_kid',
	})
	expect(fetchMock).toHaveBeenCalledTimes(1)

	// After the cooldown: exactly one refresh, then accepted.
	const later = nowMs + webhookOidcMinJwksTtlMs
	expect((await verify(rotated, later)).ok).toBe(true)
	expect(fetchMock).toHaveBeenCalledTimes(2)

	// A kid that is still unknown after a refresh does not loop.
	const stranger = await rsaKey('stranger')
	expect(
		await verify(await signJwt(stranger, validClaims()), later + 1_000),
	).toEqual({
		ok: false,
		error: 'oidc_unknown_kid',
	})
	expect(fetchMock).toHaveBeenCalledTimes(2)
	expect(
		await verify(
			await signJwt(stranger, validClaims()),
			later + webhookOidcMinJwksTtlMs,
		),
	).toEqual({ ok: false, error: 'oidc_unknown_kid' })
	expect(fetchMock).toHaveBeenCalledTimes(3)
})

test('JWKS cache honors max-age with a floor, and refetches after it expires', async () => {
	const key = await rsaKey('k')
	const jwksUrl = nextJwksUrl()
	const fetchMock = stubJwksFetch([
		jwksResponse([key], 'no-store'),
		jwksResponse([key], 'max-age=120'),
		jwksResponse([key], 'max-age=120'),
	])
	const verification = config(jwksUrl)
	const token = await signJwt(key, validClaims())
	const verify = async (at: number) =>
		(
			await verifyWebhookOidcJwt({
				authorization: `Bearer ${token}`,
				verification,
				nowMs: at,
			})
		).ok

	expect(await verify(nowMs)).toBe(true)
	expect(await verify(nowMs + webhookOidcMinJwksTtlMs - 1)).toBe(true)
	expect(fetchMock).toHaveBeenCalledTimes(1)
	expect(await verify(nowMs + webhookOidcMinJwksTtlMs)).toBe(true)
	expect(fetchMock).toHaveBeenCalledTimes(2)
	expect(await verify(nowMs + webhookOidcMinJwksTtlMs + 119_000)).toBe(true)
	expect(fetchMock).toHaveBeenCalledTimes(2)
	expect(await verify(nowMs + webhookOidcMinJwksTtlMs + 120_000)).toBe(true)
	expect(fetchMock).toHaveBeenCalledTimes(3)
})

test('JWKS fetch failures, oversized bodies, and non-public URLs fail closed', async () => {
	consoleWarn.mockImplementation(() => {})
	const key = await rsaKey('k')
	const token = await signJwt(key, validClaims())
	const failure = async (jwksUrl: string) => {
		const result = await verifyWebhookOidcJwt({
			authorization: `Bearer ${token}`,
			verification: config(jwksUrl),
			nowMs,
		})
		return result.ok ? null : result.error
	}

	stubJwksFetch([() => new Response('nope', { status: 500 })])
	expect(await failure(nextJwksUrl())).toBe('oidc_jwks_unavailable')

	consoleWarn.mockClear()
	const redirectMock = stubJwksFetch([
		() =>
			new Response(null, {
				status: 302,
				headers: { location: 'https://evil.acme.dev/jwks' },
			}),
	])
	expect(await failure(nextJwksUrl())).toBe('oidc_jwks_unavailable')
	expect(redirectMock).toHaveBeenCalledOnce()
	expect(redirectMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' })
	expect(consoleWarn).toHaveBeenCalledWith(
		'webhook-oidc-jwt-jwks-unavailable',
		expect.objectContaining({ error: expect.any(Error) }),
	)

	stubJwksFetch([
		() =>
			new Response(
				JSON.stringify({ keys: [], pad: 'x'.repeat(webhookOidcMaxJwksBytes) }),
			),
	])
	expect(await failure(nextJwksUrl())).toBe('oidc_jwks_unavailable')

	stubJwksFetch([() => new Response('{"no":"keys"}')])
	expect(await failure(nextJwksUrl())).toBe('oidc_jwks_unavailable')

	// Headers arrive but the body stalls: the fetch deadline still applies.
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
	try {
		stubJwksFetch([() => new Response(new ReadableStream({ pull() {} }))])
		const stalled = failure(nextJwksUrl())
		await vi.advanceTimersByTimeAsync(5_000)
		expect(await stalled).toBe('oidc_jwks_unavailable')
	} finally {
		vi.useRealTimers()
	}

	const fetchMock = stubJwksFetch([])
	expect(await failure('https://127.0.0.1/jwks')).toBe('oidc_jwks_unavailable')
	expect(await failure('https://localhost/jwks')).toBe('oidc_jwks_unavailable')
	expect(fetchMock).not.toHaveBeenCalled()
})
