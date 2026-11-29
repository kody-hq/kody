import * as Duration from 'effect/Duration'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	outbound,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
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
import {
	ecpRunHeader,
	ecpSignatureHeader,
} from '@kody-internal/shared/execution-context-protocol/index.ts'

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
}

/** Matches `maxApiRequestBodyBytes` in origin's open-api request parsing. */
export const maxApiRequestBodyBytes = 5 * 1024 * 1024

/** Matches `maxPackageCheckUploadBytes` in origin's api-body-limits. */
export const maxPackageCheckUploadBytes = 24 * 1024 * 1024
const packageCheckPath = '/v1/packages/check'
const packageCheckUploadPath = '/v1/packages/check-uploads'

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
].join(', ')

/** Static policy advertisement (CF RateLimit binding does not expose remaining). */
const apiEdgeRateLimitPolicy = 'ip;q=600;w=60, token;q=300;w=60'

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
) {
	return withEdgeHeaders(
		Response.json(
			{ error: { code, message } },
			{ status, headers: { 'Cache-Control': 'no-store', ...headers } },
		),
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
		'Kody-Package-Wasm-Grant',
		// Module kinds the CLI can load. Public, unlike other X-Kody-* headers:
		// it picks which module kinds origin may return, never what the
		// caller may read.
		'X-Kody-Client-Capabilities',
		...extraNames,
	]) {
		const value = headers.get(name)
		if (value !== null) forwarded.set(name, value)
	}
	return forwarded
}

const readCappedBody = Effect.fn('apiEdge.readCappedBody')(function* (
	request: Request,
	maxBytes: number,
) {
	const declared = Number(request.headers.get('Content-Length') ?? '0')
	if (declared > maxBytes) return null
	if (!request.body) return new Uint8Array(0)
	const reader = request.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	for (;;) {
		const { done, value } = yield* outbound(
			'apiEdge.readRequestChunk',
			() => reader.read(),
			{ timeout: Duration.infinity },
		)
		if (done) break
		total += value.byteLength
		if (total > maxBytes) {
			yield* outbound('apiEdge.cancelRequestBody', () => reader.cancel(), {
				timeout: Duration.infinity,
			})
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
})

const isRateLimited = Effect.fn('apiEdge.isRateLimited')(function* (
	limiter: RateLimit | undefined,
	key: string,
) {
	if (!limiter) return false
	return yield* outbound('apiEdge.rateLimit', () => limiter.limit({ key }), {
		timeout: Duration.infinity,
	}).pipe(
		Effect.map(({ success }) => !success),
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('api-worker-rate-limit-failed', outboundCause(error))
				return false
			}),
		),
	)
})

/**
 * Per-credential rate-limit key. `kody_at_` tokens use the public id (never
 * the secret). Opaque bearers (CLI MCP OAuth) are hashed so the limiter can
 * still key per credential without storing the token value.
 */
const credentialRateLimitKey = Effect.fn('apiEdge.credentialRateLimitKey')(
	function* (authorization: string | null) {
		const bearer = readBearerApiToken(authorization)
		if (!bearer) return null
		const parsed = parseApiToken(bearer)
		if (parsed) return `token:${parsed.tokenId}`
		const digest = yield* outbound(
			'apiEdge.digestBearer',
			() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(bearer)),
			{ timeout: Duration.infinity },
		)
		const hex = Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, '0'),
		)
			.join('')
			.slice(0, 32)
		return `bearer:${hex}`
	},
)

