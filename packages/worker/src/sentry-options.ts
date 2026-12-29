import {
	httpServerIntegration,
	type CloudflareOptions,
} from '@sentry/cloudflare'
import type { ErrorEvent, EventHint } from '@sentry/core'
import { redactKodyCredentials } from '@kody-internal/shared/api-token-format.ts'
import { redactGuestClaimLinks } from '#universal/guest-claim-link.ts'
import {
	getErrorCauseChain,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import { findOrgHostError, type OrgHostError } from './org-host/error.ts'
import { isRetryableD1LockSentryEvent } from './d1-retry.ts'
import { isCloudflareKvTransientHttpErrorMessage } from './cloudflare-kv-platform-error.ts'
import { isCloudflareOpaqueInternalErrorMessage } from './cloudflare-opaque-internal-error.ts'
import { isCimdUnknownClientSentryMessage } from './oauth-cimd-error.ts'
import {
	isComputeOverageLimitError,
	isMonthlySafetyCapError,
	isEntitlementLimitError,
} from './entitlements/errors.ts'
import { isIntegrationTokenRefreshCallerMessage } from './integrations/token-refresh-caller-error.ts'
import {
	isMcpCallerError,
	isMcpCallerErrorName,
} from './errors/caller-error.ts'
import {
	isArtifactsGitTransientErrorMessage,
	isArtifactsGitTransientRemapError,
} from './repo/artifacts-git-retry.ts'
import {
	isArtifactsGitReadTimeoutMessage,
	isArtifactsOpaqueInternalRetryMessage,
	isArtifactsRepoLookupTimeoutMessage,
	isSourceRecoveryOpaqueInternalErrorMessage,
} from './repo/source-retry-messages.ts'
import {
	isFirstInboundStorageDeferral,
	isRetryableInboundStorageError,
} from './email/inbound-storage-retry.ts'
import { isUserCodeError } from './user-code-error.ts'

export { cloudflareOpaqueInternalErrorMessage } from './cloudflare-opaque-internal-error.ts'

function sentryEventMessages(event: ErrorEvent) {
	return [
		event.message,
		...(event.exception?.values?.map((value) => value.value) ?? []),
	]
}

const redactedValue = '[redacted]'

const sensitiveFieldNames = new Set([
	'authorization',
	'proxy-authorization',
	'cookie',
	'set-cookie',
	'x-api-key',
	'api-key',
	'api_key',
	'apikey',
	'access_token',
	'refresh_token',
	'id_token',
	'client_secret',
	'code_verifier',
	'password',
	'secret',
	'token',
	'ticket',
])

/** Query-param names only; do not merge into `sensitiveFieldNames` (would over-redact status/error `code`). */
const sensitiveQueryParamNames = new Set([
	'authuser',
	'ticket',
	'token',
	'access_token',
	'refresh_token',
	'id_token',
	'client_secret',
	'secret',
	'code',
	'code_verifier',
	'password',
	'api_key',
	'apikey',
	'key',
	'sig',
	'signature',
])

const credentialSchemePattern =
	/\b(Bearer|Basic|Token|Digest)\s+[A-Za-z0-9._~+/=:-]{6,}/gi

const maxRedactionDepth = 16

function decodeQueryParamName(name: string) {
	try {
		return decodeURIComponent(name.replace(/\+/g, ' '))
	} catch {
		return name
	}
}

function isSensitiveQueryParamName(name: string) {
	return sensitiveQueryParamNames.has(decodeQueryParamName(name).toLowerCase())
}

/** Redact sensitive query params, including percent-encoded names (`%63ode=`). */
function redactSensitiveQueryParams(value: string, depth = 0): string {
	// Exclude `?` and `;` from names so those delimiters still split pairs
	// (`?a;code=` must not become a single name). Sensitive values keep the
	// full `[^&#\s]*` span (including `?` / `;` inside the secret).
	// Non-sensitive values are rescanned for nested params.
	if (depth >= maxRedactionDepth) return redactedValue
	return value.replace(
		/([?&#;]|^)([^=&#?;\s]+)=([^&#\s]*)/g,
		(match, separator: string, name: string, rawValue: string) => {
			if (isSensitiveQueryParamName(name)) {
				return `${separator}${name}=${redactedValue}`
			}
			if (!/[?;]/.test(rawValue)) return match
			return `${separator}${name}=${redactSensitiveQueryParams(rawValue, depth + 1)}`
		},
	)
}

/** Redact Kody credentials, auth schemes, and secret query params in text. */
function redactSentryString(value: string) {
	return redactSensitiveQueryParams(
		redactKodyCredentials(redactGuestClaimLinks(value)).replace(
			credentialSchemePattern,
			`$1 ${redactedValue}`,
		),
	)
}

/**
 * True when `target[key]` can be assigned without throwing. Avoids writing
 * getter-only / non-writable / frozen properties (strict-mode ESM throws
 * `Cannot set property … which has only a getter`, which aborted Sentry
 * `beforeSendTransaction` and dropped the event — Sentry 7848336526).
 */
function isAssignableProperty(target: object, key: PropertyKey) {
	const descriptor = Object.getOwnPropertyDescriptor(target, key)
	if (!descriptor) return Reflect.isExtensible(target)
	// Accessors (even with setters) must be snapshotted onto plain data props;
	// later serialization re-invokes getters and can return a fresh secret.
	if ('get' in descriptor || 'set' in descriptor) return false
	return descriptor.writable === true
}

/**
 * True when in-place mutation is unsafe: frozen / non-extensible hosts, or any
 * own enumerable getter-only / non-writable key. Those need a plain clone shell
 * registered in `seen` *before* descending so cycle back-edges resolve to the
 * sanitized replacement instead of the original.
 */
function needsRedactionCloneShell(value: object) {
	if (Object.isFrozen(value) || !Object.isExtensible(value)) return true
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index++) {
			if (!isAssignableProperty(value, index)) return true
		}
		return false
	}
	for (const key of Object.keys(value as Record<string, unknown>)) {
		if (!isAssignableProperty(value, key)) return true
	}
	return false
}

/**
 * Assign `next` onto a mutable host; never throws. When `inPlace`, skip writes
 * that did not change the value. Clone shells start empty, so they must always
 * receive the field even when the child was redacted in place (`next === child`).
 */
function assignRedacted(
	target: Record<string, unknown> | Array<unknown>,
	key: PropertyKey,
	next: unknown,
	previous: unknown,
	inPlace: boolean,
): void {
	if (inPlace && next === previous) return
	try {
		Reflect.set(target, key, next)
	} catch {
		// Mutable hosts from clone shells / plain objects should not throw;
		// ignore rather than abort beforeSend.
	}
}

/**
 * Separate caches for generic vs query_string walks. `code` is sensitive only
 * as a query param; reusing a generic replacement under `query_string` would
 * leave OAuth codes intact.
 */
type RedactionSeen = {
	generic: WeakMap<object, unknown>
	query: WeakMap<object, unknown>
}

function redactRecordFields(
	source: Record<string, unknown>,
	host: Record<string, unknown>,
	depth: number,
	seen: RedactionSeen,
	queryStringMode: boolean,
	inPlace: boolean,
): void {
	for (const key of Object.keys(source)) {
		const decodedKey = queryStringMode
			? decodeQueryParamName(key).toLowerCase()
			: key.toLowerCase()
		const sensitive = queryStringMode
			? sensitiveQueryParamNames.has(decodedKey) ||
				sensitiveFieldNames.has(decodedKey)
			: sensitiveFieldNames.has(decodedKey)
		if (sensitive) {
			const previous = source[key]
			if (previous !== undefined && previous !== null) {
				assignRedacted(host, key, redactedValue, previous, inPlace)
			}
			continue
		}
		const child = source[key]
		if (
			!queryStringMode &&
			key === 'query_string' &&
			child !== null &&
			typeof child === 'object' &&
			!Array.isArray(child)
		) {
			const redactedQuery = redactQueryStringObject(
				child as Record<string, unknown>,
				depth,
				seen,
			)
			assignRedacted(host, key, redactedQuery, child, inPlace)
			continue
		}
		// Query-mode cycles must resolve to the query clone (not a generic
		// walk that would keep query-only secrets like `code`).
		const next =
			queryStringMode &&
			child !== null &&
			typeof child === 'object' &&
			seen.query.has(child)
				? seen.query.get(child)
				: redactSentryValue(child, depth + 1, seen)
		assignRedacted(host, key, next, child, inPlace)
	}
}

function redactQueryStringObject(
	query: Record<string, unknown>,
	depth: number,
	seen: RedactionSeen,
): Record<string, unknown> {
	if (seen.query.has(query)) {
		return seen.query.get(query) as Record<string, unknown>
	}
	// Do not reuse `seen.generic`: query-param names (e.g. `code`) are stricter
	// than generic field names. Clone whenever the object was already visited
	// generically (including in-place identity) so mutating query redaction
	// cannot change `extra`'s status `code`.
	if (needsRedactionCloneShell(query) || seen.generic.has(query)) {
		const host: Record<string, unknown> = {}
		seen.query.set(query, host)
		seen.query.set(host, host)
		redactRecordFields(query, host, depth, seen, true, false)
		return host
	}
	seen.query.set(query, query)
	redactRecordFields(query, query, depth, seen, true, true)
	return query
}

function redactSentryValue(
	value: unknown,
	depth: number,
	seen: RedactionSeen,
): unknown {
	if (typeof value === 'string') return redactSentryString(value)
	if (value === null || typeof value !== 'object') return value
	if (seen.generic.has(value)) return seen.generic.get(value)
	if (depth >= maxRedactionDepth) return redactedValue
	if (Array.isArray(value)) {
		if (needsRedactionCloneShell(value)) {
			const copy: Array<unknown> = []
			seen.generic.set(value, copy)
			seen.generic.set(copy, copy)
			for (let index = 0; index < value.length; index++) {
				copy[index] = redactSentryValue(value[index], depth + 1, seen)
			}
			return copy
		}
		seen.generic.set(value, value)
		for (let index = 0; index < value.length; index++) {
			const previous = value[index]
			const next = redactSentryValue(previous, depth + 1, seen)
			assignRedacted(value, index, next, previous, true)
		}
		return value
	}
	const original = value as Record<string, unknown>
	if (needsRedactionCloneShell(original)) {
		// Register the empty shell before children so cycle back-edges and
		// shared aliases resolve to this sanitized object, not the original.
		const host: Record<string, unknown> = {}
		seen.generic.set(original, host)
		seen.generic.set(host, host)
		redactRecordFields(original, host, depth, seen, false, false)
		return host
	}
	seen.generic.set(original, original)
	redactRecordFields(original, original, depth, seen, false, true)
	return original
}

/**
 * Deep-redact a Sentry payload: strings, sensitive field names, auth schemes,
 * and secret query params (events, transactions, and breadcrumbs). Mutates in
 * place when every own property is writable; otherwise builds a plain clone
 * shell first (registered in a WeakMap before descending) so getter-only /
 * frozen properties and cycle back-edges cannot throw or leave secrets on the
 * original identity. Query-string walks use a separate seen map so `code` and
 * other query-only secrets are still redacted after a generic visit.
 */
export function redactKodyCredentialsInSentryEvent<T extends object>(
	event: T,
): T {
	return redactSentryValue(event, 0, {
		generic: new WeakMap(),
		query: new WeakMap(),
	}) as T
}

/** Execution context connect tickets are bearer secrets in a query param. */
export function redactConnectTicket(value: string) {
	return value.replace(/([?&]|^)ticket=[^&#\s]*/g, '$1ticket=[redacted]')
}

/**
 * Shared Sentry options for the Cloudflare Worker and Durable Objects.
 * `dsn` may be undefined when Sentry is not configured (local dev / opt-out).
 */
function filterRetryableD1LockSentryEvent(event: ErrorEvent, hint?: EventHint) {
	if (!isRetryableD1LockSentryEvent(event, hint)) return event
	return null
}

/**
 * Primary drop path for user-authored failures. Boundaries that know the code
 * is user-supplied throw `UserCodeError`; `beforeSend` receives that as
 * `hint.originalException` (including when wrapped further up the cause chain).
 */
export function filterUserCodeErrorSentryEvent(
	_event: ErrorEvent,
	hint?: EventHint,
) {
	if (isUserCodeError(hint?.originalException)) return null
	return _event
}

/**
 * Plan-limit denials are expected account policy outcomes (clean up usage or
 * upgrade), not platform defects. MCP observability already skips them via
 * `isCallerFailure`; this `beforeSend` gate is the backstop for any other
 * capture path that still forwards the typed error.
 */
function isEntitlementLimitErrorSentryEvent(
	event: ErrorEvent,
	hint?: EventHint,
) {
	if (
		getErrorCauseChain(hint?.originalException).some(
			(error) =>
				isEntitlementLimitError(error) ||
				isComputeOverageLimitError(error) ||
				isMonthlySafetyCapError(error),
		)
	) {
		return true
	}
	return (
		event.exception?.values?.some(
			(value) =>
				value.type === 'EntitlementLimitError' ||
				value.type === 'ComputeOverageLimitError' ||
				value.type === 'MonthlySafetyCapError',
		) ?? false
	)
}

function filterEntitlementLimitErrorSentryEvent(
	event: ErrorEvent,
	hint?: EventHint,
) {
	if (!isEntitlementLimitErrorSentryEvent(event, hint)) return event
	return null
}

/**
 * Caller-clearable failures (an id that does not resolve, a missing argument)
 * are routine agent turns, not platform defects. MCP observability already
 * skips them via `isCallerFailure`; this `beforeSend` gate keeps
 * `withSentry` WorkerEntrypoints (e.g. `JobsHost.runJobNow` on a missing job)
 * from capturing them as unhandled.
 */
function isMcpCallerErrorSentryEvent(event: ErrorEvent, hint?: EventHint) {
	if (getErrorCauseChain(hint?.originalException).some(isMcpCallerError)) {
		return true
	}
	return (
		event.exception?.values?.some((value) =>
			isMcpCallerErrorName(value.type),
		) ?? false
	)
}

function filterMcpCallerErrorSentryEvent(event: ErrorEvent, hint?: EventHint) {
	if (!isMcpCallerErrorSentryEvent(event, hint)) return event
	return null
}

/**
 * Runtime bundling of caller-supplied modules (MCP execute, inline workflows)
 * puts source under `.__kody_root__/`. When that source is invalid, esbuild
 * throws `Build failed with … virtual:.__kody_root__/…`. Those are user-module
 * mistakes, not platform defects — MCP execute already routes them as sandbox
 * errors, but workflow instrumentation still auto-captures the rethrow.
 *
 * Backstop for paths that cannot throw `UserCodeError` (e.g. bundler failures
 * that escape before a marked wrap). Prefer marking at the boundary.
 */
function isUserModuleBundlerFailureSentryEvent(event: ErrorEvent) {
	return sentryEventMessages(event).some(
		(message) =>
			typeof message === 'string' &&
			message.includes('Build failed with') &&
			message.includes('.__kody_root__/'),
	)
}

function filterUserModuleBundlerFailureSentryEvent(event: ErrorEvent) {
	if (!isUserModuleBundlerFailureSentryEvent(event)) return event
	return null
}

/**
 * Leading phrase of the message emitted by the execute sandbox when caller
 * code exceeds `timeoutMs` (`packages/worker/src/mcp/executor.ts`). The
 * executor injects the enforced budget after this phrase (`Execution timed
 * out after 90s: …` via `createExecutorSandboxTimeoutMessage`) so consumers
 * can tell a 90s ad hoc execute cut from a 300s background (job, async
 * webhook, workflow-step) cut.
 */
export const executorSandboxTimeoutMessagePrefix = 'Execution timed out'

/**
 * Abort-semantics explanation carried by every sandbox timeout message:
 * nested work is asked to abort, but already-started side effects may still
 * complete, so retries need idempotency.
 */
export const executorSandboxTimeoutMessageExplanation =
	': Kody stopped observing the sandbox. Nested work was asked to abort, but already-started remote work and side effects may still complete. Do not retry side-effecting work without an idempotencyKey; recover with runGet or replay the same idempotencyKey.'

/**
 * Budget-less form of the sandbox timeout message. Inline workflows rethrow
 * timeout strings as `UserCodeError`; `instrumentWorkflowWithSentry` then
 * auto-captures them. MCP execute already skips sandbox failures via
 * `sandboxError`, but workflow instrumentation still reports the rethrow.
 * Other platform timeouts use different wording (Kit, webhook, snapshot, …).
 *
 * Backstop for unmarked timeout rethrows. Prefer `UserCodeError` at the
 * boundary.
 */
export const executorSandboxTimeoutMessage = `${executorSandboxTimeoutMessagePrefix}${executorSandboxTimeoutMessageExplanation}`

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Anchored on purpose: wrapped forms (for example `Error: Execution timed
 * out`) are rethrows from other layers and must keep reaching Sentry. The
 * budget and the explanation are each optional so timeout messages from
 * older deployments (bare `Execution timed out`) stay filtered too.
 */
const executorSandboxTimeoutMessagePattern = new RegExp(
	`^${executorSandboxTimeoutMessagePrefix}(?: after \\d+(?:\\.\\d+)?m?s)?(?:${escapeRegExp(executorSandboxTimeoutMessageExplanation)})?$`,
)

export function isExecutorSandboxTimeoutMessage(message: string | undefined) {
	return (
		message !== undefined && executorSandboxTimeoutMessagePattern.test(message)
	)
}

function isExecutorSandboxTimeoutSentryEvent(event: ErrorEvent) {
	return sentryEventMessages(event).some(isExecutorSandboxTimeoutMessage)
}

function filterExecutorSandboxTimeoutSentryEvent(event: ErrorEvent) {
	if (!isExecutorSandboxTimeoutSentryEvent(event)) return event
	return null
}

/**
 * OAuth token-refresh caller state (no refresh token on the connection,
 * provider HTTP 4xx / invalid_grant, missing secrets). MCP observability
 * already skips them via `isCallerFailure`; this `beforeSend` gate is the
 * backstop for any other capture path that still forwards the plain Error.
 */
function isIntegrationTokenRefreshCallerSentryEvent(event: ErrorEvent) {
	return sentryEventMessages(event).some(
		(message) =>
			typeof message === 'string' &&
			isIntegrationTokenRefreshCallerMessage(message),
	)
}

function filterIntegrationTokenRefreshCallerSentryEvent(event: ErrorEvent) {
	if (!isIntegrationTokenRefreshCallerSentryEvent(event)) return event
	return null
}

/**
 * Exact Cloudflare Durable Object platform-reset messages. When a DO hits its
 * memory or CPU limit, when DO SQLite's allocator fails with SQLITE_NOMEM
 * before the isolate hard cap (KODY-65 / KODY-66), when a deploy replaces DO
 * code under an in-flight RPC/alarm (for example cron `oauth_purge_expired` →
 * OAuthPurgeCoordinator), when `blockConcurrencyWhile` exceeds its ~30s
 * deadlock timeout (for example PartyServer awaiting MCP Agent `onStart` via
 * `getServerByName` → `setName`), when a DO SQLite storage operation exceeds
 * the platform timeout and resets the object, when DO SQLite storage hits an
 * opaque internal fault and resets the object, or when an in-flight RPC's
 * target instance is evicted or replaced ("no longer active"), the platform
 * surfaces one of these errors to the caller. The next call gets a fresh
 * isolate / storage handle; app-level retry of non-idempotent work is still
 * unsafe, and moving heavy Agent/MCP startup out of `onStart` is an
 * architectural change outside a triage fix. Match only the bare platform
 * strings (optional `Error:` / `D1_ERROR:` prefixes — KODY-A9 — Agents SDK
 * `SQL query failed:` SqlError prefix — KODY-B9 — plus the storage form that
 * requires a support `reference =` token) so wrapped failures such as
 * exhausted `packagePublishExternalPush` recovery messages stay visible.
 */
export const durableObjectIsolateMemoryResetMessage =
	"Durable Object's isolate exceeded its memory limit and was reset."

export const durableObjectIsolateCpuResetMessage =
	'Durable Object exceeded its CPU time limit and was reset.'

/**
 * Cloudflare Durable Object SQLite allocator OOM (KODY-65 UserMeter lease
 * acquire; KODY-66 Agents `_ensureSchema` / `addColumnIfNotExists`). Same
 * resource-limit class as the isolate memory reset string: SQLite gives up
 * before workerd's hard isolate cap, so the platform surfaces
 * `out of memory: SQLITE_NOMEM` instead of "exceeded its memory limit".
 * Match this bare SQLite phrasing and the Agents SDK SqlError wrapper
 * (`SQL query failed: out of memory: SQLITE_NOMEM` — KODY-B9) so wrapped
 * recovery messages and unrelated `…: SQLITE_*` / `SQL query failed: …`
 * caller SQL failures stay Sentry-visible.
 */
export const durableObjectSqliteOutOfMemoryMessage =
	'out of memory: SQLITE_NOMEM.'

/**
 * Leading phrase the Cloudflare Agents SDK `SqlError` prepends when
 * `Agent.sql` / DO SQLite throws (`node_modules/agents` `sql-error.ts`:
 * ``SQL query failed: ${cause.message}``). Strip only this exact wrapper
 * so a bare platform reset underneath still classifies as a DO isolate
 * reset while `SQL query failed: <other SQLITE_* or caller text>` stays
 * visible.
 */
export const agentsSdkSqlErrorMessagePrefix = 'SQL query failed:'

export const durableObjectCodeUpdatedResetMessage =
	'Durable Object reset because its code was updated.'

const durableObjectBlockConcurrencyWhileTimeoutResetMessage =
	'A call to blockConcurrencyWhile() in a Durable Object waited for too long. The call was canceled and the Durable Object was reset.'

/**
 * Cloudflare Durable Object SQLite storage operation timeout that resets the
 * object (KODY-CLOUDFLARE-3M). Same platform-reset class as memory/CPU /
 * blockConcurrencyWhile timeouts — not an application defect.
 */
const durableObjectStorageOperationTimeoutResetMessage =
	'Durable Object storage operation exceeded timeout which caused object to be reset.'

/**
 * Cloudflare closes an in-flight Durable Object RPC when that instance is
 * evicted, replaced, or otherwise no longer current. The platform string
 * itself says to reconnect or retry; the next stub call lands on a fresh
 * instance. Same class as deploy-time "code was updated" resets — not an
 * application defect. Observed on package workflows as a misclassified
 * `UserCodeError` (`execution_failed`) when this string was unrecognized.
 */
export const durableObjectInstanceInactiveCloseMessage =
	'Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request.'

/**
 * Cloudflare Durable Object SQLite storage opaque platform fault with a
 * support reference. Two platform phrasings (KODY-82 / KODY-95):
 * - `Internal error in Durable Object storage caused object to be reset; reference = <id>`
 * - `Internal error while starting up Durable Object storage caused object to be reset; reference = <id>`
 * D1 bindings can surface the same DO-storage reset under optional `Error:` /
 * `D1_ERROR:` prefixes. Same class as D1's `Internal error in D1 DB storage
 * caused object to be reset` (see `d1-retry.ts`): not an application defect —
 * DO storage hit an internal fault (including during storage startup). Require
 * `reference =` and one of these anchored sentences so bare / unrelated
 * "Durable Object storage …" or "Internal error while …" messages stay
 * Sentry-visible. Reference ids use the same alphabet as D1: alphanumeric,
 * plus `_` or `-`.
 */
const durableObjectStorageObjectResetPattern =
	/^internal error (?:in|while starting up) Durable Object storage caused object to be reset;\s*reference\s*=\s*[A-Za-z0-9_-]+$/i

/**
 * Strip the same optional platform prefixes D1 bindings attach (`Error:` then
 * `D1_ERROR:`) and the Agents SDK `SqlError` prefix (`SQL query failed:`)
 * before matching exact DO isolate-reset sentences. D1 is DO-backed, so
 * deploy/code-updated resets can arrive as
 * `D1_ERROR: Durable Object reset because its code was updated.` (KODY-A9).
 * Agents DO SQLite surfaces the same resets as
 * `SQL query failed: out of memory: SQLITE_NOMEM` (KODY-B9). Same `Error:` /
 * `D1_ERROR:` order as `stripD1ErrorPrefixes` in `d1-retry.ts`, then the
 * Agents SqlError phrase.
 */
function normalizeDurableObjectIsolateResetMessage(message: string) {
	const withoutErrorPrefix = message
		.trim()
		.replace(/^Error:\s*/i, '')
		.replace(/^D1_ERROR:\s*/i, '')
		// Agents SDK SqlError (`agentsSdkSqlErrorMessagePrefix`).
		.replace(/^SQL query failed:\s*/i, '')
	return withoutErrorPrefix.endsWith('.')
		? withoutErrorPrefix
		: `${withoutErrorPrefix}.`
}

/**
 * Strip the same optional platform prefixes D1 bindings attach (`Error:` then
 * `D1_ERROR:`) before matching the anchored DO-storage reset sentence. Same
 * order as `stripD1ErrorPrefixes` in `d1-retry.ts`.
 */
function normalizeDurableObjectStorageObjectResetMessage(message: string) {
	return message
		.trim()
		.replace(/^Error:\s*/i, '')
		.replace(/^D1_ERROR:\s*/i, '')
}

function isDurableObjectStorageObjectResetMessage(message: string) {
	return durableObjectStorageObjectResetPattern.test(
		normalizeDurableObjectStorageObjectResetMessage(message),
	)
}

export type ThrowawayIsolateResourceLimitKind = 'memory' | 'cpu'

function durableObjectIsolateResourceLimitKindForMessage(
	message: string,
): ThrowawayIsolateResourceLimitKind | null {
	const normalized = normalizeDurableObjectIsolateResetMessage(message)
	if (
		normalized === durableObjectIsolateMemoryResetMessage ||
		normalized === durableObjectSqliteOutOfMemoryMessage
	) {
		return 'memory'
	}
	if (normalized === durableObjectIsolateCpuResetMessage) {
		return 'cpu'
	}
	return null
}

/**
 * Memory/CPU isolate resets and DO SQLite SQLITE_NOMEM only. Isolated
 * throwaway runners remap these to actionable "package too large" outcomes;
 * deploy resets ("code was updated") and other platform resets must keep
 * propagating so idempotent callers can retry on a fresh isolate.
 */
export function isDurableObjectIsolateResourceLimitResetMessage(
	message: string,
) {
	return durableObjectIsolateResourceLimitKindForMessage(message) !== null
}

/**
 * Returns which resource limit reset a throwaway isolate ('memory' or 'cpu'),
 * or null when the error is not a throwaway isolate resource-limit reset.
 * Cloudflare does not include usage measurements or numeric limits on these
 * reset errors, only which resource tripped.
 */
export function throwawayIsolateResourceLimitKind(
	error: unknown,
): ThrowawayIsolateResourceLimitKind | null {
	for (const entry of getErrorCauseChain(error)) {
		const message = getErrorMessage(entry)
		const kind = durableObjectIsolateResourceLimitKindForMessage(message)
		if (kind !== null) return kind
		if (
			/^(?:Error:\s*)?Worker has exceeded memory limit\.?$/.test(message.trim())
		) {
			return 'memory'
		}
	}
	return null
}

export function isDurableObjectIsolateResetMessage(message: string) {
	const normalized = normalizeDurableObjectIsolateResetMessage(message)
	return (
		isDurableObjectIsolateResourceLimitResetMessage(message) ||
		normalized === durableObjectCodeUpdatedResetMessage ||
		normalized === durableObjectBlockConcurrencyWhileTimeoutResetMessage ||
		normalized === durableObjectStorageOperationTimeoutResetMessage ||
		normalized === durableObjectInstanceInactiveCloseMessage ||
		isDurableObjectStorageObjectResetMessage(message)
	)
}

function isDurableObjectIsolateResetSentryEvent(event: ErrorEvent) {
	const messages = sentryEventMessages(event).filter(
		(message): message is string =>
			typeof message === 'string' && message.trim().length > 0,
	)
	// Drop only when every reported message is a bare reset. A chained cause
	// that pairs a recovery/wrapper value with an inner reset must stay visible.
	return (
		messages.length > 0 &&
		messages.every((message) => isDurableObjectIsolateResetMessage(message))
	)
}

function filterDurableObjectIsolateResetSentryEvent(event: ErrorEvent) {
	if (!isDurableObjectIsolateResetSentryEvent(event)) return event
	return null
}

/**
 * Cloudflare Durable Object queue saturation when a single instance cannot keep
 * up with incoming RPC/fetch work. Four exact platform phrasings (see DO
 * troubleshooting docs). Not an application defect — the DO input gate is
 * saturated. Same Sentry-drop class as D1 queue overload blips; unlike isolate
 * resets, Cloudflare marks these `.overloaded` and recommends not retrying into
 * a hot queue. Match only these bare platform strings (optional `Error:`
 * prefix / trailing period) so wrapped recovery messages stay visible.
 */
export const durableObjectOverloadedRequestsQueuedTooLongMessage =
	'Durable Object is overloaded. Requests queued for too long.'

const durableObjectOverloadedTooManyRequestsQueuedMessage =
	'Durable Object is overloaded. Too many requests queued.'

const durableObjectOverloadedTooMuchDataQueuedMessage =
	'Durable Object is overloaded. Too much data queued.'

const durableObjectOverloadedTooManyRequestsTenSecondWindowMessage =
	'Durable Object is overloaded. Too many requests for the same object within a 10 second window.'

const durableObjectOverloadedMessages = [
	durableObjectOverloadedRequestsQueuedTooLongMessage,
	durableObjectOverloadedTooManyRequestsQueuedMessage,
	durableObjectOverloadedTooMuchDataQueuedMessage,
	durableObjectOverloadedTooManyRequestsTenSecondWindowMessage,
] as const

function normalizeDurableObjectOverloadedMessage(message: string) {
	const withoutErrorPrefix = message.trim().replace(/^Error:\s*/i, '')
	return withoutErrorPrefix.endsWith('.')
		? withoutErrorPrefix
		: `${withoutErrorPrefix}.`
}

export function isDurableObjectOverloadedMessage(message: string) {
	const normalized = normalizeDurableObjectOverloadedMessage(message)
	return durableObjectOverloadedMessages.some(
		(expected) => normalized === expected,
	)
}

function isDurableObjectOverloadedSentryEvent(event: ErrorEvent) {
	const messages = sentryEventMessages(event).filter(
		(message): message is string =>
			typeof message === 'string' && message.trim().length > 0,
	)
	return (
		messages.length > 0 &&
		messages.every((message) => isDurableObjectOverloadedMessage(message))
	)
}

function filterDurableObjectOverloadedSentryEvent(event: ErrorEvent) {
	if (!isDurableObjectOverloadedSentryEvent(event)) return event
	return null
}

/**
 * Bare Cloudflare platform "internal error" with no support reference and no
 * app context. Observed on `repoOpenSession` when Durable Object / Artifacts
 * infrastructure fails opaquely (KODY-CLOUDFLARE-4H) and on Artifacts REST
 * during package source-safety checks (KODY-8F). Matcher lives in
 * `cloudflare-opaque-internal-error.ts` so repo/ source-safety can share it
 * without importing this Sentry options module.
 *
 * Drop when every non-empty exception / message value is one of:
 * - the bare opaque Cloudflare / Artifacts sentence
 * - the source-safety retry wrapper for that blip
 * - a source-recovery wrap whose reason is that opaque sentence
 *
 * Real recovery wraps (missing snapshot, HEAD mismatch, repo not found, …)
 * stay Sentry-visible.
 */
function isDroppableCloudflareOpaqueInternalErrorMessage(message: string) {
	return (
		isCloudflareOpaqueInternalErrorMessage(message) ||
		isArtifactsOpaqueInternalRetryMessage(message) ||
		isSourceRecoveryOpaqueInternalErrorMessage(message)
	)
}

function isCloudflareOpaqueInternalErrorSentryEvent(event: ErrorEvent) {
	const messages = sentryEventMessages(event).filter(
		(message): message is string =>
			typeof message === 'string' && message.trim().length > 0,
	)
	return (
		messages.length > 0 &&
		messages.every((message) =>
			isDroppableCloudflareOpaqueInternalErrorMessage(message),
		)
	)
}

function filterCloudflareOpaqueInternalErrorSentryEvent(event: ErrorEvent) {
	if (!isCloudflareOpaqueInternalErrorSentryEvent(event)) return event
	return null
}

/**
 * Cloudflare Artifacts git protocol HTTP 5xx / 429 after REST auth already
 * succeeded (KODY-CLOUDFLARE-4Y / 4Z / 50), and isomorphic-git packfile
 * corruption when upload-pack returns a bad pack body (KODY-CLOUDFLARE-55 /
 * 56). Call sites retry briefly; exhausted HTTP failures keep the stable
 * `Artifacts listServerRefs|git fetch|git clone failed for …: HTTP Error: NNN`
 * wrapper, the same operations timing out (`Artifacts git request timed out
 * after Nms`), and packfile corruption. Packfile corruption is matched by its
 * unique phrase even when bare (clone paths historically threw unwrapped
 * InternalError).
 *
 * Also drops source-safety remaps of Artifacts repo-lookup and git-HEAD
 * timeouts (`TimeoutError` / ArtifactsGitTimeoutError) so a lookup stall is
 * not labeled a git failure and neither opens Sentry issues.
 *
 * Open API / MCP map exhausted transient Artifacts git failures to
 * `ApiError` (`internal_error`, HTTP 503) with the wrapper as `cause`
 * (KODY-8P). Match `hint.originalException` through the cause chain so those
 * remapped events stay filtered the same way as the raw wrapper.
 */
function isArtifactsGitTransientHttpErrorSentryEvent(
	event: ErrorEvent,
	hint?: EventHint,
) {
	if (isArtifactsGitTransientRemapError(hint?.originalException)) return true
	return sentryEventMessages(event).some(
		(message) =>
			typeof message === 'string' &&
			(isArtifactsGitTransientErrorMessage(message) ||
				isArtifactsGitReadTimeoutMessage(message) ||
				isArtifactsRepoLookupTimeoutMessage(message)),
	)
}

function filterArtifactsGitTransientHttpErrorSentryEvent(
	event: ErrorEvent,
	hint?: EventHint,
) {
	if (!isArtifactsGitTransientHttpErrorSentryEvent(event, hint)) return event
	return null
}

/**
 * Bare Durable Object abort reason from Cloudflare Agents MCP session
 * teardown (`ctx.abort("destroyed")` inside `Agent.destroy()` /
 * `_cf_scheduleDestroy`). Observed on `/mcp` when a Streamable-HTTP client
 * DELETEs its session (or a concurrent request races the abort) —
 * KODY-CLOUDFLARE-4K. Same class as other DO platform-reset strings: not an
 * application defect. Match only the exact abort token (optional `Error:`
 * prefix / trailing period) so wrapped forms such as "stream was destroyed"
 * or "Cannot call write after a stream was destroyed" stay Sentry-visible.
 */
const mcpAgentSessionDestroyedAbortMessage = 'destroyed'

function normalizeMcpAgentSessionDestroyedAbortMessage(message: string) {
	const withoutErrorPrefix = message.trim().replace(/^Error:\s*/i, '')
	return withoutErrorPrefix.endsWith('.')
		? withoutErrorPrefix.slice(0, -1)
		: withoutErrorPrefix
}

function isMcpAgentSessionDestroyedAbortMessage(message: string) {
	return (
		normalizeMcpAgentSessionDestroyedAbortMessage(message) ===
		mcpAgentSessionDestroyedAbortMessage
	)
}

function isMcpAgentSessionDestroyedAbortSentryEvent(event: ErrorEvent) {
	const messages = sentryEventMessages(event).filter(
		(message): message is string =>
			typeof message === 'string' && message.trim().length > 0,
	)
	return (
		messages.length > 0 &&
		messages.every((message) => isMcpAgentSessionDestroyedAbortMessage(message))
	)
}

function filterMcpAgentSessionDestroyedAbortSentryEvent(event: ErrorEvent) {
	if (!isMcpAgentSessionDestroyedAbortSentryEvent(event)) return event
	return null
}

/**
 * CIMD metadata lookup failures the OAuth provider already maps to
 * unknown-client / invalid_client (KODY-6K / KODY-6M). Probe traffic,
 * mistyped client_id URLs, and upstream 404 / timeout are not platform
 * defects. Match only the bare prefixes emitted by `onError` and
 * `CimdFetchError` so wrapped recovery messages stay visible.
 */
function isCimdUnknownClientSentryEvent(event: ErrorEvent) {
	const messages = sentryEventMessages(event).filter(
		(message): message is string =>
			typeof message === 'string' && message.trim().length > 0,
	)
	return (
		messages.length > 0 &&
		messages.every((message) => isCimdUnknownClientSentryMessage(message))
	)
}

function filterCimdUnknownClientSentryEvent(event: ErrorEvent) {
	if (!isCimdUnknownClientSentryEvent(event)) return event
	return null
}

/**
 * Bare Workers KV binding HTTP 5xx / 429 (KODY-7W). Observed on
 * `POST /oauth/token` refresh when `@cloudflare/workers-oauth-provider`
 * persists the rotated grant or access token to `OAUTH_KV`
 * (`saveGrantWithTTL` / token `put` inside `handleRefreshTokenGrant`). The
 * provider remaps only 429 to `temporarily_unavailable`; 5xx rethrow and
 * `origin-handler` captures them. Best-effort refresh-family snapshots in
 * `BUNDLE_ARTIFACTS_KV` can throw the same binding string. Retrying the
 * provider grant from our wrapper is not safe (grant `put` then token `put`;
 * a 500 after the grant write would rotate again). Match only the bare
 * binding sentence so wrapped recovery stays visible.
 */
function isCloudflareKvTransientHttpErrorSentryEvent(event: ErrorEvent) {
	const messages = sentryEventMessages(event).filter(
		(message): message is string =>
			typeof message === 'string' && message.trim().length > 0,
	)
	return (
		messages.length > 0 &&
		messages.every((message) =>
			isCloudflareKvTransientHttpErrorMessage(message),
		)
	)
}

function filterCloudflareKvTransientHttpErrorSentryEvent(event: ErrorEvent) {
	if (!isCloudflareKvTransientHttpErrorSentryEvent(event)) return event
	return null
}

const orgHostAllowedTagKeys = new Set([
	'request_id',
	'operation',
	'org_host.stage',
	'org_host.kind',
])

function sanitizeOrgHostSentryEvent(
	event: ErrorEvent,
	orgHostError: OrgHostError,
): ErrorEvent {
	const tags: Record<string, string> = {
		'org_host.stage': orgHostError.stage,
		'org_host.kind': orgHostError.kind,
	}
	if (event.tags) {
		for (const [key, value] of Object.entries(event.tags)) {
			if (
				orgHostAllowedTagKeys.has(key) &&
				(typeof value === 'string' || typeof value === 'number')
			) {
				tags[key] = String(value)
			}
		}
	}

	const contexts: NonNullable<ErrorEvent['contexts']> = {}
	if (
		event.contexts?.trace &&
		typeof event.contexts.trace === 'object' &&
		typeof event.contexts.trace.trace_id === 'string' &&
		typeof event.contexts.trace.span_id === 'string'
	) {
		contexts.trace = {
			trace_id: event.contexts.trace.trace_id,
			span_id: event.contexts.trace.span_id,
			...(typeof event.contexts.trace.parent_span_id === 'string'
				? { parent_span_id: event.contexts.trace.parent_span_id }
				: {}),
			...(typeof event.contexts.trace.op === 'string'
				? { op: event.contexts.trace.op }
				: {}),
			...(typeof event.contexts.trace.status === 'string'
				? { status: event.contexts.trace.status }
				: {}),
		}
	}
	if (event.contexts?.cloud_resource) {
		contexts.cloud_resource = event.contexts.cloud_resource
	}
	if (event.contexts?.runtime) {
		contexts.runtime = event.contexts.runtime
	}
	const existingOrgHostContext = event.contexts?.org_host
	const orgHostContext: Record<string, unknown> = {
		stage: orgHostError.stage,
		kind: orgHostError.kind,
	}
	if (existingOrgHostContext && typeof existingOrgHostContext === 'object') {
		if (typeof existingOrgHostContext.requestId === 'string') {
			orgHostContext.requestId = existingOrgHostContext.requestId
		}
		if (typeof existingOrgHostContext.operationId === 'string') {
			orgHostContext.operationId = existingOrgHostContext.operationId
		}
		if (typeof existingOrgHostContext.status === 'number') {
			orgHostContext.status = existingOrgHostContext.status
		}
	}
	contexts.org_host = orgHostContext

	const mechanism = event.exception?.values?.[0]?.mechanism ?? {
		type: 'generic',
		handled: true,
	}

	return {
		type: event.type,
		...(event.event_id ? { event_id: event.event_id } : {}),
		...(event.timestamp !== undefined ? { timestamp: event.timestamp } : {}),
		level: event.level ?? 'error',
		...(event.platform ? { platform: event.platform } : {}),
		...(event.environment ? { environment: event.environment } : {}),
		...(event.release ? { release: event.release } : {}),
		...(event.sdk ? { sdk: event.sdk } : {}),
		fingerprint: ['org-host', orgHostError.stage, orgHostError.kind],
		tags,
		contexts,
		exception: {
			values: [
				{
					type: orgHostError.name,
					value: orgHostError.message,
					mechanism,
				},
			],
		},
	}
}

export function filterSentryEvent(event: ErrorEvent, hint?: EventHint) {
	const orgHostError = findOrgHostError(hint?.originalException)
	if (orgHostError) {
		return sanitizeOrgHostSentryEvent(event, orgHostError)
	}
	// Before the platform-blip filters: they would also drop a repeated inbound
	// storage failure whose cause is a platform error.
	if (isFirstInboundStorageDeferral(hint?.originalException)) return null
	if (isRetryableInboundStorageError(hint?.originalException)) {
		return redactKodyCredentialsInSentryEvent(event)
	}
	// Marker first: primary mechanism for user-authored failures.
	if (filterUserCodeErrorSentryEvent(event, hint) === null) return null
	if (filterEntitlementLimitErrorSentryEvent(event, hint) === null) return null
	if (filterMcpCallerErrorSentryEvent(event, hint) === null) return null
	if (filterRetryableD1LockSentryEvent(event, hint) === null) return null
	// String-match backstops for paths that cannot yet be marked.
	if (filterUserModuleBundlerFailureSentryEvent(event) === null) return null
	if (filterExecutorSandboxTimeoutSentryEvent(event) === null) return null
	if (filterIntegrationTokenRefreshCallerSentryEvent(event) === null)
		return null
	if (filterDurableObjectIsolateResetSentryEvent(event) === null) return null
	if (filterDurableObjectOverloadedSentryEvent(event) === null) return null
	if (filterCloudflareOpaqueInternalErrorSentryEvent(event) === null)
		return null
	if (filterArtifactsGitTransientHttpErrorSentryEvent(event, hint) === null)
		return null
	if (filterMcpAgentSessionDestroyedAbortSentryEvent(event) === null)
		return null
	if (filterCimdUnknownClientSentryEvent(event) === null) return null
	if (filterCloudflareKvTransientHttpErrorSentryEvent(event) === null)
		return null
	return redactKodyCredentialsInSentryEvent(event)
}

/**
 * Resolve the Worker ingest DSN. Wrangler `env.test` (workers-unit, mcp-e2e,
 * Playwright e2e) must never ingest, even when a developer's
 * `packages/worker/.env` carries a real `SENTRY_DSN` — the pool logs "Using
 * secrets defined in packages/worker/.env" and those keys override wrangler
 * vars. Committed `.dev.vars.test` keeps the file-based secret empty; this
 * guard is the backstop when a DSN is still present on a test-env binding.
 */
export function resolveWorkerSentryDsn(env: {
	SENTRY_DSN?: string | undefined
	SENTRY_ENVIRONMENT?: string | undefined
}): string | undefined {
	if (env.SENTRY_ENVIRONMENT?.trim() === 'test') return undefined
	const dsn = env.SENTRY_DSN?.trim()
	return dsn || undefined
}

export function buildSentryOptions(env: Env): CloudflareOptions {
	const dsn = resolveWorkerSentryDsn(env)
	const environment = env.SENTRY_ENVIRONMENT?.trim() || 'development'
	const release = env.APP_COMMIT_SHA?.trim()
	// Default 1.0 = full trace sampling (low-traffic / personal use). Override with
	// `SENTRY_TRACES_SAMPLE_RATE` (e.g. 0.1) if volume or Sentry quota grows.
	const tracesSampleRate =
		typeof env.SENTRY_TRACES_SAMPLE_RATE === 'number'
			? env.SENTRY_TRACES_SAMPLE_RATE
			: 1.0

	return {
		...(dsn ? { dsn } : {}),
		environment,
		...(release ? { release } : {}),
		tracesSampleRate,
		sendDefaultPii: false,
		// @sentry/cloudflare's HttpServer integration defaults maxRequestBodySize
		// to "medium" (10 KB) even when sendDefaultPii is false, which attaches
		// arbitrary inbound request bodies to captured events. Disable body capture
		// at the source while preserving trace continuity and non-body metadata.
		integrations: [httpServerIntegration({ maxRequestBodySize: 'none' })],
		// D1 marks SQLITE_BUSY with NOSENTRY at the storage layer, but
		// application capture paths (for example scheduled_lane_failed) still
		// forwarded them. The same applies to "Currently processing a
		// long-running export" while the nightly DR D1 export holds the DB,
		// "Network connection lost" when the D1 binding drops mid-query,
		// "D1 DB is overloaded. Requests queued for too long" / "Too many
		// requests queued" when D1's request queue times out or rejects under
		// platform load, and opaque D1 "internal error …; reference = …"
		// platform faults (including storage object-reset). These are
		// transient platform unavailability errors retried in app code and
		// should not open or regress Sentry issues — including when Open API
		// remaps them to ApiError / rebuild exhaustion wrappers with the D1
		// blip as cause (KODY-AP), matching Artifacts git remaps (KODY-8P).
		//
		// User-authored failures are dropped primarily via `UserCodeError`
		// (`filterUserCodeErrorSentryEvent`). Plan-limit denials
		// (`EntitlementLimitError`) and caller-clearable failures
		// (`McpCallerError`, e.g. a job id that does not resolve) are dropped
		// the same way — expected account policy / caller state, still visible
		// on structured `mcp-event` logs. Bundler
		// / sandbox-timeout string matches remain as backstops for unmarked
		// paths; see filterUserModuleBundlerFailureSentryEvent and
		// filterExecutorSandboxTimeoutSentryEvent. OAuth token-refresh
		// caller state (missing refresh token, provider 4xx / invalid_grant)
		// is dropped the same way — see
		// filterIntegrationTokenRefreshCallerSentryEvent. Bare Cloudflare Durable
		// Object platform reset strings (memory/CPU limits, DO SQLite
		// SQLITE_NOMEM including Agents SDK `SQL query failed:` SqlError
		// wrappers — KODY-B9 — deploy-time code updates, blockConcurrencyWhile
		// timeouts, DO storage operation timeouts, and DO storage object-reset
		// with a support reference — `in` or `while starting up` phrasing,
		// including D1_ERROR:-prefixed forms D1 bindings emit) are dropped the
		// same way — see filterDurableObjectIsolateResetSentryEvent. Bare Durable
		// Object queue
		// saturation strings ("… overloaded. Requests queued for too long", etc.)
		// are dropped the same way — see filterDurableObjectOverloadedSentryEvent.
		// Exact opaque Cloudflare "An internal error occurred." (and Artifacts
		// INTERNAL_ERROR wording) with no support reference are dropped the
		// same way, including source-safety retry wrappers and recovery wraps
		// whose reason is that opaque sentence (KODY-8F) — see
		// filterCloudflareOpaqueInternalErrorSentryEvent.
		// Artifacts git protocol HTTP 5xx / 429 wrappers (listServerRefs /
		// git fetch / git clone), stalled info/refs deadlines, and
		// isomorphic-git "Packfile payload corrupted" events are dropped the
		// same way after brief call-site retries — including when Open API
		// remaps them to ApiError with the wrapper as cause (KODY-8P) — see
		// filterArtifactsGitTransientHttpErrorSentryEvent.
		// Bare Durable Object abort token `destroyed` from Agents MCP session
		// teardown (`ctx.abort("destroyed")`) is dropped the same way — see
		// filterMcpAgentSessionDestroyedAbortSentryEvent. Expected CIMD
		// unknown-client outcomes (missing document, HTTP 404, metadata fetch
		// timeout) are dropped the same way — see
		// filterCimdUnknownClientSentryEvent. Bare Workers KV binding HTTP
		// 5xx / 429 (`KV PUT|GET|DELETE|LIST failed: …`) are dropped the same
		// way — see filterCloudflareKvTransientHttpErrorSentryEvent.
		beforeSend: filterSentryEvent,
		beforeSendTransaction: (event) => redactKodyCredentialsInSentryEvent(event),
		beforeBreadcrumb: (breadcrumb) =>
			redactKodyCredentialsInSentryEvent(breadcrumb),
	}
}

/**
 * Top-level Worker: skip Sentry wrapper overhead when no DSN is configured.
 */
export function getWorkerSentryOptions(
	env: Env,
): CloudflareOptions | undefined {
	const options = buildSentryOptions(env)
	return options.dsn ? options : undefined
}

/**
 * Options for `Sentry.withSentry` on a `WorkerEntrypoint` class. RPC methods
 * on a bare entrypoint run with no Sentry client, so throws and
 * `captureException` inside them are dropped. No DSN (including tests) must
 * stay disabled: `undefined` would let the SDK fall back to
 * `env.SENTRY_DSN` without our filters.
 */
export function getWorkerEntrypointSentryOptions(env: Env): CloudflareOptions {
	return getWorkerSentryOptions(env) ?? { enabled: false }
}
