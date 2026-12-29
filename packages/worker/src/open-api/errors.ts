import { UpgradeRequiredError } from '#mcp/upgrade-required-error.ts'
import { GuestRestrictionError } from '#worker/guest/guest-errors.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	redactKodyCredentials,
	redactKodyCredentialsDeep,
} from '@kody-internal/shared/api-token-format.ts'
import {
	getErrorCauseChain,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import {
	McpCallerError,
	isMcpCallerError,
	serializeMcpCallerError,
} from '#worker/errors/caller-error.ts'
import { PackageNameInputError } from '#worker/package-registry/package-name.ts'
import { PersonalApiTokenCapError } from '#worker/api-tokens/service.ts'
import { AuthorizationUnavailableError } from '#worker/authorization/authorization-unavailable.ts'
import { TriggerEnablementError } from '#worker/enablements/trigger-enablement-error.ts'
import { ExecuteRateLimitedError } from '#mcp/execute-admission.ts'
import { OrgCpuBudgetExceededError } from './capability-proxy-cpu-budget.ts'
import { findWalletGuardLimitError } from '#worker/wallet-guard/enforce.ts'
import {
	executionContextErrorCodes,
	isExecutionContextError,
} from '#worker/execution-contexts/errors.ts'
import { EncodedPlaceholderError } from '#worker/secrets/encoded-placeholder.ts'
import { RequestBodyClientDisconnectedError } from '#worker/read-request-body-up-to.ts'
import { AppConsentRequiredError } from '#worker/app-visit/consent-required.ts'
import {
	AuthorizationError,
	LivePersonRequiredError,
} from '#worker/authorization/authorize.ts'
import {
	AccountDeletionInProgressError,
	AccountDeletionWritersActiveError,
	AccountWriteLeaseLostError,
} from '#worker/account/deletion-state.ts'
import {
	isComputeOverageLimitError,
	isMonthlySafetyCapError,
	isEntitlementLimitError,
	isJobIntervalFloorError,
} from '#worker/entitlements/errors.ts'
import { isQuarantinedInboundReplyError } from '#worker/email/quarantined-inbound-reply.ts'
import {
	classifyRetryableD1Error,
	d1OverloadHeaderValue,
	isRetryableD1LockMessage,
	readD1RetryAttempts,
	transientDatabaseUnavailableMessage,
	transientOverloadHeader,
} from '#worker/d1-retry.ts'
import { captureInfraHiccup } from '#worker/infra-hiccup-sentry.ts'
import { isDeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import { isPublishComputeLimitMessage } from '#worker/repo/isolated-runner-limit-message.ts'
import { isRepoDisallowedPathMessage } from '#worker/repo/repo-session-caller-error.ts'
import {
	isRepoChecksFailedError,
	repoChecksFailedCallerMessage,
} from '#worker/repo/repo-checks-failed-error.ts'
import { readRemoteRefNotConfirmedError } from '#worker/repo/remote-ref-not-confirmed-error.ts'
import {
	ArtifactsGitUnavailableError,
	isArtifactsGitTransientRemapError,
	toArtifactsGitUnavailableError,
} from '#worker/repo/artifacts-git-retry.ts'
export { transientDatabaseUnavailableMessage }

const transientDatabaseRetryAfterSeconds = '5'

function hasD1OverloadCause(error: unknown) {
	return getErrorCauseChain(error).some(
		(entry) =>
			!(entry instanceof McpCallerError) &&
			classifyRetryableD1Error(getErrorMessage(entry)) === 'overloaded',
	)
}

/**
 * A bare Durable Object CPU or memory reset (not a D1 / DO SQLite error) is
 * a compute limit, not a storage outage (KODY-CY).
 */
export const computeLimitExceededMessage =
	'This request exceeded a Kody compute limit (CPU time or memory) and was ' +
	'stopped before it finished. This is not a storage outage. Retry once; ' +
	'if it fails the same way, the request is too large to finish in one run, ' +
	'so split it into smaller pieces. For a package publish, run ' +
	'`kody dev check` to see which step is over the limit.'

/** A bare deploy-time Durable Object reset: the server restarted. */
export const serverRestartedMessage =
	'The Kody server handling this request restarted (usually during a ' +
	'deploy) before it finished. Retry in a few seconds.'

const storageResetPrefixPattern = /D1_ERROR|SQL query failed|SQLITE_/i

// Literal platform sentences (see `sentry-options.ts`); importing that module
// here would create an import cycle through the executor.
const durableObjectComputeLimitResetMessages = new Set([
	"Durable Object's isolate exceeded its memory limit and was reset.",
	'Durable Object exceeded its CPU time limit and was reset.',
])
const durableObjectCodeUpdatedResetMessage =
	'Durable Object reset because its code was updated.'

function normalizePlatformResetMessage(message: string) {
	const trimmed = message.trim().replace(/^Error:\s*/i, '')
	return trimmed.endsWith('.') ? trimmed : `${trimmed}.`
}

function classifyBareDurableObjectReset(
	error: unknown,
): 'compute_limit' | 'restart' | null {
	for (const entry of getErrorCauseChain(error)) {
		if (entry instanceof McpCallerError) continue
		const message = getErrorMessage(entry)
		// D1 and DO SQLite surface the same sentences; those stay storage.
		if (storageResetPrefixPattern.test(message)) continue
		const normalized = normalizePlatformResetMessage(message)
		if (durableObjectComputeLimitResetMessages.has(normalized)) {
			return 'compute_limit'
		}
		if (normalized === durableObjectCodeUpdatedResetMessage) return 'restart'
	}
	return null
}

const platformApiErrorCodes = [
	'invalid_request',
	'org_required',
	'org_mismatch',
	'org_not_in_connection',
	'org_requires_dedicated_connection',
	'unauthorized',
	'insufficient_scope',
	'profile_grant',
	'profile_inactive',
	'app_consent_required',
	'email_verification_required',
	'account_suspended',
	'guest_not_allowed',
	'guest_claim_required',
	'feature_unavailable',
	'feature_disabled',
	'not_found',
	'conflict',
	'method_not_allowed',
	'account_deleting',
	'account_writes_active',
	'payload_too_large',
	'unsupported_media_type',
	'client_disconnected',
	'rate_limited',
	'org_cpu_budget_exceeded',
	'entitlement_limit',
	'monthly_safety_cap_reached',
	'capability_error',
	'quarantined_inbound_reply',
	'authorization_unavailable',
	'package_import_unresolved',
	'package_import_unpublished',
	'unsupported_dynamic_package_import',
	'package_graph_resource_limit',
	'package_graph_too_large',
	'package_wasm_blocked',
	'publish_not_applied',
	'upgrade_required',
	'internal_error',
] as const

/** Execution-context codes come from their own list, so a new one is one edit. */
export const apiErrorCodes: ReadonlyArray<ApiErrorCode> = [
	...new Set<ApiErrorCode>([
		...platformApiErrorCodes,
		...executionContextErrorCodes,
	]),
]

export type ApiErrorCode =
	| (typeof platformApiErrorCodes)[number]
	| (typeof executionContextErrorCodes)[number]

export type ApiErrorBody = {
	error: {
		code: ApiErrorCode
		message: string
		details?: unknown
		caller?: { name: string; code?: string }
	}
}

export class ApiError extends Error {
	readonly status: number
	readonly code: ApiErrorCode
	readonly details: unknown
	readonly caller?: ApiErrorBody['error']['caller']
	readonly headers: Record<string, string>
	/**
	 * Owning user for observe-only metering when auth fails before
	 * `invokeApiOperation`. Never serialized to clients.
	 */
	readonly meteringUserId?: OwnerId

	constructor(input: {
		status: number
		code: ApiErrorCode
		message: string
		details?: unknown
		caller?: ApiErrorBody['error']['caller']
		headers?: Record<string, string>
		meteringUserId?: OwnerId
		cause?: unknown
	}) {
		super(
			input.message,
			input.cause === undefined ? undefined : { cause: input.cause },
		)
		this.name = 'ApiError'
		this.status = input.status
		this.code = input.code
		this.details = input.details
		this.caller = input.caller
		this.headers = input.headers ?? {}
		this.meteringUserId = input.meteringUserId
	}

	toBody(): ApiErrorBody {
		return {
			error: {
				code: this.code,
				message: redactKodyCredentials(this.message),
				...(this.caller === undefined ? {} : { caller: this.caller }),
				...(this.details === undefined
					? {}
					: { details: redactKodyCredentialsDeep(this.details) }),
			},
		}
	}
}

export function invalidRequest(message: string, details?: unknown) {
	return new ApiError({
		status: 400,
		code: 'invalid_request',
		message,
		details,
	})
}

export function notFound(message: string) {
	return new ApiError({ status: 404, code: 'not_found', message })
}

const reportedTransientD1ApiErrors = new WeakSet<ApiError>()

export function wasReportedAsTransientD1(error: ApiError) {
	return reportedTransientD1ApiErrors.has(error)
}

function findTransientD1Entry(error: unknown) {
	return isArtifactsGitTransientRemapError(error)
		? undefined
		: getErrorCauseChain(error).find(
				(entry) =>
					!(entry instanceof McpCallerError) &&
					isRetryableD1LockMessage(getErrorMessage(entry)),
			)
}

function reportTransientD1(
	apiError: ApiError,
	error: unknown,
	transientD1Entry: unknown,
	operation: string | undefined,
) {
	captureInfraHiccup({
		kind: 'd1_transient',
		operation: operation ?? 'open_api',
		attempts: readD1RetryAttempts(error),
		errorClass: classifyRetryableD1Error(transientD1Entry) ?? 'unknown',
	})
	reportedTransientD1ApiErrors.add(apiError)
}

const profileInactiveMessagePattern =
	/(?:Profile|Parent profile) "[^"]+" is (?:revoked|expired), so (?:it|the profiles below it) cannot use ([a-z]+:[a-z_]+)/
const profileGrantMessagePattern =
	/(?:Profile|Parent profile|Package app profile) "[^"]+"(?:\s+\([^)]+\))? (?:was not granted|does not hold|cannot use) ([a-z]+:[a-z_]+)|This profile cannot use ([a-z]+:[a-z_]+)/

