import * as Effect from 'effect/Effect'
import { bytesToBase64Url } from './base64.ts'
import { toHex } from './hex.ts'
import { webCrypto } from './web-crypto.ts'

type DigestInput = Parameters<typeof crypto.subtle.digest>[1]

/** SHA-256 digest. Strings are UTF-8 encoded; bytes are hashed as-is. */
export const sha256Bytes = Effect.fn('sha256.sha256Bytes')(function* (
	value: string | DigestInput,
) {
	const digest = yield* webCrypto('crypto.subtle.digest', () =>
		crypto.subtle.digest(
			'SHA-256',
			typeof value === 'string' ? new TextEncoder().encode(value) : value,
		),
	)
	return new Uint8Array(digest)
})

/** SHA-256 of a UTF-8 string, as unpadded base64url. */
export const sha256Base64Url = Effect.fn('sha256.sha256Base64Url')(function* (
	value: string,
) {
	return bytesToBase64Url(yield* sha256Bytes(value))
})

/** SHA-256 hex. Strings are UTF-8 encoded; bytes are hashed as-is. */
export const sha256Hex = Effect.fn('sha256.sha256Hex')(function* (
	value: string | DigestInput,
) {
	return toHex(yield* sha256Bytes(value))
})
