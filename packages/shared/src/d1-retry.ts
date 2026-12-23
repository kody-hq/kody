import {
	errorTreeMatches,
	findErrorTreeMatch,
	getErrorCauseChain,
	isAggregateOfMatchingErrors,
} from './error-message.ts'

export const d1LockRetryMaxAttempts = 6

export const d1LockRetryBaseDelayMs = 150

export const transientOverloadHeader = 'X-Kody-Transient-Overload'
export const d1OverloadHeaderValue = 'd1'

function sleep(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/**
 * Cloudflare D1 emits this while a REST/API export is in progress. Exports
 * block other database requests for consistency (see D1 import/export docs),
 * so production MCP/cron traffic fails for the duration of the nightly DR
 * backup export. Same class of transient unavailability as SQLITE_BUSY.
 */
export const d1LongRunningExportMessage =
	'Currently processing a long-running export'

/**
 * Cloudflare D1 binding transport blip (`D1_ERROR: Network connection lost.`).
 * Not an application defect — the Worker lost its session to D1 mid-query.
 * Same retry / Sentry-drop class as SQLITE_BUSY and long-running exports.
 * Match only the exact D1 forms (optional `Error:` / `D1_ERROR:` prefixes) so
 * unrelated "Network connection lost while …" messages stay out.
 */
export const d1NetworkConnectionLostMessage = 'Network connection lost'

/**
 * Cloudflare D1 capacity blips. Four exact platform phrasings exist:
 * - `D1_ERROR: D1 DB is overloaded. Requests queued for too long.`
 * - `D1_ERROR: D1 DB is overloaded. Too many requests queued.`
 * - `D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10
 *   second window.` (KODY-DS)
 * - `D1_ERROR: Your account is generating too much load on D1 DBs. Please back
 *   off and try again later.` (KODY-H0, account-level throttle)
 * Not an application defect — D1's request queue timed out, rejected, or
 * throttled under load. Same retry / Sentry-drop class as SQLITE_BUSY and binding
 * transport blips. Match only these exact D1 forms (optional `Error:` /
 * `D1_ERROR:` prefixes) so unrelated "… overloaded …" messages stay out.
 */
export const d1DbOverloadedMessage =
	'D1 DB is overloaded. Requests queued for too long'

export const d1DbOverloadedTooManyQueuedMessage =
	'D1 DB is overloaded. Too many requests queued'

export const d1DbOverloadedResourceWindowMessage =
	'D1 DB is overloaded. Too many resources consumed within a 10 second window'

export const d1AccountOverloadedMessage =
	'Your account is generating too much load on D1 DBs. Please back off and try again later'

/**
 * Cloudflare D1 opaque platform failures with a support reference, e.g.
 * `D1_ERROR: internal error; reference = <id>`,
 * `D1_ERROR: Internal error in D1 DB storage caused object to be reset; reference = <id>`,
 * `D1_ERROR: Internal error in Durable Object storage caused object to be
 * reset; reference = <id>` (KODY-82 — D1 is DO-backed; the binding can surface
 * either storage phrasing), and the startup variant
 * `Internal error while starting up Durable Object storage caused object to be
 * reset; reference = <id>` (KODY-95 — same DO-storage-reset family; D1 DB
 * storage may use the same `in` / `while starting up` alternation). Not an
 * application defect — D1's storage/backend hit an internal fault. Same retry
 * / Sentry-drop class as SQLITE_BUSY and binding transport blips. Require the
 * `reference =` token and only these known phrasings so bare "internal error"
 * (or unrelated "internal error while …") from app code stays non-retryable
 * and Sentry-visible. Cloudflare reference ids are alphanumeric and may
 * include `_` or `-`.
 */
const d1InternalErrorReferencePattern =
	/^internal error(?: (?:in|while starting up) (?:D1 DB|Durable Object) storage caused object to be reset)?;\s*reference\s*=\s*[A-Za-z0-9_-]+$/i

const d1StorageTimeoutResetMessage =
	'D1 DB storage operation exceeded timeout which caused object to be reset'

/**
 * Exact Durable Object platform-reset sentences D1 can surface under optional
 * `Error:` / `D1_ERROR:` prefixes (KODY-A9 — D1 is DO-backed; a deploy of the
 * backing isolate yields `D1_ERROR: Durable Object reset because its code was
 * updated.`). Same family as the worker Sentry / DO-reset-retry matchers:
 * code-updated, blockConcurrencyWhile / storage-op timeouts, instance-inactive
 * RPC close, and isolate memory/CPU / SQLITE_NOMEM resource-limit resets.
 * Match only these bare platform strings so wrappers that embed the sentence
 * stay non-retryable and Sentry-visible. Trailing periods are optional via
 * {@link isExactD1PlatformMessage}.
 */
const d1DurableObjectPlatformResetMessages = [
	'Durable Object reset because its code was updated',
	'A call to blockConcurrencyWhile() in a Durable Object waited for too long. The call was canceled and the Durable Object was reset',
	'Durable Object storage operation exceeded timeout which caused object to be reset',
	'Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request',
	"Durable Object's isolate exceeded its memory limit and was reset",
	'Durable Object exceeded its CPU time limit and was reset',
	'out of memory: SQLITE_NOMEM',
] as const

function stripD1ErrorPrefixes(message: string) {
	return message
		.trim()
		.replace(/^Error:\s*/i, '')
		.replace(/^D1_ERROR:\s*/i, '')
}

function isExactD1PlatformMessage(message: string, expected: string) {
	const normalized = stripD1ErrorPrefixes(message)
	return normalized === expected || normalized === `${expected}.`
}

function isD1NetworkConnectionLostMessage(message: string) {
	return isExactD1PlatformMessage(message, d1NetworkConnectionLostMessage)
}

function isD1DbOverloadedMessage(message: string) {
	return (
		isExactD1PlatformMessage(message, d1DbOverloadedMessage) ||
		isExactD1PlatformMessage(message, d1DbOverloadedTooManyQueuedMessage) ||
		isExactD1PlatformMessage(message, d1DbOverloadedResourceWindowMessage) ||
		isExactD1PlatformMessage(message, d1AccountOverloadedMessage)
	)
}

function isD1InternalErrorMessage(message: string) {
	return d1InternalErrorReferencePattern.test(stripD1ErrorPrefixes(message))
}

function isD1StorageTimeoutResetMessage(message: string) {
	return isExactD1PlatformMessage(message, d1StorageTimeoutResetMessage)
}

function isD1DurableObjectPlatformResetMessage(message: string) {
	return d1DurableObjectPlatformResetMessages.some((expected) =>
		isExactD1PlatformMessage(message, expected),
	)
}

/**
 * Bare D1 lock / export platform sentences after stripping `Error:` /
 * `D1_ERROR:` prefixes. Anchored so recovery wrappers that embed
 * `SQLITE_BUSY` / `database is locked` / the export phrase (for example
 * rebuild failure messages) stay non-matching for Sentry drops while retries
 * still use the substring predicate below. Optional `(extended: SQLITE_BUSY_…)`
 * matches the same SQLite extended-result suffix D1 appends on constraint
 * failures elsewhere in this repo.
 */
const d1BareLockMessagePattern =
	/^(?:NOSENTRY\s+)?database is locked(?::\s*SQLITE_BUSY(?:\s*\(extended:\s*SQLITE_BUSY_[A-Z0-9_]+\))?)?$/i

function isD1BareLockMessage(message: string) {
	return d1BareLockMessagePattern.test(stripD1ErrorPrefixes(message))
}

function isD1BareLongRunningExportMessage(message: string) {
	return isExactD1PlatformMessage(message, d1LongRunningExportMessage)
}

/**
 * Exact / anchored D1 platform blips only. Used by Sentry `beforeSend` so a
 * wrapper that embeds a lock/export/reset sentence does not count as a bare
 * platform message. Retries keep {@link isRetryableD1LockMessage}.
 */
export function isBareRetryableD1LockMessage(message: string) {
	return (
		isD1BareLockMessage(message) ||
		isD1BareLongRunningExportMessage(message) ||
		isD1NetworkConnectionLostMessage(message) ||
		isD1DbOverloadedMessage(message) ||
		isD1InternalErrorMessage(message) ||
		isD1StorageTimeoutResetMessage(message) ||
		isD1DurableObjectPlatformResetMessage(message)
	)
}

/**
 * Public Open API / website message when D1 platform blips outlive storage
 * retries (in-flight export, overload, opaque platform faults). Shared so
 * Worker remap, Open API `toApiError`, and the browser Sentry filter agree on
 * one string.
 */
export const transientDatabaseUnavailableMessage =
	'Kody storage was briefly unavailable. Retry in a few seconds.'

/**
 * Minimal Sentry error-event shape shared by Worker, jobs-worker, and browser
 * `beforeSend` filters. Avoids importing `@sentry/*` into shared / client
 * filter modules.
 */
export type RetryableD1LockSentryEventLike = {
	message?: string | null
	exception?: {
		values?: Array<{ value?: string | null } | null> | null
	} | null
}

function sentryEventMessages(event: RetryableD1LockSentryEventLike) {
	return [
		event.message,
		...(event.exception?.values?.map((value) => value?.value) ?? []),
	].filter(
		(message): message is string =>
			typeof message === 'string' && message.trim().length > 0,
	)
}

/**
 * True when every reported Sentry message/exception value is a bare D1
 * platform blip (lock, long-running export, overload, binding drop, opaque
 * internal error, or D1-prefixed DO reset). Anchored/exact matching so
 * wrappers that embed those sentences stay Sentry-visible. Worker and
 * jobs-worker `beforeSend` use this for event-message drops; remapped Open
 * API / website messages still need `hint.originalException` on the Worker.
 */
/**
 * True when `error` is an AggregateError whose causes are all bare D1 platform
 * blips (or nested aggregates of them). Wrappers that only nest a D1 cause do
 * not count, matching {@link isBareRetryableD1LockSentryEvent}.
 */
export function isBareRetryableD1LockAggregateError(error: unknown) {
	return isAggregateOfMatchingErrors(error, isBareRetryableD1LockMessage)
}

export function isBareRetryableD1LockSentryEvent(
	event: RetryableD1LockSentryEventLike,
) {
	const messages = sentryEventMessages(event)
	return (
		messages.length > 0 &&
		messages.every((message) => isBareRetryableD1LockMessage(message))
	)
}

function isTransientDatabaseUnavailableSentryMessage(message: string) {
	return stripD1ErrorPrefixes(message) === transientDatabaseUnavailableMessage
}

/**
 * Browser `beforeSend` predicate for the same D1 platform-unavailability
 * family the Worker drops. Includes the remapped public string because
 * website SSR remaps exhausted export locks before dehydrating to the
 * client, and the browser SDK has no Worker remap hint.
 */
export function isBrowserRetryableD1LockSentryEvent(
	event: RetryableD1LockSentryEventLike,
) {
	const messages = sentryEventMessages(event)
	return (
		messages.length > 0 &&
		messages.every(
			(message) =>
				isBareRetryableD1LockMessage(message) ||
				isTransientDatabaseUnavailableSentryMessage(message),
		)
	)
}

/**
 * D1 storage unavailability only: lock, long-running export, binding
 * transport, overload, opaque internal errors, and D1 storage timeout
 * resets. Excludes generic Durable Object platform-reset sentences that match
 * {@link isRetryableD1LockMessage} because D1 is DO-backed — callers that
 * need a longer export backoff or Sentry remap must not treat a bare
 * code-updated reset as an export-class blip.
 */
export function isRetryableD1StorageUnavailabilityMessage(message: string) {
	return (
		message.includes('SQLITE_BUSY') ||
		message.includes('database is locked') ||
		message.includes(d1LongRunningExportMessage) ||
		isD1NetworkConnectionLostMessage(message) ||
		isD1DbOverloadedMessage(message) ||
		isD1InternalErrorMessage(message) ||
		isD1StorageTimeoutResetMessage(message)
	)
}

export function isRetryableD1LockMessage(message: string) {
	return (
		isRetryableD1StorageUnavailabilityMessage(message) ||
		isD1DurableObjectPlatformResetMessage(message)
	)
}

/**
 * True when the cause chain holds a retryable D1 blip, including an
 * AggregateError (for example per-table retention failures) whose causes are
 * all retryable D1 blips. One non-D1 cause keeps the aggregate a real failure.
 */
export function isRetryableD1LockError(error: unknown) {
	return errorTreeMatches(error, isRetryableD1LockMessage)
}

export function isRetryableD1StorageUnavailabilityError(error: unknown) {
	return errorTreeMatches(error, isRetryableD1StorageUnavailabilityMessage)
}

export type RetryableD1ErrorKind =
	| 'lock'
	| 'export'
	| 'network'
	| 'overloaded'
	| 'internal'
	| 'do_reset'

function classifyRetryableD1Message(
	message: string,
): RetryableD1ErrorKind | null {
	if (message.includes('SQLITE_BUSY') || message.includes('database is locked'))
		return 'lock'
	if (message.includes(d1LongRunningExportMessage)) return 'export'
	if (isD1NetworkConnectionLostMessage(message)) return 'network'
	if (isD1DbOverloadedMessage(message)) return 'overloaded'
	if (isD1InternalErrorMessage(message)) return 'internal'
	if (
		isD1StorageTimeoutResetMessage(message) ||
		isD1DurableObjectPlatformResetMessage(message)
	)
		return 'do_reset'
	return null
}

/**
 * First retryable D1 kind in the cause chain (or the first cause's kind of an
 * all-retryable aggregate), or null.
 */
export function classifyRetryableD1Error(
	error: unknown,
): RetryableD1ErrorKind | null {
	return findErrorTreeMatch(error, classifyRetryableD1Message)
}

const d1RetryAttemptsByError = new WeakMap<object, number>()

/** Attempts `runD1WithRetry` made before throwing this error (or a cause). */
export function readD1RetryAttempts(error: unknown): number | null {
	for (const entry of getErrorCauseChain(error)) {
		if (entry && typeof entry === 'object') {
			const attempts = d1RetryAttemptsByError.get(entry)
			if (attempts !== undefined) return attempts
		}
	}
	return null
}

/**
 * Opt-in per-attempt deadline for `runD1WithRetry`. Idle D1 bindings can hang
 * instead of throwing a retryable platform error; a bounded attempt lets the
 * next try run before an outer health-check timeout fires.
 */
export class D1AttemptTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`D1 attempt timed out after ${timeoutMs}ms`)
		this.name = 'D1AttemptTimeoutError'
	}
}

