import type { ReadableStream } from 'node:stream/web'
import type {
	Agent as HttpAgent,
	ClientRequest,
	IncomingMessage,
	request as httpRequest,
} from 'node:http'
import { isIP, type Socket } from 'node:net'
import { Readable } from 'node:stream'
import { capabilityProxyGatewayFetchPath } from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	capabilityProxyForbiddenMessage,
	currentStoredTokenLifetimeAlias,
	featureDisabledMessage,
	insufficientScopeMessage,
	profileDenialMessage,
	readInsufficientScopeDetails,
	isScopedApiToken,
	rejectedApiTokenMessage,
	rejectedOauthBearerMessage,
} from './api-token.js'
import {
	formatCredentialClientError,
	type CredentialCallMapInput,
} from './credential-call-map.js'
import {
	orgCpuBudgetExceededErrorCode,
	withCpuBudgetRetry,
	type CpuBudgetRetryOptions,
} from './cpu-budget-retry.js'
import {
	configureDefaultAutoSelectFamilyAttemptTimeout,
	ConnectTimeoutError,
	formatUnreachableApiMessage,
	requestSentStatus,
	type ConnectAddressAttempt,
	type RequestSentStatus,
} from './network-error.js'
import { cliApiHeaders } from './client-telemetry.js'
import { readRateLimit, type RateLimit } from './rate-limit.js'
import { appendEdgeRateLimitHeaders } from './http-error-body.js'

/**
 * HTTP contract for Kody's CapabilityProxy (Open API `/v1`). Local execute
 * runs user code in workerd and forwards every `kody:runtime` call here with
 * a Bearer from `--token` / `KODY_API_TOKEN` or (when unset) `kody login`
 * OAuth access token.
 *
 * - `GET  /v1/capability-proxy/session` validates the token up front for
 *   token-only cloud execute (and local `--credential` feature detection).
 *   200 → `{ scopes?: string[], expiresAt?: string, features?: string[] }`.
 *   Ordinary local execute skips it: `POST /v1/local-execute/package-graph`
 *   runs the same authentication and `org:execute` authorization and is needed
 *   anyway.
 * - `POST /v1/capability-proxy/call` with
 *   `{ path, args, conversationId?, credentials? }` where `path` is the runtime
 *   property path (`['kody', 'emailSend']`, `['kody', 'mcp', server, tool]`,
 *   `['workflows', 'create']`) and `args` is the positional argument list.
 *   `credentials` is the ADR 0068 call map (CLI `--credential`); local code
 *   controls only `args`, so it cannot pick by name. 200 → `{ result }`.
 *
 * Errors use `{ error: { code, message } }` (a bare string is accepted too).
 * 401 means the token is expired/revoked (or MCP OAuth until the platform
 * accepts it); 403 `feature_disabled` means the `local-execute` flag is off.
 */
const capabilityProxySessionPath = 'v1/capability-proxy/session'
export const capabilityProxyCallPath = 'v1/capability-proxy/call'

/** Allowlisted metadata headers for {@link capabilityProxyGatewayFetchPath}. */
export const gatewayFetchUrlHeaderName = 'X-Kody-Gateway-Url'
export const gatewayFetchMethodHeaderName = 'X-Kody-Gateway-Method'
export const gatewayFetchPackageIdHeaderName = 'X-Kody-Gateway-Package-Id'
export const gatewayFetchHeadersHeaderName = 'X-Kody-Gateway-Headers'
const gatewayFetchCredentialsHeaderName = 'X-Kody-Gateway-Credentials'
/** Marks Kody's (or the bridge's) own gateway-fetch error; value is the code. */
export const gatewayFetchErrorHeaderName = 'X-Kody-Gateway-Error'
export const secretResolutionHeaderName = 'x-kody-secret-resolution'

/**
 * Origin runs a placeholder `fetch` under a 5-minute deadline that starts only
 * after quota checks and placeholder fill, buffers the whole upstream body,
 * and sends headers once that body has ended. Node's global fetch gives up
 * after 300s without headers and that limit cannot be raised without the
 * undici package, so CapabilityProxy requests go through Node's own HTTP
 * client (`node:http` / `node:https`) with an idle timeout that outlasts the
 * deadline plus origin overhead.
 */
export const capabilityProxyGatewayDeadlineMs = 5 * 60_000
export const capabilityProxyHttpTimeoutMs = 7 * 60_000
export const capabilityProxyTimeoutEnvVar = 'KODY_CAPABILITY_PROXY_TIMEOUT_MS'

