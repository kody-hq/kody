import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { signJwt } from '#worker/mcp/capabilities/secrets/jwt-signing.ts'

type RsaPublicJwk = {
	kty: 'RSA'
	n: string
	e: string
}

const signingKeyCache = isolateState(() => ({
	privateKey: null as CryptoKey | null,
	privateKeyPem: null as string | null,
	publicJwk: null as (RsaPublicJwk & { kid: string }) | null,
	publicJwkKid: null as string | null,
}))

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

const importOidcSigningPrivateKey = Effect.fn(
	'keys.importOidcSigningPrivateKey',
)(function* (privateKeyPem: string) {
	if (
		signingKeyCache.current.privateKey &&
		signingKeyCache.current.privateKeyPem === privateKeyPem
	) {
		return signingKeyCache.current.privateKey
	}
	const result1 = yield* Effect.gen(function* () {
		const key = yield* outbound(
			'keys.importOidcSigningPrivateKey.importKey',
			() =>
				crypto.subtle.importKey(
					'pkcs8',
					pemToArrayBuffer(privateKeyPem),
					{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
					true,
					['sign'],
				),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		signingKeyCache.current.privateKey = key
		signingKeyCache.current.privateKeyPem = privateKeyPem
		signingKeyCache.current.publicJwk = null
		signingKeyCache.current.publicJwkKid = null
		return { value: key } as const
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						return yield* Effect.fail(
							new Error(
								'OIDC_SIGNING_PRIVATE_KEY_PEM must contain a valid PKCS#8 RSA private key.',
							),
						)
					}),
		),
	)
	return result1.value
})

export function getOidcSigningKeyId(env: Env) {
	const kid = env.OIDC_SIGNING_KEY_ID?.trim()
	if (!kid) {
		throw new Error('Missing OIDC_SIGNING_KEY_ID for OIDC ID token signing.')
	}
	return kid
}

export function getOidcSigningPrivateKeyPem(env: Env) {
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

/** Cache the configured public key by kid; rotate the kid with the PEM. */
export const getOidcSigningPublicJwk = Effect.fn(
	'keys.getOidcSigningPublicJwk',
)(function* (env: Env) {
	const kid = getOidcSigningKeyId(env)
	if (
		signingKeyCache.current.publicJwk &&
		signingKeyCache.current.publicJwkKid === kid
	) {
		return signingKeyCache.current.publicJwk
	}
	const privateKeyPem = getOidcSigningPrivateKeyPem(env)
	const privateKey = yield* importOidcSigningPrivateKey(privateKeyPem)
	const exported = (yield* outbound(
		'keys.getOidcSigningPublicJwk.exportKey',
		() => crypto.subtle.exportKey('jwk', privateKey),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))) as JsonWebKey
	if (exported.kty !== 'RSA' || !exported.n || !exported.e) {
		return yield* Effect.fail(new Error('OIDC signing key must be an RSA key.'))
	}
	signingKeyCache.current.publicJwk = {
		kty: 'RSA',
		n: exported.n,
		e: exported.e,
		kid,
	}
	signingKeyCache.current.publicJwkKid = kid
	return signingKeyCache.current.publicJwk
})

export const getOidcJwksDocument = Effect.fn('keys.getOidcJwksDocument')(
	function* (env: Env) {
		const publicJwk = yield* getOidcSigningPublicJwk(env)
		return {
			keys: [
				{
					...publicJwk,
					alg: 'RS256',
					use: 'sig',
				},
			],
		}
	},
)

export const signOidcJwt = Effect.fn('keys.signOidcJwt')(function* (
	env: Env,
	claims: Record<string, unknown>,
	header: Record<string, unknown> = {},
) {
	const privateKeyPem = getOidcSigningPrivateKeyPem(env)
	const kid = getOidcSigningKeyId(env)
	return yield* legacy('keys.signOidcJwt.signJwt', () =>
		signJwt({
			algorithm: 'RS256',
			privateKeyPem,
			header: { kid, ...header },
			claims,
		}),
	)
})

export const verifyOidcJwtSignature = Effect.fn('keys.verifyOidcJwtSignature')(
	function* (
		env: Env,
		jwt: string,
	): Effect.fn.Return<Record<string, unknown> | null, unknown> {
		const segments = jwt.split('.')
		if (segments.length !== 3) return null
		const [encodedHeader, encodedPayload, encodedSignature] = segments
		if (!encodedHeader || !encodedPayload || !encodedSignature) return null

		let header!: Record<string, unknown>
		let payload!: Record<string, unknown>
		const result3 = yield* Effect.sync(() => {
			header = JSON.parse(
				new TextDecoder().decode(base64UrlToBytes(encodedHeader)),
			) as Record<string, unknown>
			payload = JSON.parse(
				new TextDecoder().decode(base64UrlToBytes(encodedPayload)),
			) as Record<string, unknown>
		}).pipe(
			Effect.catchCause((cause4) =>
				Cause.hasInterrupts(cause4)
					? Effect.failCause(cause4)
					: Effect.sync(() => {
							return { value: null } as const
						}),
			),
		)
		if (result3) return result3.value
		if (header.alg !== 'RS256') return null

		const publicJwk = yield* getOidcSigningPublicJwk(env)
		const key = yield* outbound(
			'keys.verifyOidcJwtSignature.importKey',
			() =>
				crypto.subtle.importKey(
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
				),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		const signingInput = `${encodedHeader}.${encodedPayload}`
		let signature: ArrayBuffer
		const result5 = yield* Effect.sync(() => {
			signature = base64UrlToBytes(encodedSignature)
		}).pipe(
			Effect.catchCause((cause6) =>
				Cause.hasInterrupts(cause6)
					? Effect.failCause(cause6)
					: Effect.sync(() => {
							return { value: null } as const
						}),
			),
		)
		if (result5) return result5.value
		const valid = yield* outbound(
			'keys.verifyOidcJwtSignature.verify',
			() =>
				crypto.subtle.verify(
					{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
					key,
					signature,
					new TextEncoder().encode(signingInput),
				),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		return valid ? payload : null
	},
)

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