function isD1AttemptTimeoutError(error: unknown) {
	return error instanceof D1AttemptTimeoutError
}

function withAttemptTimeout<T>(
	operation: Promise<T>,
	timeoutMs: number,
): Promise<T> {
	let handle: ReturnType<typeof setTimeout> | undefined
	const timedOut = new Promise<never>((_, reject) => {
		handle = setTimeout(() => {
			reject(new D1AttemptTimeoutError(timeoutMs))
		}, timeoutMs)
	})
	return Promise.race([operation, timedOut]).finally(() => clearTimeout(handle))
}

/**
 * Retries transient D1 unavailability: SQLITE_BUSY lock contention,
 * Cloudflare's "Currently processing a long-running export" (DR / REST
 * exports block other requests), binding "Network connection lost"
 * transport blips, "D1 DB is overloaded. Requests queued for too long" /
 * "D1 DB is overloaded. Too many requests queued" / "… Too many resources
 * consumed within a 10 second window" / "Your account is generating too much
 * load on D1 DBs" capacity blips, opaque
 * D1 "internal error …; reference = …" platform faults (including D1 DB and
 * Durable Object storage object-reset, with either `in` or `while starting up`
 * phrasing), and D1-prefixed Durable Object platform-reset sentences such as
 * "Durable Object reset because its code was updated" (KODY-A9 — D1 is
 * DO-backed). D1 does not automatically retry write queries, so cron lanes and
 * long-running retention batches need application-level backoff when they
 * overlap with concurrent writers, an in-flight export, a brief D1 session
 * drop, a D1 capacity spike, or a D1 backend blip.
 *
 * When `attemptTimeoutMs` is set, a hung attempt is also retried so a single
 * idle-database stall cannot consume an outer deadline. `jitter` spreads each
 * backoff over its upper half so a burst of callers does not retry in step.
 * Overload blips always back off with jitter: D1 is asking callers to back
 * off, and synchronized retries would hit it again together.
 */