/** Idle limit for CapabilityProxy hops: `KODY_CAPABILITY_PROXY_TIMEOUT_MS` or 7 minutes. */
export function capabilityProxyTimeoutMs(
	env: NodeJS.ProcessEnv = process.env,
): number {
	const raw = env[capabilityProxyTimeoutEnvVar]?.trim()
	if (!raw) return capabilityProxyHttpTimeoutMs
	const parsed = Number(raw)
	if (!Number.isSafeInteger(parsed) || parsed < 1) {
		throw new Error(
			`${capabilityProxyTimeoutEnvVar} must be a whole number of milliseconds greater than 0; got ${JSON.stringify(raw)}.`,
		)
	}
	return parsed
}

/**
 * The idle timer fired. Kody may still be running the call, so say so and
 * name the knob instead of reporting the API as unreachable.
 */
class CapabilityProxyIdleTimeoutError extends Error {
	constructor(timeoutMs: number, pathname: string) {
		super(
			`Kody API sent nothing for ${timeoutMs}ms (${pathname}), so the CLI stopped waiting. ` +
				`The call may still be running on Kody: check its result before retrying a write. ` +
				`Raise the limit with ${capabilityProxyTimeoutEnvVar}=<ms>.`,
		)
		this.name = 'CapabilityProxyIdleTimeoutError'
	}
}

function toCapabilityProxyTransportError(
	origin: string,
	error: unknown,
): CapabilityProxyError {
	if (error instanceof CapabilityProxyError) return error
	if (error instanceof CapabilityProxyIdleTimeoutError) {
		return new CapabilityProxyError(error.message, {
			code: 'capability_proxy_timeout',
			sent: 'unknown',
		})
	}
	return new CapabilityProxyError(
		formatUnreachableApiMessage({ origin, error }),
		{ sent: requestSentStatus(error) },
	)
}
/** Bound DNS / TCP / TLS before the idle timer (undici Agent default was 10s). */
const capabilityProxyConnectTimeoutMs = 10_000

/**
 * Node routes global fetch through `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`
 * only when `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` is set. The
 * CapabilityProxy agents mirror the same opt-in through the Agent `proxyEnv`
 * option.
 */
export function nodeUsesEnvProxy(
	env: NodeJS.ProcessEnv = process.env,
	execArgv: ReadonlyArray<string> = process.execArgv,
): boolean {
	if (env.NODE_USE_ENV_PROXY === '1') return true
	const flags = [...execArgv, ...(env.NODE_OPTIONS ?? '').split(/\s+/)]
	return flags.includes('--use-env-proxy')
}

/** `http.Agent({ proxyEnv })` exists from these releases; older Node ignores the option. */
const envProxyAgentMinimumNode: Record<number, number> = { 22: 21, 24: 5 }

export function nodeAgentHonorsEnvProxy(
	version: string = process.versions.node,
): boolean {
	const [major = 0, minor = 0] = version.split('.').map(Number)
	const minimumMinor = envProxyAgentMinimumNode[major]
	if (minimumMinor === undefined) return major > 24
	return minor >= minimumMinor
}

export type CapabilityProxyFetchOptions = {
	/** Idle limit while waiting for headers or between body chunks. */
	timeoutMs?: number
	/** Bound for DNS / TCP / TLS before the socket is ready. */
	connectTimeoutMs?: number
	useEnvProxy?: boolean
}

/**
 * fetch-shaped sender for CapabilityProxy built on `node:http(s)`: keep-alive
 * across the session, package-graph and proxied calls, `timeoutMs` as the
 * only idle limit, and `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` when Node's
 * env-proxy opt-in is set. Bodies are strings or bytes; responses are buffered.
 */
