import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { emailRawMimeKey } from './blob-keys.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/** The message includes the cause so logs and Sentry titles name the failure. */
export class RetryableInboundStorageError extends Error {
	override name = 'RetryableInboundStorageError'
	constructor(message: string, cause?: unknown) {
		const causeMessage =
			cause === undefined || cause instanceof RetryableInboundStorageError
				? ''
				: ` Cause: ${getErrorMessage(cause)}`
		super(`${message}${causeMessage}`, { cause })
	}
}

class EmailRawMimeStorageError extends RetryableInboundStorageError {
	override name = 'EmailRawMimeStorageError'
	constructor(messageId: string, cause?: unknown) {
		super(
			`Failed to store email raw MIME in EMAIL_BLOBS (message ${messageId}); delivery should be retried.`,
			cause,
		)
	}
}

export async function putEmailRawMime(input: {
	blobs: R2Bucket
	userId: OwnerId
	messageId: string
	rawMime: string
}) {
	const key = emailRawMimeKey(input.userId, input.messageId)
	try {
		await withDeadline(
			{ label: 'blobs.put', timeoutMs: outboundTimeoutMs.r2 },
			() => input.blobs.put(key, input.rawMime),
		)
		return key
	} catch (error) {
		throw new EmailRawMimeStorageError(input.messageId, error)
	}
}
