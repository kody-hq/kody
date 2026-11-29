// effect-edge: stream callbacks and waitUntil use Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	enforceWalletGuard,
	isWalletGuardLimitError,
	walletGuardRateLimitedResponse,
	type WalletGuardLimitError,
} from '#worker/wallet-guard/enforce.ts'
import {
	parseApiToken,
	readBearerApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import { checkRateLimit } from '#app/rate-limit.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import { getCommunityPackageGitHref } from '#universal/community-links.ts'
import { routes } from '#universal/routes.ts'
import {
	authenticateApiToken,
	getApiTokenIssuedAtMs,
	slideApiTokenExpiry,
	touchApiToken,
} from '#worker/api-tokens/service.ts'
import { resolveCommunityPackageUrl } from '#worker/community/package-url.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import { buildMcpUserContextFromGrantProps } from '#worker/mcp-auth-user-context.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { kodyPackageIdPattern } from '#worker/package-registry/types.ts'
import { notePackageAppPublishRequester } from '#worker/package-runtime/package-app-authority.ts'
import {
	buildAuthenticatedArtifactsRemote,
	parseArtifactTokenSecret,
	resolveExistingArtifactSourceRepo,
} from '#worker/repo/artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	buildUploadPackAdvertisement,
	encodeGitFlushPkt,
	encodeGitPktLine,
	normalizeUploadPackNegotiationResponse,
	observeReceivePackPushedOids,
	rewriteUploadPackAdvertisement,
	summarizeUploadPackRequest,
	uploadPackWantsOnlySnapshot,
	type UploadPackRequestSummary,
} from '#worker/repo/git-pkt-line.ts'
import { resolveGitHttpTargetAccess } from '#worker/repo/git-http-target.ts'
import { proxyPlainRepoReceivePack } from '#worker/repo/plain-repo-git-http.ts'

const gitUploadPackService = 'git-upload-pack'
const gitReceivePackService = 'git-receive-pack'
const publicGitProxyAgent = 'kody-public-git'
const authenticatedGitProxyAgent = 'kody-git'
const publicGitTokenTtlSeconds = 300
const authenticatedGitTokenTtlSeconds = 300
const publicGitRateLimit = { maxRequests: 120, windowSeconds: 60 } as const
/** Anonymous upload-pack bodies are tiny (want/have negotiation). Cap memory. */
const publicGitUploadPackMaxBodyBytes = 256 * 1024
/** Authenticated live clones may send larger want/have negotiation. */
const authenticatedGitUploadPackMaxBodyBytes = 1024 * 1024
/**
 * Multi-ack negotiation replies are a handful of ACK/NAK pkt-lines. Anything
 * larger is pack data (or not a negotiation reply); do not buffer it.
 */
const uploadPackNegotiationNormalizeCapBytes = 64 * 1024

const gitTextEncoder = new TextEncoder()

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

export type PublicPackageGitHttpPath =
	| {
			kind: 'info-refs'
			username: string
			kodyId: string
	  }
	| {
			kind: 'upload-pack'
			username: string
			kodyId: string
	  }
	| {
			kind: 'receive-pack'
			username: string
			kodyId: string
	  }
	| {
			kind: 'repo-root'
			username: string
			kodyId: string
	  }
	| {
			kind: 'unsupported'
			username: string
			kodyId: string
	  }

function decodePathComponent(value: string) {
	return Result.getOrElse(
		Result.try(() => decodeURIComponent(value)),
		() => value,
	)
}

/**
 * Match `/@username/kody-id.git` and the smart-HTTP suffixes under it.
 * Returns null when the path is not a public package git URL.
 */
export function parsePublicPackageGitHttpPath(
	pathname: string,
): PublicPackageGitHttpPath | null {
	const parts = pathname.split('/').filter(Boolean)
	if (parts.length < 2 || !parts[0]?.startsWith('@') || parts[0].length <= 1) {
		return null
	}
	const username = decodePathComponent(parts[0].slice(1))
	const repoSegment = decodePathComponent(parts[1] ?? '')
	if (!username || !repoSegment.toLowerCase().endsWith('.git')) {
		return null
	}
	const kodyId = repoSegment.slice(0, -'.git'.length)
	if (!kodyId || !kodyPackageIdPattern.test(kodyId)) {
		return null
	}

	const rest = parts.slice(2)
	if (rest.length === 0) {
		return { kind: 'repo-root', username, kodyId }
	}
	if (rest.length === 2 && rest[0] === 'info' && rest[1] === 'refs') {
		return { kind: 'info-refs', username, kodyId }
	}
	if (rest.length === 1 && rest[0] === 'git-upload-pack') {
		return { kind: 'upload-pack', username, kodyId }
	}
	if (rest.length === 1 && rest[0] === 'git-receive-pack') {
		return { kind: 'receive-pack', username, kodyId }
	}
	return { kind: 'unsupported', username, kodyId }
}

export function isPublicPackageGitHttpRequest(pathname: string) {
	return parsePublicPackageGitHttpPath(pathname) !== null
}

/**
 * Browser GET/HEAD to the bare `/@owner/pkg.git` clone URL should land on the
 * package page. Smart HTTP (`info/refs`, upload/receive-pack) and non-browser
 * probes keep the existing git responses.
 *
 * Narrow on purpose: Accept must include `text/html`, there must be no
 * `service` query (git smart HTTP or unknown probes), and User-Agent must not
 * look like a git client.
 */