export function createCapabilityProxyFetch(
	options: CapabilityProxyFetchOptions = {},
): typeof fetch {
	const timeoutMs = options.timeoutMs ?? capabilityProxyTimeoutMs()
	const connectTimeoutMs =
		options.connectTimeoutMs ?? capabilityProxyConnectTimeoutMs
	const useEnvProxy = options.useEnvProxy ?? nodeUsesEnvProxy()
	if (useEnvProxy && !nodeAgentHonorsEnvProxy()) {
		throw new Error(
			`Node ${process.version} cannot route CapabilityProxy requests through HTTP_PROXY / HTTPS_PROXY: env-proxy support needs Node 22.21 or 24.5 and later. Upgrade Node or unset NODE_USE_ENV_PROXY / --use-env-proxy.`,
		)
	}
	let transports: Promise<Transports> | null = null
	return async (input, init = {}) => {
		const url =
			input instanceof URL
				? input
				: new URL(input instanceof Request ? input.url : input)
		// node:http and node:https cost ~7ms to load, so only commands that send a request pay for it.
		transports ??= loadTransports(useEnvProxy)
		const transport = (await transports)[url.protocol as keyof Transports]
		if (!transport) {
			throw new TypeError(
				`Unsupported protocol for the Kody API: ${url.protocol}`,
			)
		}
		const body = init.body
		if (
			body !== undefined &&
			body !== null &&
			typeof body !== 'string' &&
			!(body instanceof Uint8Array)
		) {
			throw new TypeError(
				'CapabilityProxy requests send string or byte bodies.',
			)
		}
		const sentAt = performance.now()
		const transportTiming: HopTransportTiming = {
			newConnection: false,
			connectMs: 0,
			ttfbMs: 0,
		}
		return new Promise<Response>((resolve, reject) => {
			const request = transport.request(
				url,
				{
					agent: transport.agent,
					method: init.method ?? 'GET',
					headers: Object.fromEntries(new Headers(init.headers)),
				},
				(response) => {
					connectGuard.clear()
					transportTiming.ttfbMs = performance.now() - sentAt
					const chunks: Array<Buffer> = []
					response.on('data', (chunk: Buffer) => chunks.push(chunk))
					response.on('error', reject)
					response.on('end', () => {
						const built = toResponse(response, Buffer.concat(chunks))
						hopTransportTimings.set(built, transportTiming)
						resolve(built)
					})
				},
			)
			// request.setTimeout only arms after the socket is connected; bound DNS/TCP/TLS separately.
			const connectGuard = attachConnectTimeout({
				request,
				url,
				connectTimeoutMs,
				onNewConnection: () => {
					transportTiming.newConnection = true
				},
				onConnected: () => {
					transportTiming.connectMs = performance.now() - sentAt
				},
			})
			request.setTimeout(timeoutMs, () =>
				request.destroy(
					new CapabilityProxyIdleTimeoutError(timeoutMs, url.pathname),
				),
			)
			request.on('error', (error) => {
				connectGuard.clear()
				reject(error)
			})
			const { signal } = init
			if (signal) {
				const abort = () => {
					connectGuard.clear()
					request.destroy(abortError(signal.reason))
				}
				if (signal.aborted) {
					abort()
				} else {
					signal.addEventListener('abort', abort, { once: true })
					request.once('close', () =>
						signal.removeEventListener('abort', abort),
					)
				}
			}
			request.end(body ?? undefined)
		})
	}
}

/**
 * How one CapabilityProxy request used the connection pool: whether it opened
 * a new connection, how long DNS / TCP / TLS took (0 on a reused one), and the
 * time from sending until response headers arrived.
 */
export type HopTransportTiming = {
	newConnection: boolean
	connectMs: number
	ttfbMs: number
}

const hopTransportTimings = new WeakMap<Response, HopTransportTiming>()

/** Transport timing for a response from {@link createCapabilityProxyFetch}. */
export function readHopTransportTiming(
	response: Response,
): HopTransportTiming | undefined {
	return hopTransportTimings.get(response)
}

type Transport = { agent: HttpAgent; request: typeof httpRequest }
type Transports = { 'http:': Transport; 'https:': Transport }

async function loadTransports(useEnvProxy: boolean): Promise<Transports> {
	configureDefaultAutoSelectFamilyAttemptTimeout()
	const [http, https] = await Promise.all([
		import('node:http'),
		import('node:https'),
	])
	const agentOptions = {
		keepAlive: true,
		...(useEnvProxy ? { proxyEnv: process.env } : {}),
	}
	return {
		'http:': {
			agent: unrefFreeSockets(new http.Agent(agentOptions)),
			request: http.request,
		},
		'https:': {
			agent: unrefFreeSockets(new https.Agent(agentOptions)),
			request: https.request,
		},
	}
}

/**
 * Bound DNS / TCP / TLS on a `node:http(s)` request and record every address
 * and IP family tried so a connect timeout explains what hung.
 */