const rateLimitKeys = Effect.fn('apiEdge.rateLimitKeys')(function* (
	request: Request,
) {
	const ip = request.headers.get('CF-Connecting-IP')
	return {
		ip: ip ? `ip:${ip}` : null,
		token: yield* credentialRateLimitKey(request.headers.get('Authorization')),
	}
})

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
const stagePackageCheckUpload = Effect.fn('apiEdge.stagePackageCheckUpload')(
	function* (input: {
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
		const reserved = yield* fetchOrigin(
			env,
			new Request(url.toString(), { method: 'POST', headers, body: '{}' }),
			requestId,
		)
		if (!reserved.ok) return reserved
		const reservation = (yield* outbound(
			'apiEdge.readUploadReservation',
			() => reserved.json(),
			{ timeout: Duration.infinity },
		)) as {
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
		const { object_key: objectKey } = reservation
		const body = request.body
		const uploaded = yield* Effect.result(
			outbound(
				'apiEdge.stagePackageCheckUpload',
				() =>
					bucket.put(objectKey, body, {
						httpMetadata: { contentType: 'application/json' },
					}),
				{ timeout: Duration.infinity },
			),
		)
		if (Result.isFailure(uploaded)) {
			console.error(
				'api-worker-check-upload-failed',
				outboundCause(uploaded.failure),
				{ requestId },
			)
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
	},
)

/**
 * Public `fetch` for this worker: health, CORS, rate limits, body caps, then
 * origin. JSON routes buffer at {@link maxApiRequestBodyBytes}; gateway-fetch
 * streams and uses {@link maxGatewayFetchUploadBytes}.
 */
export const handleApiEdgeRequest = Effect.fn('apiEdge.handleApiEdgeRequest')(
	function* (request: Request, env: ApiWorkerEnv) {
		const requestId = readRequestId(request)
		const response = yield* routeApiEdgeRequest(request, env, requestId)
		// A 101 WebSocket upgrade from origin passes through untouched.
		if (response.status === 101) return response
		response.headers.set(apiRequestIdHeader, requestId)
		return response
	},
)

const routeApiEdgeRequest = Effect.fn('apiEdge.routeApiEdgeRequest')(function* (
	request: Request,
	env: ApiWorkerEnv,
	requestId: string,
) {
	const url = new URL(request.url)
	if (url.pathname === '/health') {
		return withEdgeHeaders(
			Response.json(
				{ ok: true, commit: env.APP_COMMIT_SHA ?? null },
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
		return yield* forwardExecutionContextConnect({
			request,
			env,
			url,
			requestId,
		})
	}

	const keys = yield* rateLimitKeys(request)
	if (
		(keys.ip && (yield* isRateLimited(env.API_IP_RATE_LIMITER, keys.ip))) ||
		(keys.token &&
			(yield* isRateLimited(env.API_TOKEN_RATE_LIMITER, keys.token)))
	) {
		return errorResponse(
			429,
			'rate_limited',
			'Too many requests. Retry after a minute.',
			{
				'Retry-After': '60',
				'RateLimit-Policy': apiEdgeRateLimitPolicy,
			},
		)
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
		return yield* fetchOrigin(
			env,
			new Request(url.toString(), requestInit),
			requestId,
		)
	}

	if (request.method === 'POST' && url.pathname === packageCheckUploadPath) {
		return yield* stagePackageCheckUpload({ request, env, url, requestId })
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
		const capped = yield* readCappedBody(request, maxBytes)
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
	return yield* fetchOrigin(env, forwarded, requestId)
})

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
	progress: ApiRequestProgress | null = null,
) {
	const detail = error instanceof Error ? error.message : String(error)
	const startedRun = progress
	if (originResourceLimitPattern.test(detail)) {
		return {
			reason: 'origin_resource_limit' as const,
			message: [
				`The Kody API ran out of server memory or CPU time before it answered this request (request id ${requestId}).`,
				startedRun
					? `${describeStartedExecuteRun(startedRun)} Quote the request id when you report it.`
					: 'This is a server limit, not a login or network problem. CPU and ' +
						'memory use vary between runs, so a retry can pass, but a ' +
						'request this close to the limit can keep failing on some runs. ' +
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
const forwardExecutionContextConnect = Effect.fn(
	'apiEdge.forwardExecutionContextConnect',
)(function* (input: {
	request: Request
	env: ApiWorkerEnv
	url: URL
	requestId: string
}) {
	const { request, env, url, requestId } = input
	const ecid = (url.searchParams.get('ticket') ?? '').split('.')[0] ?? ''
	const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
	if (
		yield* isRateLimited(env.API_IP_RATE_LIMITER, `ecp-connect:${ecid}:${ip}`)
	) {
		return errorResponse(
			429,
			'rate_limited',
			'Too many connect attempts. Back off and retry.',
			{ 'Retry-After': '60' },
		)
	}
	const forwarded = new Request(url.toString(), {
		method: 'GET',
		headers: buildForwardHeaders(
			request.headers,
			executionContextConnectHeaderNames,
		),
	})
	return yield* outbound(
		'apiEdge.connectOrigin',
		() => env.KODY_API.fetch(forwarded),
		{
			timeout: originForwardTimeout,
		},
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.error('api-worker-ecp-connect-failed', outboundCause(error), {
					requestId,
					path: url.pathname,
				})
				return errorResponse(
					503,
					'internal_error',
					'Kody could not reach its API origin. Retry in a few seconds.',
					{ 'Retry-After': '5' },
				)
			}),
		),
	)
})

// Origin owns the execution deadline, including long-running and streaming routes.
const originForwardTimeout = Duration.infinity
const originProgressReadTimeoutMs = 3_000

/**
 * The step origin recorded before it died (best effort): an origin on an
 * older deploy has no `readRequestProgress`, and the step only sharpens the
 * message.
 */
const readOriginRequestProgress = Effect.fn(
	'apiEdge.readOriginRequestProgress',
)(function* (env: ApiWorkerEnv, requestId: string) {
	const read = env.KODY_API.readRequestProgress
	if (typeof read !== 'function') return null
	return yield* outbound(
		'apiEdge.readOriginRequestProgress',
		() => read.call(env.KODY_API, requestId),
		{ timeout: originProgressReadTimeoutMs },
	).pipe(
		Effect.map(parseApiRequestProgress),
		Effect.catch(() => Effect.succeed(null)),
	)
})

const fetchOrigin = Effect.fn('apiEdge.fetchOrigin')(function* (
	env: ApiWorkerEnv,
	forwarded: Request,
	requestId: string,
) {
	forwarded.headers.set(apiRequestIdHeader, requestId)
	const response = yield* Effect.result(
		outbound('apiEdge.forwardToOrigin', () => env.KODY_API.fetch(forwarded), {
			timeout: originForwardTimeout,
		}).pipe(
			Effect.flatMap((response) =>
				Effect.try({
					try: () => withEdgeHeaders(response),
					catch: toEffectError,
				}),
			),
		),
	)
	if (Result.isSuccess(response)) return response.success
	const error =
		response.failure instanceof OutboundCallError
			? outboundCause(response.failure)
			: response.failure
	const progress = yield* readOriginRequestProgress(env, requestId)
	const failure = describeOriginForwardFailure(error, requestId, progress)
	console.error('api-worker-forward-failed', error, {
		requestId,
		reason: failure.reason,
		path: new URL(forwarded.url).pathname,
		...(progress ? { step: progress.step } : {}),
	})
	return withEdgeHeaders(
		Response.json(
			{
				error: {
					code: 'internal_error',
					message: failure.message,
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
})