export function shouldRedirectBrowserFromPackageGitRoot(
	request: Request,
): boolean {
	if (request.method !== 'GET' && request.method !== 'HEAD') return false
	const accept = request.headers.get('Accept') ?? ''
	if (!accept.toLowerCase().includes('text/html')) return false
	const url = Result.getOrNull(Result.try(() => new URL(request.url)))
	if (!url) return false
	// Any `service` query stays on the git endpoint (known smart HTTP or
	// unknown probes that previously got the plain-text repo-root response).
	if (url.searchParams.has('service')) return false
	const userAgent = request.headers.get('User-Agent') ?? ''
	if (/\bgit\//i.test(userAgent)) return false
	return true
}

function browserPackagePageRedirectResponse(input: {
	url: URL
	username: string
	kodyId: string
}) {
	const location = new URL(
		routes.communityPackage.href({
			username: input.username,
			kodyId: input.kodyId,
		}),
		input.url.origin,
	)
	location.search = input.url.search
	return new Response(null, {
		status: 301,
		headers: {
			Location: location.toString(),
			// Same no-store posture as other public-git responses so a shared
			// cache never serves this HTML redirect to a git client.
			'Cache-Control': 'no-store',
			Vary: 'Accept, User-Agent',
		},
	})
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

function authRequiredResponse(message = 'Authentication required') {
	return new Response(message, {
		status: 401,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			'WWW-Authenticate': 'Basic realm="kody-git"',
		},
	})
}

function forbiddenResponse(message: string) {
	return new Response(message, {
		status: 403,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

const snapshotWantRejectedMessage =
	'Public package git remotes only serve the published snapshot commit.'
const uploadPackBodyTooLargeMessage = 'Upload-pack request body too large.'
const uploadPackBodyDecodeMessage =
	'Upload-pack request body could not be decoded.'
const uploadPackEncodingMessage = 'Unsupported upload-pack Content-Encoding.'

function sanitizeGitClientMessage(message: string) {
	const cleaned = message
		.replace(/https?:\/\/\S+/gi, '[url]')
		.replace(/kody_at_[A-Za-z0-9_-]+/g, '[token]')
		.replace(/art_v1_\S+/g, '[token]')
		.replace(/[\r\n]+/g, ' ')
		.trim()
		.slice(0, 2000)
	return cleaned.length > 0 ? cleaned : 'Git request failed.'
}

function gitPktLineErrorBody(message: string) {
	return gitTextEncoder.encode(
		encodeGitPktLine(`ERR ${sanitizeGitClientMessage(message)}\n`),
	)
}

function gitResultErrorResponse(
	service: typeof gitUploadPackService | typeof gitReceivePackService,
	message: string,
) {
	const contentType =
		service === gitReceivePackService
			? 'application/x-git-receive-pack-result'
			: 'application/x-git-upload-pack-result'
	return new Response(gitPktLineErrorBody(message), {
		status: 200,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': contentType,
		},
	})
}

function gitAdvertisementErrorResponse(
	service: typeof gitUploadPackService | typeof gitReceivePackService,
	message: string,
) {
	const body =
		encodeGitPktLine(`# service=${service}\n`) +
		encodeGitFlushPkt() +
		encodeGitPktLine(`ERR ${sanitizeGitClientMessage(message)}\n`)
	const contentType =
		service === gitReceivePackService
			? 'application/x-git-receive-pack-advertisement'
			: 'application/x-git-upload-pack-advertisement'
	return new Response(gitTextEncoder.encode(body), {
		status: 200,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': contentType,
		},
	})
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

function serviceUnavailableResponse(message: string) {
	return new Response(message, {
		status: 503,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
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

const enforcePublicGitRateLimit = Effect.fn(
	'public-package-git-http.enforcePublicGitRateLimit',
)(function* (input: { env: Env; request: Request }) {
	const ip = getRequestIp(input.request) ?? 'unknown'
	return yield* legacy('checkRateLimit', () =>
		checkRateLimit(input.env.APP_DB, `public-git:ip:${ip}`, publicGitRateLimit),
	)
})

const gitIo = <A>(operation: string, work: () => PromiseLike<A> | A) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

type ResolvedPublicGitTarget = {
	username: string
	kodyId: string
	listingId: string
	sourceId: string
	repoId: string
	snapshotCommit: string
	defaultBranch: string
	remote: string
	tokenPlaintext: string
}

const resolvePublicGitTarget = Effect.fn(
	'public-package-git-http.resolvePublicGitTarget',
)(function* (input: {
	env: Env
	username: string
	kodyId: string
}): Effect.fn.Return<
	| { kind: 'ok'; target: ResolvedPublicGitTarget }
	| { kind: 'not_found' }
	| { kind: 'redirect'; to: string }
	| { kind: 'unavailable'; message: string },
	unknown
> {
	const urlTarget = yield* legacy('resolveCommunityPackageUrl', () =>
		resolveCommunityPackageUrl({
			db: input.env.APP_DB,
			username: input.username,
			kodyId: input.kodyId,
		}),
	)
	if (!urlTarget) return { kind: 'not_found' }
	if (urlTarget.kind === 'redirect') {
		// Only follow public listing moves. Unlisted renames must not leak.
		if (!urlTarget.listingId) return { kind: 'not_found' }
		return {
			kind: 'redirect',
			to: getCommunityPackageGitHref({
				username: urlTarget.username,
				kodyId: urlTarget.kodyId,
			}),
		}
	}

	const listing = yield* legacy('getCommunityListingById', () =>
		getCommunityListingById(input.env.APP_DB, {
			listingId: urlTarget.listingId,
			includeDelisted: false,
		}),
	)
	if (!listing) return { kind: 'not_found' }

	const source = yield* legacy('getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, listing.sourceId),
	)
	if (!source?.repo_id) return { kind: 'not_found' }

	const snapshotCommit = resolveImmutableSnapshotCommit({
		publishedCommit: source.published_commit,
		pinnedCommit: listing.pinnedCommit,
	})
	if (!snapshotCommit) {
		return {
			kind: 'unavailable',
			message: 'Public package has no published snapshot commit to clone.',
		}
	}

	const repo = yield* legacy('resolveExistingArtifactSourceRepo', () =>
		resolveExistingArtifactSourceRepo(input.env, source.repo_id),
	)
	if (!repo) return { kind: 'not_found' }

	const repoInfo = yield* Effect.result(
		gitIo('ArtifactRepo.info', () => repo.info()),
	)
	if (Result.isFailure(repoInfo)) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository is temporarily unavailable.',
		}
	}
	const info = repoInfo.success
	if (!info?.remote) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository remote is unavailable.',
		}
	}

	const minted = yield* Effect.result(
		gitIo('ArtifactRepo.createToken', () =>
			repo.createToken('read', publicGitTokenTtlSeconds),
		),
	)
	if (Result.isFailure(minted)) {
		return {
			kind: 'unavailable',
			message: 'Failed to mint a read token for the artifact repository.',
		}
	}
	const token = minted.success
	if (typeof token.plaintext !== 'string' || token.plaintext.length === 0) {
		return {
			kind: 'unavailable',
			message: 'Artifact read token was empty.',
		}
	}

	return {
		kind: 'ok',
		target: {
			username: urlTarget.username,
			kodyId: urlTarget.kodyId,
			listingId: listing.id,
			sourceId: listing.sourceId,
			repoId: source.repo_id,
			snapshotCommit,
			defaultBranch: info.defaultBranch?.trim() || 'main',
			remote: info.remote,
			tokenPlaintext: token.plaintext,
		},
	}
})

export function resolveImmutableSnapshotCommit(input: {
	publishedCommit: string | null | undefined
	pinnedCommit: string | null | undefined
}) {
	for (const candidate of [input.publishedCommit, input.pinnedCommit]) {
		const trimmed = candidate?.trim().toLowerCase()
		if (trimmed && /^[0-9a-f]{40}$/.test(trimmed)) {
			return trimmed
		}
	}
	return null
}

function artifactsAuthHeaders(tokenPlaintext: string): HeadersInit {
	return {
		Authorization: `Bearer ${parseArtifactTokenSecret(tokenPlaintext)}`,
	}
}

/**
 * git's stateless HTTP client gzips a buffered upload-pack body once it is
 * larger than 1024 bytes (`Content-Encoding: gzip`). The size cap and the
 * pkt-line parsers need the decompressed bytes. `Content-Length` is the
 * compressed size in that case, so it is not a stand-in for the cap.
 */
function uploadPackRequestStream(request: Request):
	| {
			ok: true
			stream: ReadableStream<Uint8Array> | null
			honorContentLength: boolean
	  }
	| { ok: false; response: Response } {
	const encoding = (request.headers.get('Content-Encoding') ?? '')
		.trim()
		.toLowerCase()
	if (encoding === '' || encoding === 'identity') {
		return { ok: true, stream: request.body, honorContentLength: true }
	}
	if (encoding === 'gzip' || encoding === 'x-gzip') {
		if (!request.body) {
			return { ok: true, stream: null, honorContentLength: false }
		}
		const body = request.body
		const decoded = Result.try(() =>
			body.pipeThrough(new DecompressionStream('gzip')),
		)
		if (Result.isFailure(decoded)) {
			return {
				ok: false,
				response: gitResultErrorResponse(
					gitUploadPackService,
					uploadPackBodyDecodeMessage,
				),
			}
		}
		return { ok: true, stream: decoded.success, honorContentLength: false }
	}
	return {
		ok: false,
		response: gitResultErrorResponse(
			gitUploadPackService,
			uploadPackEncodingMessage,
		),
	}
}

const readUploadPackRequestBody = Effect.fn(
	'public-package-git-http.readUploadPackRequestBody',
)(function* (
	request: Request,
	maxBodyBytes: number = publicGitUploadPackMaxBodyBytes,
): Effect.fn.Return<
	{ ok: true; body: Uint8Array } | { ok: false; response: Response },
	unknown
> {
	const source = uploadPackRequestStream(request)
	if (!source.ok) return source

	if (source.honorContentLength) {
		const contentLengthHeader = request.headers.get('Content-Length')
		if (contentLengthHeader != null) {
			const contentLength = Number.parseInt(contentLengthHeader, 10)
			if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
				return {
					ok: false,
					response: gitResultErrorResponse(
						gitUploadPackService,
						uploadPackBodyTooLargeMessage,
					),
				}
			}
		}
	}

	const reader = source.stream?.getReader()
	if (!reader) {
		return { ok: true, body: new Uint8Array() }
	}

	const chunks: Array<Uint8Array> = []
	let size = 0
	for (;;) {
		const read = yield* Effect.result(
			gitIo('GitUploadPack.reader.read', () => reader.read()),
		)
		if (Result.isFailure(read)) {
			yield* gitIo('GitUploadPack.reader.cancel', () => reader.cancel()).pipe(
				Effect.ignore,
			)
			return {
				ok: false,
				response: gitResultErrorResponse(
					gitUploadPackService,
					uploadPackBodyDecodeMessage,
				),
			}
		}
		const { done, value } = read.success
		if (done) break
		if (!value || value.byteLength === 0) continue
		size += value.byteLength
		if (size > maxBodyBytes) {
			yield* gitIo('GitUploadPack.reader.cancel', () => reader.cancel()).pipe(
				Effect.ignore,
			)
			return {
				ok: false,
				response: gitResultErrorResponse(
					gitUploadPackService,
					uploadPackBodyTooLargeMessage,
				),
			}
		}
		chunks.push(value)
	}

	const body = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		body.set(chunk, offset)
		offset += chunk.byteLength
	}
	return { ok: true, body }
})