export async function runD1WithRetry<T>(
	operation: () => Promise<T>,
	options?: {
		maxAttempts?: number
		baseDelayMs?: number
		attemptTimeoutMs?: number
		jitter?: boolean
		onRetry?: (delayMs: number) => void
	},
): Promise<T> {
	const maxAttempts = options?.maxAttempts ?? d1LockRetryMaxAttempts
	const baseDelayMs = options?.baseDelayMs ?? d1LockRetryBaseDelayMs
	const attemptTimeoutMs = options?.attemptTimeoutMs
	let lastError: unknown
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			const result = operation()
			return attemptTimeoutMs === undefined
				? await result
				: await withAttemptTimeout(result, attemptTimeoutMs)
		} catch (error) {
			lastError = error
			const retryable =
				isRetryableD1LockError(error) ||
				(attemptTimeoutMs !== undefined && isD1AttemptTimeoutError(error))
			if (!retryable || attempt === maxAttempts) {
				if (retryable && error && typeof error === 'object') {
					d1RetryAttemptsByError.set(error, attempt)
				}
				throw error
			}
			const backoffMs = baseDelayMs * 2 ** (attempt - 1)
			const delayMs =
				options?.jitter || classifyRetryableD1Error(error) === 'overloaded'
					? backoffMs / 2 + Math.random() * (backoffMs / 2)
					: backoffMs
			options?.onRetry?.(delayMs)
			await sleep(delayMs)
		}
	}
	throw lastError
}