function inferRpcAuthorizationDenial(message: string): {
	code?: 'profile_inactive' | 'profile_grant'
	permission?: string
} {
	const inactiveMatch = profileInactiveMessagePattern.exec(message)
	if (inactiveMatch) {
		return { code: 'profile_inactive', permission: inactiveMatch[1] }
	}
	const grantMatch = profileGrantMessagePattern.exec(message)
	if (grantMatch) {
		return {
			code: 'profile_grant',
			permission: grantMatch[1] ?? grantMatch[2],
		}
	}
	return {}
}

function readAuthorizationError(error: unknown): {
	message: string
	code?: string
	permission?: string
	mintScopes?: ReadonlyArray<string>
} | null {
	const outerMessage = error instanceof Error ? error.message : null
	for (const entry of getErrorCauseChain(error)) {
		if (entry instanceof AuthorizationError) {
			return {
				message: outerMessage ?? entry.message,
				code: entry.code,
				permission: entry.permission,
				...(entry.mintScopes ? { mintScopes: entry.mintScopes } : {}),
			}
		}
		if (entry instanceof Error && entry.name === 'AuthorizationError') {
			const record = entry as Error & {
				code?: unknown
				permission?: unknown
				mintScopes?: unknown
			}
			const inferred = inferRpcAuthorizationDenial(entry.message)
			const code = typeof record.code === 'string' ? record.code : inferred.code
			const permission =
				typeof record.permission === 'string'
					? record.permission
					: inferred.permission
			return {
				message: outerMessage ?? entry.message,
				...(code ? { code } : {}),
				...(permission ? { permission } : {}),
				...(Array.isArray(record.mintScopes) &&
				record.mintScopes.every((scope) => typeof scope === 'string')
					? { mintScopes: record.mintScopes }
					: {}),
			}
		}
	}
	return null
}

