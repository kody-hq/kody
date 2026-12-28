import {
	getDefaultAutoSelectFamilyAttemptTimeout,
	isIP,
	setDefaultAutoSelectFamilyAttemptTimeout,
} from 'node:net'

/**
 * `fetch failed` alone hides why; undici puts ECONNREFUSED / ENOTFOUND /
 * UND_ERR_* on `cause.code`. Connect-phase codes mean the request body never
 * left the machine; anything else means the outcome is unknown.
 */

/**
 * Node's Happy Eyeballs per-address default (250ms on Node 22/24, 500ms on
 * Node 26) aborts a working IPv4 attempt during a brief event-loop stall or
 * slow RTT and falls through to the last address (often an unrouted IPv6
 * address with no per-address cap), hanging until the 10s connect limit.
 */
export const defaultAutoSelectFamilyAttemptTimeoutMs = 2_500

const explicitAutoSelectFamilyTimeoutPattern =
	/^--network[-_]family[-_]autoselection[-_]attempt[-_]timeout(?:=|$)/

export function hasExplicitAutoSelectFamilyTimeoutFlag(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	// Check NODE_OPTIONS (not process.execArgv, which Node's own test runner
	// populates with the runtime default `--network-family-autoselection-attempt-timeout=500`).
	const tokens = (env.NODE_OPTIONS ?? '').trim().split(/\s+/).filter(Boolean)
	return tokens.some((rawToken) => {
		const token = rawToken.replace(/^['"]+|['"]+$/g, '')
		return explicitAutoSelectFamilyTimeoutPattern.test(token)
	})
}

/**
 * Raise Node's process-wide `autoSelectFamilyAttemptTimeout` floor once so
 * both `node:http(s)` agents and global `fetch` / `WebSocket` (undici) share
 * one sane per-attempt limit, while honoring any explicit `NODE_OPTIONS` flag
 * or higher process default.
 */
export function configureDefaultAutoSelectFamilyAttemptTimeout(
	env: NodeJS.ProcessEnv = process.env,
): number {
	const current = getDefaultAutoSelectFamilyAttemptTimeout()
	if (hasExplicitAutoSelectFamilyTimeoutFlag(env)) return current
	if (current < defaultAutoSelectFamilyAttemptTimeoutMs) {
		setDefaultAutoSelectFamilyAttemptTimeout(
			defaultAutoSelectFamilyAttemptTimeoutMs,
		)
	}
	return getDefaultAutoSelectFamilyAttemptTimeout()
}

export type ConnectAddressAttempt = {
	address: string
	family: 4 | 6
}

function formatConnectTimeoutMessage(
	timeoutMs: number,
	pathname: string,
	attemptedAddresses: ReadonlyArray<ConnectAddressAttempt> = [],
): string {
	if (attemptedAddresses.length === 0) {
		return `Kody API did not connect within ${timeoutMs}ms (${pathname}).`
	}
	const tried = attemptedAddresses
		.map(({ address, family }) => `${address} (IPv${family})`)
		.join(', ')
	return `Kody API did not connect within ${timeoutMs}ms (${pathname}; tried ${tried}).`
}

export class ConnectTimeoutError extends Error {
	readonly attemptedAddresses: ReadonlyArray<ConnectAddressAttempt>

	constructor(
		timeoutMs: number,
		pathname: string,
		attemptedAddresses: ReadonlyArray<ConnectAddressAttempt> = [],
	) {
		super(formatConnectTimeoutMessage(timeoutMs, pathname, attemptedAddresses))
		this.name = 'ConnectTimeoutError'
		this.attemptedAddresses = [...attemptedAddresses]
	}
}

/** TCP/DNS/TLS never completed — nothing was sent to the origin. */
const connectPhaseNetworkCodes = new Set([
	'UND_ERR_CONNECT_TIMEOUT',
	'ECONNREFUSED',
	'ENOTFOUND',
	'EAI_AGAIN',
	'ENETUNREACH',
	'EHOSTUNREACH',
])

export type RequestSentStatus = false | 'unknown'

/**
 * undici's own wait limits: the server accepted the request but sent no
 * response headers (or body) in time. Node's fetch waits 300 s by default.
 */
const responseTimeoutNetworkCodes = new Set([
	'UND_ERR_HEADERS_TIMEOUT',
	'UND_ERR_BODY_TIMEOUT',
])

/** True when the request reached Kody but no answer came back in time. */
function isResponseTimeoutNetworkError(error: unknown): boolean {
	const code = networkErrorCauseCode(error)
	return code != null && responseTimeoutNetworkCodes.has(code)
}

export function networkErrorCauseCode(error: unknown): string | null {
	for (const value of errorCauseChain(error)) {
		if (
			value &&
			typeof value === 'object' &&
			'code' in value &&
			typeof value.code === 'string' &&
			value.code.length > 0
		) {
			return value.code
		}
	}
	return null
}

/** `fetch failed` alone hides why; undici puts ECONNREFUSED / ENOTFOUND on `cause.code`. */
export function describeNetworkError(error: unknown): string {
	if (!(error instanceof Error)) return String(error)
	const causeCode = networkErrorCauseCode(error)
	return causeCode ? `${error.message}: ${causeCode}` : error.message
}

/** True when the failure is a pre-send connect timeout (no request bytes sent). */
export function isConnectTimeoutError(error: unknown): boolean {
	if (networkErrorCauseCode(error) === 'UND_ERR_CONNECT_TIMEOUT') return true
	for (const value of errorCauseChain(error)) {
		if (value instanceof ConnectTimeoutError) return true
		if (
			value instanceof Error &&
			/did not connect within \d+ms/i.test(value.message)
		) {
			return true
		}
	}
	return false
}

/** Addresses and IP families recorded on a connect-phase failure, in order. */
export function attemptedAddressesFromError(
	error: unknown,
): Array<ConnectAddressAttempt> {
	const attempts: Array<ConnectAddressAttempt> = []
	const seen = new Set<string>()
	const record = (address: string, family: number) => {
		if (family !== 4 && family !== 6) return
		const key = `${family}:${address}`
		if (seen.has(key)) return
		seen.add(key)
		attempts.push({ address, family })
	}
	for (const value of errorCauseChain(error)) {
		if (value instanceof ConnectTimeoutError) {
			for (const entry of value.attemptedAddresses) {
				record(entry.address, entry.family)
			}
			continue
		}
		if (
			value &&
			typeof value === 'object' &&
			'errors' in value &&
			Array.isArray(value.errors)
		) {
			for (const nested of value.errors) {
				if (
					nested &&
					typeof nested === 'object' &&
					'address' in nested &&
					typeof nested.address === 'string'
				) {
					record(nested.address, isIP(nested.address))
				}
			}
		}
	}
	return attempts
}

function hasMixedAddressFamilies(
	attempts: ReadonlyArray<ConnectAddressAttempt>,
): boolean {
	let hasV4 = false
	let hasV6 = false
	for (const attempt of attempts) {
		if (attempt.family === 4) hasV4 = true
		if (attempt.family === 6) hasV6 = true
		if (hasV4 && hasV6) return true
	}
	return false
}

/**
 * Whether the HTTP request body could have reached the server.
 * - `false` — connect-phase failure; safe to retry the same write.
 * - `"unknown"` — connection may have progressed; do not assume unsent.
 */
export function requestSentStatus(error: unknown): RequestSentStatus {
	const code = networkErrorCauseCode(error)
	if (code && connectPhaseNetworkCodes.has(code)) return false
	if (isConnectTimeoutError(error)) return false
	return 'unknown'
}

/**
 * Human + agent guidance when `fetch` rejects before a usable HTTP response.
 * Connect-phase failures say the request was not sent; other failures say the
 * outcome is unknown and point at `workflowRunList` for long writes (publish).
 */
export function formatUnreachableApiMessage(input: {
	origin: string
	error: unknown
}): string {
	const reason = describeNetworkError(input.error)
	const sent = requestSentStatus(input.error)
	const mixedFamilyHint = hasMixedAddressFamilies(
		attemptedAddressesFromError(input.error),
	)
		? 'Both IPv4 and IPv6 addresses were tried; if your network advertises IPv6 without routing it, check IPv6/IPv4 connectivity or set NODE_OPTIONS=--network-family-autoselection-attempt-timeout=5000 (or --no-network-family-autoselection). '
		: ''
	const networkHint = `${mixedFamilyHint}Check --api-url / KODY_API_URL and your network.`
	if (isResponseTimeoutNetworkError(input.error)) {
		return (
			`The Kody API at ${input.origin} accepted the request but sent no answer within the CLI's wait (${networkErrorCauseCode(input.error)}, about 5 minutes); the server may still be working. ` +
			'This is retryable: run read-only commands such as `kody dev check` again. ' +
			'For a write such as `kody package publish`, list recent runs with `kody api workflowRunList` first so you do not publish twice.'
		)
	}
	const base = `Could not reach the Kody API at ${input.origin} (${reason}).`
	if (sent === false) {
		return `${base} The request was not sent. ${networkHint}`
	}
	return (
		`${base} The request may have been sent; outcome is unknown. ` +
		`If this was a write such as \`kody package publish\`, list recent runs with ` +
		`\`kody api workflowRunList\` (or MCP \`workflowRunList\`; pass \`workflow_id\` when known) before publishing again. ` +
		networkHint
	)
}

function errorCauseChain(error: unknown): Array<unknown> {
	const chain: Array<unknown> = []
	let current: unknown = error
	const seen = new Set<unknown>()
	while (current != null && !seen.has(current)) {
		seen.add(current)
		chain.push(current)
		if (typeof current !== 'object' || !('cause' in current)) break
		current = current.cause
	}
	return chain
}
