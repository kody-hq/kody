import {
	formatErrorCauseChain,
	getErrorCauseChain,
} from '@kody-internal/shared/error-message.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { RetryableInboundStorageError } from './email-raw-mime-store.ts'

/** SMTP senders keep retrying a deferred message for up to five days. */
const inboundStorageRetryTtlSeconds = 5 * 24 * 60 * 60

/** The first deferral of an email. The sender is expected to redeliver it. */
export class FirstInboundStorageDeferralError extends RetryableInboundStorageError {
	override name = 'FirstInboundStorageDeferralError'
}

export function isFirstInboundStorageDeferral(error: unknown) {
	return getErrorCauseChain(error).some(
		(entry) => entry instanceof FirstInboundStorageDeferralError,
	)
}

export function isRetryableInboundStorageError(error: unknown) {
	return getErrorCauseChain(error).some(
		(entry) => entry instanceof RetryableInboundStorageError,
	)
}

/**
 * Redelivery changes the Received and ARC headers, so the raw MIME fingerprint
 * differs per attempt. The Message-ID and recipient stay the same.
 */
async function inboundStorageRetryKey(message: ForwardableEmailMessage) {
	const identity =
		message.headers.get('message-id')?.trim() ||
		`${message.from}\u0000${message.rawSize}`
	const digest = await sha256Hex(
		`${message.to.trim().toLowerCase()}\u0000${identity}`,
	)
	return `inbound-email-deferral:v1:${digest}`
}

/**
 * Returns the error to throw so Email Routing defers the message. The marker
 * lives in KV because D1 may be what failed. When the marker cannot be read or
 * written, the original error stays visible to Sentry.
 */
export async function classifyInboundStorageFailure(input: {
	kv: KVNamespace
	message: ForwardableEmailMessage
	error: RetryableInboundStorageError
}): Promise<RetryableInboundStorageError> {
	let firstDeferral = false
	try {
		const key = await inboundStorageRetryKey(input.message)
		const deadline = {
			label: 'inbound-email-deferral.kv',
			timeoutMs: outboundTimeoutMs.kv,
		}
		const previous = await withDeadline(deadline, () => input.kv.get(key))
		if (previous === null) {
			await withDeadline(deadline, () =>
				input.kv.put(key, new Date().toISOString(), {
					expirationTtl: inboundStorageRetryTtlSeconds,
				}),
			)
			firstDeferral = true
		}
	} catch (markerError) {
		reportHandledError('inbound-email-deferral-marker', markerError)
	}
	console.warn('inbound-email-storage-deferred', {
		firstDeferral,
		error: formatErrorCauseChain(input.error),
	})
	return firstDeferral
		? new FirstInboundStorageDeferralError(input.error.message, input.error)
		: input.error
}
