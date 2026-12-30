import {
	isExecutePath,
	withIncidentNote,
} from '@kody-internal/shared/active-incidents.ts'
import {
	parseApiToken,
	readBearerApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import {
	apiRequestIdHeader,
	describeStartedExecuteRun,
	parseApiRequestProgress,
	type ApiRequestProgress,
} from '@kody-internal/shared/api-request-progress.ts'
import { apiRoutePathSegments } from '@kody-internal/shared/api-route-path.ts'
import { executeResourceLimitAdvice } from '@kody-internal/shared/execute-resource-limit.ts'
import {
	ecpRunHeader,
	ecpSignatureHeader,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Edge half of `api.kody.codes`. Everything here runs before the request
 * reaches origin: CORS, rate limits, header stripping, the 5 MiB JSON body
 * cap, gateway-fetch streaming (Cloudflare ~100 MiB upload limit), package
 * check uploads (streamed to R2 staging, never sent to origin), and the
 * execution-context WebSocket connect hop. Authentication and the operation
 * itself run in origin's `KodyApi` entrypoint
 * (`packages/worker/src/open-api/`), next to D1.
 */

export type ApiWorkerEnv = {
	/** Origin `KodyApi`: `fetch` plus the `readRequestProgress` RPC. */
	KODY_API: Fetcher & {
		readRequestProgress?: (requestId: string) => Promise<unknown>
	}
	/** Staging for package check uploads (`package-runs/` prefix). */
	REPO_SESSION_BLOBS?: R2Bucket
	API_IP_RATE_LIMITER?: RateLimit
	API_TOKEN_RATE_LIMITER?: RateLimit
	APP_COMMIT_SHA?: string
	APP_DEPLOYMENT_ID?: string
}

/** Matches `maxApiRequestBodyBytes` in origin's open-api request parsing. */
export const maxApiRequestBodyBytes = 5 * 1024 * 1024

/** Matches `maxPackageCheckUploadBytes` in origin's api-body-limits. */
export const maxPackageCheckUploadBytes = 24 * 1024 * 1024
const maxPackagePreviewUploadBytes = maxPackageCheckUploadBytes
const packagePreviewPath = '/v1/package-previews'
const packageCheckPath = '/v1/packages/check'
const packageCheckUploadPath = '/v1/packages/check-uploads'
const executePath = 'v1/execute'

/** Matches `minimumPackageCheckCliVersion` in origin's package-check. */
export const minimumPackageCheckCliVersion = '3.46.0'

/**
 * `packageCheck` takes `{ upload_id }`. A body past this is an older CLI
 * sending the whole tree, refused here so origin never reads it.
 */
const maxPackageCheckRequestBodyBytes = 64 * 1024

/**
 * Cloudflare Worker request upload limit on Free/Pro. Matches origin's
 * `maxGatewayFetchUploadBytes` for `POST /v1/capability-proxy/gateway-fetch`.
 */
export const maxGatewayFetchUploadBytes = 100 * 1024 * 1024

const capabilityProxyGatewayFetchPath = '/v1/capability-proxy/gateway-fetch'

const forwardedPathPattern = /^\/(?:|openapi\.json|v1(?:\/.*)?)$/
const allowedMethods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
const bodyMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const gatewayFetchForwardHeaderNames = [
	'X-Kody-Gateway-Url',
	'X-Kody-Gateway-Method',
	'X-Kody-Gateway-Package-Id',
	'X-Kody-Gateway-Headers',
	'X-Kody-Gateway-Credentials',
	'x-kody-secret-resolution',
	'Content-Length',
	'Transfer-Encoding',
] as const

const corsAllowHeaders = [
	'Authorization',
	'Content-Type',
	'If-None-Match',
	'X-Kody-Gateway-Url',
	'X-Kody-Gateway-Method',
	'X-Kody-Gateway-Package-Id',
	'X-Kody-Gateway-Headers',
	'X-Kody-Gateway-Credentials',
	'x-kody-secret-resolution',
	'X-Kody-Client',
	'X-Kody-Client-Version',
	'X-Kody-Client-Built-At',
	'X-Kody-Client-Platform',
	'X-Kody-Client-Install-Id',
].join(', ')

const apiEdgeRateLimitWindowSeconds = 60
const apiEdgeRateLimits = { ip: 600, token: 300 } as const
const packageWasmGrantHeader = 'Kody-Package-Wasm-Grant'
/** Static policy advertisement (CF RateLimit binding does not expose remaining). */
const apiEdgeRateLimitPolicy = `ip;q=${apiEdgeRateLimits.ip};w=${apiEdgeRateLimitWindowSeconds}, token;q=${apiEdgeRateLimits.token};w=${apiEdgeRateLimitWindowSeconds}`

const localRunSupportRoutes = new Set([
	'POST v1/local-execute/package-graph',
	'POST v1/local-execute/runs',
	'POST v1/local-execute/runs/heartbeat',
	'POST v1/local-execute/runs/finish',
	'GET v1/capability-proxy/session',
	'POST v1/capability-proxy/call',
	'POST v1/capability-proxy/gateway-fetch',
])

function skipsSharedIpRateLimit(
	request: Request,
	pathname: string,
	hasBearer: boolean,
) {
	const path = apiRoutePathSegments(pathname).join('/')
	const isWasmDownload =
		request.method === 'GET' &&
		/^v1\/local-execute\/package-wasm\/[0-9a-f]{64}$/.test(path)
	// Only origin verifies credentials. Keep this exception on exact support routes.
	const hasSupportCredential =
		hasBearer ||
		(Boolean(request.headers.get(ecpSignatureHeader)) &&
			Boolean(request.headers.get(ecpRunHeader))) ||
		(isWasmDownload && Boolean(request.headers.get(packageWasmGrantHeader)))
	return (
		hasSupportCredential &&
		(isWasmDownload || localRunSupportRoutes.has(`${request.method} ${path}`))
	)
}

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Expose-Headers':
		'WWW-Authenticate, Retry-After, RateLimit-Policy, Allow, ETag, X-Kody-Request-Id',
} as const

const corsPreflightHeaders = {
	...corsHeaders,
	'Access-Control-Allow-Methods': allowedMethods.join(', '),
	'Access-Control-Allow-Headers': corsAllowHeaders,
	'Access-Control-Max-Age': '600',
} as const

function errorResponse(
	status: number,
	code: string,
	message: string,
	headers: Record<string, string> = {},
	details?: Record<string, unknown>,
) {
	return withEdgeHeaders(
		Response.json(
			{ error: { code, message, details } },
			{ status, headers: { 'Cache-Control': 'no-store', ...headers } },
		),
	)
}

function rateLimitResponse(scope: 'ip' | 'token' | 'execution_context_ip') {
	const limit = apiEdgeRateLimits[scope === 'token' ? 'token' : 'ip']
	const windowSeconds = apiEdgeRateLimitWindowSeconds
	const subject =
		scope === 'token'
			? 'this API token'
			: scope === 'ip'
				? 'this IP'
				: 'this execution context and IP'
	return errorResponse(
		429,
		'rate_limited',
		`Too many requests for ${subject} (${limit} per ${windowSeconds}s). Retry after ${windowSeconds}s.`,
		{
			'Retry-After': String(windowSeconds),
			'RateLimit-Policy': apiEdgeRateLimitPolicy,
		},
		{
			limit,
			scope,
			window_seconds: windowSeconds,
			retry_after_seconds: windowSeconds,
			policy: apiEdgeRateLimitPolicy,
		},
	)
}

function withEdgeHeaders(response: Response) {
	const headers = new Headers(response.headers)
	for (const [name, value] of Object.entries(corsHeaders)) {
		headers.set(name, value)
	}
	headers.set('X-Content-Type-Options', 'nosniff')
	headers.delete('Set-Cookie')
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

function isCapabilityProxyGatewayFetchRequest(
	method: string,
	pathname: string,
) {
	return method === 'POST' && pathname === capabilityProxyGatewayFetchPath
}

function gatewayFetchDeclaredBodyExceedsUploadLimit(headers: Headers) {
	const declared = Number(headers.get('Content-Length') ?? '0')
	return Number.isFinite(declared) && declared > maxGatewayFetchUploadBytes
}

function gatewayFetchUploadLimitMessage() {
	return `Request body exceeds the Worker upload limit of ${maxGatewayFetchUploadBytes} bytes (100 MiB).`
}

/**
 * Only the API credential (a bearer token or a signed execution context
 * request), content negotiation and cache validators reach origin. Cookies
 * never authenticate the API, and `X-Kody-*` headers are internal fleet
 * signals a public caller must not be able to set. Gateway-fetch also
 * forwards the allowlisted hop metadata headers.
 */
function buildForwardHeaders(
	headers: Headers,
	extraNames: ReadonlyArray<string> = [],
) {
	const forwarded = new Headers()
	for (const name of [
		'Authorization',
		ecpSignatureHeader,
		ecpRunHeader,
		'Content-Type',
		'Accept',
		'If-None-Match',
		'User-Agent',
		'CF-Connecting-IP',
		// Local package Wasm grant; origin verifies it per hash.
		packageWasmGrantHeader,
		// Module kinds the CLI can load. Public, unlike other X-Kody-* headers:
		// it picks which module kinds origin may return, never what the
		// caller may read.
		'X-Kody-Client-Capabilities',
		// Untrusted client-declared telemetry, never authentication.
		'X-Kody-Client',
		'X-Kody-Client-Version',
		'X-Kody-Client-Built-At',
		'X-Kody-Client-Platform',
		'X-Kody-Client-Install-Id',
		...extraNames,
	]) {
		const value = headers.get(name)
		if (value !== null) forwarded.set(name, value)
	}
	return forwarded
}

async function readCappedBody(request: Request, maxBytes: number) {
	const declared = Number(request.headers.get('Content-Length') ?? '0')
	if (declared > maxBytes) return null
	if (!request.body) return new Uint8Array(0)
	const reader = request.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		total += value.byteLength
		if (total > maxBytes) {
			await reader.cancel()
			return null
		}
		chunks.push(value)
	}
	const body = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		body.set(chunk, offset)
		offset += chunk.byteLength
	}
	return body
}

