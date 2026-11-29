import * as Effect from 'effect/Effect'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'

function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>) {
	return outbound(
		'integrations.readBoundedBody.cancel',
		() => reader.cancel(),
		{
			timeout: Duration.infinity,
		},
	).pipe(Effect.ignore, Effect.forkDetach({ startImmediately: true }))
}
export class BoundedBodyTooLargeError extends Error {
	constructor(maxBytes: number) {
		super(`response exceeds ${maxBytes} bytes`)
		this.name = 'BoundedBodyTooLargeError'
	}
}

function parseContentLength(response: Response): number | null {
	const header = response.headers.get('Content-Length')
	if (header == null) {
		return null
	}
	const length = Number(header)
	if (!Number.isFinite(length) || length < 0) {
		return null
	}
	return length
}

export const readBoundedBodyBytes: (
	response: Response,
	maxBytes: number,
) => Effect.Effect<Uint8Array, unknown> = Effect.fn(
	'integrations.read-bounded-body.readBoundedBodyBytes',
)(function* (response: Response, maxBytes: number) {
	const contentLength = parseContentLength(response)
	if (contentLength != null && contentLength > maxBytes) {
		return yield* Effect.fail(new BoundedBodyTooLargeError(maxBytes))
	}

	if (response.body == null) {
		const body = new Uint8Array(
			yield* outbound(
				'integrations.read-bounded-body.arrayBuffer',
				() => response.arrayBuffer(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause)),
		)
		if (body.byteLength > maxBytes) {
			return yield* Effect.fail(new BoundedBodyTooLargeError(maxBytes))
		}
		return body
	}

	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let totalBytes = 0

	yield* Effect.gen(function* () {
		while (true) {
			const { done, value } = yield* outbound(
				'integrations.read-bounded-body.read',
				() => reader.read(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
			if (done) {
				break
			}
			if (value.byteLength === 0) {
				continue
			}

			totalBytes += value.byteLength
			if (totalBytes > maxBytes) {
				yield* cancelReader(reader)
				return yield* Effect.fail(new BoundedBodyTooLargeError(maxBytes))
			}

			chunks.push(value)
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof BoundedBodyTooLargeError) {
					return yield* Effect.fail(error)
				}
				yield* cancelReader(reader)
				return yield* Effect.fail(error)
			}),
		),
	)

	const bytes = new Uint8Array(totalBytes)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return bytes
})

export const readBoundedBody: (
	response: Response,
	maxBytes: number,
) => Effect.Effect<string, unknown> = Effect.fn(
	'integrations.read-bounded-body.readBoundedBody',
)(function* (response: Response, maxBytes: number) {
	const contentLength = parseContentLength(response)
	if (contentLength != null && contentLength > maxBytes) {
		return yield* Effect.fail(new BoundedBodyTooLargeError(maxBytes))
	}

	if (response.body == null) {
		const body = yield* outbound(
			'integrations.read-bounded-body.text',
			() => response.text(),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		if (new TextEncoder().encode(body).byteLength > maxBytes) {
			return yield* Effect.fail(new BoundedBodyTooLargeError(maxBytes))
		}
		return body
	}

	const reader = response.body.getReader()
	const decoder = new TextDecoder()
	let body = ''
	let totalBytes = 0

	{
		const tryExit = yield* Effect.exit(
			Effect.gen(function* () {
				while (true) {
					const { done, value } = yield* outbound(
						'integrations.read-bounded-body.read',
						() => reader.read(),
						{ timeout: Duration.infinity },
					).pipe(Effect.mapError(outboundCause))
					if (done) {
						break
					}
					if (value.byteLength === 0) {
						continue
					}

					totalBytes += value.byteLength
					if (totalBytes > maxBytes) {
						yield* cancelReader(reader)
						return yield* Effect.fail(new BoundedBodyTooLargeError(maxBytes))
					}

					body += decoder.decode(value, { stream: true })
				}

				body += decoder.decode()
				return body
			}),
		)
		if (Exit.isFailure(tryExit)) {
			if (Cause.hasInterrupts(tryExit.cause))
				return yield* Effect.failCause(tryExit.cause)
			const error = Cause.squash(tryExit.cause)

			if (error instanceof BoundedBodyTooLargeError) {
				return yield* Effect.fail(error)
			}
			yield* cancelReader(reader)
			return yield* Effect.fail(error)
		} else {
			return tryExit.value
		}
	}
})