type ProxiedGitTarget = {
	username: string
	kodyId: string
	defaultBranch: string
	remote: string
	tokenPlaintext: string
	/** Snapshot mode pins advertisement and wants; null = live HEAD. */
	snapshotCommit: string | null
	agent: string
	canWrite: boolean
	resourceKind: 'package' | 'repo' | 'public'
	/** Plain repos only: pushes go through the push queue and record `git_push`. */
	plainRepo: { sourceId: string; ownerId: string } | null
	/** Packages only: who pushes, so the reconcile publish runs as them. */
	packagePusher: { orgId: OwnerId; packageId: string; personId: string } | null
}

function toProxiedPublicTarget(
	target: ResolvedPublicGitTarget,
): ProxiedGitTarget {
	return {
		username: target.username,
		kodyId: target.kodyId,
		defaultBranch: target.defaultBranch,
		remote: target.remote,
		tokenPlaintext: target.tokenPlaintext,
		snapshotCommit: target.snapshotCommit,
		agent: publicGitProxyAgent,
		canWrite: false,
		resourceKind: 'public',
		plainRepo: null,
		packagePusher: null,
	}
}

function cancelResponseBody(response: Response) {
	return gitIo('GitHttp.response.cancel', () => response.body?.cancel()).pipe(
		Effect.ignore,
	)
}

function shouldNormalizeUploadPackNegotiation(
	summary: UploadPackRequestSummary,
) {
	if (summary.hasDone) return false
	switch (summary.ackMode) {
		case 'single':
			return false
		case 'detailed':
		case 'multi':
			return true
		default: {
			const exhaustive: never = summary.ackMode
			throw new Error(`Unexpected upload-pack ack mode: ${String(exhaustive)}`)
		}
	}
}