async function isRateLimited(limiter: RateLimit | undefined, key: string) {
	if (!limiter) return false
	try {
		const { success } = await limiter.limit({ key })
		return !success
	} catch (error) {
		console.warn('api-worker-rate-limit-failed', error)
		return false
	}
}

/**
 * Per-credential rate-limit key. `kody_at_` tokens use the public id (never
 * the secret). Opaque bearers (CLI MCP OAuth) are hashed so the limiter can
 * still key per credential without storing the token value.
 */
async function credentialRateLimitKey(authorization: string | null) {
	const bearer = readBearerApiToken(authorization)
	if (!bearer) return null
	const parsed = parseApiToken(bearer)
	if (parsed) return `token:${parsed.tokenId}`
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(bearer),
	)
	const hex = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0'),
	)
		.join('')
		.slice(0, 32)
	return `bearer:${hex}`
}

async function rateLimitKeys(request: Request) {
	const ip = request.headers.get('CF-Connecting-IP')
	return {
		ip: ip ? `ip:${ip}` : null,
		token: await credentialRateLimitKey(request.headers.get('Authorization')),
	}
}

/**
 * Cloudflare's ray id when present (it also keys the Workers logs for this
 * request), otherwise a random id.
 */
function readRequestId(request: Request) {
	return request.headers.get('CF-Ray')?.trim() || crypto.randomUUID()
}

