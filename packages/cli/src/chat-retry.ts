import { networkErrorCauseCode } from './network-error.js'
import { OpenApiError } from './open-api-client.js'

/** Only for reads and idempotent chunks. Never retry arbitrary chat writes. */
export function chatRetrySeconds(error: unknown, failures: number) {
	let retryAfter = 0
	if (error instanceof OpenApiError) {
		if (
			error.sent === undefined &&
			error.status !== 408 &&
			error.status !== 429 &&
			(error.status ?? 0) < 500
		)
			return null
		retryAfter = error.retryAfterSeconds ?? 0
	} else if (
		!(error instanceof DOMException && error.name === 'TimeoutError') &&
		// A response body can fail after fetch returned its headers.
		!(error instanceof TypeError && networkErrorCauseCode(error) !== null)
	)
		return null

	// Oversized Node timer delays wrap to 1 ms. Fail instead of retrying early.
	if (retryAfter > 2_147_483) return null
	return Math.max(Math.min(30, 2 ** failures), retryAfter)
}
