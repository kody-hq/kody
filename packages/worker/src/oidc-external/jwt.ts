import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { assertPublicHttpsUrl } from '#mcp/events/ssrf.ts'

/**
 * Verification of JWTs other issuers sign (webhook OIDC deliveries, CI OIDC
 * token exchange). Separate from `#worker/oidc/`, which is Kody's own issuer.
 *
 * Discovery and JWKS fetches are HTTPS only to public hosts, never follow a
 * redirect (so a redirect cannot reach a private address), and are capped in
 * size and time. Key sets are cached per isolate, settled values only.
 */

export const externalOidcClockSkewSeconds = 60
export const externalOidcMaxTokenBytes = 8 * 1024
export const externalOidcMaxJwksBytes = 64 * 1024
const maxJwksKeys = 20
const maxCachedEntries = 32
/** Floor on JWKS cache lifetime, and the cooldown between unknown-kid refreshes. */
export const externalOidcMinJwksTtlMs = 60 * 1000
const maxJwksTtlMs = 24 * 60 * 60 * 1000
const defaultJwksTtlMs = 60 * 60 * 1000
const fetchTimeoutMs = 5_000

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

export type Jwk = Record<string, unknown> & { kid?: string; kty?: string }

type CachedJwks = {
	keys: Array<Jwk>
	fetchedAtMs: number
	expiresAtMs: number
}

export type ParsedJwt = {
	header: Record<string, unknown>
	claims: Record<string, unknown>
	signingInput: Uint8Array<ArrayBuffer>
	signature: Uint8Array<ArrayBuffer>
}

export type JwtSignatureFailure =
	| 'oidc_malformed_token'
	| 'oidc_unsupported_alg'
	| 'oidc_jwks_unavailable'
	| 'oidc_unknown_kid'
	| 'oidc_invalid_signature'

export type JwtTimeFailure = 'oidc_expired' | 'oidc_not_yet_valid'

// Settled key sets only, never promises, so no request owns a cache entry.
const jwksCache = isolateCollection(new Map<string, CachedJwks>())
const discoveryCache = isolateCollection(
	new Map<string, { jwksUri: string; expiresAtMs: number }>(),
)

export function parseJwt(token: string): ParsedJwt | null {
	if (token.length > externalOidcMaxTokenBytes) return null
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

/**
 * Check the JWT signature against the JWKS at `jwksUrl`. An unknown kid
 * refreshes the key set once per cooldown. `acceptKey` narrows the usable keys
 * (key pinning); `onKeys` sees every key set used, for key change alerts.
 */
export async function verifyJwtSignature(input: {
	jwt: ParsedJwt
	jwksUrl: string
	nowMs: number
	logPrefix: string
	acceptKey?: (jwk: Jwk) => Promise<boolean>
	onKeys?: (keys: ReadonlyArray<Jwk>) => void
}): Promise<{ ok: true } | { ok: false; error: JwtSignatureFailure }> {
	const { header, signingInput, signature } = input.jwt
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
	let jwks: CachedJwks
	try {
		jwks = await loadJwks(input.jwksUrl, input.nowMs, false)
		if (
			kid !== undefined &&
			!jwks.keys.some((key) => key.kid === kid) &&
			input.nowMs - jwks.fetchedAtMs >= externalOidcMinJwksTtlMs
		) {
			jwks = await loadJwks(input.jwksUrl, input.nowMs, true)
		}
	} catch (error) {
		console.warn(`${input.logPrefix}-jwks-unavailable`, {
			jwksUrl: input.jwksUrl,
			error,
		})
		return { ok: false, error: 'oidc_jwks_unavailable' }
	}
	input.onKeys?.(jwks.keys)
	const candidates: Array<Jwk> = []
	for (const key of jwks.keys) {
		if (!isCompatibleKey(key, alg, kid)) continue
		if (input.acceptKey && !(await input.acceptKey(key))) continue
		candidates.push(key)
	}
	if (candidates.length === 0) return { ok: false, error: 'oidc_unknown_kid' }
	for (const jwk of candidates) {
		if (
			await verifySignature(jwk, alg, signingInput, signature, input.logPrefix)
		) {
			return { ok: true }
		}
	}
	return { ok: false, error: 'oidc_invalid_signature' }
}

/** `exp` is required; `nbf` and `iat` must not be in the future (with skew). */
export function checkJwtTimes(
	claims: Record<string, unknown>,
	nowMs: number,
): JwtTimeFailure | null {
	const nowSeconds = nowMs / 1000
	if (
		typeof claims.exp !== 'number' ||
		claims.exp + externalOidcClockSkewSeconds <= nowSeconds
	) {
		return 'oidc_expired'
	}
	if (claims.nbf !== undefined) {
		if (
			typeof claims.nbf !== 'number' ||
			claims.nbf - externalOidcClockSkewSeconds > nowSeconds
		) {
			return 'oidc_not_yet_valid'
		}
	}
	if (
		typeof claims.iat === 'number' &&
		claims.iat - externalOidcClockSkewSeconds > nowSeconds
	) {
		return 'oidc_not_yet_valid'
	}
	return null
}

export function jwtAudiences(claims: Record<string, unknown>): Array<string> {
	const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
	return aud.filter((value): value is string => typeof value === 'string')
}

/**
 * `jwks_uri` from the issuer's OpenID discovery document. The document's
 * `issuer` must equal `issuerUrl`, and `jwks_uri` must be a public HTTPS URL.
 */
export async function discoverJwksUri(
	issuerUrl: string,
	nowMs: number,
): Promise<string> {
	const cached = discoveryCache.get(issuerUrl)
	if (cached && cached.expiresAtMs > nowMs) return cached.jwksUri
	const discoveryUrl = `${issuerUrl.replace(/\/+$/, '')}/.well-known/openid-configuration`
	const { text, cacheControl } = await fetchBoundedJson(
		discoveryUrl,
		'issuer',
		'oidc discovery fetch',
	)
	const parsed: unknown = JSON.parse(text)
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('Discovery document is not an object.')
	}
	const document = parsed as { issuer?: unknown; jwks_uri?: unknown }
	if (document.issuer !== issuerUrl) {
		throw new Error('Discovery document names a different issuer.')
	}
	if (typeof document.jwks_uri !== 'string') {
		throw new Error('Discovery document has no jwks_uri.')
	}
	const jwksUri = assertPublicHttpsUrl(document.jwks_uri, 'jwks_uri').href
	discoveryCache.delete(issuerUrl)
	discoveryCache.set(issuerUrl, {
		jwksUri,
		expiresAtMs: nowMs + cacheTtlMs(cacheControl),
	})
	trimCache(discoveryCache)
	return jwksUri
}