function attachConnectTimeout(input: {
	request: ClientRequest
	url: URL
	connectTimeoutMs: number
	onNewConnection?: () => void
	onConnected?: () => void
}): { clear: () => void } {
	const attempts: Array<ConnectAddressAttempt> = []
	const lookupAttempts: Array<ConnectAddressAttempt> = []
	let activeSocket: Socket | null = null
	let detachSocketListeners: (() => void) | null = null

	const pushUnique = (
		list: Array<ConnectAddressAttempt>,
		address: string,
		family: number,
	) => {
		if (family !== 4 && family !== 6) return
		if (
			list.some((entry) => entry.address === address && entry.family === family)
		)
			return
		list.push({ address, family })
	}

	const triedAddresses = (): Array<ConnectAddressAttempt> => {
		if (attempts.length > 0) return attempts
		if (lookupAttempts.length > 0) return lookupAttempts
		const remote = activeSocket?.remoteAddress
		if (remote) {
			const family = isIP(remote)
			if (family === 4 || family === 6) return [{ address: remote, family }]
		}
		return []
	}

	const clear = () => {
		clearTimeout(connectTimer)
		detachSocketListeners?.()
		detachSocketListeners = null
	}

	const connectTimer = setTimeout(() => {
		const tried = triedAddresses()
		clear()
		input.request.destroy(
			new ConnectTimeoutError(
				input.connectTimeoutMs,
				input.url.pathname,
				tried,
			),
		)
	}, input.connectTimeoutMs)

	input.request.on('socket', (socket) => {
		activeSocket = socket
		const connected = () => {
			clear()
			input.onConnected?.()
		}
		if (input.url.protocol === 'https:') {
			// `encrypted` is always true on TLSSocket; secureConnecting is the
			// handshake flag (not always in @types/node). Keep-alive reuse skips
			// secureConnect.
			if (tlsHandshakePending(socket) === false) {
				clear()
				return
			}
			input.onNewConnection?.()
			const onAttempt = (ip: string, _port: number, family: number) =>
				pushUnique(attempts, ip, family)
			const onLookup = (err: Error | null, address: string, family: number) => {
				if (!err && address) pushUnique(lookupAttempts, address, family)
			}
			socket.on('connectionAttempt', onAttempt)
			socket.on('lookup', onLookup)
			socket.once('secureConnect', connected)
			detachSocketListeners = () => {
				socket.off('connectionAttempt', onAttempt)
				socket.off('lookup', onLookup)
				socket.off('secureConnect', connected)
			}
			return
		}
		if (!socket.connecting) {
			clear()
			return
		}
		input.onNewConnection?.()
		const onAttempt = (ip: string, _port: number, family: number) =>
			pushUnique(attempts, ip, family)
		const onLookup = (err: Error | null, address: string, family: number) => {
			if (!err && address) pushUnique(lookupAttempts, address, family)
		}
		socket.on('connectionAttempt', onAttempt)
		socket.on('lookup', onLookup)
		socket.once('connect', connected)
		detachSocketListeners = () => {
			socket.off('connectionAttempt', onAttempt)
			socket.off('lookup', onLookup)
			socket.off('connect', connected)
		}
	})
	input.request.once('close', clear)
	return { clear }
}

/** Keep-alive free sockets must not pin the event loop after the last request. */
function unrefFreeSockets(agent: HttpAgent): HttpAgent {
	agent.on('free', (socket) => {
		socket.unref()
	})
	return agent
}

/** `true` while TLS handshake is in progress; `false` once established; else unknown. */
function tlsHandshakePending(socket: Socket): boolean | null {
	if (!('secureConnecting' in socket)) return null
	return (socket as Socket & { secureConnecting: boolean }).secureConnecting
}

function abortError(reason: unknown): Error {
	if (reason instanceof Error) return reason
	return new DOMException(
		typeof reason === 'string' ? reason : 'This operation was aborted',
		'AbortError',
	)
}

function toResponse(response: IncomingMessage, body: Buffer): Response {
	const headers = new Headers()
	for (const [name, value] of Object.entries(response.headers)) {
		if (Array.isArray(value)) {
			for (const entry of value) headers.append(name, entry)
		} else if (value !== undefined) {
			headers.set(name, value)
		}
	}
	const status = response.statusCode ?? 0
	const bodyless = status === 204 || status === 205 || status === 304
	return new Response(bodyless ? null : body, {
		status,
		statusText: response.statusMessage ?? '',
		headers,
	})
}

let defaultCapabilityProxyFetch: typeof fetch | null = null

/**
 * The shared `node:http(s)` keep-alive sender. Every request gets its own
 * socket when the pool has none free, so parallel POSTs never queue behind
 * one another (Node 26.5 global fetch sent them one at a time on one HTTP/2
 * session).
 */
export function capabilityProxyFetch(): typeof fetch {
	defaultCapabilityProxyFetch ??= createCapabilityProxyFetch()
	return defaultCapabilityProxyFetch
}

export type CapabilityProxySession = {
	scopes: Array<string>
	expiresAt: string | null
	/** Host features, e.g. `credential-call-map` for `--credential`. */
	features: Array<string>
}

