import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { assertPublicHttpsUrl } from '#mcp/events/ssrf.ts'
import type { PackageWebhookOidcJwtVerificationEntry } from '#worker/package-registry/manifest.ts'

/**
 * Inbound webhook OIDC JWT verification (`verification.type: 'oidc-jwt'`).
 * Separate from `#worker/oidc/`, which is Kody's own issuer: this checks
 * bearer tokens other issuers sign for deliveries to a minted webhook URL.
 */

export const webhookOidcClockSkewSeconds = 60
export const webhookOidcMaxTokenBytes = 8 * 1024
export const webhookOidcMaxJwksBytes = 64 * 1024
export const webhookOidcMaxJwksKeys = 20
export const webhookOidcMaxCachedJwks = 32
/** Floor on JWKS cache lifetime, and the cooldown between unknown-kid refreshes. */
export const webhookOidcMinJwksTtlMs = 60 * 1000
export const webhookOidcMaxJwksTtlMs = 24 * 60 * 60 * 1000
export const webhookOidcDefaultJwksTtlMs = 60 * 60 * 1000
const jwksFetchTimeoutMs = 5_000

export type WebhookOidcJwtFailure =
	| 'oidc_missing_token'
	| 'oidc_malformed_token'
	| 'oidc_unsupported_alg'
	| 'oidc_jwks_unavailable'
	| 'oidc_unknown_kid'
	| 'oidc_invalid_signature'
	| 'oidc_wrong_issuer'
	| 'oidc_wrong_audience'
	| 'oidc_expired'
	| 'oidc_not_yet_valid'
	| 'oidc_sub_mismatch'
	| 'oidc_email_mismatch'
	| 'oidc_email_unverified'

export type WebhookOidcJwtResult =
	| { ok: true; claims: Record<string, unknown> }
	| { ok: false; error: WebhookOidcJwtFailure }

type JwtAlgorithm = 'RS256' | 'ES256'

const algorithms: Record<
	JwtAlgorithm,
	{
		kty: 'RSA' | 'EC'
		importParams: RsaHashedImportParams | EcKeyImportParams
		verifyParams: AlgorithmIdentifier | EcdsaParams
	}
> = {
	RS256: {
		kty: 'RSA',
		importParams: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		verifyParams: { name: 'RSASSA-PKCS1-v1_5' },
	},
	ES256: {
		kty: 'EC',
		importParams: { name: 'ECDSA', namedCurve: 'P-256' },
		verifyParams: { name: 'ECDSA', hash: 'SHA-256' },
	},
}

type Jwk = Record<string, unknown> & { kid?: string; kty?: string }

type CachedJwks = {
	keys: Array<Jwk>
	fetchedAtMs: number
	expiresAtMs: number
}

// Settled key sets only, never promises, so no request owns a cache entry.
const jwksCache = isolateCollection(new Map<string, CachedJwks>())

/**
 * Verify the `Authorization: Bearer` JWT on a webhook delivery against the
 * declared issuer, JWKS, audience, and optional email. Fails closed: any
 * missing, malformed, or unverifiable token is a failure.
 */