function declaredContentLength(headers: Headers) {
	const declared = Number(headers.get('Content-Length') ?? '0')
	return Number.isFinite(declared) ? declared : 0
}

function packageCheckUpgradeRequiredResponse() {
	return withEdgeHeaders(
		Response.json(
			{
				error: {
					code: 'upgrade_required',
					message: `packageCheck no longer takes the package tree in the request and no longer answers synchronously. Upgrade @kodycodes/cli to ${minimumPackageCheckCliVersion} or newer (\`npm install -g @kodycodes/cli@latest\`), or upload the tree with POST ${packageCheckUploadPath} and call packageCheck({ upload_id }).`,
					details: { minimum_cli_version: minimumPackageCheckCliVersion },
				},
			},
			{ status: 426, headers: { 'Cache-Control': 'no-store' } },
		),
	)
}

/**
 * `POST /v1/packages/check-uploads`: origin authenticates the caller and
 * reserves a staging key (it gets no body), then the request body streams
 * from the client into R2. Nothing here or in origin parses or buffers it.
 */
async function stagePackageCheckUpload(input: {
	request: Request
	env: ApiWorkerEnv
	url: URL
	requestId: string
}) {
	const { request, env, url, requestId } = input
	const bucket = env.REPO_SESSION_BLOBS
	if (!bucket) {
		return errorResponse(
			503,
			'internal_error',
			'Package check uploads are not configured on this deployment.',
		)
	}
	const lengthHeader = request.headers.get('Content-Length')
	const length = lengthHeader === null ? Number.NaN : Number(lengthHeader)
	if (!request.body || !Number.isInteger(length) || length <= 0) {
		return errorResponse(
			411,
			'invalid_request',
			'Send the package tree as the request body with a Content-Length header.',
		)
	}
	if (length > maxPackageCheckUploadBytes) {
		return errorResponse(
			413,
			'payload_too_large',
			`Package check upload exceeds ${maxPackageCheckUploadBytes} bytes.`,
		)
	}
	const headers = buildForwardHeaders(request.headers)
	headers.set('Content-Type', 'application/json')
	const reserved = await fetchOrigin(
		env,
		new Request(url.toString(), { method: 'POST', headers, body: '{}' }),
		requestId,
	)
	if (!reserved.ok) return reserved
	const reservation = (await reserved.json()) as {
		upload_id?: unknown
		object_key?: unknown
	}
	if (
		typeof reservation.upload_id !== 'string' ||
		typeof reservation.object_key !== 'string'
	) {
		return errorResponse(
			502,
			'internal_error',
			'The Kody API did not reserve a package check upload.',
		)
	}
	// The incoming body has a declared length, which is what R2 needs to
	// accept a stream. It goes from the client to the bucket as it arrives.
	try {
		// The put streams the client's upload, so the ceiling covers a slow
		// client sending the whole declared body, not only the R2 write.
		await withDeadline(
			{ label: 'package_check_upload.put', timeoutMs: 5 * 60_000 },
			() =>
				bucket.put(reservation.object_key as string, request.body!, {
					httpMetadata: { contentType: 'application/json' },
				}),
		)
	} catch (error) {
		console.error('api-worker-check-upload-failed', error, { requestId })
		return errorResponse(
			400,
			'invalid_request',
			'The package check upload did not arrive in full. Send it again.',
		)
	}
	return withEdgeHeaders(
		Response.json(
			{ upload_id: reservation.upload_id },
			{ status: 201, headers: { 'Cache-Control': 'no-store' } },
		),
	)
}