export type CapabilityProxyCall = {
	path: Array<string>
	args: Array<unknown>
	conversationId?: string
	/** ADR 0068 call map; top-level only (never nested under `args`). */
	credentials?: CredentialCallMapInput
}

export const capabilityProxyOperationPath = Symbol(
	'capabilityProxyOperationPath',
)
export type CapabilityProxyRequestInit = RequestInit & {
	[capabilityProxyOperationPath]?: ReadonlyArray<string>
}

export type CapabilityProxyClientInput = {
	apiUrl: string
	token: string
	/** Defaults to the shared `createCapabilityProxyFetch()` sender. */
	fetchFn?: typeof fetch
	signal?: AbortSignal
	/**
	 * User-owned API token org selection (ADR 0070). Appended as `?org=<slug>`
	 * on CapabilityProxy / package-graph requests.
	 */
	org?: string
}

export class CapabilityProxyError extends Error {
	readonly status: number | null
	readonly code: string | null
	readonly caller?: { name: string; code?: string }
	readonly rateLimit?: RateLimit
	/**
	 * Set when the hop failed before an HTTP response. `false` = connect
	 * phase (nothing sent); `"unknown"` = body may have reached the server.
	 */
	readonly sent?: RequestSentStatus

	constructor(
		message: string,
		options: {
			status?: number | null
			code?: string | null
			caller?: CapabilityProxyError['caller']
			rateLimit?: RateLimit
			sent?: RequestSentStatus
		} = {},
	) {
		super(message)
		this.name = 'CapabilityProxyError'
		this.status = options.status ?? null
		this.code = options.code ?? null
		this.caller = options.caller
		this.rateLimit = options.rateLimit
		if (options.sent !== undefined) this.sent = options.sent
	}
}

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

/** The bearer token must not cross the network in cleartext. */
export function assertTokenSafeApiUrl(apiUrl: string): void {
	let url: URL
	try {
		url = new URL(apiUrl)
	} catch {
		throw new Error(`Invalid Kody API URL: ${apiUrl}`)
	}
	if (url.protocol === 'https:') return
	if (url.protocol === 'http:' && loopbackHosts.has(url.hostname)) return
	throw new Error(
		`Refusing to send the API token to ${url.origin}: use https (plain http is only allowed for localhost).`,
	)
}

