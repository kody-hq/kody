import { classifyRetryableD1Error } from '@kody-internal/shared/d1-retry.ts'
import { getRequestContext } from '../request-context.ts'

/**
 * Router turns a failed loader into a 500 page without throwing, so nothing
 * else logs why. Logs the error, never the page's data.
 */
export function logDocumentErrors(
	matches: Array<{ status: string; routeId: string; error?: unknown }>,
) {
	const state = getRequestContext()?.d1ReplicaReads
	const d1 = state?.session ? 'a D1 replica session' : 'the D1 primary'
	for (const match of matches) {
		if (match.status !== 'error') continue
		// Counted with the request's replica read, see `d1-replica-read-events.ts`.
		if (state) state.documentFailed = true
		const error = match.error
		console.error(
			`Document route ${match.routeId} failed while reading ${d1}:`,
			error instanceof Error
				? `${error.name}: ${error.message}\n${error.stack ?? ''}`
				: String(error),
		)
	}
}

/** Seconds a client should wait before retrying a page D1 could not serve. */
export const d1UnavailableRetryAfterSeconds = 10

/**
 * Whether every failed route failed because D1 was briefly unavailable
 * (overloaded, connection lost, locked, internal error). That page is a 503
 * with `Retry-After`, not a 500: nothing is broken, and crawlers back off.
 */
export function isD1UnavailableDocumentFailure(
	matches: Array<{ status: string; error?: unknown }>,
) {
	const errors = matches
		.filter((match) => match.status === 'error')
		.map((match) => match.error)
	return (
		errors.length > 0 &&
		errors.every((error) => classifyRetryableD1Error(error) !== null)
	)
}