export async function verifyWebhookOidcJwt(input: {
	authorization: string | null
	verification: PackageWebhookOidcJwtVerificationEntry
	nowMs: number
}): Promise<WebhookOidcJwtResult> {
	const token = readBearerToken(input.authorization)
	if (!token) return { ok: false, error: 'oidc_missing_token' }
	const parsed = parseJwt(token)
	if (!parsed) return { ok: false, error: 'oidc_malformed_token' }
	const { header, claims, signingInput, signature } = parsed
	const alg = header.alg
	if (alg !== 'RS256' && alg !== 'ES256') {
		return { ok: false, error: 'oidc_unsupported_alg' }
	}
	if (header.crit !== undefined) {
		return { ok: false, error: 'oidc_malformed_token' }
	}
	const kid = typeof header.kid === 'string' ? header.kid : undefined
	if (header.kid !== undefined && kid === undefined) {
		return { ok: false, error: 'oidc_malformed_token' }
	}

	const jwksUrl = input.verification.jwksUrl
	let jwks: CachedJwks
	try {
		jwks = await loadJwks(jwksUrl, input.nowMs, false)
		if (
			kid !== undefined &&
			!jwks.keys.some((key) => key.kid === kid) &&
			input.nowMs - jwks.fetchedAtMs >= webhookOidcMinJwksTtlMs
		) {
			jwks = await loadJwks(jwksUrl, input.nowMs, true)
		}
	} catch (error) {
		console.warn('webhook-oidc-jwt-jwks-unavailable', { jwksUrl, error })
		return { ok: false, error: 'oidc_jwks_unavailable' }
	}
	const candidates = jwks.keys.filter((key) => isCompatibleKey(key, alg, kid))
	if (candidates.length === 0) return { ok: false, error: 'oidc_unknown_kid' }

	let verified = false
	for (const jwk of candidates) {
		if (await verifySignature(jwk, alg, signingInput, signature)) {
			verified = true
			break
		}
	}
	if (!verified) return { ok: false, error: 'oidc_invalid_signature' }

	const nowSeconds = input.nowMs / 1000
	if (claims.iss !== input.verification.issuer) {
		return { ok: false, error: 'oidc_wrong_issuer' }
	}
	const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
	if (!audiences.includes(input.verification.audience)) {
		return { ok: false, error: 'oidc_wrong_audience' }
	}
	if (
		typeof claims.exp !== 'number' ||
		claims.exp + webhookOidcClockSkewSeconds <= nowSeconds
	) {
		return { ok: false, error: 'oidc_expired' }
	}
	if (claims.nbf !== undefined) {
		if (
			typeof claims.nbf !== 'number' ||
			claims.nbf - webhookOidcClockSkewSeconds > nowSeconds
		) {
			return { ok: false, error: 'oidc_not_yet_valid' }
		}
	}
	if (
		typeof claims.iat === 'number' &&
		claims.iat - webhookOidcClockSkewSeconds > nowSeconds
	) {
		return { ok: false, error: 'oidc_not_yet_valid' }
	}
	const expectedSub = input.verification.sub
	if (expectedSub !== undefined && claims.sub !== expectedSub) {
		return { ok: false, error: 'oidc_sub_mismatch' }
	}
	const expectedEmail = input.verification.email
	if (expectedEmail !== undefined) {
		if (
			typeof claims.email !== 'string' ||
			claims.email.toLowerCase() !== expectedEmail.toLowerCase()
		) {
			return { ok: false, error: 'oidc_email_mismatch' }
		}
		if (claims.email_verified !== undefined && claims.email_verified !== true) {
			return { ok: false, error: 'oidc_email_unverified' }
		}
	}
	return { ok: true, claims }
}

function readBearerToken(authorization: string | null) {
	const match = /^Bearer[ ]+([^\s]+)[ ]*$/i.exec(authorization ?? '')
	const token = match?.[1]
	if (!token || token.length > webhookOidcMaxTokenBytes) return null
	return token
}

function parseJwt(token: string) {
	const parts = token.split('.')
	if (parts.length !== 3) return null
	const [encodedHeader, encodedClaims, encodedSignature] = parts as [
		string,
		string,
		string,
	]
	try {
		const header = parseJsonObject(base64UrlDecode(encodedHeader))
		const claims = parseJsonObject(base64UrlDecode(encodedClaims))
		const signature = base64UrlDecode(encodedSignature)
		if (!header || !claims || signature.byteLength === 0) return null
		return {
			header,
			claims,
			signature,
			signingInput: new TextEncoder().encode(
				`${encodedHeader}.${encodedClaims}`,
			),
		}
	} catch {
		return null
	}
}

function parseJsonObject(bytes: Uint8Array) {
	const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null
}

function base64UrlDecode(value: string) {
	if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Invalid base64url.')
	const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
	const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes
}

function isCompatibleKey(jwk: Jwk, alg: JwtAlgorithm, kid: string | undefined) {
	if (kid !== undefined && jwk.kid !== kid) return false
	if (jwk.kty !== algorithms[alg].kty) return false
	if (alg === 'ES256' && jwk.crv !== 'P-256') return false
	if (jwk.alg !== undefined && jwk.alg !== alg) return false
	if (jwk.use !== undefined && jwk.use !== 'sig') return false
	return true
}