export function capabilityProxyUrl(apiUrl: string, path: string): URL {
	const base = apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`
	return new URL(path, base)
}

/** Attach `?org=` for user-owned tokens without clobbering other query params. */
function withOrgQuery(url: URL, org?: string): URL {
	if (org) url.searchParams.set('org', org)
	return url
}

export async function openCapabilityProxySession(
	input: CapabilityProxyClientInput,
): Promise<CapabilityProxySession> {
	const url = withOrgQuery(
		capabilityProxyUrl(input.apiUrl, capabilityProxySessionPath),
		input.org,
	)
	const response = await send(input, url, { method: 'GET' })
	const body = await readJson(response)
	if (!response.ok) {
		throw describeFailure(response, body, url, 'session', input.token)
	}
	const record = isRecord(body) ? body : {}
	return {
		scopes: Array.isArray(record.scopes)
			? record.scopes.filter(
					(scope): scope is string => typeof scope === 'string',
				)
			: [],
		expiresAt: typeof record.expiresAt === 'string' ? record.expiresAt : null,
		features: Array.isArray(record.features)
			? record.features.filter(
					(feature): feature is string => typeof feature === 'string',
				)
			: [],
	}
}

export async function callCapabilityProxy(
	input: CapabilityProxyClientInput &
		CapabilityProxyCall & { cpuBudgetRetry?: CpuBudgetRetryOptions },
): Promise<unknown> {
	const url = withOrgQuery(
		capabilityProxyUrl(input.apiUrl, capabilityProxyCallPath),
		input.org,
	)
	const payload: CapabilityProxyCall = { path: input.path, args: input.args }
	if (input.conversationId !== undefined)
		payload.conversationId = input.conversationId
	if (input.credentials !== undefined) payload.credentials = input.credentials
	const requestBody = JSON.stringify(payload)
	const { response, body } = await withCpuBudgetRetry({
		execute: async () => {
			const res = await send(input, url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: requestBody,
				[capabilityProxyOperationPath]: input.path,
			})
			return { response: res, body: await readJson(res) }
		},
		isOrgCpuBudgetExceeded: ({ response: res, body: resBody }) =>
			res.status === 429 &&
			readErrorBody(resBody)?.code === orgCpuBudgetExceededErrorCode,
		readRetryAfterHeader: ({ response: res }) => res.headers.get('retry-after'),
		options: input.cpuBudgetRetry,
	})
	if (!response.ok) {
		const failure = readErrorBody(body)
		if (response.status === 413 && failure?.code === 'payload_too_large') {
			throw new CapabilityProxyError(
				`${input.path.join('.')} sent a ${Buffer.byteLength(requestBody)}-byte request. ${failure.message}`,
				{ status: response.status, code: failure.code },
			)
		}
		throw describeFailure(response, body, url, 'call', input.token)
	}
	const failure = readErrorBody(body)
	if (failure) {
		throw new CapabilityProxyError(failure.message, {
			status: response.status,
			code: failure.code,
			caller: failure.caller,
		})
	}
	return isRecord(body) ? body.result : undefined
}

export type CapabilityProxyGatewayFetchStreamHeaders = {
	url: string
	method?: string
	packageId?: string
	/** Outbound header name → string (may include secret placeholders). */
	headers?: Record<string, string>
	credentials?: CredentialCallMapInput
	/** Outbound `Content-Type` (set on the Open API request). */
	contentType?: string | null
	/** `on` | `headers-only` | `off`. */
	secretResolution?: string | null
}

/**
 * Streaming CapabilityProxy hop: `POST /v1/capability-proxy/gateway-fetch`.
 * The Open API body is the outbound fetch body (no JSON/base64 wrapper).
 * Returns the upstream `Response` (or an Open API JSON error envelope).
 *
 * Uses Node `http(s)` so duplex streaming works with the same idle timeout as
 * JSON CapabilityProxy calls (undici's global fetch caps at 300s).
 */
export async function callCapabilityProxyGatewayFetchStream(
	input: CapabilityProxyClientInput & {
		gateway: CapabilityProxyGatewayFetchStreamHeaders
		/** Raw outbound body stream (may be empty for GET/HEAD). */
		body: IncomingMessage | Readable | null
		contentLength?: string | null
	},
): Promise<Response> {
	assertTokenSafeApiUrl(input.apiUrl)
	const url = withOrgQuery(
		capabilityProxyUrl(input.apiUrl, capabilityProxyGatewayFetchPath.slice(1)),
		input.org,
	)
	if (input.fetchFn) {
		return await sendGatewayFetchWithFetchFn(
			{ ...input, fetchFn: input.fetchFn },
			url,
		)
	}
	const timeoutMs = capabilityProxyTimeoutMs()
	const connectTimeoutMs = capabilityProxyConnectTimeoutMs
	const useEnvProxy = nodeUsesEnvProxy()
	if (useEnvProxy && !nodeAgentHonorsEnvProxy()) {
		throw new Error(
			`Node ${process.version} cannot route CapabilityProxy requests through HTTP_PROXY / HTTPS_PROXY: env-proxy support needs Node 22.21 or 24.5 and later. Upgrade Node or unset NODE_USE_ENV_PROXY / --use-env-proxy.`,
		)
	}
	const transports = await loadTransports(useEnvProxy)
	const transport = transports[url.protocol as keyof Transports]
	if (!transport) {
		throw new TypeError(
			`Unsupported protocol for the Kody API: ${url.protocol}`,
		)
	}
	const headers: Record<string, string | number | Array<string>> =
		gatewayFetchRequestHeaders(input)
	if (input.contentLength) {
		headers['content-length'] = input.contentLength
	}
	const signal = input.signal
	return await new Promise<Response>((resolve, reject) => {
		const request = transport.request(
			url,
			{
				agent: transport.agent,
				method: 'POST',
				headers,
			},
			(response) => {
				connectGuard.clear()
				resolve(nodeIncomingToWebResponse(response))
			},
		)
		const connectGuard = attachConnectTimeout({
			request,
			url,
			connectTimeoutMs,
		})
		request.setTimeout(timeoutMs, () =>
			request.destroy(
				new CapabilityProxyIdleTimeoutError(timeoutMs, url.pathname),
			),
		)
		request.on('error', (error) => {
			connectGuard.clear()
			reject(toCapabilityProxyTransportError(url.origin, error))
		})
		if (signal) {
			const abort = () => {
				connectGuard.clear()
				request.destroy(abortError(signal.reason))
			}
			if (signal.aborted) {
				abort()
			} else {
				signal.addEventListener('abort', abort, { once: true })
				request.once('close', () => signal.removeEventListener('abort', abort))
			}
		}
		if (input.body) {
			input.body.pipe(request)
			input.body.on('error', (error) => {
				connectGuard.clear()
				request.destroy(error)
			})
		} else {
			request.end()
		}
	})
}

function gatewayFetchRequestHeaders(
	input: CapabilityProxyClientInput & {
		gateway: CapabilityProxyGatewayFetchStreamHeaders
	},
): Record<string, string> {
	const headers: Record<string, string> = {
		accept: '*/*',
		authorization: `Bearer ${input.token}`,
		...cliApiHeaders(),
		[gatewayFetchUrlHeaderName]: input.gateway.url,
	}
	if (input.gateway.method) {
		headers[gatewayFetchMethodHeaderName] = input.gateway.method
	}
	if (input.gateway.packageId) {
		headers[gatewayFetchPackageIdHeaderName] = input.gateway.packageId
	}
	if (input.gateway.headers && Object.keys(input.gateway.headers).length > 0) {
		headers[gatewayFetchHeadersHeaderName] = JSON.stringify(
			input.gateway.headers,
		)
	}
	if (input.gateway.credentials) {
		headers[gatewayFetchCredentialsHeaderName] = JSON.stringify(
			input.gateway.credentials,
		)
	}
	if (input.gateway.secretResolution) {
		headers[secretResolutionHeaderName] = input.gateway.secretResolution
	}
	if (input.gateway.contentType) {
		headers['content-type'] = input.gateway.contentType
	}
	return headers
}

/**
 * Gateway-fetch through the caller's `fetchFn`. Execution context runs pass a
 * run-scoped signed fetch (no bearer token) that must sign the whole body, so
 * the outbound body is buffered here instead of streamed.
 */
async function sendGatewayFetchWithFetchFn(
	input: CapabilityProxyClientInput & {
		fetchFn: typeof fetch
		gateway: CapabilityProxyGatewayFetchStreamHeaders
		body: IncomingMessage | Readable | null
	},
	url: URL,
): Promise<Response> {
	const chunks: Array<Buffer> = []
	if (input.body) {
		for await (const chunk of input.body) {
			chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
		}
	}
	const body = chunks.length > 0 ? Buffer.concat(chunks) : null
	try {
		return await input.fetchFn(url, {
			method: 'POST',
			headers: gatewayFetchRequestHeaders(input),
			...(body ? { body } : {}),
			signal: input.signal,
		})
	} catch (error) {
		throw toCapabilityProxyTransportError(url.origin, error)
	}
}

/** Convert a Node response into a streaming Web `Response`. */
function nodeIncomingToWebResponse(response: IncomingMessage): Response {
	const headers = new Headers()
	for (const [name, value] of Object.entries(response.headers)) {
		if (Array.isArray(value)) {
			for (const entry of value) headers.append(name, entry)
		} else if (value !== undefined) {
			headers.set(name, value)
		}
	}
	const status = response.statusCode ?? 0
	const bodyless =
		status === 101 ||
		status === 103 ||
		status === 204 ||
		status === 205 ||
		status === 304
	if (bodyless) {
		response.resume()
		return new Response(null, {
			status,
			statusText: response.statusMessage ?? '',
			headers,
		})
	}
	return new Response(Readable.toWeb(response) as ReadableStream, {
		status,
		statusText: response.statusMessage ?? '',
		headers,
	})
}

/**
 * Preflight ADR 0068 call-map picks via `kody.credentialClientCheck` before
 * local code runs. Throws on a structured check failure; returns warnings for
 * ad hoc (non-strict) unknown keys.
 */
export async function checkCredentialCallMap(
	input: CapabilityProxyClientInput & {
		credentials: CredentialCallMapInput
		conversationId?: string
		/** Invoke / package entry: unknown keys are errors. */
		strict?: boolean
		packageId?: string
	},
): Promise<{ warnings: Array<string>; credentials?: CredentialCallMapInput }> {
	const args: Record<string, unknown> = {}
	if (input.strict === true) args.strict = true
	if (input.packageId !== undefined) args.packageId = input.packageId
	const result = await callCapabilityProxy({
		apiUrl: input.apiUrl,
		token: input.token,
		fetchFn: input.fetchFn,
		signal: input.signal,
		org: input.org,
		path: ['kody', 'credentialClientCheck'],
		args: [args],
		conversationId: input.conversationId,
		credentials: input.credentials,
	})
	if (!isRecord(result)) {
		throw new CapabilityProxyError(
			'credentialClientCheck returned an unexpected result.',
		)
	}
	if (result.ok === false) {
		const error = isRecord(result.error) ? result.error : {}
		const code =
			typeof error.code === 'string' ? error.code : 'credential_error'
		throw new CapabilityProxyError(formatCredentialClientError(error), {
			code,
		})
	}
	const value = isRecord(result.value) ? result.value : null
	const warnings = Array.isArray(value?.warnings)
		? value.warnings.filter(
				(warning): warning is string => typeof warning === 'string',
			)
		: []
	const pinned = value?.credentials
	if (
		isRecord(pinned) &&
		Object.values(pinned).every(
			(picks) =>
				Array.isArray(picks) &&
				picks.every((pick) => isRecord(pick) && typeof pick.id === 'string'),
		)
	) {
		return { warnings, credentials: pinned as CredentialCallMapInput }
	}
	return { warnings }
}

async function send(
	input: CapabilityProxyClientInput,
	url: URL,
	init: CapabilityProxyRequestInit,
): Promise<Response> {
	const fetchFn = input.fetchFn ?? capabilityProxyFetch()
	try {
		return await fetchFn(url, {
			...init,
			redirect: 'error',
			signal: input.signal,
			headers: {
				...(init.headers as Record<string, string> | undefined),
				accept: 'application/json',
				authorization: `Bearer ${input.token}`,
				...cliApiHeaders(),
			},
		})
	} catch (error) {
		throw toCapabilityProxyTransportError(url.origin, error)
	}
}

async function readJson(response: Response): Promise<unknown> {
	const text = await response.text()
	if (!text) return null
	try {
		return JSON.parse(text)
	} catch {
		return text
	}
}

function readErrorBody(body: unknown): {
	code: string | null
	message: string
	caller?: CapabilityProxyError['caller']
} | null {
	if (!isRecord(body) || body.error == null) return null
	const { error } = body
	if (typeof error === 'string') return { code: null, message: error }
	if (isRecord(error)) {
		const code = typeof error.code === 'string' ? error.code : null
		const message =
			typeof error.message === 'string'
				? error.message
				: (code ?? JSON.stringify(error))
		const caller =
			isRecord(error.caller) && typeof error.caller.name === 'string'
				? {
						name: error.caller.name,
						...(typeof error.caller.code === 'string'
							? { code: error.caller.code }
							: {}),
					}
				: undefined
		return { code, message, caller }
	}
	return { code: null, message: String(error) }
}

function describeFailure(
	response: Response,
	body: unknown,
	url: URL,
	stage: 'session' | 'call',
	token: string,
): CapabilityProxyError {
	const { status } = response
	const failure = readErrorBody(body)
	const code = failure?.code ?? null
	const options = {
		status,
		code,
		caller: failure?.caller,
		rateLimit: readRateLimit(response, body),
	}
	const detail = failure?.message ? ` Server said: ${failure.message}` : ''
	if (status === 429) {
		return new CapabilityProxyError(
			appendEdgeRateLimitHeaders(
				failure?.message ||
					`Kody API request failed with HTTP ${status} (${url.pathname}).`,
				response.headers,
			),
			options,
		)
	}
	if (code === 'execution_context_lease_invalid') {
		return new CapabilityProxyError(
			failure?.message ??
				`Execution context hop lease was rejected with HTTP ${status} (${url.pathname}).`,
			options,
		)
	}
	if (status === 401) {
		const message = isScopedApiToken(token)
			? rejectedApiTokenMessage(detail)
			: `${rejectedOauthBearerMessage()}${detail}`
		return new CapabilityProxyError(message, options)
	}
	if (code === 'feature_disabled') {
		return new CapabilityProxyError(
			`${featureDisabledMessage()}${detail}`,
			options,
		)
	}
	const profileDenial = profileDenialMessage({
		code,
		body,
		serverMessage: failure?.message,
	})
	if (profileDenial) {
		return new CapabilityProxyError(profileDenial, options)
	}
	if (code === 'insufficient_scope') {
		return new CapabilityProxyError(
			`${insufficientScopeMessage({
				...readInsufficientScopeDetails(body),
				currentLifetime: currentStoredTokenLifetimeAlias(url.origin),
				localExecute: true,
			})}${detail}`,
			options,
		)
	}
	if (status === 403 && stage === 'session') {
		return new CapabilityProxyError(
			capabilityProxyForbiddenMessage({
				code,
				serverMessage: failure?.message,
			}),
			options,
		)
	}
	if (status === 404 && stage === 'session') {
		return new CapabilityProxyError(
			`CapabilityProxy was not found at ${url.href}. Local execute may not be deployed on this Kody API yet; check --api-url / KODY_API_URL.`,
			options,
		)
	}
	return new CapabilityProxyError(
		failure?.message ??
			`Kody API request failed with HTTP ${status} (${url.pathname}).`,
		options,
	)
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}
