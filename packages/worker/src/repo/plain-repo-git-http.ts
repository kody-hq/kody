import {
	checkRateLimit,
	releaseRateLimit,
	type RateLimitConfig,
} from '#app/rate-limit.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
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
	isArtifactsGitReceivePackBusyResponse,
	readCappedResponseText,
	repositoryBusyRetryResponse,
} from '@kody-internal/shared/artifacts-receive-pack-wait.ts'
import { summarizeUploadPackRequest } from './git-pkt-line.ts'
import {
	readStreamWithCap,
	shallowDiscoveryResponse,
	withShallowListFlush,
	streamPrefixThenReader,
} from './upload-pack-stream.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	measureReceivePack,
	recordReceivePackMetrics,
} from '#worker/repo/receive-pack-metrics.ts'
import {
	repoPushQueueOutcomeHeader,
	repoPushQueuePathHeader,
	repoPushQueuePathQueued,
	repoPushQueueRetryAfterSeconds,
	repoPushQueueSourceIdHeader,
	repoPushQueueUpstreamHeader,
	repoPushQueueV1Path,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const gitUploadPackService = 'git-upload-pack'
const gitReceivePackService = 'git-receive-pack'

/**
 * Failed-auth budgets for the git proxy. Every attempt holds a slot until
 * Artifacts accepts its token, so only rejected tokens and unknown repos stay
 * counted. A forged-token flood is refused before the source lookup and the
 * upstream Artifacts call, while successful git traffic stays on the org
 * wallet guard alone.
 */
export const plainRepoGitAuthFailureIpRateLimit: RateLimitConfig = {
	maxRequests: 30,
	windowSeconds: 60,
}

/** Caps a distributed guessing run against one repo across many addresses. */
export const plainRepoGitAuthFailureSourceRateLimit: RateLimitConfig = {
	maxRequests: 120,
	windowSeconds: 60,
}

export {
	artifactsGitReceivePackBusyCode,
	isArtifactsGitReceivePackBusyResponse,
	readCappedResponseText,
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
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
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

function notFoundResponse() {
	return new Response('Not Found', {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

/**
 * Offers Basic too: git sends `x:<token>` URL userinfo (`authenticated_remote`)
 * only after a challenge for a scheme it supports, and it has no Bearer support.
 */
function unauthorizedResponse() {
	const headers = new Headers({
		'Cache-Control': 'no-store',
		'Content-Type': 'text/plain; charset=utf-8',
	})
	headers.append('WWW-Authenticate', 'Basic realm="kody-git"')
	headers.append('WWW-Authenticate', 'Bearer realm="kody-git"')
	return new Response('Unauthorized', { status: 401, headers })
}

function rateLimitedResponse(retryAfterSeconds: number) {
	return new Response('Too Many Requests', {
		status: 429,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			'Retry-After': String(retryAfterSeconds),
		},
	})
}

function isGitAuthFailureStatus(status: number) {
	return status === 401 || status === 403 || status === 404
}

/**
 * Takes a failed-auth slot per client IP and per source. Returns the keys to
 * refund once the attempt turns out not to be an auth failure, or the 429 to
 * answer when either budget is spent.
 */
async function reserveGitAuthFailureSlots(input: {
	env: Env
	request: Request
	sourceId: string
}): Promise<
	{ kind: 'ok'; keys: Array<string> } | { kind: 'limited'; response: Response }
> {
	const ip = getRequestIp(input.request) ?? 'unknown'
	const budgets = [
		{
			key: `plain-git-auth-fail:ip:${ip}`,
			config: plainRepoGitAuthFailureIpRateLimit,
		},
		{
			key: `plain-git-auth-fail:source:${input.sourceId}`,
			config: plainRepoGitAuthFailureSourceRateLimit,
		},
	]
	const results = await Promise.all(
		budgets.map((budget) =>
			checkRateLimit(input.env.APP_DB, budget.key, budget.config),
		),
	)
	const reserved = budgets
		.filter((_, index) => results[index]?.allowed)
		.map((budget) => budget.key)
	if (reserved.length === budgets.length) {
		return { kind: 'ok', keys: reserved }
	}
	await releaseGitAuthFailureSlots(input.env, reserved)
	const retryAfterSeconds = Math.max(
		...budgets.map((budget, index) =>
			results[index]?.allowed
				? 0
				: (results[index]?.retryAfterSeconds ?? budget.config.windowSeconds),
		),
	)
	return { kind: 'limited', response: rateLimitedResponse(retryAfterSeconds) }
}

async function releaseGitAuthFailureSlots(env: Env, keys: Array<string>) {
	try {
		await Promise.all(keys.map((key) => releaseRateLimit(env.APP_DB, key)))
	} catch (error) {
		reportHandledError('plain-repo-git-auth-failure-release', error)
	}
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
		try {
			const decoded = atob(encoded)
			const colon = decoded.indexOf(':')
			const password = (colon >= 0 ? decoded.slice(colon + 1) : decoded).trim()
			return password.length > 0 ? parseArtifactTokenSecret(password) : null
		} catch {
			return null
		}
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

async function resolvePlainRepoGitTarget(input: {
	env: Env
	sourceId: string
}): Promise<
	| { kind: 'ok'; target: ResolvedPlainGitTarget }
	| { kind: 'not_found' }
	| { kind: 'unavailable'; message: string }
> {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	// Accept both plain repos and packages: promote flips entity_kind to
	// `package` while keeping the same entity_sources.id + Artifacts repo_id,
	// so minted `/git/sources/{id}.git` remotes must keep working.
	if (!source || !source.repo_id) {
		return { kind: 'not_found' }
	}

	const repo = await resolveExistingArtifactSourceRepo(
		input.env,
		source.repo_id,
	)
	if (!repo) return { kind: 'not_found' }

	let info: Awaited<ReturnType<typeof repo.info>>
	try {
		info = await withDeadline(
			{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
			() => repo.info(),
		)
	} catch {
		return {
			kind: 'unavailable',
			message: 'Artifact repository is temporarily unavailable.',
		}
	}
	if (!info?.remote) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository remote is unavailable.',
		}
	}

	try {
		// Validate protocol early (same guard as direct Artifacts remotes).
		buildAuthenticatedArtifactsRemote({
			remote: info.remote,
			token: 'x',
		})
	} catch {
		return {
			kind: 'unavailable',
			message: 'Artifact repository remote is unavailable.',
		}
	}

	return {
		kind: 'ok',
		target: { remote: info.remote, ownerId: source.user_id },
	}
}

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

/**
 * Hand the push to the per-repo `RepoPushQueueV1` Durable Object
 * (`kody-push-queue`). The queue acks only after the pack has landed in its
 * storage, sends one push at a time, and returns the Artifacts response. No
 * fallback when the queue is unhealthy: the client gets a retryable 503.
 */
async function proxyReceivePackViaQueue(input: {
	pushQueue: Fetcher
	target: ResolvedPlainGitTarget
	sourceId: string
	request: Request
	token: string
}): Promise<Response> {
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
	let queued: Response
	try {
		// The push queue holds the push for its queue budget plus the upstream
		// response grace, and the client uploads the pack meanwhile.
		queued = await withDeadline(
			{ label: 'repo_push_queue.handoff', timeoutMs: outboundTimeoutMs.git },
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
		)
	} catch (error) {
		console.warn('repo-push-queue-handoff-failed', {
			sourceId: input.sourceId,
			error: error instanceof Error ? error.message : String(error),
		})
		return pushQueueUnavailableResponse()
	}
	return new Response(queued.body, {
		status: queued.status,
		statusText: queued.statusText,
		headers: filterProxiedResponseHeaders(queued.headers),
	})
}

function pushQueueUnavailableResponse() {
	const unavailable = repositoryBusyRetryResponse(
		repoPushQueueRetryAfterSeconds,
	)
	unavailable.headers.set(repoPushQueuePathHeader, repoPushQueuePathQueued)
	unavailable.headers.set(repoPushQueueOutcomeHeader, 'unavailable')
	return unavailable
}

/**
 * Route one receive-pack through the per-repo push queue, then record its
 * `git_push` cost/outcome event. Every push goes through the queue; without
 * the `REPO_PUSH_QUEUE` binding the client gets the same retryable 503 as an
 * unhealthy queue.
 */
async function proxyReceivePack(input: {
	env: Env
	target: ResolvedPlainGitTarget
	sourceId: string
	request: Request
	token: string
}): Promise<Response> {
	const pushQueue = input.env.REPO_PUSH_QUEUE
	const startedAt = Date.now()
	let response: Response | null = null
	try {
		if (!pushQueue) {
			console.warn('repo-push-queue-binding-missing', {
				sourceId: input.sourceId,
			})
			response = pushQueueUnavailableResponse()
			return response
		}
		response = await proxyReceivePackViaQueue({
			pushQueue,
			target: input.target,
			sourceId: input.sourceId,
			request: input.request,
			token: input.token,
		})
		return response
	} finally {
		await recordReceivePackMetrics({
			env: input.env,
			ownerId: input.target.ownerId,
			metrics: measureReceivePack({
				response,
				startedAt,
				endedAt: Date.now(),
			}),
		})
	}
}

/**
 * Receive-pack for a plain repo reached through its canonical
 * `/@owner/name.git` remote (public-package-git-http.ts). Same push queue
 * routing and `git_push` recording as `/git/sources/{id}.git`.
 */
export function proxyPlainRepoReceivePack(input: {
	env: Env
	sourceId: string
	ownerId: string
	remote: string
	request: Request
	/** Artifacts write token for the repo. */
	token: string
}): Promise<Response> {
	return proxyReceivePack({
		env: input.env,
		target: { remote: input.remote, ownerId: input.ownerId },
		sourceId: input.sourceId,
		request: input.request,
		token: input.token,
	})
}

async function proxyArtifactsGitRequest(input: {
	env: Env
	target: ResolvedPlainGitTarget
	parsed: PlainRepoGitHttpPath
	request: Request
	token: string
	service?: string | null
}): Promise<Response> {
	if (input.parsed.kind === 'receive-pack') {
		return proxyReceivePack({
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

	// Bound the negotiation read and the upstream request by the same
	// deadline. Once headers arrive, a large pack may stream for longer.
	const controller = new AbortController()
	const timeout = setTimeout(
		() => controller.abort(),
		plainRepoGitHttpHeadersTimeoutMs,
	)
	const signal = AbortSignal.any([input.request.signal, controller.signal])
	let depthRequested = false
	let shallowDiscovery = false
	let upstream: Response
	try {
		const init: RequestInit = { method: input.request.method, headers, signal }
		if (input.parsed.kind === 'upload-pack' && input.request.body) {
			// Only inspect bounded negotiation data. A larger request continues
			// streaming unchanged, as do protocol v2 commands.
			const request = await readStreamWithCap(
				input.request.body,
				1024 * 1024,
				signal,
			)
			if (request.kind === 'complete') {
				const summary = summarizeUploadPackRequest(request.bytes)
				depthRequested = summary.depthRequested
				shallowDiscovery = summary.shallowDiscovery
				init.body = Uint8Array.from(request.bytes)
			} else {
				init.body = streamPrefixThenReader(request.prefix, request.reader)
				;(init as RequestInit & { duplex: 'half' }).duplex = 'half'
			}
		}

		upstream = await fetch(upstreamUrl, init)
	} finally {
		clearTimeout(timeout)
	}
	if (upstream.ok && depthRequested) upstream = withShallowListFlush(upstream)
	if (upstream.ok && shallowDiscovery) {
		return shallowDiscoveryResponse(
			upstream,
			filterProxiedResponseHeaders(upstream.headers),
		)
	}
	if (upstream.ok || input.request.method === 'HEAD') {
		return proxiedUpstreamResponse(upstream)
	}

	const bodyText = await readCappedResponseText(upstream)
	return new Response(bodyText, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: filterProxiedResponseHeaders(upstream.headers),
	})
}

/**
 * Authenticated smart HTTP Git proxy for plain repos minted by
 * `repoGetGitRemote`. Receive-pack goes through the per-repo push queue
 * (`RepoPushQueueV1`), which waits out Artifacts lock contention in FIFO order
 * and answers 503 + Retry-After when the repo stays busy. Ref updates stay atomic at Artifacts; non-fast-forward rejects
 * pass through unchanged.
 */
export async function handlePlainRepoGitHttpRequest(
	incoming: Request,
	env: Env,
): Promise<Response | null> {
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

	const authFailureSlots = await reserveGitAuthFailureSlots({
		env,
		request,
		sourceId: parsed.sourceId,
	})
	if (authFailureSlots.kind === 'limited') return authFailureSlots.response
	let response: Response
	try {
		response = await proxyResolvedPlainRepoGitRequest({
			env,
			parsed,
			request,
			token,
			service:
				parsed.kind === 'info-refs' ? url.searchParams.get('service') : null,
		})
	} catch (error) {
		await releaseGitAuthFailureSlots(env, authFailureSlots.keys)
		throw error
	}
	if (!isGitAuthFailureStatus(response.status)) {
		await releaseGitAuthFailureSlots(env, authFailureSlots.keys)
	}
	return response
}

async function proxyResolvedPlainRepoGitRequest(input: {
	env: Env
	parsed: Extract<
		PlainRepoGitHttpPath,
		{ kind: 'info-refs' | 'upload-pack' | 'receive-pack' }
	>
	request: Request
	token: string
	service: string | null
}): Promise<Response> {
	const { env, parsed, request, token } = input
	const resolved = await resolvePlainRepoGitTarget({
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
	try {
		await enforceWalletGuard({ ...gitGuard, mode: 'check' })
	} catch (error) {
		if (isWalletGuardLimitError(error)) {
			return walletGuardRateLimitedResponse(error)
		}
		throw error
	}

	try {
		const response = await proxyArtifactsGitRequest({
			env,
			target: resolved.target,
			parsed,
			request,
			token,
			service: input.service,
		})
		if (response.ok) {
			await enforceWalletGuard({ ...gitGuard, mode: 'record' })
		}
		return response
	} catch (error) {
		reportHandledError('handle-plain-repo-git-http-request-proxy', error)
		return serviceUnavailableResponse(
			'Failed to proxy git traffic to the artifact repository.',
		)
	}
}
