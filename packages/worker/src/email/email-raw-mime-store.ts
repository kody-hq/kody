import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { outboundCause, r2 } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { emailRawMimeKey } from './blob-keys.ts'

export class RetryableInboundStorageError extends Error {
	override name = 'RetryableInboundStorageError'
	constructor(message: string, cause?: unknown) {
		super(message, { cause })
	}
}

export class EmailRawMimeStorageError extends RetryableInboundStorageError {
	override name = 'EmailRawMimeStorageError'
	constructor(messageId: string, cause?: unknown) {
		super(
			`Failed to store email raw MIME in EMAIL_BLOBS (message ${messageId}); delivery should be retried.`,
			cause,
		)
	}
}

export const putEmailRawMime = Effect.fn(
	'email-raw-mime-store.putEmailRawMime',
)(function* (input: {
	blobs: R2Bucket
	userId: OwnerId
	messageId: string
	rawMime: string
}) {
	const key = emailRawMimeKey(input.userId, input.messageId)
	return yield* Effect.gen(function* () {
		yield* r2('email-raw-mime-store.putEmailRawMime.blobs-put', () =>
			input.blobs.put(key, input.rawMime),
		).pipe(Effect.mapError(outboundCause))
		return key
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				return yield* Effect.fail(
					new EmailRawMimeStorageError(input.messageId, error),
				)
			}),
		),
	)
})