/**
 * Map a thrown value to the public error envelope. Caller errors become
 * 400 (or 404 when they say something was not found, or 409 `conflict` with
 * `Retry-After` when they carry `retryAfterSeconds`); unknown errors are
 * 500 with a generic message so internals never leak. Exhausted Artifacts
 * git unavailability is 503 `internal_error` with a report id and upstream
 * status class in the message/details (closed OpenAPI code enum).
 * Transient D1 platform unavailability that outlived the storage retries
 * returns 503 with `Retry-After`, so clients can tell it from a real defect
 * and retry.
 */
export function toApiError(
	error: unknown,
	context?: {
		/** Static operation id or capability name for infra hiccup reports. */
		operation?: string
	},
): ApiError {
	if (error instanceof ApiError) return error
	if (error instanceof RequestBodyClientDisconnectedError) {
		return new ApiError({
			status: error.status,
			code: error.code,
			message: error.message,
		})
	}
	if (
		error instanceof Error &&
		error.message.startsWith('Repo path "') &&
		isRepoDisallowedPathMessage(error.message) &&
		isMcpCallerError(error)
	) {
		return invalidRequest(error.message)
	}
	const packageNameError = getErrorCauseChain(error).find(
		(entry) => entry instanceof PackageNameInputError,
	)
	if (packageNameError) return invalidRequest(packageNameError.message)
	const deadline = getErrorCauseChain(error).find(isDeadlineExceededError)
	if (deadline) {
		return new ApiError({
			status: 503,
			code: 'internal_error',
			message: `Kody did not get an answer in time (${deadline.label}). Try again in a moment.`,
			headers: { 'Retry-After': transientDatabaseRetryAfterSeconds },
			cause: error,
		})
	}
	if (error instanceof GuestRestrictionError) {
		return new ApiError({
			status: 403,
			code: error.payload.error,
			message: error.payload.error_description,
			details: {
				claim_url: error.payload.claim_url,
				claim_capability: error.payload.claim_capability,
				claim_finish_capability: error.payload.claim_finish_capability,
			},
			cause: error,
		})
	}
	if (error instanceof AuthorizationUnavailableError) {
		const apiError = new ApiError({
			status: 503,
			code: error.code,
			message: error.message,
			headers: {
				'Retry-After': String(error.retryAfterSeconds),
				...(hasD1OverloadCause(error)
					? { [transientOverloadHeader]: d1OverloadHeaderValue }
					: {}),
			},
			cause: error,
		})
		const transientD1Entry = findTransientD1Entry(error)
		if (transientD1Entry !== undefined) {
			reportTransientD1(apiError, error, transientD1Entry, context?.operation)
		}
		return apiError
	}
	const authError = readAuthorizationError(error)
	if (authError) {
		if (authError.code === 'unauthenticated') {
			return new ApiError({
				status: 401,
				code: 'unauthorized',
				message: authError.message,
				cause: error,
			})
		}
		// The token's scopes passed; the profile chain denied. A new token
		// cannot help, so this is not `insufficient_scope`.
		if (
			authError.code === 'profile_grant' ||
			authError.code === 'profile_inactive'
		) {
			return new ApiError({
				status: 403,
				code: authError.code,
				message: authError.message,
				details: {
					...(authError.permission
						? { required_permission: authError.permission }
						: {}),
					denial: authError.code,
				},
				cause: error,
			})
		}
		return new ApiError({
			status: 403,
			code: 'insufficient_scope',
			message: authError.message,
			...(authError.permission || authError.code || authError.mintScopes
				? {
						details: {
							...(authError.permission
								? { required_permission: authError.permission }
								: {}),
							...(authError.code ? { denial: authError.code } : {}),
							...(authError.mintScopes && authError.permission
								? {
										required_scope: authError.permission,
										mint_scopes: authError.mintScopes,
									}
								: {}),
						},
					}
				: {}),
			...(authError.permission
				? {
						headers: {
							'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${authError.permission}"`,
						},
					}
				: {}),
			cause: error,
		})
	}
	if (error instanceof AppConsentRequiredError) {
		return new ApiError({
			status: 403,
			code: error.code,
			message: error.message,
			details: {
				consent: error.consent,
				consent_url: error.consentUrl,
				...(error.need ? { need: error.need } : {}),
			},
			cause: error,
		})
	}
	if (error instanceof LivePersonRequiredError) {
		return new ApiError({
			status: 403,
			code: 'insufficient_scope',
			message: error.message,
			details: {
				capability: error.capabilityName,
				denial: 'live_person_required',
			},
			cause: error,
		})
	}
	const writersActive = getErrorCauseChain(error).find(
		(entry) => entry instanceof AccountDeletionWritersActiveError,
	)
	if (writersActive) {
		return new ApiError({
			status: 409,
			code: 'account_writes_active',
			message: writersActive.message,
			details: {
				active_writes: writersActive.activeWriteCount,
				held_by: writersActive.blockingLeases.map((lease) => ({
					holder: lease.holder,
					acquired_at: lease.acquiredAt,
				})),
				retryable: true,
			},
			cause: error,
		})
	}
	if (error instanceof AccountDeletionInProgressError) {
		return new ApiError({
			status: 409,
			code: 'account_deleting',
			message:
				'Account deletion is in progress; user-owned writes are disabled.',
			cause: error,
		})
	}
	if (error instanceof AccountWriteLeaseLostError) {
		return new ApiError({
			status: 503,
			code: 'account_deleting',
			message:
				'Account deletion is in progress; retry after the current write finishes.',
			cause: error,
		})
	}
	const orgCpuBudget = getErrorCauseChain(error).find(
		(entry): entry is OrgCpuBudgetExceededError =>
			entry instanceof OrgCpuBudgetExceededError,
	)
	if (orgCpuBudget) {
		return new ApiError({
			status: 429,
			code: 'org_cpu_budget_exceeded',
			message: orgCpuBudget.message,
			details: {
				retryAfterSeconds: orgCpuBudget.retryAfterSeconds,
			},
			headers: { 'Retry-After': String(orgCpuBudget.retryAfterSeconds) },
			cause: error,
		})
	}
	const executeBrake = getErrorCauseChain(error).find(
		(entry): entry is ExecuteRateLimitedError =>
			entry instanceof ExecuteRateLimitedError,
	)
	if (executeBrake) {
		const retryAfterSeconds = Math.max(
			1,
			Math.ceil(executeBrake.retryAfterMs / 1000),
		)
		return new ApiError({
			status: 429,
			code: 'rate_limited',
			message: executeBrake.message,
			details: { code: executeBrake.code, retryAfterSeconds },
			headers: { 'Retry-After': String(retryAfterSeconds) },
			cause: error,
		})
	}
	const walletGuardError = findWalletGuardLimitError(error)
	if (walletGuardError) {
		return new ApiError({
			status: 429,
			code: 'rate_limited',
			message: walletGuardError.message,
			details: walletGuardError.details,
			headers: {
				'Retry-After': String(walletGuardError.details.retryAfterSeconds),
			},
			cause: error,
		})
	}
	const upgradeRequired = getErrorCauseChain(error).find(
		(entry) => entry instanceof UpgradeRequiredError,
	)
	if (upgradeRequired) {
		return new ApiError({
			status: 426,
			code: 'upgrade_required',
			message: upgradeRequired.message,
			details: {
				minimum_cli_version: upgradeRequired.minimumCliVersion,
			},
			cause: error,
		})
	}
	const limitError = getErrorCauseChain(error).find(
		(entry) =>
			isEntitlementLimitError(entry) || isComputeOverageLimitError(entry),
	)
	const safetyCapError = getErrorCauseChain(error).find(isMonthlySafetyCapError)
	if (safetyCapError) {
		const retryAfterSeconds = Math.max(
			1,
			Math.ceil(
				(Date.parse(safetyCapError.details.resetAt) - Date.now()) / 1000,
			),
		)
		return new ApiError({
			status: 429,
			code: 'monthly_safety_cap_reached',
			message: getErrorMessage(safetyCapError),
			details: safetyCapError.details,
			headers: { 'Retry-After': String(retryAfterSeconds) },
			cause: error,
		})
	}
	if (limitError) {
		return new ApiError({
			status: 429,
			code: 'entitlement_limit',
			message: getErrorMessage(limitError),
			details: limitError.details,
			// Hint only — entitlement reset is not a fixed window. Clients should
			// back off at least this long before retrying a capped operation.
			headers: { 'Retry-After': '60' },
			cause: error,
		})
	}
	const contextError = getErrorCauseChain(error).find(isExecutionContextError)
	if (contextError) {
		return new ApiError({
			status: contextError.status,
			code: contextError.code,
			message: contextError.message,
			details: contextError.details,
			cause: error,
		})
	}
	const quarantinedReply = getErrorCauseChain(error).find((entry) =>
		isQuarantinedInboundReplyError(entry),
	)
	if (quarantinedReply) {
		return new ApiError({
			status: 409,
			code: 'quarantined_inbound_reply',
			message: quarantinedReply.message,
			cause: error,
		})
	}
	// The push did not land, so nothing moved. Say so with a real code: a
	// generic 500 leaves callers unsure whether the publish is half-applied.
	const notApplied = getErrorCauseChain(error)
		.map(readRemoteRefNotConfirmedError)
		.find((entry) => entry !== null)
	// No observed ref means the confirm read itself failed (or the ref is
	// gone): the pointer did not move, but whether the git ref did is unknown.
	if (notApplied && notApplied.observedCommit === null) {
		return new ApiError({
			status: 503,
			code: 'internal_error',
			message:
				'The publish outcome is unknown: Kody could not read the source repo refs back after the push, so the push may have landed. published_commit did not move. Check the source ref before retrying.',
			details: {
				published_commit_moved: false,
				ref_state: 'unknown',
				ref: notApplied.ref,
				expected_commit: notApplied.expectedCommit,
				status_capability: 'repoGetSession',
			},
			cause: error,
		})
	}
	if (notApplied) {
		return new ApiError({
			status: 409,
			code: 'publish_not_applied',
			message: notApplied.message,
			details: {
				published: false,
				retry_safe: true,
				ref: notApplied.ref,
				expected_commit: notApplied.expectedCommit,
				observed_commit: notApplied.observedCommit,
				status_capability: 'repoGetSession',
			},
			cause: error,
		})
	}
	// A publish step over its compute limit already says which step and what
	// to do. Checked before the D1 mapping: its cause is a raw reset that
	// would otherwise read as a storage outage (KODY-CY).
	const publishComputeLimit = getErrorCauseChain(error).find((entry) =>
		isPublishComputeLimitMessage(getErrorMessage(entry)),
	)
	if (publishComputeLimit) {
		return invalidRequest(getErrorMessage(publishComputeLimit))
	}
	switch (classifyBareDurableObjectReset(error)) {
		case 'compute_limit':
			return new ApiError({
				status: 503,
				code: 'internal_error',
				message: computeLimitExceededMessage,
				cause: error,
			})
		case 'restart':
			return new ApiError({
				status: 503,
				code: 'internal_error',
				message: serverRestartedMessage,
				headers: { 'Retry-After': transientDatabaseRetryAfterSeconds },
				cause: error,
			})
		case null:
			break
	}
	// Transient D1 before caller-error mapping: package prep and other hosts
	// wrap retryable D1 failures in McpCallerError, and those must stay 503
	// with Retry-After rather than becoming a 400 invalid_request. Match only
	// non-caller entries: a McpCallerError message can echo caller input (for
	// example a job id of "SQLITE_BUSY") and must not turn a 404 into a 503.
	// An Artifacts git request that lost its connection carries the same bare
	// "Network connection lost." a D1 binding does (KODY-DW); it is mapped as
	// an Artifacts failure below.
	const transientD1Entry = findTransientD1Entry(error)
	if (transientD1Entry !== undefined) {
		const apiError = new ApiError({
			status: 503,
			code: 'internal_error',
			message: transientDatabaseUnavailableMessage,
			headers: {
				'Retry-After': transientDatabaseRetryAfterSeconds,
				...(hasD1OverloadCause(error)
					? { [transientOverloadHeader]: d1OverloadHeaderValue }
					: {}),
			},
			cause: error,
		})
		reportTransientD1(apiError, error, transientD1Entry, context?.operation)
		return apiError
	}
	if (error instanceof PersonalApiTokenCapError) {
		return new ApiError({
			status: 409,
			code: 'invalid_request',
			message: error.message,
		})
	}
	const callerConflict = getErrorCauseChain(error).find(
		(entry): entry is McpCallerError =>
			entry instanceof McpCallerError && entry.retryAfterSeconds !== undefined,
	)
	if (callerConflict?.retryAfterSeconds !== undefined) {
		return new ApiError({
			status: 409,
			code: 'conflict',
			message: callerConflict.message,
			details: {
				retryable: true,
				retry_after_seconds: callerConflict.retryAfterSeconds,
			},
			headers: { 'Retry-After': String(callerConflict.retryAfterSeconds) },
			cause: error,
		})
	}
	if (isMcpCallerError(error) || isJobIntervalFloorError(error)) {
		const message = getErrorMessage(error)
		if (serializeMcpCallerError(error)?.code === 'feature_disabled')
			return new ApiError({ status: 403, code: 'feature_disabled', message })
		const explicitlyInvalidRequest = getErrorCauseChain(error).some(
			(entry) => serializeMcpCallerError(entry)?.code === 'invalid_request',
		)
		if (!explicitlyInvalidRequest && /\bnot found\b/i.test(message)) {
			return notFound(message)
		}
		// A trigger refusal keeps its reason, so a client can tell "needs
		// approval" from a bad request without parsing the message.
		return invalidRequest(
			message,
			error instanceof TriggerEnablementError
				? { code: error.code }
				: undefined,
		)
	}
	const repoChecksFailed = getErrorCauseChain(error).find(
		isRepoChecksFailedError,
	)
	if (repoChecksFailed) {
		return invalidRequest(repoChecksFailedCallerMessage(repoChecksFailed))
	}
	if (error instanceof EncodedPlaceholderError) {
		return invalidRequest(error.message)
	}
	if (
		error instanceof ArtifactsGitUnavailableError ||
		isArtifactsGitTransientRemapError(error)
	) {
		const unavailable = toArtifactsGitUnavailableError(error)
		return new ApiError({
			status: 503,
			code: 'internal_error',
			message: unavailable.message,
			details: unavailable.toApiDetails(),
			cause: unavailable,
		})
	}
	return new ApiError({
		status: 500,
		code: 'internal_error',
		message: 'Internal error. Retry later or report it if it persists.',
		cause: error,
	})
}

export function apiErrorResponse(error: ApiError) {
	return Response.json(error.toBody(), {
		status: error.status,
		headers: { 'Cache-Control': 'no-store', ...error.headers },
	})
}
