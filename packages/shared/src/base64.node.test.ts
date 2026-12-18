import { expect, test } from 'vitest'
import {
	base64ToBytes,
	base64UrlToBytes,
	bytesToBase64,
	bytesToBase64Url,
	utf8ToBase64Url,
} from './base64.ts'

test('base64 and base64url round-trip standard, url-safe, and utf8 inputs', () => {
	const bytes = Uint8Array.from({ length: 256 }, (_, index) => index)
	expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes)

	const urlBytes = Uint8Array.from([251, 239, 190, 0, 1, 62, 63])
	const encoded = bytesToBase64Url(urlBytes)
	expect(encoded).not.toMatch(/[+/=]/)
	expect(base64UrlToBytes(encoded)).toEqual(urlBytes)
	for (const length of [1, 2, 3, 4, 5]) {
		const sample = Uint8Array.from({ length }, (_, index) => 255 - index)
		expect(base64UrlToBytes(bytesToBase64Url(sample))).toEqual(sample)
	}

	expect(new TextDecoder().decode(base64UrlToBytes('aGVsbG8='))).toBe('hello')
	expect(base64UrlToBytes(bytesToBase64(urlBytes))).toEqual(urlBytes)
	expect(base64UrlToBytes(bytesToBase64(urlBytes).replaceAll('=', ''))).toEqual(
		urlBytes,
	)

	const utf8Encoded = utf8ToBase64Url('kody ✓')
	expect(new TextDecoder().decode(base64UrlToBytes(utf8Encoded))).toBe('kody ✓')
})

test('base64 handles empty and multi-chunk payloads identically on native and fallback paths', () => {
	expect(bytesToBase64(new Uint8Array(0))).toBe('')
	expect(base64ToBytes('')).toEqual(new Uint8Array(0))

	const large = Uint8Array.from(
		{ length: 96 * 1024 + 7 },
		(_, index) => (index * 31) & 0xff,
	)
	const nativeEncoded = bytesToBase64(large)
	const nativeUrlEncoded = bytesToBase64Url(large)
	expect(base64ToBytes(nativeEncoded)).toEqual(large)
	expect(base64UrlToBytes(nativeUrlEncoded)).toEqual(large)

	const proto = Uint8Array.prototype as unknown as {
		toBase64?: unknown
	}
	const ctor = Uint8Array as unknown as { fromBase64?: unknown }
	const savedToBase64 = proto.toBase64
	const savedFromBase64 = ctor.fromBase64
	try {
		proto.toBase64 = undefined
		ctor.fromBase64 = undefined
		expect(bytesToBase64(new Uint8Array(0))).toBe('')
		expect(bytesToBase64(large)).toBe(nativeEncoded)
		expect(bytesToBase64Url(large)).toBe(nativeUrlEncoded)
		expect(base64ToBytes(nativeEncoded)).toEqual(large)
		expect(base64UrlToBytes(nativeUrlEncoded)).toEqual(large)
	} finally {
		proto.toBase64 = savedToBase64
		ctor.fromBase64 = savedFromBase64
	}
})