/**
 * Public `fetch` for this worker: health, CORS, rate limits, body caps, then
 * origin. JSON routes buffer at {@link maxApiRequestBodyBytes}; gateway-fetch
 * streams and uses {@link maxGatewayFetchUploadBytes}.
 */
export async function handleApiEdgeRequest(
	request: Request,
	env: ApiWorkerEnv,
): Promise<Response> {
	const requestId = readRequestId(request)
	const response = await routeApiEdgeRequest(request, env, requestId)
	// A 101 WebSocket upgrade from origin passes through untouched.
	if (response.status === 101) return response
	response.headers.set(apiRequestIdHeader, requestId)
	return response
}

async function routeApiEdgeRequest(
	request: Request,
	env: ApiWorkerEnv,
	requestId: string,
): Promise<Response> {
	const url = new URL(request.url)
	if (url.pathname === '/health') {
		return withEdgeHeaders(
			Response.json(
				{
					ok: true,
					commit: env.APP_COMMIT_SHA ?? null,
					deployment: env.APP_DEPLOYMENT_ID,
				},
				{ headers: { 'Cache-Control': 'no-store' } },
			),
		)
	}
	if (request.method === 'OPTIONS') {
		return new Response(null, { status: 204, headers: corsPreflightHeaders })
	}
	if (!forwardedPathPattern.test(url.pathname)) {
		return errorResponse(
			404,
			'not_found',
			`No route for ${url.pathname}. See /openapi.json.`,
		)
	}
	if (!allowedMethods.includes(request.method)) {
		return errorResponse(
			405,
			'method_not_allowed',
			`Method ${request.method} is not allowed.`,
			{ Allow: allowedMethods.join(', ') },
		)
	}

	if (isExecutionContextConnectRequest(request, url.pathname)) {
		return forwardExecutionContextConnect({ request, env, url, requestId })
	}

	const keys = await rateLimitKeys(request)
	const ipLimited =
		keys.ip &&
		!skipsSharedIpRateLimit(request, url.pathname, keys.token !== null) &&
		(await isRateLimited(env.API_IP_RATE_LIMITER, keys.ip))
	if (ipLimited) return rateLimitResponse('ip')
	if (
		keys.token &&
		(await isRateLimited(env.API_TOKEN_RATE_LIMITER, keys.token))
	) {
		return rateLimitResponse('token')
	}

	if (
		request.method === 'PUT' &&
		/^\/v1\/publish-builds\/pb_[a-f0-9]{24}\/assets\/[a-f0-9]{64}$/.test(
			url.pathname,
		)
	) {
		if (declaredContentLength(request.headers) > 95 * 1024 * 1024)
			return errorResponse(
				413,
				'payload_too_large',
				'Asset exceeds 95 MiB. Compress or split it.',
			)
		const init: RequestInit & { duplex?: 'half' } = {
			method: 'PUT',
			headers: buildForwardHeaders(request.headers),
			...(request.body && { body: request.body, duplex: 'half' }),
		}
		return fetchOrigin(env, new Request(url.toString(), init), requestId)
	}
	if (isCapabilityProxyGatewayFetchRequest(request.method, url.pathname)) {
		if (gatewayFetchDeclaredBodyExceedsUploadLimit(request.headers)) {
			return errorResponse(
				413,
				'payload_too_large',
				gatewayFetchUploadLimitMessage(),
			)
		}
		const requestInit: RequestInit & { duplex?: 'half' } = {
			method: request.method,
			headers: buildForwardHeaders(
				request.headers,
				gatewayFetchForwardHeaderNames,
			),
		}
		if (request.body) {
			requestInit.body = request.body
			requestInit.duplex = 'half'
		}
		return fetchOrigin(env, new Request(url.toString(), requestInit), requestId)
	}

	if (request.method === 'POST' && url.pathname === packageCheckUploadPath) {
		return stagePackageCheckUpload({ request, env, url, requestId })
	}
	if (
		(request.method === 'POST' && url.pathname === packagePreviewPath) ||
		(request.method === 'PUT' &&
			/^\/v1\/package-previews\/[a-f0-9]{32}$/.test(url.pathname))
	) {
		if (declaredContentLength(request.headers) > maxPackagePreviewUploadBytes) {
			return errorResponse(
				413,
				'payload_too_large',
				`Preview upload exceeds ${maxPackagePreviewUploadBytes} bytes.`,
			)
		}
		const init: RequestInit & { duplex?: 'half' } = {
			method: request.method,
			headers: buildForwardHeaders(request.headers),
			...(request.body && { body: request.body, duplex: 'half' }),
		}
		return fetchOrigin(env, new Request(url.toString(), init), requestId)
	}
	if (
		request.method === 'POST' &&
		url.pathname === packageCheckPath &&
		declaredContentLength(request.headers) > maxPackageCheckRequestBodyBytes
	) {
		return packageCheckUpgradeRequiredResponse()
	}

	let body: Uint8Array<ArrayBuffer> | undefined
	if (bodyMethods.has(request.method)) {
		const maxBytes =
			request.method === 'POST' && url.pathname === packageCheckPath
				? maxPackageCheckRequestBodyBytes
				: maxApiRequestBodyBytes
		const capped = await readCappedBody(request, maxBytes)
		if (!capped) {
			if (maxBytes === maxPackageCheckRequestBodyBytes) {
				return packageCheckUpgradeRequiredResponse()
			}
			return errorResponse(
				413,
				'payload_too_large',
				`Request body exceeds ${maxBytes} bytes.`,
			)
		}
		body = capped
	}

	const forwarded = new Request(url.toString(), {
		method: request.method,
		headers: buildForwardHeaders(request.headers),
		...(body && body.byteLength > 0 ? { body } : {}),
	})
	return fetchOrigin(env, forwarded, requestId)
}

