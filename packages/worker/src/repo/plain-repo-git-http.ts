// effect-edge: receive-pack gate and retry callbacks require Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	enforceWalletGuard,
	isWalletGuardLimitError,
	walletGuardRateLimitedResponse,
} from '#worker/wallet-guard/enforce.ts'
import {
	buildAuthenticatedArtifactsRemote,
	parseArtifactTokenSecret,
	resolveExistingArtifactSourceRepo,
} from '#worker/repo/artifacts.ts'
import {
	artifactsGitReceivePackBusyCode,
	artifactsReceivePackBodyLimitBytes,
	artifactsReceivePackBusyRetryAfterSeconds,
	isArtifactsGitReceivePackBusyResponse,
	plainRepoGitHttpErrorBodyReadLimitBytes,
	readCappedResponseText,
	repositoryBusyRetryMessage,
	repositoryBusyRetryResponse,
	artifactsReceivePackBusyBackoffMs,
	artifactsReceivePackWaitBudgetMs,
	readReceivePackBodyWithLimit,
	ReceivePackBodyTooLargeError,
	ReceivePackBodyTimeoutError,
	ReceivePackWaitTimeoutError,
	waitOutReceivePackBusy,
	withReceivePackGate,
} from '@kody-internal/shared/artifacts-receive-pack-wait.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { evaluateRepoFeatureFlag } from '#worker/feature-flags/repo-flags.ts'
import { repoPushQueueFlagKey } from '#universal/feature-flags/registry.ts'
import {
	createDirectReceivePackStats,
	measureReceivePack,
	recordReceivePackMetrics,
	type DirectReceivePackStats,
} from '#worker/repo/receive-pack-metrics.ts'
import {
	repoPushQueueOutcomeHeader,
	repoPushQueuePathDirect,
	repoPushQueuePathHeader,
	repoPushQueuePathQueued,
	repoPushQueueRetryAfterSeconds,
	repoPushQueueSourceIdHeader,
	repoPushQueueUpstreamHeader,
	repoPushQueueV1Path,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'

const gitUploadPackService = 'git-upload-pack'
const gitReceivePackService = 'git-receive-pack'

export {
	artifactsGitReceivePackBusyCode,
	artifactsReceivePackBodyLimitBytes,
	artifactsReceivePackBusyBackoffMs,
	artifactsReceivePackBusyRetryAfterSeconds,
	artifactsReceivePackWaitBudgetMs,
	isArtifactsGitReceivePackBusyResponse,
	plainRepoGitHttpErrorBodyReadLimitBytes,
	readCappedResponseText,
	repositoryBusyRetryMessage,
	repositoryBusyRetryResponse,
}

const hopByHopResponseHeaders = new Set([
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'te',
	'trailers',
	'transfer-encoding',
	'upgrade',
	// Never leak Artifacts host redirects or auth challenges to clients.
	'location',
	'www-authenticate',
	'set-cookie',
])

/** `entity_sources.id` (crypto.randomUUID). */
const plainRepoIdPattern =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export type PlainRepoGitHttpPath =
	| {
			kind: 'info-refs'
			sourceId: string
	  }
	| {
			kind: 'upload-pack'
			sourceId: string
	  }
	| {
			kind: 'receive-pack'
			sourceId: string
	  }
	| {
			kind: 'repo-root'
			sourceId: string
	  }
	| {
			kind: 'unsupported'
			sourceId: string
	  }

function decodePathComponent(value: string) {
	return Result.getOrElse(
		Result.try(() => decodeURIComponent(value)),
		() => value,
	)
}

function stripTrailingSlash(value: string) {
	return value.endsWith('/') ? value.slice(0, -1) : value
}

/**
 * Match `/git/sources/{sourceId}.git` and smart-HTTP suffixes under it.
 * Returns null when the path is not a plain-repo git proxy URL.
 */
export function parsePlainRepoGitHttpPath(
	pathname: string,
): PlainRepoGitHttpPath | null {
	const parts = pathname.split('/').filter(Boolean)
	if (parts.length < 3 || parts[0] !== 'git' || parts[1] !== 'sources') {
		return null
	}
	const sourceSegment = decodePathComponent(parts[2] ?? '')
	if (!sourceSegment.toLowerCase().endsWith('.git')) return null
	const sourceId = sourceSegment.slice(0, -'.git'.length)
	if (!sourceId || !plainRepoIdPattern.test(sourceId)) return null

	const rest = parts.slice(3)
	if (rest.length === 0) {
		return { kind: 'repo-root', sourceId }
	}
	if (rest.length === 2 && rest[0] === 'info' && rest[1] === 'refs') {
		return { kind: 'info-refs', sourceId }
	}
	if (rest.length === 1 && rest[0] === 'git-upload-pack') {
		return { kind: 'upload-pack', sourceId }
	}
	if (rest.length === 1 && rest[0] === 'git-receive-pack') {
		return { kind: 'receive-pack', sourceId }
	}
	return { kind: 'unsupported', sourceId }
}

export function isPlainRepoGitHttpRequest(pathname: string) {
	return parsePlainRepoGitHttpPath(pathname) !== null
}

export function buildPlainRepoGitHttpRemote(input: {
	baseUrl: string
	sourceId: string
}) {
	const origin = stripTrailingSlash(input.baseUrl.trim())
	return `${origin}/git/sources/${input.sourceId}.git`
}

const plainRepoGitHttpHeadersTimeoutMs = 120_000

function fetchWithHeadersTimeout(
	url: string,
	init: RequestInit,
	timeoutMs = plainRepoGitHttpHeadersTimeoutMs,
) {
	return outbound(
		'Artifacts.gitHttp',
		(deadlineSignal) =>
			fetch(url, {
				...init,
				signal: init.signal
					? AbortSignal.any([deadlineSignal, init.signal])
					: deadlineSignal,
			}),
		{ timeout: timeoutMs },
	).pipe(Effect.mapError(outboundCause))
}

function notFoundResponse() {
	return new Response('Not Found', {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

function unauthorizedResponse() {
	return new Response('Unauthorized', {
		status: 401,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			'WWW-Authenticate': 'Bearer realm="kody-git"',
		},
	})
}

function methodNotAllowedResponse(allow: string) {
	return new Response('Method Not Allowed', {
		status: 405,
		headers: {
			Allow: allow,
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

function serviceUnavailableResponse(message: string) {
	return new Response(message, {
		status: 503,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

function unsupportedMediaTypeResponse(encoding: string) {
	return new Response(`Unsupported Content-Encoding: ${encoding}`, {
		status: 415,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

/**
 * Git gzips smart-HTTP request bodies over 1 KiB (`Content-Encoding: gzip`),
 * e.g. a clone with ~17+ wants or any fetch with a round of haves. Upstream
 * requests only carry the headers we forward, so decode here; otherwise
 * Artifacts parses gzip bytes as pkt-lines and fails with HTTP 500.
 */
export function decodeGitRequestBody(request: Request): Request | Response {
	const encoding = request.headers.get('Content-Encoding')?.trim().toLowerCase()
	if (!encoding || encoding === 'identity' || !request.body) return request
	if (encoding !== 'gzip' && encoding !== 'x-gzip') {
		return unsupportedMediaTypeResponse(encoding)
	}
	const headers = new Headers(request.headers)
	headers.delete('Content-Encoding')
	headers.delete('Content-Length')
	return new Request(request.url, {
		method: request.method,
		headers,
		body: request.body.pipeThrough(new DecompressionStream('gzip')),
		signal: request.signal,
		duplex: 'half',
	} as RequestInit & { duplex: 'half' })
}

function filterProxiedResponseHeaders(headers: Headers) {
	const filtered = new Headers()
	headers.forEach((value, key) => {
		if (hopByHopResponseHeaders.has(key.toLowerCase())) return
		filtered.set(key, value)
	})
	filtered.set('Cache-Control', 'no-store')
	return filtered
}

/**
 * Prefer Bearer; also accept Basic `x:<token>` from credentialed clone URLs.
 */
export function extractArtifactsTokenFromRequest(request: Request) {
	const auth = request.headers.get('Authorization')?.trim() ?? ''
	if (!auth) return null
	const lower = auth.toLowerCase()
	if (lower.startsWith('bearer ')) {
		const token = auth.slice('Bearer '.length).trim()
		return token.length > 0 ? parseArtifactTokenSecret(token) : null
	}
	if (lower.startsWith('basic ')) {
		const encoded = auth.slice('Basic '.length).trim()
		if (!encoded) return null
		const decodedToken = Result.try(() => {
			const decoded = atob(encoded)
			const colon = decoded.indexOf(':')
			const password = (colon >= 0 ? decoded.slice(colon + 1) : decoded).trim()
			return password.length > 0 ? parseArtifactTokenSecret(password) : null
		})
		return Result.getOrNull(decodedToken)
	}
	return null
}

function artifactsAuthHeaders(token: string) {
	return {
		Authorization: `Bearer ${parseArtifactTokenSecret(token)}`,
	}
}

type ResolvedPlainGitTarget = {
	remote: string
	/** `entity_sources.user_id`, for repo-scoped flag evaluation. */
	ownerId: string
}

const resolvePlainRepoGitTarget = Effect.fn(
	'plain-repo-git-http.resolvePlainRepoGitTarget',
)(function* (input: {
	env: Env
	sourceId: string
}): Effect.fn.Return<
	| { kind: 'ok'; target: ResolvedPlainGitTarget }
	| { kind: 'not_found' }
	| { kind: 'unavailable'; message: string },
	unknown
> {
	const source = yield* legacy('getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	// Accept both plain repos and packages: promote flips entity_kind to
	// `package` while keeping the same entity_sources.id + Artifacts repo_id,
	// so minted `/git/sources/{id}.git` remotes must keep working.
	if (!source || !source.repo_id) {
		return { kind: 'not_found' }
	}

	const repo = yield* legacy('resolveExistingArtifactSourceRepo', () =>
		resolveExistingArtifactSourceRepo(input.env, source.repo_id),
	)
	if (!repo) return { kind: 'not_found' }

	const infoResult = yield* Effect.result(
		outbound('ArtifactRepo.info', () => repo.info(), {
			timeout: outboundTimeoutMs.http,
		}),
	)
	if (Result.isFailure(infoResult)) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository is temporarily unavailable.',
		}
	}
	const info = infoResult.success
	if (!info?.remote) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository remote is unavailable.',
		}
	}

	const validated = Result.try(() => {
		// Validate protocol early (same guard as direct Artifacts remotes).
		buildAuthenticatedArtifactsRemote({
			remote: info.remote,
			token: 'x',
		})
	})
	if (Result.isFailure(validated)) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository remote is unavailable.',
		}
	}

	return {
		kind: 'ok',
		target: { remote: info.remote, ownerId: source.user_id },
	}
})

function buildArtifactsSmartHttpUrl(
	remote: string,
	parsed: PlainRepoGitHttpPath,
	service?: string | null,
) {
	const base = stripTrailingSlash(remote)
	switch (parsed.kind) {
		case 'info-refs': {
			const selected = service ?? gitUploadPackService
			return `${base}/info/refs?service=${encodeURIComponent(selected)}`
		}
		case 'upload-pack':
			return `${base}/git-upload-pack`
		case 'receive-pack':
			return `${base}/git-receive-pack`
		case 'repo-root':
		case 'unsupported':
			return base
		default: {
			const exhaustive: never = parsed
			throw new Error(`Unhandled plain-repo git path: ${String(exhaustive)}`)
		}
	}
}

function forwardGitRequestHeaders(input: { request: Request; token: string }) {
	const headers = new Headers(artifactsAuthHeaders(input.token))
	const contentType = input.request.headers.get('Content-Type')
	if (contentType) headers.set('Content-Type', contentType)
	const accept = input.request.headers.get('Accept')
	if (accept) headers.set('Accept', accept)
	const gitProtocol = input.request.headers.get('Git-Protocol')
	if (gitProtocol) headers.set('Git-Protocol', gitProtocol)
	return headers
}

function proxiedUpstreamResponse(upstream: Response) {
	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: filterProxiedResponseHeaders(upstream.headers),
	})
}

const proxyArtifactsReceivePack = Effect.fn(
	'plain-repo-git-http.proxyArtifactsReceivePack',
)(function* (input: {
	target: ResolvedPlainGitTarget
	sourceId: string
	request: Request
	token: string
	stats: DirectReceivePackStats
}) {
	const upstreamUrl = buildArtifactsSmartHttpUrl(input.target.remote, {
		kind: 'receive-pack',
		sourceId: input.sourceId,
	})
	const headers = forwardGitRequestHeaders({
		request: input.request,
		token: input.token,
	})

	const deadlineMs =
		(yield* Clock.currentTimeMillis) + artifactsReceivePackWaitBudgetMs
	return yield* legacy('withReceivePackGate', () =>
		withReceivePackGate(input.sourceId, artifactsReceivePackWaitBudgetMs, () =>
			runEdge(
				Effect.gen(function* () {
					input.stats.gateAcquiredAt = yield* Clock.currentTimeMillis
					// Buffer only while holding the gate so queued pushes do not each
					// retain a full pack in isolate memory while they wait their turn.
					const remainingMs = Math.max(
						0,
						deadlineMs - (yield* Clock.currentTimeMillis),
					)
					const pack = yield* Effect.result(
						legacy('readReceivePackBodyWithLimit', () =>
							readReceivePackBodyWithLimit(
								input.request.body,
								artifactsReceivePackBodyLimitBytes,
								remainingMs,
							),
						),
					)
					if (Result.isFailure(pack)) {
						const error = pack.failure
						if (error instanceof ReceivePackBodyTimeoutError) {
							return new Response(error.message, {
								status: 408,
								headers: {
									'Cache-Control': 'no-store',
									'Content-Type': 'text/plain; charset=utf-8',
								},
							})
						}
						if (error instanceof ReceivePackBodyTooLargeError) {
							return new Response(error.message, {
								status: 413,
								headers: {
									'Cache-Control': 'no-store',
									'Content-Type': 'text/plain; charset=utf-8',
								},
							})
						}
						return yield* Effect.fail(error)
					}
					const waited = yield* legacy('waitOutReceivePackBusy', () =>
						waitOutReceivePackBusy({
							deadlineMs,
							backoffMs: artifactsReceivePackBusyBackoffMs,
							send: (_attempt, signal) =>
								runEdge(
									Effect.gen(function* () {
										input.stats.attempts += 1
										input.stats.firstSendAt ??= yield* Clock.currentTimeMillis
										return yield* fetchWithHeadersTimeout(upstreamUrl, {
											method: 'POST',
											headers,
											body: pack.success as BodyInit,
											signal,
										})
									}),
								),
							isBusy: (response, bodyText) =>
								isArtifactsGitReceivePackBusyResponse({
									status: response.status,
									bodyText,
								}),
							readBusyBody: readCappedResponseText,
						}),
					)
					if (waited.kind === 'timeout') {
						return repositoryBusyRetryResponse()
					}
					if (waited.response.ok) {
						return proxiedUpstreamResponse(waited.response)
					}
					const response = waited.response
					const body = yield* outbound(
						'Artifacts.gitHttp.response.text',
						() => response.text(),
						{ timeout: Number.POSITIVE_INFINITY },
					).pipe(Effect.mapError(outboundCause))
					return new Response(body, {
						status: waited.response.status,
						statusText: waited.response.statusText,
						headers: filterProxiedResponseHeaders(waited.response.headers),
					})
				}),
			),
		),
	).pipe(
		Effect.catch((error) => {
			if (error instanceof ReceivePackWaitTimeoutError) {
				return Effect.succeed(repositoryBusyRetryResponse())
			}
			return Effect.fail(error)
		}),
	)
})

/**
 * Repo-scoped `repo-push-queue` flag. Evaluation failures fail closed to the
 * isolate-local wait-and-retry path, like every other flag.
 */
const evaluateRepoPushQueue = Effect.fn(
	'plain-repo-git-http.evaluateRepoPushQueue',
)(function* (db: D1Database, subject: { sourceId: string; ownerId: string }) {
	return yield* legacy('evaluateRepoFeatureFlag', () =>
		evaluateRepoFeatureFlag(db, repoPushQueueFlagKey, subject),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('repo-push-queue-flag-evaluation-failed', {
					sourceId: subject.sourceId,
					error: error instanceof Error ? error.message : String(error),
				})
				return null
			}),
		),
	)
})

/**
 * Hand the push to the per-repo `RepoPushQueueV1` Durable Object
 * (`kody-push-queue`). The queue acks only after the pack has landed in its
 * storage, sends one push at a time, and returns the Artifacts response. No
 * fallback when the queue is unhealthy: the client gets a retryable 503.
 */
const proxyReceivePackViaQueue = Effect.fn(
	'plain-repo-git-http.proxyReceivePackViaQueue',
)(function* (input: {
	pushQueue: Fetcher
	target: ResolvedPlainGitTarget
	sourceId: string
	request: Request
	token: string
}) {
	const headers = forwardGitRequestHeaders({
		request: input.request,
		token: input.token,
	})
	headers.set(repoPushQueueSourceIdHeader, input.sourceId)
	headers.set(
		repoPushQueueUpstreamHeader,
		buildArtifactsSmartHttpUrl(input.target.remote, {
			kind: 'receive-pack',
			sourceId: input.sourceId,
		}),
	)
	const result = yield* Effect.result(
		outbound(
			'RepoPushQueue.fetch',
			() =>
				input.pushQueue.fetch(
					`https://push-queue.internal${repoPushQueueV1Path}`,
					{
						method: 'POST',
						headers,
						body: input.request.body,
						duplex: 'half',
					} as RequestInit,
				),
			{ timeout: Number.POSITIVE_INFINITY },
		).pipe(Effect.mapError(outboundCause)),
	)
	if (Result.isFailure(result)) {
		const error = result.failure
		console.warn('repo-push-queue-handoff-failed', {
			sourceId: input.sourceId,
			error: error instanceof Error ? error.message : String(error),
		})
		const unavailable = repositoryBusyRetryResponse(
			repoPushQueueRetryAfterSeconds,
		)
		unavailable.headers.set(repoPushQueuePathHeader, repoPushQueuePathQueued)
		unavailable.headers.set(repoPushQueueOutcomeHeader, 'unavailable')
		return unavailable
	}
	const queued = result.success
	return new Response(queued.body, {
		status: queued.status,
		statusText: queued.statusText,
		headers: filterProxiedResponseHeaders(queued.headers),
	})
})

/**
 * Route one receive-pack to the push queue (flag on) or the isolate-local
 * wait-and-retry proxy, then record its `git_push` cost/outcome event and
 * the repo owner's flag exposure.
 */
const proxyReceivePack = Effect.fn('plain-repo-git-http.proxyReceivePack')(
	function* (input: {
		env: Env
		target: ResolvedPlainGitTarget
		sourceId: string
		request: Request
		token: string
	}) {
		const pushQueue = input.env.REPO_PUSH_QUEUE
		const evaluation = pushQueue
			? yield* evaluateRepoPushQueue(input.env.APP_DB, {
					sourceId: input.sourceId,
					ownerId: input.target.ownerId,
				})
			: null
		const path = pushQueue && evaluation?.enabled ? 'queued' : 'direct'
		const direct = createDirectReceivePackStats()
		const startedAt = yield* Clock.currentTimeMillis
		const result = yield* Effect.result(
			Effect.gen(function* () {
				if (pushQueue && path === 'queued') {
					return yield* proxyReceivePackViaQueue({
						pushQueue,
						target: input.target,
						sourceId: input.sourceId,
						request: input.request,
						token: input.token,
					})
				}
				const response = yield* proxyArtifactsReceivePack({
					target: input.target,
					sourceId: input.sourceId,
					request: input.request,
					token: input.token,
					stats: direct,
				})
				response.headers.set(repoPushQueuePathHeader, repoPushQueuePathDirect)
				return response
			}),
		)
		yield* recordReceivePackMetrics({
			env: input.env,
			ownerId: input.target.ownerId,
			evaluation,
			metrics: measureReceivePack({
				path,
				response: Result.isSuccess(result) ? result.success : null,
				startedAt,
				endedAt: yield* Clock.currentTimeMillis,
				direct,
			}),
		})
		return yield* Effect.fromResult(result)
	},
)

/**
 * Receive-pack for a plain repo reached through its canonical
 * `/@owner/name.git` remote (public-package-git-http.ts). Same push queue
 * routing, wait-and-retry, and `git_push` recording as `/git/sources/{id}.git`.
 */
export function proxyPlainRepoReceivePack(input: {
	env: Env
	sourceId: string
	ownerId: string
	remote: string
	request: Request
	/** Artifacts write token for the repo. */
	token: string
}) {
	return proxyReceivePack({
		env: input.env,
		target: { remote: input.remote, ownerId: input.ownerId },
		sourceId: input.sourceId,
		request: input.request,
		token: input.token,
	})
}

const proxyArtifactsGitRequest = Effect.fn(
	'plain-repo-git-http.proxyArtifactsGitRequest',
)(function* (input: {
	env: Env
	target: ResolvedPlainGitTarget
	parsed: PlainRepoGitHttpPath
	request: Request
	token: string
	service?: string | null
}) {
	if (input.parsed.kind === 'receive-pack') {
		return yield* proxyReceivePack({
			env: input.env,
			target: input.target,
			sourceId: input.parsed.sourceId,
			request: input.request,
			token: input.token,
		})
	}

	const upstreamUrl = buildArtifactsSmartHttpUrl(
		input.target.remote,
		input.parsed,
		input.service,
	)
	const headers = forwardGitRequestHeaders({
		request: input.request,
		token: input.token,
	})

	const init: RequestInit = {
		method: input.request.method,
		headers,
	}
	if (
		input.request.method !== 'GET' &&
		input.request.method !== 'HEAD' &&
		input.request.body
	) {
		init.body = input.request.body
		;(init as RequestInit & { duplex: 'half' }).duplex = 'half'
	}

	const upstream = yield* fetchWithHeadersTimeout(upstreamUrl, init)

	// Never rewrite successful fetches — accepted packs must pass through.
	if (upstream.ok || input.request.method === 'HEAD') {
		return proxiedUpstreamResponse(upstream)
	}

	const bodyText = yield* legacy('readCappedResponseText', () =>
		readCappedResponseText(upstream),
	)
	return new Response(bodyText, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: filterProxiedResponseHeaders(upstream.headers),
	})
})

/**
 * Authenticated smart HTTP Git proxy for plain repos minted by
 * `repoGetGitRemote`. On Artifacts receive-pack lock contention, waits in a
 * bounded FIFO (same-isolate) and retries upstream before returning 503 +
 * Retry-After. Ref updates stay atomic at Artifacts; non-fast-forward rejects
 * pass through unchanged.
 */
export const handlePlainRepoGitHttpRequest = Effect.fn(
	'plain-repo-git-http.handlePlainRepoGitHttpRequest',
)(function* (incoming: Request, env: Env) {
	const url = new URL(incoming.url)
	const parsed = parsePlainRepoGitHttpPath(url.pathname)
	if (!parsed) return null

	const request = decodeGitRequestBody(incoming)
	if (request instanceof Response) return request

	const token = extractArtifactsTokenFromRequest(request)
	if (!token) return unauthorizedResponse()

	if (parsed.kind === 'unsupported') {
		return notFoundResponse()
	}

	if (parsed.kind === 'repo-root') {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return methodNotAllowedResponse('GET, HEAD')
		}
		const body = `This is a Kody plain-repo git remote.\nClone with: git clone ${url.origin}/git/sources/${parsed.sourceId}.git\n`
		return new Response(request.method === 'HEAD' ? null : body, {
			status: 200,
			headers: {
				'Cache-Control': 'no-store',
				'Content-Type': 'text/plain; charset=utf-8',
			},
		})
	}

	if (parsed.kind === 'info-refs') {
		const service = url.searchParams.get('service')
		if (service !== gitUploadPackService && service !== gitReceivePackService) {
			return new Response(
				'Smart HTTP only. Use ?service=git-upload-pack or ?service=git-receive-pack.',
				{
					status: 403,
					headers: {
						'Cache-Control': 'no-store',
						'Content-Type': 'text/plain; charset=utf-8',
					},
				},
			)
		}
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return methodNotAllowedResponse('GET, HEAD')
		}
	} else if (request.method !== 'POST') {
		return methodNotAllowedResponse('POST')
	}

	const resolved = yield* resolvePlainRepoGitTarget({
		env,
		sourceId: parsed.sourceId,
	})
	if (resolved.kind === 'not_found') return notFoundResponse()
	if (resolved.kind === 'unavailable') {
		return serviceUnavailableResponse(resolved.message)
	}

	// The Artifacts token names no person, so this counts against the org.
	// Artifacts is what validates the token, so the request is only counted
	// once Artifacts accepted it: a forged token cannot spend the org's
	// allowance.
	const gitGuard = {
		env,
		ownerId: ownerIdFromStored(resolved.target.ownerId),
		email: null,
		actorUserId: null,
		guard: 'git',
	} as const
	const guard = yield* Effect.result(
		legacy('enforceWalletGuard.check', () =>
			enforceWalletGuard({ ...gitGuard, mode: 'check' }),
		),
	)
	if (Result.isFailure(guard)) {
		const error = guard.failure
		if (isWalletGuardLimitError(error)) {
			return walletGuardRateLimitedResponse(error)
		}
		return yield* Effect.fail(error)
	}

	const proxy = yield* Effect.result(
		Effect.gen(function* () {
			const response = yield* proxyArtifactsGitRequest({
				env,
				target: resolved.target,
				parsed,
				request,
				token,
				service:
					parsed.kind === 'info-refs' ? url.searchParams.get('service') : null,
			})
			if (response.ok) {
				yield* legacy('enforceWalletGuard.record', () =>
					enforceWalletGuard({ ...gitGuard, mode: 'record' }),
				)
			}
			return response
		}),
	)
	if (Result.isFailure(proxy)) {
		return serviceUnavailableResponse(
			'Failed to proxy git traffic to the artifact repository.',
		)
	}
	return proxy.success
})
