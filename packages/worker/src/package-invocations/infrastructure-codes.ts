/**
 * Package-invocation error codes that indicate infrastructure trouble
 * rather than a user-code failure. Neutral module (no service imports) so
 * dispatchers like subscription-dispatch can classify responses without
 * creating an import cycle through admin-package-subscriptions → service.
 */
import { authorizationUnavailableErrorCode } from '#worker/authorization/authorization-unavailable.ts'

export const durableObjectResetInvocationErrorCode = 'durable_object_reset'

/** Package storage is frozen while an admin package transfer copies it. */
export const storageMovingInvocationErrorCode = 'storage_moving'

export function isStorageMovingError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return message.includes(`${storageMovingInvocationErrorCode}:`)
}

const retryablePackageInvocationInfrastructureCodes = new Set([
	'idempotency_lookup_failed',
	'idempotency_persistence_failed',
	'idempotency_conflict_unresolved',
	'invocation_in_progress',
	'invocation_failed',
	'idempotency_response_unavailable',
	'artifact_preparation_failed',
	durableObjectResetInvocationErrorCode,
	storageMovingInvocationErrorCode,
	authorizationUnavailableErrorCode,
])

/**
 * Codes Queue redelivery re-executes: raised before user code ran, or
 * `authorization_unavailable` / `storage_moving`, whose ledger record is
 * released so the same key runs again.
 */
const preExecutionPackageInvocationInfrastructureCodes = new Set([
	'idempotency_lookup_failed',
	'idempotency_persistence_failed',
	'idempotency_conflict_unresolved',
	'invocation_in_progress',
	'artifact_preparation_failed',
	storageMovingInvocationErrorCode,
	authorizationUnavailableErrorCode,
])

/**
 * A platform fault, not a package or permission failure: the invocation
 * ledger releases the key instead of saving a terminal failure, and webhook
 * dispatch parks the delivery. `idempotency_response_unavailable` is not one:
 * the key already has a saved result, so a replay cannot change the answer.
 */
export function isRetryablePackageInvocationInfrastructureCode(
	code: string | null | undefined,
) {
	return (
		code != null &&
		code !== 'idempotency_response_unavailable' &&
		retryablePackageInvocationInfrastructureCodes.has(code)
	)
}

function readPackageInvocationInfrastructureCode(input: {
	response: {
		status: number
		body: Record<string, unknown>
	}
	codes: ReadonlySet<string>
}) {
	if (input.response.status >= 200 && input.response.status < 300) return null
	const error = input.response.body['error']
	if (!error || typeof error !== 'object' || Array.isArray(error)) return null
	const code = (error as Record<string, unknown>)['code']
	return typeof code === 'string' && input.codes.has(code) ? code : null
}

export function readRetryablePackageInvocationInfrastructureCode(response: {
	status: number
	body: Record<string, unknown>
}) {
	return readPackageInvocationInfrastructureCode({
		response,
		codes: retryablePackageInvocationInfrastructureCodes,
	})
}

export function isPreExecutionPackageInvocationInfrastructureCode(
	code: string | null | undefined,
) {
	return (
		code != null && preExecutionPackageInvocationInfrastructureCodes.has(code)
	)
}

export class PreExecutionPackageInvocationInfrastructureError extends Error {
	readonly code: string

	constructor(code: string) {
		super(`Retryable package invocation infrastructure response: ${code}.`)
		this.name = 'PreExecutionPackageInvocationInfrastructureError'
		this.code = code
	}
}

export function readPreExecutionPackageInvocationInfrastructureErrorCode(
	error: unknown,
): string | null {
	const seen = new Set<unknown>()
	let current: unknown = error
	while (current && typeof current === 'object' && !seen.has(current)) {
		seen.add(current)
		if (current instanceof PreExecutionPackageInvocationInfrastructureError) {
			return isPreExecutionPackageInvocationInfrastructureCode(current.code)
				? current.code
				: null
		}
		current = (current as { cause?: unknown }).cause
	}
	return null
}

export function readPreExecutionPackageInvocationInfrastructureCode(response: {
	status: number
	body: Record<string, unknown>
}) {
	return readPackageInvocationInfrastructureCode({
		response,
		codes: preExecutionPackageInvocationInfrastructureCodes,
	})
}
