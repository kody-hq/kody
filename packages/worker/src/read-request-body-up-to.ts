import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

export type RequestBodyUpTo =
	| { ok: true; bytes: Uint8Array }
	| { ok: false; byteLength: number }

/**
 * Reads a request body without buffering more than `maxBytes`. A declared
 * `Content-Length` over the cap is refused before reading; otherwise the
 * stream is counted as it arrives (chunked bodies included) and cancelled
 * once it passes the cap. `byteLength` on failure is the declared length or
 * the bytes counted before cancelling.
 */
export const readRequestBodyUpTo = Effect.fn('requestBody.readUpTo')(function* (
	request: Request,
	maxBytes: number,
): Effect.fn.Return<RequestBodyUpTo, unknown> {
	const declaredLength = Number(request.headers.get('Content-Length') ?? '')
	if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
		return { ok: false, byteLength: declaredLength }
	}
	if (!request.body) return { ok: true, bytes: new Uint8Array() }

	const reader = request.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	const cancel = outbound('requestBody.cancelReader', () => reader.cancel(), {
		timeout: Duration.infinity,
	}).pipe(Effect.ignore, Effect.forkDetach({ startImmediately: true }))
	for (;;) {
		const { done, value } = yield* outbound(
			'requestBody.readChunk',
			() => reader.read(),
			{ timeout: Duration.infinity },
		).pipe(
			Effect.mapError(outboundCause),
			Effect.tapError(() => cancel),
		)
		if (done) break
		if (!value || value.byteLength === 0) continue
		total += value.byteLength
		if (total > maxBytes) {
			yield* cancel
			return { ok: false, byteLength: total }
		}
		chunks.push(value)
	}

	if (chunks.length === 1) return { ok: true, bytes: chunks[0]! }
	const bytes = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return { ok: true, bytes }
})
