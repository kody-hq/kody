import { bytesToBase64Url } from './base64.ts'
import { toHex } from './hex.ts'

type DigestInput = Parameters<typeof crypto.subtle.digest>[1]

/** SHA-256 digest. Strings are UTF-8 encoded; bytes are hashed as-is. */
export async function sha256Bytes(value: string | DigestInput) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		typeof value === 'string' ? new TextEncoder().encode(value) : value,
	)
	return new Uint8Array(digest)
}

/** SHA-256 of a UTF-8 string, as unpadded base64url. */
export async function sha256Base64Url(value: string) {
	return bytesToBase64Url(await sha256Bytes(value))
}

/** SHA-256 hex. Strings are UTF-8 encoded; bytes are hashed as-is. */
export async function sha256Hex(value: string | DigestInput) {
	return toHex(await sha256Bytes(value))
}