/**
 * Cloudflare rejects the origin call with one of these when the origin
 * invocation ran past its memory or CPU limit. Say so instead of
 * "temporarily unavailable".
 */
const originResourceLimitPattern =
	/exceeded (?:its )?(?:memory|cpu)|memory limit|cpu time limit|resource limits?/i

function describeOriginForwardFailure(
	error: unknown,
	requestId: string,
	progress: ApiRequestProgress | null,
	isExecute: boolean,
) {
	const detail = error instanceof Error ? error.message : String(error)
	const startedRun = progress
	if (originResourceLimitPattern.test(detail)) {
		return {
			reason: 'origin_resource_limit' as const,
			message: [
				`The Kody API ran out of server memory or CPU time before it answered this request (request id ${requestId}).`,
				startedRun
					? describeStartedExecuteRun(startedRun)
					: 'This is a server limit, not a login or network problem.',
				isExecute
					? `For future runs: ${executeResourceLimitAdvice}`
					: 'CPU and ' +
						'memory use vary between runs, so a retry can pass, but a ' +
						'request this close to the limit can keep failing on some runs.',
				'Quote the request id when you report it.',
			]
				.filter(Boolean)
				.join(' '),
		}
	}
	return {
		reason: 'origin_unreachable' as const,
		message: startedRun
			? `The Kody API stopped before it answered this request (request id ${requestId}). ${describeStartedExecuteRun(startedRun)}`
			: `The Kody API is temporarily unavailable (request id ${requestId}). Retry in a few seconds; if it keeps failing, quote the request id when you report it.`,
	}
}

