import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { toHex } from '@kody-internal/shared/hex.ts'

const digestTimeout = Duration.infinity

export const sha256Hex = Effect.fn('sha256.sha256Hex')(function* (
	data: string | Uint8Array | ArrayBuffer,
) {
	const bytes =
		typeof data === 'string'
			? new TextEncoder().encode(data)
			: data instanceof Uint8Array
				? data
				: new Uint8Array(data)
	// subtle.digest requires a BufferSource with an ArrayBuffer-backed view.
	const copy = new Uint8Array(bytes.byteLength)
	copy.set(bytes)
	const digest = yield* outbound(
		'sha256.digest',
		() => crypto.subtle.digest('SHA-256', copy),
		{ timeout: digestTimeout },
	)
	return toHex(new Uint8Array(digest))
})

/**
 * Hash a stream without buffering it. DigestStream is a Workers runtime
 * extension exposed on `crypto`, not a bare global.
 */
export const sha256HexOfStream = Effect.fn('sha256.sha256HexOfStream')(
	function* (stream: ReadableStream<Uint8Array>) {
		const digest = new (
			crypto as unknown as { DigestStream: typeof DigestStream }
		).DigestStream('SHA-256')
		yield* outbound('sha256.pipeTo', () => stream.pipeTo(digest), {
			timeout: digestTimeout,
		})
		const bytes = yield* outbound('sha256.streamDigest', () => digest.digest, {
			timeout: digestTimeout,
		})
		return toHex(new Uint8Array(bytes))
	},
)