async function verifySignature(
	jwk: Jwk,
	alg: JwtAlgorithm,
	signingInput: Uint8Array<ArrayBuffer>,
	signature: Uint8Array<ArrayBuffer>,
) {
	const { importParams, verifyParams } = algorithms[alg]
	try {
		const publicJwk: JsonWebKey =
			alg === 'RS256'
				? { kty: 'RSA', n: String(jwk.n), e: String(jwk.e) }
				: {
						kty: 'EC',
						crv: 'P-256',
						x: String(jwk.x),
						y: String(jwk.y),
					}
		const key = await crypto.subtle.importKey(
			'jwk',
			publicJwk,
			importParams,
			false,
			['verify'],
		)
		return await crypto.subtle.verify(
			verifyParams,
			key,
			signature,
			signingInput,
		)
	} catch (error) {
		console.warn('webhook-oidc-jwt-key-unusable', { kid: jwk.kid, error })
		return false
	}
}

async function loadJwks(url: string, nowMs: number, forceRefresh: boolean) {
	const cached = jwksCache.get(url)
	if (cached && !forceRefresh && cached.expiresAtMs > nowMs) return cached
	const loaded = await fetchJwks(url, nowMs)
	jwksCache.delete(url)
	jwksCache.set(url, loaded)
	while (jwksCache.size > webhookOidcMaxCachedJwks) {
		const oldest = jwksCache.keys().next().value
		if (oldest === undefined) break
		jwksCache.delete(oldest)
	}
	return loaded
}

async function fetchJwks(url: string, nowMs: number): Promise<CachedJwks> {
	const validated = assertPublicHttpsUrl(url, 'verification.jwksUrl')
	// The deadline covers the body too, so a stalled body cannot hold ingress.
	const { text, cacheControl } = await withDeadline(
		{ label: 'webhook oidc jwks fetch', timeoutMs: jwksFetchTimeoutMs },
		async (signal) => {
			const response = await fetch(validated, {
				headers: { accept: 'application/json' },
				// Workers reject `redirect: 'error'`; a 3xx is not ok and fails below.
				redirect: 'manual',
				signal,
			})
			if (!response.ok || !response.body) {
				await response.body?.cancel()
				throw new Error(`JWKS fetch failed with ${String(response.status)}.`)
			}
			return {
				text: await readBoundedText(response.body, webhookOidcMaxJwksBytes),
				cacheControl: response.headers.get('cache-control'),
			}
		},
	)
	const parsed: unknown = JSON.parse(text)
	const keys =
		parsed && typeof parsed === 'object' && 'keys' in parsed
			? (parsed as { keys: unknown }).keys
			: null
	if (!Array.isArray(keys)) throw new Error('JWKS has no keys array.')
	return {
		keys: keys
			.filter(
				(key): key is Jwk =>
					Boolean(key) && typeof key === 'object' && !Array.isArray(key),
			)
			.slice(0, webhookOidcMaxJwksKeys),
		fetchedAtMs: nowMs,
		expiresAtMs: nowMs + jwksTtlMs(cacheControl),
	}
}

async function readBoundedText(
	body: ReadableStream<Uint8Array>,
	maxBytes: number,
) {
	const reader = body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	// Ends when the stream is done or the byte cap throws.
	for (;;) {
		const chunk = await reader.read()
		if (chunk.done) break
		total += chunk.value.byteLength
		if (total > maxBytes) {
			await reader.cancel()
			throw new Error('JWKS response is too large.')
		}
		chunks.push(chunk.value)
	}
	const bytes = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return new TextDecoder().decode(bytes)
}

/** `max-age` from Cache-Control, clamped; `no-store`/`no-cache` use the floor. */
function jwksTtlMs(cacheControl: string | null) {
	const directives = (cacheControl ?? '').toLowerCase()
	if (/(?:^|[\s,])(?:no-store|no-cache)(?:$|[\s,])/.test(directives)) {
		return webhookOidcMinJwksTtlMs
	}
	const maxAge = /(?:^|[\s,])max-age=(\d+)/.exec(directives)?.[1]
	const ttlMs =
		maxAge === undefined ? webhookOidcDefaultJwksTtlMs : Number(maxAge) * 1000
	return Math.min(
		webhookOidcMaxJwksTtlMs,
		Math.max(webhookOidcMinJwksTtlMs, ttlMs),
	)
}