const readStreamWithCap = Effect.fn(
	'public-package-git-http.readStreamWithCap',
)(function* (
	stream: ReadableStream<Uint8Array> | null,
	cap: number,
): Effect.fn.Return<
	| { kind: 'complete'; bytes: Uint8Array }
	| {
			kind: 'overflow'
			prefix: Uint8Array
			reader: ReadableStreamDefaultReader<Uint8Array>
	  },
	unknown
> {
	if (!stream) return { kind: 'complete', bytes: new Uint8Array() }
	const reader = stream.getReader()
	const chunks: Array<Uint8Array> = []
	let size = 0
	for (;;) {
		const { done, value } = yield* gitIo('GitHttp.reader.read', () =>
			reader.read(),
		)
		if (done) break
		if (!value || value.byteLength === 0) continue
		chunks.push(value)
		size += value.byteLength
		if (size > cap) {
			return { kind: 'overflow', prefix: concatChunks(chunks, size), reader }
		}
	}
	return { kind: 'complete', bytes: concatChunks(chunks, size) }
})

function concatChunks(chunks: Array<Uint8Array>, size: number) {
	const bytes = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return bytes
}

function streamPrefixThenReader(
	prefix: Uint8Array,
	reader: ReadableStreamDefaultReader<Uint8Array>,
) {
	let sentPrefix = false
	return new ReadableStream<Uint8Array>({
		pull: (controller) =>
			runEdge(
				Effect.gen(function* () {
					if (!sentPrefix) {
						sentPrefix = true
						if (prefix.byteLength > 0) controller.enqueue(prefix)
						return
					}
					const { done, value } = yield* gitIo('GitHttp.reader.read', () =>
						reader.read(),
					)
					if (done) {
						controller.close()
						return
					}
					if (value && value.byteLength > 0) controller.enqueue(value)
				}),
			),
		cancel(reason) {
			return runEdge(
				gitIo('GitHttp.reader.cancel', () => reader.cancel(reason)),
			)
		},
	})
}

const proxyArtifactsUploadPack = Effect.fn(
	'public-package-git-http.proxyArtifactsUploadPack',
)(function* (input: { target: ProxiedGitTarget; request: Request }) {
	// Authenticated URL builder validates the remote protocol; credentials go
	// in Authorization so proxied responses never need to echo a credentialed URL.
	buildAuthenticatedArtifactsRemote({
		remote: input.target.remote,
		token: input.target.tokenPlaintext,
	})
	const upstreamUrl = `${stripTrailingSlash(input.target.remote)}/git-upload-pack`

	const headers = new Headers(artifactsAuthHeaders(input.target.tokenPlaintext))
	const contentType = input.request.headers.get('Content-Type')
	if (contentType) headers.set('Content-Type', contentType)
	const accept = input.request.headers.get('Accept')
	if (accept) headers.set('Accept', accept)
	// Advertisement is always protocol v1; never forward a client version=2
	// header that would make Artifacts mis-parse the want body.
	headers.set('Git-Protocol', 'version=1')

	const maxBodyBytes = input.target.snapshotCommit
		? publicGitUploadPackMaxBodyBytes
		: authenticatedGitUploadPackMaxBodyBytes
	const bodyResult = yield* readUploadPackRequestBody(
		input.request,
		maxBodyBytes,
	)
	if (!bodyResult.ok) return bodyResult.response

	if (input.target.snapshotCommit) {
		if (
			!uploadPackWantsOnlySnapshot({
				body: bodyResult.body,
				snapshotCommit: input.target.snapshotCommit,
			})
		) {
			return gitResultErrorResponse(
				gitUploadPackService,
				snapshotWantRejectedMessage,
			)
		}
	}

	const requestSummary = summarizeUploadPackRequest(bodyResult.body)
	const upstream = yield* gitIo('Artifacts.gitUploadPack', () =>
		fetch(upstreamUrl, {
			method: 'POST',
			headers,
			body: Uint8Array.from(bodyResult.body),
			signal: AbortSignal.timeout(60_000),
		}),
	)
	if (!upstream.ok) {
		yield* cancelResponseBody(upstream)
		return gitResultErrorResponse(
			gitUploadPackService,
			`The artifact repository rejected git-upload-pack (HTTP ${upstream.status}).`,
		)
	}

	const responseHeaders = filterProxiedResponseHeaders(upstream.headers)
	if (!shouldNormalizeUploadPackNegotiation(requestSummary)) {
		return new Response(upstream.body, {
			status: upstream.status,
			statusText: upstream.statusText,
			headers: responseHeaders,
		})
	}

	// Artifacts advertises multi_ack_detailed but answers negotiation rounds
	// with a bare `ACK <oid>` and no NAK. git then drops multi-ack, sends
	// `done` without its haves, and reads the following NAK as sideband
	// (band byte 'N' = 78). Rewrite that round only. `done` responses and
	// single-ack clients stream through.
	const capped = yield* readStreamWithCap(
		upstream.body,
		uploadPackNegotiationNormalizeCapBytes,
	)
	if (capped.kind === 'overflow') {
		return new Response(streamPrefixThenReader(capped.prefix, capped.reader), {
			status: upstream.status,
			statusText: upstream.statusText,
			headers: responseHeaders,
		})
	}

	const normalized = normalizeUploadPackNegotiationResponse({
		body: capped.bytes,
		ackMode: requestSummary.ackMode,
	})
	responseHeaders.delete('content-length')
	if (!responseHeaders.has('content-type')) {
		responseHeaders.set('Content-Type', 'application/x-git-upload-pack-result')
	}
	return new Response(Uint8Array.from(normalized), {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: responseHeaders,
	})
})

