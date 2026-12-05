import { getErrorMessage } from '@kody-internal/shared/error-message.ts'

export const authorizationUnavailableErrorCode = 'authorization_unavailable'
export const authorizationUnavailableRetryAfterSeconds = 30

const authorizationUnavailableMarker = `(${authorizationUnavailableErrorCode})`

/**
 * The authorizer could not read what it needs to decide (for example a
 * permission read failed), so neither an allow nor a deny can be trusted.
 * Unlike a denial, the same request can succeed later: HTTP answers 503 with
 * Retry-After, and webhook dispatch and runs retry it.
 */
export class AuthorizationUnavailableError extends Error {
	readonly code = authorizationUnavailableErrorCode
	readonly retryAfterSeconds = authorizationUnavailableRetryAfterSeconds

	constructor(options?: { cause?: unknown }) {
		super(
			`Kody could not verify permissions for this request ${authorizationUnavailableMarker}. Retry after ${authorizationUnavailableRetryAfterSeconds} seconds.`,
			options,
		)
		this.name = 'AuthorizationUnavailableError'
	}
}

/**
 * Also true for a package run whose Kody call got this 503: the runtime only
 * returns the error message, which keeps the marker.
 */
export function isAuthorizationUnavailableError(error: unknown): boolean {
	let current: unknown = error
	for (let depth = 0; depth < 5 && current != null; depth += 1) {
		if (current instanceof AuthorizationUnavailableError) return true
		if (getErrorMessage(current).includes(authorizationUnavailableMarker)) {
			return true
		}
		current = current instanceof Error ? current.cause : null
	}
	return false
}
