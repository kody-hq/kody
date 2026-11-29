import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'

const textEncoder = new TextEncoder()

/** Mint a per-run key for HMAC-binding package-scoped secret placeholders. */
export function createPackageSecretRefKey() {
	return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)))
}

function refPayload(packageId: string, alias: string) {
	return `package:${packageId.trim()}:${alias.trim()}`
}

const hmacKey = Effect.fn('secrets-ref.hmacKey')(function* (refKey: string) {
	return yield* outbound(
		'crypto.subtle.importKey',
		() =>
			crypto.subtle.importKey(
				'raw',
				base64UrlToBytes(refKey),
				{ name: 'HMAC', hash: 'SHA-256' },
				false,
				['sign', 'verify'],
			),
		{ timeout: Duration.seconds(10) },
	)
})

/** Issue a ref that binds a package-scoped mount alias to one package in one run. */
export const issuePackageSecretRef = Effect.fn(
	'secrets-ref.issuePackageSecretRef',
)(function* (input: { refKey: string; packageId: string; alias: string }) {
	const key = yield* hmacKey(input.refKey)
	const mac = yield* outbound(
		'crypto.subtle.sign',
		() =>
			crypto.subtle.sign(
				'HMAC',
				key,
				textEncoder.encode(refPayload(input.packageId, input.alias)),
			),
		{ timeout: Duration.seconds(10) },
	)
	return bytesToBase64Url(new Uint8Array(mac))
})

export const verifyPackageSecretRef = Effect.fn(
	'secrets-ref.verifyPackageSecretRef',
)(function* (input: {
	refKey: string
	packageId: string
	alias: string
	ref: string
}) {
	const expected = yield* issuePackageSecretRef({
		refKey: input.refKey,
		packageId: input.packageId,
		alias: input.alias,
	})
	// Constant-time-ish compare of equal-length base64url strings.
	if (expected.length !== input.ref.length) return false
	let diff = 0
	for (let i = 0; i < expected.length; i += 1) {
		diff |= expected.charCodeAt(i) ^ input.ref.charCodeAt(i)
	}
	return diff === 0
})