const proxyArtifactsReceivePack = Effect.fn(
	'public-package-git-http.proxyArtifactsReceivePack',
)(function* (input: { env: Env; target: ProxiedGitTarget; request: Request }) {
	buildAuthenticatedArtifactsRemote({
		remote: input.target.remote,
		token: input.target.tokenPlaintext,
	})
	const upstreamUrl = `${stripTrailingSlash(input.target.remote)}/git-receive-pack`
	const headers = new Headers(artifactsAuthHeaders(input.target.tokenPlaintext))
	const contentType = input.request.headers.get('Content-Type')
	if (contentType) headers.set('Content-Type', contentType)
	const accept = input.request.headers.get('Accept')
	if (accept) headers.set('Accept', accept)
	headers.set('Git-Protocol', 'version=1')

	const pusher = input.target.packagePusher
	const observed =
		pusher &&
		input.request.body &&
		!input.request.headers.get('Content-Encoding')
			? observeReceivePackPushedOids(input.request.body)
			: null
	const upstream = yield* gitIo('Artifacts.gitReceivePack', () =>
		fetch(upstreamUrl, {
			method: 'POST',
			headers,
			body: observed?.body ?? input.request.body,
			duplex: 'half',
			signal: AbortSignal.timeout(120_000),
		} as RequestInit & { duplex: 'half' }),
	)
	if (!upstream.ok) {
		yield* cancelResponseBody(upstream)
		return gitResultErrorResponse(
			gitReceivePackService,
			`The artifact repository rejected git-receive-pack (HTTP ${upstream.status}).`,
		)
	}
	if (pusher && observed) {
		const noting = notePushedCommits({
			db: input.env.APP_DB,
			pusher,
			pushedOids: observed.pushedOids,
		})
		// Noted before the push reports success, so the reconcile that picks
		// up the new HEAD finds its pusher.
		yield* noting
	}

	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: filterProxiedResponseHeaders(upstream.headers),
	})
})

const notePushedCommits = Effect.fn(
	'public-package-git-http.notePushedCommits',
)(function* (input: {
	db: D1Database
	pusher: NonNullable<ProxiedGitTarget['packagePusher']>
	pushedOids: Promise<Array<string>>
}) {
	yield* Effect.gen(function* () {
		const oids = yield* gitIo(
			'GitReceivePack.pushedOids',
			() => input.pushedOids,
		)
		for (const commit of new Set(oids)) {
			yield* legacy('notePackageAppPublishRequester', () =>
				notePackageAppPublishRequester({
					db: input.db,
					scope: {
						orgId: input.pusher.orgId,
						packageId: input.pusher.packageId,
					},
					personId: input.pusher.personId,
					commit,
				}),
			)
		}
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('package push: could not note the pusher', error)
			}),
		),
	)
})

const proxyArtifactsInfoRefs = Effect.fn(
	'public-package-git-http.proxyArtifactsInfoRefs',
)(function* (input: {
	target: ProxiedGitTarget
	service: typeof gitUploadPackService | typeof gitReceivePackService
}) {
	buildAuthenticatedArtifactsRemote({
		remote: input.target.remote,
		token: input.target.tokenPlaintext,
	})
	const upstreamUrl = `${stripTrailingSlash(input.target.remote)}/info/refs?service=${input.service}`
	const headers = new Headers({
		...artifactsAuthHeaders(input.target.tokenPlaintext),
		Accept:
			input.service === gitReceivePackService
				? 'application/x-git-receive-pack-advertisement'
				: 'application/x-git-upload-pack-advertisement',
		'Git-Protocol': 'version=1',
	})

	if (!input.target.snapshotCommit || input.service === gitReceivePackService) {
		const result = yield* Effect.result(
			gitIo('Artifacts.gitInfoRefs', () =>
				fetch(upstreamUrl, {
					method: 'GET',
					headers,
					signal: AbortSignal.timeout(15_000),
				}),
			),
		)
		if (Result.isSuccess(result)) {
			const upstream = result.success
			if (upstream.ok) {
				const contentType =
					input.service === gitReceivePackService
						? 'application/x-git-receive-pack-advertisement'
						: 'application/x-git-upload-pack-advertisement'
				return new Response(upstream.body, {
					status: 200,
					headers: {
						'Content-Type': contentType,
						'Cache-Control': 'no-store',
					},
				})
			}
			yield* cancelResponseBody(upstream)
		}
		return gitAdvertisementErrorResponse(
			input.service,
			'Failed to advertise refs for the artifact repository.',
		)
	}

	const localAdvertisement = () =>
		buildUploadPackAdvertisement({
			commit: input.target.snapshotCommit!,
			defaultBranch: input.target.defaultBranch,
			agent: input.target.agent,
		})

	const snapshotCommit = input.target.snapshotCommit
	const remoteAdvertisement = yield* Effect.result(
		Effect.gen(function* () {
			const upstream = yield* gitIo('Artifacts.gitInfoRefs', () =>
				fetch(upstreamUrl, {
					method: 'GET',
					headers,
					signal: AbortSignal.timeout(15_000),
				}),
			)
			if (upstream.ok) {
				const upstreamBody = new Uint8Array(
					yield* gitIo('Artifacts.gitInfoRefs.arrayBuffer', () =>
						upstream.arrayBuffer(),
					),
				)
				return yield* Effect.try({
					try: () =>
						rewriteUploadPackAdvertisement({
							upstreamBody,
							commit: snapshotCommit,
							defaultBranch: input.target.defaultBranch,
							agent: input.target.agent,
						}),
					catch: (error) => error,
				})
			}
			return null
		}),
	)
	// Upload-pack still needs Artifacts; advertising the published snapshot
	// lets clients try when the upstream advertisement fails.
	const advertisement =
		Result.getOrNull(remoteAdvertisement) ?? localAdvertisement()

	return new Response(Uint8Array.from(advertisement), {
		status: 200,
		headers: {
			'Content-Type': 'application/x-git-upload-pack-advertisement',
			'Cache-Control': 'no-store',
		},
	})
})

/**
 * Read a long-lived `kody_at_…` password from Basic or Bearer Authorization.
 * Returns null when the header is absent (anonymous). Invalid present
 * credentials are distinguished via `{ kind: 'invalid' }`.
 */
export function readGitHttpCredential(
	authorization: string | null,
):
	| { kind: 'absent' }
	| { kind: 'invalid' }
	| { kind: 'api_token'; token: string } {
	if (!authorization?.trim()) return { kind: 'absent' }
	const bearer = readBearerApiToken(authorization)
	if (bearer) {
		if (parseApiToken(bearer)) {
			return { kind: 'api_token', token: bearer }
		}
		return { kind: 'invalid' }
	}
	const basic = /^Basic\s+(\S+)\s*$/i.exec(authorization)
	const encoded = basic?.[1]
	if (!encoded) return { kind: 'invalid' }
	const credential = Result.try(() => {
		const decoded = atob(encoded)
		const colon = decoded.indexOf(':')
		const password = colon >= 0 ? decoded.slice(colon + 1) : decoded
		if (parseApiToken(password)) {
			return { kind: 'api_token', token: password } as const
		}
		return { kind: 'invalid' } as const
	})
	return Result.getOrElse(credential, () => ({ kind: 'invalid' }) as const)
}

