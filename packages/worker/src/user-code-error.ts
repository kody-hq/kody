import { getErrorCauseChain } from '@kody-internal/shared/error-message.ts'

/**
 * Marks failures that originate in user-authored module code (sandbox throws,
 * user build failures, sandbox timeouts). Sentry `beforeSend` drops these via
 * `isUserCodeError` so they never open platform issues — without matching on
 * brittle message text.
 */
export class UserCodeError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options)
		this.name = 'UserCodeError'
	}
}

export function isUserCodeError(error: unknown) {
	return getErrorCauseChain(error).some(
		(entry) => entry instanceof UserCodeError,
	)
}

/**
 * Durable Object RPC rebuilds a thrown UserCodeError as a plain Error that
 * keeps only its `name`. Only the outer error counts: a platform failure that
 * wraps one stays a platform failure.
 */
export function restoreUserCodeError(error: unknown) {
	return error instanceof Error &&
		!(error instanceof UserCodeError) &&
		error.name === 'UserCodeError'
		? new UserCodeError(error.message, { cause: error })
		: error
}