function progressDetails(progress: ApiRequestProgress) {
	return {
		step: progress.step,
		run_id: progress.runId,
		...(progress.idempotencyKey
			? { idempotency_key: progress.idempotencyKey }
			: {}),
	}
}

const executionContextConnectPath = '/v1/execution-contexts/connect'

const executionContextConnectHeaderNames = [
	'Upgrade',
	'Connection',
	'Sec-WebSocket-Key',
	'Sec-WebSocket-Version',
	'Sec-WebSocket-Protocol',
	'Sec-WebSocket-Extensions',
] as const

function isExecutionContextConnectRequest(request: Request, pathname: string) {
	return (
		request.method === 'GET' &&
		pathname === executionContextConnectPath &&
		request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
	)
}

/**
 * Daemon WebSocket connect: forwards the upgrade to origin and returns its
 * response as is. Rate limited per context and IP. The `ticket` query
 * param is a bearer secret, so it is never logged here.
 */
async function forwardExecutionContextConnect(input: {
	request: Request
	env: ApiWorkerEnv
	url: URL
	requestId: string
}) {
	const { request, env, url, requestId } = input
	const ecid = (url.searchParams.get('ticket') ?? '').split('.')[0] ?? ''
	const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
	if (
		await isRateLimited(env.API_IP_RATE_LIMITER, `ecp-connect:${ecid}:${ip}`)
	) {
		return rateLimitResponse('execution_context_ip')
	}
	const forwarded = new Request(url.toString(), {
		method: 'GET',
		headers: buildForwardHeaders(
			request.headers,
			executionContextConnectHeaderNames,
		),
	})
	try {
		// No signal: the deadline covers only the wait for the 101.
		return await withDeadline(
			{
				label: 'execution_context.connect_upgrade',
				timeoutMs: outboundTimeoutMs.http,
			},
			() => env.KODY_API.fetch(forwarded),
		)
	} catch (error) {
		console.error('api-worker-ecp-connect-failed', error, {
			requestId,
			path: url.pathname,
		})
		return errorResponse(
			503,
			'internal_error',
			'Kody could not reach its API origin. Retry in a few seconds.',
			{ 'Retry-After': '5' },
		)
	}
}