const resolveAuthenticatedGitTarget = Effect.fn(
	'public-package-git-http.resolveAuthenticatedGitTarget',
)(function* (input: {
	env: Env
	username: string
	kodyId: string
	apiToken: string
	needWrite: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<
	| { kind: 'ok'; target: ProxiedGitTarget }
	| { kind: 'not_found' }
	| { kind: 'unauthorized'; message?: string }
	| { kind: 'forbidden'; message: string }
	| { kind: 'unavailable'; message: string }
	| { kind: 'rate_limited'; error: WalletGuardLimitError },
	unknown
> {
	const authentication = yield* legacy('authenticateApiToken', () =>
		authenticateApiToken({
			db: input.env.APP_DB,
			token: input.apiToken,
		}),
	)
	if (!authentication.ok) {
		return {
			kind: 'unauthorized',
			message:
				authentication.reason === 'expired'
					? 'API token expired. Run `kody auth setup-git` again or mint a new token.'
					: authentication.reason === 'revoked'
						? 'API token was revoked. Run `kody auth setup-git` again or mint a new token.'
						: 'Invalid API token.',
		}
	}
	const { record } = authentication
	const authContext = yield* legacy('buildMcpUserContextFromGrantProps', () =>
		buildMcpUserContextFromGrantProps(input.env, {
			userId: record.user_id,
		}),
	)
	if (!authContext?.user) {
		return { kind: 'unauthorized', message: 'Invalid API token.' }
	}
	if (!authContext.emailVerified) {
		return {
			kind: 'forbidden',
			message:
				'Your account email address is not verified, so git access is disabled. Verify it from your account settings.',
		}
	}
	if (authContext.suspended) {
		return {
			kind: 'forbidden',
			message:
				'This account is suspended, so git access is disabled. Contact the operator of this Kody deployment to appeal.',
		}
	}
	if (
		isCredentialInvalidatedByStoredPasswordChange({
			issuedAtMs: getApiTokenIssuedAtMs(record),
			storedPasswordChangedAt: authContext.passwordChangedAt,
		})
	) {
		return {
			kind: 'unauthorized',
			message:
				'API token predates a password change. Mint a new one and run `kody auth setup-git` again.',
		}
	}

	const slid = slideApiTokenExpiry(record, DateTime.toDate(yield* DateTime.now))
	if (slid) {
		const touch = legacy('touchApiToken', () =>
			touchApiToken({
				db: input.env.APP_DB,
				record: slid,
			}),
		).pipe(Effect.ignore)
		const pending = runEdge(touch)
		if (input.waitUntil) input.waitUntil(pending)
	}

	const access = yield* legacy('resolveGitHttpTargetAccess', () =>
		resolveGitHttpTargetAccess({
			env: input.env,
			viewer: authContext.user,
			ownerHandle: input.username,
			repoName: input.kodyId,
			scopes: record.scopes,
			needWrite: input.needWrite,
		}),
	)
	if (!access) {
		return { kind: 'not_found' }
	}
	if (input.needWrite && !access.canWrite) {
		return {
			kind: 'forbidden',
			message:
				access.resourceKind === 'package'
					? 'You can clone this package but not push. Need package:write on the package (token scope and org permission). Pushing a package moves live HEAD only; it does not publish.'
					: 'You can clone this repository but not push. Need package:write on the repo (token scope and org permission).',
		}
	}
	if (!input.needWrite && !access.canRead) {
		return { kind: 'not_found' }
	}

	const repo = yield* legacy('resolveExistingArtifactSourceRepo', () =>
		resolveExistingArtifactSourceRepo(input.env, access.repoId),
	)
	if (!repo) return { kind: 'not_found' }

	const repoInfo = yield* Effect.result(
		gitIo('ArtifactRepo.info', () => repo.info()),
	)
	if (Result.isFailure(repoInfo)) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository is temporarily unavailable.',
		}
	}
	const info = repoInfo.success
	if (!info?.remote) {
		return {
			kind: 'unavailable',
			message: 'Artifact repository remote is unavailable.',
		}
	}

	const guard = yield* Effect.result(
		legacy('enforceWalletGuard', () =>
			enforceWalletGuard({
				env: input.env,
				ownerId: ownerIdFromStored(access.resourceOrgId),
				email: null,
				actorUserId: authContext.user!.userId,
				guard: 'git',
			}),
		),
	)
	if (Result.isFailure(guard)) {
		const error = guard.failure
		if (isWalletGuardLimitError(error)) return { kind: 'rate_limited', error }
		return yield* Effect.fail(error)
	}

	const artifactsScope = access.canWrite ? 'write' : 'read'
	const minted = yield* Effect.result(
		gitIo('ArtifactRepo.createToken', () =>
			repo.createToken(artifactsScope, authenticatedGitTokenTtlSeconds),
		),
	)
	if (Result.isFailure(minted)) {
		return {
			kind: 'unavailable',
			message: `Failed to mint a ${artifactsScope} token for the artifact repository.`,
		}
	}
	const token = minted.success
	if (typeof token.plaintext !== 'string' || token.plaintext.length === 0) {
		return {
			kind: 'unavailable',
			message: 'Artifact access token was empty.',
		}
	}

	return {
		kind: 'ok',
		target: {
			username: access.ownerHandle,
			kodyId: access.repoName,
			defaultBranch: info.defaultBranch?.trim() || 'main',
			remote: info.remote,
			tokenPlaintext: token.plaintext,
			snapshotCommit: null,
			agent: authenticatedGitProxyAgent,
			canWrite: access.canWrite,
			resourceKind: access.resourceKind,
			plainRepo:
				access.resourceKind === 'repo'
					? { sourceId: access.sourceId, ownerId: access.resourceOrgId }
					: null,
			packagePusher:
				access.resourceKind === 'package'
					? {
							orgId: ownerIdFromStored(access.resourceOrgId),
							packageId: access.resourceId,
							personId: authContext.user.userId,
						}
					: null,
		},
	}
})

