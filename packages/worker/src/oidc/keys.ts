import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { signJwt } from '#worker/mcp/capabilities/secrets/jwt-signing.ts'

type RsaPublicJwk = {
	kty: 'RSA'
	n: string
	e: string
}

const fixtureKid = 'kody-oidc-local-test'
const fixtureModulusSha256 =
	'aabef1953f1971cfa4a902cb845aba15b5788925dc2f84adee5f8c82d8a0c222'

const signingKeyCache = isolateState(() => ({
	material: null as {
		privateKeyPem: string
		publicJwk: RsaPublicJwk
		isFixture: boolean
	} | null,
}))

function allowsFixtureKey(env: Env) {
	return (
		env.WRANGLER_IS_LOCAL_DEV === 'true' || env.SENTRY_ENVIRONMENT === 'test'
	)
}

function pemToArrayBuffer(pem: string) {
	const base64 = pem
		.replace(/-----BEGIN PRIVATE KEY-----/g, '')
		.replace(/-----END PRIVATE KEY-----/g, '')
		.replace(/\s/g, '')
	if (!base64) {
		throw new Error('OIDC signing private key PEM is empty.')
	}
	const binary = atob(base64)
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes.buffer
}

async function importOidcSigningPrivateKey(privateKeyPem: string) {
	try {
		return await crypto.subtle.importKey(
			'pkcs8',
			pemToArrayBuffer(privateKeyPem),
			{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
			true,
			['sign'],
		)
	} catch {
		throw new Error(
			'OIDC_SIGNING_PRIVATE_KEY_PEM must contain a valid PKCS#8 RSA private key.',
		)
	}
}

function getOidcSigningKeyId(env: Env) {
	const kid = env.OIDC_SIGNING_KEY_ID?.trim()
	if (!kid) {
		throw new Error('Missing OIDC_SIGNING_KEY_ID for OIDC ID token signing.')
	}
	return kid
}

function getOidcSigningPrivateKeyPem(env: Env) {
	const raw = env.OIDC_SIGNING_PRIVATE_KEY_PEM?.trim()
	if (!raw) {
		throw new Error(
			'Missing OIDC_SIGNING_PRIVATE_KEY_PEM for OIDC ID token signing.',
		)
	}
	// Preview/dotenv may store PKCS#8 PEMs with literal `\n` escapes.
	const pem = raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw
	if (!pem.includes('BEGIN PRIVATE KEY')) {
		throw new Error(
			'OIDC_SIGNING_PRIVATE_KEY_PEM must contain a valid PKCS#8 PEM private key.',
		)
	}
	return pem
}

async function readSigningMaterial(privateKeyPem: string) {
	const cached = signingKeyCache.current.material
	if (cached?.privateKeyPem === privateKeyPem) return cached

	const privateKey = await importOidcSigningPrivateKey(privateKeyPem)
	const exported = (await crypto.subtle.exportKey(
		'jwk',
		privateKey,
	)) as JsonWebKey
	if (exported.kty !== 'RSA' || !exported.n || !exported.e) {
		throw new Error('OIDC signing key must be an RSA key.')
	}
	const publicJwk: RsaPublicJwk = {
		kty: 'RSA',
		n: exported.n,
		e: exported.e,
	}
	const modulusHash = await crypto.subtle.digest(
		'SHA-256',
		base64UrlToBytes(publicJwk.n),
	)
	const modulusHashHex = Array.from(new Uint8Array(modulusHash), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
	const isFixture = modulusHashHex === fixtureModulusSha256
	const material = { privateKeyPem, publicJwk, isFixture }
	signingKeyCache.current.material = material
	return material
}

async function resolveOidcSigningKey(env: Env) {
	const kid = getOidcSigningKeyId(env)
	const allowFixture = allowsFixtureKey(env)
	if (!allowFixture && kid === fixtureKid) {
		throw new Error(
			'The OIDC fixture key ID is only allowed in local development and tests.',
		)
	}
	const material = await readSigningMaterial(getOidcSigningPrivateKeyPem(env))
	if (!allowFixture && material.isFixture) {
		throw new Error(
			'The OIDC fixture signing key is only allowed in local development and tests.',
		)
	}
	return { kid, ...material }
}

export async function getOidcJwksDocument(env: Env) {
	const { kid, publicJwk } = await resolveOidcSigningKey(env)
	return {
		keys: [
			{
				...publicJwk,
				kid,
				alg: 'RS256',
				use: 'sig',
			},
		],
	}
}

export async function signOidcJwt(
	env: Env,
	claims: Record<string, unknown>,
	header: Record<string, unknown> = {},
) {
	const { privateKeyPem, kid } = await resolveOidcSigningKey(env)
	return signJwt({
		algorithm: 'RS256',
		privateKeyPem,
		header: { ...header, kid },
		claims,
	})
}

export async function verifyOidcJwtSignature(
	env: Env,
	jwt: string,
): Promise<Record<string, unknown> | null> {
	const segments = jwt.split('.')
	if (segments.length !== 3) return null
	const [encodedHeader, encodedPayload, encodedSignature] = segments
	if (!encodedHeader || !encodedPayload || !encodedSignature) return null

	let header: Record<string, unknown>
	let payload: Record<string, unknown>
	try {
		header = JSON.parse(
			new TextDecoder().decode(base64UrlToBytes(encodedHeader)),
		) as Record<string, unknown>
		payload = JSON.parse(
			new TextDecoder().decode(base64UrlToBytes(encodedPayload)),
		) as Record<string, unknown>
	} catch {
		return null
	}
	if (header.alg !== 'RS256') return null

	const { publicJwk } = await resolveOidcSigningKey(env)
	if (header.kid === fixtureKid && !allowsFixtureKey(env)) return null
	const key = await crypto.subtle.importKey(
		'jwk',
		{
			kty: 'RSA',
			n: publicJwk.n,
			e: publicJwk.e,
			alg: 'RS256',
		},
		{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		false,
		['verify'],
	)
	const signingInput = `${encodedHeader}.${encodedPayload}`
	let signature: ArrayBuffer
	try {
		signature = base64UrlToBytes(encodedSignature)
	} catch {
		return null
	}
	const valid = await crypto.subtle.verify(
		{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
		key,
		signature,
		new TextEncoder().encode(signingInput),
	)
	return valid ? payload : null
}

function base64UrlToBytes(value: string) {
	const padded = value.replace(/-/g, '+').replace(/_/g, '/')
	const padding = (4 - (padded.length % 4)) % 4
	const base64 = padded + '='.repeat(padding)
	const binary = atob(base64)
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes.buffer
}
