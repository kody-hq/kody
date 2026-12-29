import {
	classifyRetryableD1Error,
	d1OverloadHeaderValue,
	isRetryableD1StorageUnavailabilityError,
	readD1RetryAttempts,
	transientDatabaseUnavailableMessage,
	transientOverloadHeader,
} from '#worker/d1-retry.ts'
import { reportInfraHiccup } from '#worker/infra-hiccup-sentry.ts'
import { deferWork } from '#worker/deferred-work.ts'

const retryAfterSeconds = '5'

export function resolveRuntimeStorageUnavailable(
	error: unknown,
	request: Request,
): Response | null {
	if (!isRetryableD1StorageUnavailabilityError(error)) return null
	const errorClass = classifyRetryableD1Error(error) ?? 'unknown'
	const attempts = readD1RetryAttempts(error)
	const { hostname, pathname } = new URL(request.url)
	console.warn(
		JSON.stringify({
			event: 'runtime_storage_unavailable',
			method: request.method,
			hostname,
			route: pathname,
			errorClass,
			attempts,
		}),
	)
	deferWork('runtime-worker-storage-hiccup-report-failed', () =>
		reportInfraHiccup({
			kind: 'd1_transient',
			operation: 'runtime_worker_fetch',
			attempts,
			errorClass,
		}),
	)
	return new Response(transientDatabaseUnavailableMessage, {
		status: 503,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			'Retry-After': retryAfterSeconds,
			[transientOverloadHeader]: d1OverloadHeaderValue,
		},
	})
}

/**
 * Runs a `kody-runtime` request and answers a D1 storage blip (overload,
 * lock, export, network drop) with a retryable 503 instead of an uncaught
 * exception, which Cloudflare renders as a 1101 page through the origin
 * forward. Every other error still throws.
 */
export async function respondToRuntimeStorageUnavailable(
	request: Request,
	run: () => Promise<Response>,
): Promise<Response> {
	try {
		return await run()
	} catch (error) {
		const response = resolveRuntimeStorageUnavailable(error, request)
		if (!response) throw error
		return response
	}
}