const originProgressReadTimeoutMs = 3_000

/**
 * The step origin recorded before it died (best effort): an origin on an
 * older deploy has no `readRequestProgress`, and the step only sharpens the
 * message.
 */
async function readOriginRequestProgress(
	env: ApiWorkerEnv,
	requestId: string,
): Promise<ApiRequestProgress | null> {
	const read = env.KODY_API.readRequestProgress
	if (typeof read !== 'function') return null
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return parseApiRequestProgress(
			await Promise.race([
				read.call(env.KODY_API, requestId),
				new Promise<null>((resolve) => {
					timer = setTimeout(() => resolve(null), originProgressReadTimeoutMs)
				}),
			]),
		)
	} catch (error) {
		console.info('read-origin-request-progress-failed', error)
		return null
	} finally {
		clearTimeout(timer)
	}
}

async function fetchOrigin(
	env: ApiWorkerEnv,
	forwarded: Request,
	requestId: string,
) {
	forwarded.headers.set(apiRequestIdHeader, requestId)
	try {
		// The origin enforces each route's own limits (execute, publish); this
		// ceiling only stops a hung origin from pinning the edge request.
		const response = await withDeadline(
			{
				label: 'origin.forward',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() => env.KODY_API.fetch(forwarded),
		)
		return withEdgeHeaders(response)
	} catch (error) {
		const progress = await readOriginRequestProgress(env, requestId)
		const path = new URL(forwarded.url).pathname
		const failure = describeOriginForwardFailure(
			error,
			requestId,
			progress,
			forwarded.method === 'POST' &&
				apiRoutePathSegments(path).join('/') === executePath,
		)
		console.error('api-worker-forward-failed', error, {
			requestId,
			reason: failure.reason,
			path,
			...(progress ? { step: progress.step } : {}),
		})
		return withEdgeHeaders(
			Response.json(
				{
					error: {
						code: 'internal_error',
						message:
							new URL(forwarded.url).hostname === 'api.kody.codes' &&
							isExecutePath(path)
								? await withIncidentNote(failure.message)
								: failure.message,
						details: {
							reason: failure.reason,
							request_id: requestId,
							...(progress ? progressDetails(progress) : {}),
						},
					},
				},
				{
					status: 503,
					// A resource-limit failure can repeat, so do not invite a blind
					// automatic retry; callers that know the operation decide.
					headers: {
						'Cache-Control': 'no-store',
						...(failure.reason === 'origin_unreachable' && !progress
							? { 'Retry-After': '5' }
							: {}),
					},
				},
			),
		)
	}
}