const resolveGitHttpProxyTarget = Effect.fn(
	'public-package-git-http.resolveGitHttpProxyTarget',
)(function* (input: {
	env: Env
	username: string
	kodyId: string
	authorization: string | null
	needWrite: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<
	| { kind: 'ok'; target: ProxiedGitTarget }
	| { kind: 'not_found' }
	| { kind: 'redirect'; to: string }
	| { kind: 'auth_required' }
	| { kind: 'unauthorized'; message?: string }
	| { kind: 'forbidden'; message: string }
	| { kind: 'unavailable'; message: string }
	| { kind: 'rate_limited'; error: WalletGuardLimitError },
	unknown
> {
	const credential = readGitHttpCredential(input.authorization)

	// Credentials present → prefer access-based live HEAD. If the caller has no
	// private access, fall back to the public published snapshot for reads so
	// `kody auth setup-git` (which sends kody_at_ on every kody.codes request)
	// does not break anonymous-equivalent clones of public packages.
	if (credential.kind === 'api_token') {
		const authenticated = yield* resolveAuthenticatedGitTarget({
			env: input.env,
			username: input.username,
			kodyId: input.kodyId,
			apiToken: credential.token,
			needWrite: input.needWrite,
			waitUntil: input.waitUntil,
		})
		if (authenticated.kind !== 'not_found') return authenticated
		if (input.needWrite) return { kind: 'not_found' }
		const publicFallback = yield* resolvePublicGitTarget({
			env: input.env,
			username: input.username,
			kodyId: input.kodyId,
		})
		if (publicFallback.kind === 'ok') {
			return {
				kind: 'ok',
				target: toProxiedPublicTarget(publicFallback.target),
			}
		}
		if (publicFallback.kind === 'redirect') return publicFallback
		if (publicFallback.kind === 'unavailable') return publicFallback
		return { kind: 'not_found' }
	}
	if (credential.kind === 'invalid') {
		return { kind: 'unauthorized', message: 'Invalid API token.' }
	}

	// Anonymous: write always challenges; read uses public snapshot when listed.
	if (input.needWrite) return { kind: 'auth_required' }

	const publicResolved = yield* resolvePublicGitTarget({
		env: input.env,
		username: input.username,
		kodyId: input.kodyId,
	})
	if (publicResolved.kind === 'ok') {
		return {
			kind: 'ok',
			target: toProxiedPublicTarget(publicResolved.target),
		}
	}
	if (publicResolved.kind === 'redirect') return publicResolved
	if (publicResolved.kind === 'unavailable') return publicResolved
	return { kind: 'auth_required' }
})

function stripTrailingSlash(value: string) {
	return value.endsWith('/') ? value.slice(0, -1) : value
}

type GitHttpEndpoint =
	| { kind: 'upload-pack' }
	| { kind: 'receive-pack' }
	| {
			kind: 'info-refs'
			service: typeof gitUploadPackService | typeof gitReceivePackService
	  }
	| { kind: 'repo-root' }

function gitSmartProtocolError(endpoint: GitHttpEndpoint, message: string) {
	switch (endpoint.kind) {
		case 'repo-root':
			return null
		case 'upload-pack':
			return gitResultErrorResponse(gitUploadPackService, message)
		case 'receive-pack':
			return gitResultErrorResponse(gitReceivePackService, message)
		case 'info-refs':
			return gitAdvertisementErrorResponse(endpoint.service, message)
		default: {
			const exhaustive: never = endpoint
			throw new Error(`Unexpected git endpoint: ${String(exhaustive)}`)
		}
	}
}

function responseForGitResolve(
	resolved: Effect.Success<ReturnType<typeof resolveGitHttpProxyTarget>>,
	endpoint: GitHttpEndpoint,
) {
	switch (resolved.kind) {
		case 'ok':
			return null
		case 'redirect':
			return null
		case 'not_found':
			return notFoundResponse()
		case 'auth_required':
			return authRequiredResponse()
		case 'unauthorized':
			return authRequiredResponse(resolved.message ?? 'Authentication required')
		case 'forbidden':
			return (
				gitSmartProtocolError(endpoint, resolved.message) ??
				forbiddenResponse(resolved.message)
			)
		case 'unavailable':
			return (
				gitSmartProtocolError(endpoint, resolved.message) ??
				serviceUnavailableResponse(resolved.message)
			)
		case 'rate_limited':
			return walletGuardRateLimitedResponse(resolved.error)
		default: {
			const exhaustive: never = resolved
			throw new Error(`Unexpected git resolve: ${String(exhaustive)}`)
		}
	}
}

/**
 * Smart HTTP Git proxy for `kody.codes/@owner/name.git`.
 * Anonymous clients get public community package listings (published snapshot).
 * Authenticated `kody_at_…` (Basic or Bearer) uses live HEAD with access-based
 * read/write: write Artifacts tokens when the caller can write, else read.
 * Push is allowed when the caller has `package:write`; package pushes move HEAD
 * only (no auto-publish). Existing Artifacts remotes are unchanged.
 */
export const handlePublicPackageGitHttpRequest = Effect.fn(
	'public-package-git-http.handlePublicPackageGitHttpRequest',
)(function* (
	request: Request,
	env: Env,
	waitUntil?: (promise: Promise<unknown>) => void,
) {
	const url = new URL(request.url)
	const parsed = parsePublicPackageGitHttpPath(url.pathname)
	if (!parsed) return null

	const rate = yield* enforcePublicGitRateLimit({ env, request })
	if (!rate.allowed) {
		return rateLimitedResponse(
			rate.retryAfterSeconds ?? publicGitRateLimit.windowSeconds,
		)
	}

	if (parsed.kind === 'receive-pack') {
		if (request.method !== 'POST') {
			return methodNotAllowedResponse('POST')
		}
		const resolved = yield* resolveGitHttpProxyTarget({
			env,
			username: parsed.username,
			kodyId: parsed.kodyId,
			authorization: request.headers.get('Authorization'),
			needWrite: true,
			waitUntil,
		})
		if (resolved.kind === 'redirect') {
			const location = new URL(resolved.to, url.origin)
			location.pathname = `${location.pathname}/git-receive-pack`
			return Response.redirect(location.toString(), 301)
		}
		const early = responseForGitResolve(resolved, { kind: 'receive-pack' })
		if (early) return early
		if (resolved.kind !== 'ok') return notFoundResponse()
		return yield* Effect.gen(function* () {
			const { plainRepo } = resolved.target
			if (plainRepo) {
				return yield* proxyPlainRepoReceivePack({
					env,
					sourceId: plainRepo.sourceId,
					ownerId: plainRepo.ownerId,
					remote: resolved.target.remote,
					request,
					token: resolved.target.tokenPlaintext,
				})
			}
			return yield* proxyArtifactsReceivePack({
				env,
				target: resolved.target,
				request,
			})
		}).pipe(
			Effect.catchCause(() =>
				Effect.sync(() =>
					gitResultErrorResponse(
						gitReceivePackService,
						'Failed to proxy git-receive-pack to the artifact repository.',
					),
				),
			),
		)
	}

	if (parsed.kind === 'info-refs') {
		const service = url.searchParams.get('service')
		const needWrite = service === gitReceivePackService
		if (service !== gitUploadPackService && service !== gitReceivePackService) {
			return forbiddenResponse(
				'Smart HTTP only. Use ?service=git-upload-pack or ?service=git-receive-pack.',
			)
		}
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return methodNotAllowedResponse('GET, HEAD')
		}

		const resolved = yield* resolveGitHttpProxyTarget({
			env,
			username: parsed.username,
			kodyId: parsed.kodyId,
			authorization: request.headers.get('Authorization'),
			needWrite,
			waitUntil,
		})
		if (resolved.kind === 'redirect') {
			const location = new URL(resolved.to, url.origin)
			location.pathname = `${location.pathname}/info/refs`
			location.search = url.search
			return Response.redirect(location.toString(), 301)
		}
		const early = responseForGitResolve(resolved, {
			kind: 'info-refs',
			service:
				service === gitReceivePackService
					? gitReceivePackService
					: gitUploadPackService,
		})
		if (early) return early
		if (resolved.kind !== 'ok') return notFoundResponse()

		const contentType =
			service === gitReceivePackService
				? 'application/x-git-receive-pack-advertisement'
				: 'application/x-git-upload-pack-advertisement'

		if (request.method === 'HEAD') {
			return new Response(null, {
				status: 200,
				headers: {
					'Content-Type': contentType,
					'Cache-Control': 'no-store',
				},
			})
		}

		return yield* proxyArtifactsInfoRefs({
			target: resolved.target,
			service:
				service === gitReceivePackService
					? gitReceivePackService
					: gitUploadPackService,
		}).pipe(
			Effect.catchCause(() =>
				Effect.sync(() => {
					if (!resolved.target.snapshotCommit || needWrite) {
						return gitAdvertisementErrorResponse(
							service === gitReceivePackService
								? gitReceivePackService
								: gitUploadPackService,
							'Failed to advertise refs for the artifact repository.',
						)
					}
					const advertisement = buildUploadPackAdvertisement({
						commit: resolved.target.snapshotCommit,
						defaultBranch: resolved.target.defaultBranch,
						agent: resolved.target.agent,
					})
					return new Response(Uint8Array.from(advertisement), {
						status: 200,
						headers: {
							'Content-Type': 'application/x-git-upload-pack-advertisement',
							'Cache-Control': 'no-store',
						},
					})
				}),
			),
		)
	}

	if (parsed.kind === 'upload-pack') {
		if (request.method !== 'POST') {
			return methodNotAllowedResponse('POST')
		}
		const resolved = yield* resolveGitHttpProxyTarget({
			env,
			username: parsed.username,
			kodyId: parsed.kodyId,
			authorization: request.headers.get('Authorization'),
			needWrite: false,
			waitUntil,
		})
		if (resolved.kind === 'redirect') {
			const location = new URL(resolved.to, url.origin)
			location.pathname = `${location.pathname}/git-upload-pack`
			return Response.redirect(location.toString(), 301)
		}
		const early = responseForGitResolve(resolved, { kind: 'upload-pack' })
		if (early) return early
		if (resolved.kind !== 'ok') return notFoundResponse()
		return yield* proxyArtifactsUploadPack({
			target: resolved.target,
			request,
		}).pipe(
			Effect.catchCause(() =>
				Effect.sync(() =>
					gitResultErrorResponse(
						gitUploadPackService,
						'Failed to proxy git-upload-pack to the artifact repository.',
					),
				),
			),
		)
	}

	if (parsed.kind === 'repo-root') {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return methodNotAllowedResponse('GET, HEAD')
		}
		if (shouldRedirectBrowserFromPackageGitRoot(request)) {
			return browserPackagePageRedirectResponse({
				url,
				username: parsed.username,
				kodyId: parsed.kodyId,
			})
		}
		const resolved = yield* resolveGitHttpProxyTarget({
			env,
			username: parsed.username,
			kodyId: parsed.kodyId,
			authorization: request.headers.get('Authorization'),
			needWrite: false,
			waitUntil,
		})
		if (resolved.kind === 'redirect') {
			return Response.redirect(new URL(resolved.to, url.origin).toString(), 301)
		}
		const early = responseForGitResolve(resolved, { kind: 'repo-root' })
		if (early) return early
		if (resolved.kind !== 'ok') return notFoundResponse()
		const cloneUrl = `${url.origin}${getCommunityPackageGitHref({
			username: resolved.target.username,
			kodyId: resolved.target.kodyId,
		})}`
		const pushHint = resolved.target.canWrite
			? `Push with: git push ${cloneUrl}\n`
			: resolved.target.resourceKind === 'public'
				? 'Anonymous remotes are read-only (published snapshot). Authenticate with a kody_at_… token to use live HEAD; push requires package:write.\n'
				: 'This credential can clone but not push (needs package:write).\n'
		const body = `This is a Kody git repository.\nClone with: git clone ${cloneUrl}\n${pushHint}`
		return new Response(request.method === 'HEAD' ? null : body, {
			status: 200,
			headers: {
				'Cache-Control': 'no-store',
				'Content-Type': 'text/plain; charset=utf-8',
			},
		})
	}

	return notFoundResponse()
})