/** RFC 7638 JWK SHA-256 thumbprint, base64url. Null for unusable keys. */
export async function jwkThumbprint(jwk: Jwk): Promise<string | null> {
	let members: Record<string, string>
	if (
		jwk.kty === 'RSA' &&
		typeof jwk.e === 'string' &&
		typeof jwk.n === 'string'
	) {
		members = { e: jwk.e, kty: 'RSA', n: jwk.n }
	} else if (
		jwk.kty === 'EC' &&
		typeof jwk.crv === 'string' &&
		typeof jwk.x === 'string' &&
		typeof jwk.y === 'string'
	) {
		members = { crv: jwk.crv, kty: 'EC', x: jwk.x, y: jwk.y }
	} else {
		return null
	}
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(JSON.stringify(members)),
	)
	return base64UrlEncode(new Uint8Array(digest))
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

function base64UrlEncode(bytes: Uint8Array) {
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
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
	logPrefix: string,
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
		console.warn(`${logPrefix}-key-unusable`, { kid: jwk.kid, error })
		return false
	}
}

/** The (cached) key set at `jwksUrl`. Throws when it cannot be fetched. */
export async function loadJwksKeys(jwksUrl: string, nowMs: number) {
	return (await loadJwks(jwksUrl, nowMs, false)).keys
}

async function loadJwks(url: string, nowMs: number, forceRefresh: boolean) {
	const cached = jwksCache.get(url)
	if (cached && !forceRefresh && cached.expiresAtMs > nowMs) return cached
	const loaded = await fetchJwks(url, nowMs)
	jwksCache.delete(url)
	jwksCache.set(url, loaded)
	trimCache(jwksCache)
	return loaded
}

function trimCache(cache: Map<string, unknown>) {
	while (cache.size > maxCachedEntries) {
		const oldest = cache.keys().next().value
		if (oldest === undefined) break
		cache.delete(oldest)
	}
}

async function fetchJwks(url: string, nowMs: number): Promise<CachedJwks> {
	const { text, cacheControl } = await fetchBoundedJson(
		url,
		'verification.jwksUrl',
		'oidc jwks fetch',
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
			.slice(0, maxJwksKeys),
		fetchedAtMs: nowMs,
		expiresAtMs: nowMs + cacheTtlMs(cacheControl),
	}
}

async function fetchBoundedJson(url: string, field: string, label: string) {
	const validated = assertPublicHttpsUrl(url, field)
	// The deadline covers the body too, so a stalled body cannot hold ingress.
	return await withDeadline(
		{ label, timeoutMs: fetchTimeoutMs },
		async (signal) => {
			const response = await fetch(validated, {
				headers: { accept: 'application/json' },
				// Workers reject `redirect: 'error'`; a 3xx is not ok and fails below.
				redirect: 'manual',
				signal,
			})
			if (!response.ok || !response.body) {
				await response.body?.cancel()
				throw new Error(`Fetch failed with ${String(response.status)}.`)
			}
			return {
				text: await readBoundedText(response.body, externalOidcMaxJwksBytes),
				cacheControl: response.headers.get('cache-control'),
			}
		},
	)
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
			throw new Error('Response is too large.')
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
function cacheTtlMs(cacheControl: string | null) {
	const directives = (cacheControl ?? '').toLowerCase()
	if (/(?:^|[\s,])(?:no-store|no-cache)(?:$|[\s,])/.test(directives)) {
		return externalOidcMinJwksTtlMs
	}
	const maxAge = /(?:^|[\s,])max-age=(\d+)/.exec(directives)?.[1]
	const ttlMs = maxAge === undefined ? defaultJwksTtlMs : Number(maxAge) * 1000
	return Math.min(maxJwksTtlMs, Math.max(externalOidcMinJwksTtlMs, ttlMs))
}
