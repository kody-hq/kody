import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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
import {
	looksLikePackageGitRemoteCredential,
	verifyPackageGitRemoteCredential,
} from '#worker/repo/package-git-remote-credential.ts'
import { checkRateLimit } from '#app/rate-limit.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import { getCommunityPackageGitHref } from '#universal/community-links.ts'
import { routes } from '#universal/routes.ts'
import {
	authenticateApiToken,
	getApiTokenIssuedAtMs,
	recordApiTokenUse,
} from '#worker/api-tokens/service.ts'
import { resolveCommunityPackageUrl } from '#worker/community/package-url.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import { buildMcpUserContextFromGrantProps } from '#worker/mcp-auth-user-context.ts'
import { isCredentialInvalidatedByStoredPasswordChange } from '#worker/password-change-lockout.ts'
import { profileStatus } from '#worker/profiles/rules.ts'
import { loadProfileChain } from '#worker/profiles/store.ts'
import { kodyPackageIdPattern } from '#worker/package-registry/types.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import { notePackageAppPublishRequester } from '#worker/package-runtime/package-app-authority.ts'
import {
	buildAuthenticatedArtifactsRemote,
	parseArtifactTokenSecret,
	resolveArtifactDefaultBranchHead,
	resolveExistingArtifactSourceRepo,
} from '#worker/repo/artifacts.ts'
import {
	hasTransferWriteBlock,
	hasUnreconciledTransfer,
	transferBranchLagMessage,
} from './transfer-branch-lag.ts'
import {
	getEntitySourceById,
	markEntitySourcePendingExternalReconcile,
} from '#worker/repo/entity-sources.ts'
import {
	buildUploadPackAdvertisement,
	buildReceivePackRejection,
	encodeGitFlushPkt,
	encodeGitPktLine,
	normalizeUploadPackNegotiationResponse,
	readReceivePackCommands,
	rewriteUploadPackAdvertisement,
	summarizeUploadPackRequest,
	uploadPackWantsOnlySnapshot,
	type UploadPackRequestSummary,
} from '#worker/repo/git-pkt-line.ts'
import { resolveGitHttpTargetAccess } from '#worker/repo/git-http-target.ts'
import {
	decodeGitRequestBody,
	proxyPlainRepoReceivePack,
} from '#worker/repo/plain-repo-git-http.ts'
import { decidePackagePushRef } from '#worker/repo/package-push-ref-policy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const gitUploadPackService = 'git-upload-pack'
const gitReceivePackService = 'git-receive-pack'
const publicGitProxyAgent = 'kody-public-git'
const authenticatedGitProxyAgent = 'kody-git'
const publicGitTokenTtlSeconds = 300
const authenticatedGitTokenTtlSeconds = 300
const inactiveGitToken = {
	kind: 'unauthorized',
	message: 'API token is no longer active.',
} as const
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
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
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
	let url: URL
	try {
		url = new URL(request.url)
	} catch {
		return false
	}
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

async function enforcePublicGitRateLimit(input: {
	env: Env
	request: Request
}) {
	const ip = getRequestIp(input.request) ?? 'unknown'
	return checkRateLimit(
		input.env.APP_DB,
		`public-git:ip:${ip}`,
		publicGitRateLimit,
	)
}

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

async function resolvePublicGitTarget(input: {
	env: Env
	username: string
	kodyId: string
	recordActivity?: () => Promise<boolean>
}): Promise<
	| { kind: 'ok'; target: ResolvedPublicGitTarget }
	| { kind: 'not_found' }
	| { kind: 'redirect'; to: string }
	| { kind: 'unavailable'; message: string }
	| typeof inactiveGitToken
> {
	const urlTarget = await resolveCommunityPackageUrl({
		db: input.env.APP_DB,
		username: input.username,
		kodyId: input.kodyId,
	})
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

	const listing = await getCommunityListingById(input.env.APP_DB, {
		listingId: urlTarget.listingId,
		includeDelisted: false,
	})
	if (!listing) return { kind: 'not_found' }

	const source = await getEntitySourceById(input.env.APP_DB, listing.sourceId)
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

	if (input.recordActivity && !(await input.recordActivity())) {
		return inactiveGitToken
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

	let token: Awaited<ReturnType<typeof repo.createToken>>
	try {
		token = await withDeadline(
			{
				label: 'artifacts.create_token',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => repo.createToken('read', publicGitTokenTtlSeconds),
		)
	} catch {
		return {
			kind: 'unavailable',
			message: 'Failed to mint a read token for the artifact repository.',
		}
	}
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
}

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
		try {
			return {
				ok: true,
				stream: request.body.pipeThrough(new DecompressionStream('gzip')),
				honorContentLength: false,
			}
		} catch {
			return {
				ok: false,
				response: gitResultErrorResponse(
					gitUploadPackService,
					uploadPackBodyDecodeMessage,
				),
			}
		}
	}
	return {
		ok: false,
		response: gitResultErrorResponse(
			gitUploadPackService,
			uploadPackEncodingMessage,
		),
	}
}

async function readUploadPackRequestBody(
	request: Request,
	maxBodyBytes: number = publicGitUploadPackMaxBodyBytes,
): Promise<{ ok: true; body: Uint8Array } | { ok: false; response: Response }> {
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
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			if (!value || value.byteLength === 0) continue
			size += value.byteLength
			if (size > maxBodyBytes) {
				try {
					await reader.cancel()
				} catch (error) {
					// The size limit response is what matters.
					reportHandledError('read-upload-pack-request-body-size-cancel', error)
				}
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
	} catch (error) {
		reportHandledError('read-upload-pack-request-body-read', error)
		try {
			await reader.cancel()
		} catch (cancelError) {
			// The decode error response is what the client needs.
			reportHandledError('read-upload-pack-request-body-cancel', cancelError)
		}
		return {
			ok: false,
			response: gitResultErrorResponse(
				gitUploadPackService,
				uploadPackBodyDecodeMessage,
			),
		}
	}

	const body = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		body.set(chunk, offset)
		offset += chunk.byteLength
	}
	return { ok: true, body }
}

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
	packagePusher: {
		orgId: OwnerId
		packageId: string
		personId: string
		sourceId: string
	} | null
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

async function cancelResponseBody(response: Response) {
	try {
		await response.body?.cancel()
	} catch (error) {
		// The git error response replaces the upstream body.
		reportHandledError('cancel-response-body', error)
	}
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

async function readStreamWithCap(
	stream: ReadableStream<Uint8Array> | null,
	cap: number,
): Promise<
	| { kind: 'complete'; bytes: Uint8Array }
	| {
			kind: 'overflow'
			prefix: Uint8Array
			reader: ReadableStreamDefaultReader<Uint8Array>
	  }
> {
	if (!stream) return { kind: 'complete', bytes: new Uint8Array() }
	const reader = stream.getReader()
	const chunks: Array<Uint8Array> = []
	let size = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		if (!value || value.byteLength === 0) continue
		chunks.push(value)
		size += value.byteLength
		if (size > cap) {
			return { kind: 'overflow', prefix: concatChunks(chunks, size), reader }
		}
	}
	return { kind: 'complete', bytes: concatChunks(chunks, size) }
}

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
		async pull(controller) {
			if (!sentPrefix) {
				sentPrefix = true
				if (prefix.byteLength > 0) controller.enqueue(prefix)
				return
			}
			const { done, value } = await reader.read()
			if (done) {
				controller.close()
				return
			}
			if (value && value.byteLength > 0) controller.enqueue(value)
		},
		cancel(reason) {
			return reader.cancel(reason)
		},
	})
}

async function proxyArtifactsUploadPack(input: {
	target: ProxiedGitTarget
	request: Request
}): Promise<Response> {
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
	const bodyResult = await readUploadPackRequestBody(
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
	const upstream = await fetch(upstreamUrl, {
		method: 'POST',
		headers,
		body: Uint8Array.from(bodyResult.body),
		signal: AbortSignal.timeout(60_000),
	})
	if (!upstream.ok) {
		await cancelResponseBody(upstream)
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
	const capped = await readStreamWithCap(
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
}

async function proxyArtifactsReceivePack(input: {
	env: Env
	target: ProxiedGitTarget
	request: Request
}): Promise<Response> {
	buildAuthenticatedArtifactsRemote({
		remote: input.target.remote,
		token: input.target.tokenPlaintext,
	})
	const upstreamUrl = `${stripTrailingSlash(input.target.remote)}/git-receive-pack`
	let request = input.request
	let receivePackRead: ReceivePackBodyRead | null = null
	if (input.target.resourceKind === 'package') {
		const decoded = decodeGitRequestBody(request)
		if (decoded instanceof Response) return decoded
		request = decoded
		receivePackRead = await readReceivePackBodyPrefix(request.body)
		if (receivePackRead.kind === 'invalid') {
			await cancelReceivePackReader(receivePackRead.reader)
			return gitResultErrorResponse(
				gitReceivePackService,
				'Kody could not read this push. Push again with a plain `git push` (signed pushes are not supported).',
			)
		}
		const packagePusher = input.target.packagePusher
		if (!packagePusher) {
			await cancelReceivePackReader(receivePackRead.reader)
			return gitResultErrorResponse(
				gitReceivePackService,
				'Package Git access is unavailable. Call packageGetGitRemote again.',
			)
		}
		const savedPackage = await getSavedPackageById(input.env.APP_DB, {
			userId: packagePusher.orgId,
			packageId: packagePusher.packageId,
		})
		if (!savedPackage) {
			await cancelReceivePackReader(receivePackRead.reader)
			return gitResultErrorResponse(
				gitReceivePackService,
				'Package not found. Call packageGetGitRemote again.',
			)
		}
		const mainProtected = isSavedPackageLocked(savedPackage.lockedAt)
		const decisions = receivePackRead.parsed.commands.map((command) => ({
			command,
			refusal: decidePackagePushRef({
				ref: command.ref,
				defaultBranch: input.target.defaultBranch,
				mainProtected,
			}),
		}))
		const firstRefusal = decisions.find((decision) => decision.refusal)?.refusal
		if (firstRefusal) {
			await cancelReceivePackReader(receivePackRead.reader)
			const reasons = new Map(
				decisions.map(({ command, refusal }) => [
					command,
					refusal?.reason ??
						'not applied, another ref in this push was refused',
				]),
			)
			return new Response(
				Uint8Array.from(
					buildReceivePackRejection({
						commands: receivePackRead.parsed.commands,
						capabilities: receivePackRead.parsed.capabilities,
						reasonFor: (command) => reasons.get(command) ?? 'push rejected',
						guidance: firstRefusal.guidance
							? `The ${input.target.defaultBranch} branch is protected. Push to a branch, then open a merge request with \`kody package mr open <package-id> --branch <branch> --title "<title>"\`, or review merge requests at ${new URL(
									routes.communityPackageMergeRequests.href({
										username: input.target.username,
										kodyId: input.target.kodyId,
									}),
									input.request.url,
								).toString()}.`
							: null,
					}),
				),
				{
					status: 200,
					headers: {
						'Cache-Control': 'no-store',
						'Content-Type': 'application/x-git-receive-pack-result',
					},
				},
			)
		}
		const defaultRef = `refs/heads/${input.target.defaultBranch}`
		const pushedBranches = receivePackRead.parsed.commands.filter(
			(command) =>
				!/^0{40}$/.test(command.newOid) &&
				command.ref.startsWith('refs/heads/'),
		)
		const branchPush = pushedBranches.some(
			(command) => command.ref !== defaultRef,
		)
		const defaultBranchPush = pushedBranches.some(
			(command) => command.ref === defaultRef,
		)
		const pushMessages: Array<string> = []
		if (defaultBranchPush) {
			// Publish checks run after the push succeeds, so git cannot report them.
			pushMessages.push(
				`Kody publishes ${input.target.defaultBranch} within about five minutes if its publish checks pass. A failed check leaves the live version unchanged: run kody package publish <package-id> to publish now and see the check results.`,
			)
		}
		if (branchPush) {
			const mergeRequestsUrl = new URL(
				routes.communityPackageMergeRequests.href({
					username: input.target.username,
					kodyId: input.target.kodyId,
				}),
				input.request.url,
			).toString()
			pushMessages.push(
				`Open a merge request: kody package mr open <package-id> --branch <branch> --title "<title>", or ${mergeRequestsUrl}`,
			)
		}
		if (
			pushMessages.length > 0 &&
			(receivePackRead.parsed.capabilities.includes('side-band-64k') ||
				receivePackRead.parsed.capabilities.includes('side-band'))
		) {
			receivePackRead = {
				...receivePackRead,
				pushMessage: pushMessages.join('\n'),
			}
		}
	}

	const headers = new Headers(artifactsAuthHeaders(input.target.tokenPlaintext))
	const contentType = request.headers.get('Content-Type')
	if (contentType) headers.set('Content-Type', contentType)
	const accept = request.headers.get('Accept')
	if (accept) headers.set('Accept', accept)
	headers.set('Git-Protocol', 'version=1')

	const pusher = input.target.packagePusher
	const body =
		receivePackRead?.kind === 'ok' && request.body
			? streamReceivePackPrefixThenReader(receivePackRead)
			: request.body
	const upstream = await fetch(upstreamUrl, {
		method: 'POST',
		headers,
		body,
		duplex: 'half',
		signal: AbortSignal.timeout(120_000),
	} as RequestInit & { duplex: 'half' })
	if (!upstream.ok) {
		await cancelResponseBody(upstream)
		return gitResultErrorResponse(
			gitReceivePackService,
			`The artifact repository rejected git-receive-pack (HTTP ${upstream.status}).`,
		)
	}
	const responseBody =
		receivePackRead?.kind === 'ok' && receivePackRead.pushMessage
			? prependReceivePackMessage({
					body: upstream.body,
					message: receivePackRead.pushMessage,
				})
			: upstream.body
	if (pusher && receivePackRead?.kind === 'ok') {
		const noting = notePushedCommits({
			db: input.env.APP_DB,
			pusher,
			pushedOids: Promise.resolve(
				receivePackRead.parsed.commands
					.map((command) => command.newOid)
					.filter((oid) => !/^0{40}$/.test(oid)),
			),
		})
		// Noted before the reconcile window opens and before the push reports
		// success, so the reconcile that picks up the new HEAD finds its pusher.
		await noting
	}
	if (pusher) {
		await reopenPushReconcile({ db: input.env.APP_DB, pusher })
	}

	const responseHeaders = filterProxiedResponseHeaders(upstream.headers)
	if (responseBody !== upstream.body) responseHeaders.delete('Content-Length')
	return new Response(responseBody, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: responseHeaders,
	})
}

const receivePackCommandBytesCap = 64 * 1024

type ReceivePackBodyRead =
	| {
			kind: 'ok'
			prefix: Uint8Array
			bufferedRemainder: Uint8Array
			reader: ReadableStreamDefaultReader<Uint8Array> | null
			pushMessage?: string
			parsed: Extract<
				ReturnType<typeof readReceivePackCommands>,
				{ kind: 'ok' }
			>
	  }
	| {
			kind: 'invalid'
			reader: ReadableStreamDefaultReader<Uint8Array> | null
	  }

function appendBytes(left: Uint8Array, right: Uint8Array) {
	const bytes = new Uint8Array(left.byteLength + right.byteLength)
	bytes.set(left)
	bytes.set(right, left.byteLength)
	return bytes
}

async function readReceivePackBodyPrefix(
	body: ReadableStream<Uint8Array> | null,
): Promise<ReceivePackBodyRead> {
	if (!body) {
		const parsed = readReceivePackCommands(new Uint8Array())
		if (parsed.kind !== 'ok') return { kind: 'invalid', reader: null }
		return {
			kind: 'ok',
			prefix: new Uint8Array(),
			bufferedRemainder: new Uint8Array(),
			reader: null,
			parsed,
		}
	}
	const reader = body.getReader()
	let prefix = new Uint8Array()
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) {
				const parsed = readReceivePackCommands(prefix)
				return parsed.kind === 'ok'
					? {
							kind: 'ok',
							prefix,
							bufferedRemainder: new Uint8Array(),
							reader,
							parsed,
						}
					: { kind: 'invalid', reader }
			}
			if (!value || value.byteLength === 0) continue

			const available = receivePackCommandBytesCap - prefix.byteLength
			if (value.byteLength > available) {
				const candidate = appendBytes(prefix, value.subarray(0, available))
				const parsed = readReceivePackCommands(candidate)
				if (parsed.kind !== 'ok') return { kind: 'invalid', reader }
				return {
					kind: 'ok',
					prefix: candidate,
					bufferedRemainder: value.subarray(available),
					reader,
					parsed,
				}
			}

			prefix = appendBytes(prefix, value)
			const parsed = readReceivePackCommands(prefix)
			if (parsed.kind === 'invalid') return { kind: 'invalid', reader }
			if (parsed.kind === 'ok') {
				return {
					kind: 'ok',
					prefix,
					bufferedRemainder: new Uint8Array(),
					reader,
					parsed,
				}
			}
		}
	} catch (error) {
		reportHandledError(
			'public-package-git-http-read-receive-pack-prefix',
			error,
		)
		return { kind: 'invalid', reader }
	}
}

async function cancelReceivePackReader(
	reader: ReadableStreamDefaultReader<Uint8Array> | null,
) {
	if (!reader) return
	try {
		await reader.cancel()
	} catch (error: unknown) {
		reportHandledError(
			'public-package-git-http-cancel-receive-pack-reader',
			error,
		)
	}
}

function streamReceivePackPrefixThenReader(
	input: Extract<ReceivePackBodyRead, { kind: 'ok' }>,
) {
	let prefixSent = false
	let remainderSent = false
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (!prefixSent) {
				prefixSent = true
				if (input.prefix.byteLength > 0) controller.enqueue(input.prefix)
				return
			}
			if (!remainderSent) {
				remainderSent = true
				if (input.bufferedRemainder.byteLength > 0) {
					controller.enqueue(input.bufferedRemainder)
					return
				}
			}
			if (!input.reader) {
				controller.close()
				return
			}
			const { done, value } = await input.reader.read()
			if (done) {
				controller.close()
				return
			}
			if (value && value.byteLength > 0) controller.enqueue(value)
		},
		cancel(reason) {
			return input.reader?.cancel(reason)
		},
	})
}

function prependReceivePackMessage(input: {
	body: ReadableStream<Uint8Array> | null
	message: string
}) {
	const prefix = gitTextEncoder.encode(
		encodeGitPktLine(`\x02${input.message}\n`),
	)
	const reader = input.body?.getReader() ?? null
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(prefix)
			if (!reader) controller.close()
		},
		async pull(controller) {
			if (!reader) return
			const { done, value } = await reader.read()
			if (done) {
				controller.close()
				return
			}
			if (value?.byteLength) controller.enqueue(value)
		},
		cancel(reason) {
			return reader?.cancel(reason)
		},
	})
}

/**
 * A push through this proxy mints its own Artifacts token, so nothing else
 * opens the reconcile window for the new HEAD. Without it the five-minute
 * reconcile never selects the package and the push is not published.
 */
async function reopenPushReconcile(input: {
	db: D1Database
	pusher: NonNullable<ProxiedGitTarget['packagePusher']>
}) {
	try {
		await markEntitySourcePendingExternalReconcile(input.db, {
			id: input.pusher.sourceId,
			userId: input.pusher.orgId,
			tokenExpiresAt: new Date().toISOString(),
		})
	} catch (error) {
		reportHandledError('package-push-reopen-reconcile', error)
	}
}

async function notePushedCommits(input: {
	db: D1Database
	pusher: NonNullable<ProxiedGitTarget['packagePusher']>
	pushedOids: Promise<Array<string>>
}) {
	try {
		for (const commit of new Set(await input.pushedOids)) {
			await notePackageAppPublishRequester({
				db: input.db,
				scope: {
					orgId: input.pusher.orgId,
					packageId: input.pusher.packageId,
				},
				personId: input.pusher.personId,
				commit,
			})
		}
	} catch (error) {
		console.warn('package push: could not note the pusher', error)
	}
}

async function proxyArtifactsInfoRefs(input: {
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
		try {
			const upstream = await fetch(upstreamUrl, {
				method: 'GET',
				headers,
				signal: AbortSignal.timeout(15_000),
			})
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
			try {
				await upstream.body?.cancel()
			} catch (error) {
				// The advertisement error response is what the client needs.
				reportHandledError('authenticated-advertisement-cancel', error)
			}
		} catch (error) {
			// Fall through to a git ERR advertisement.
			reportHandledError('authenticated-advertisement-upstream', error)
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

	try {
		const upstream = await fetch(upstreamUrl, {
			method: 'GET',
			headers,
			signal: AbortSignal.timeout(15_000),
		})
		if (upstream.ok) {
			const upstreamBody = new Uint8Array(await upstream.arrayBuffer())
			const advertisement = rewriteUploadPackAdvertisement({
				upstreamBody,
				commit: input.target.snapshotCommit,
				defaultBranch: input.target.defaultBranch,
				agent: input.target.agent,
			})
			return new Response(Uint8Array.from(advertisement), {
				status: 200,
				headers: {
					'Content-Type': 'application/x-git-upload-pack-advertisement',
					'Cache-Control': 'no-store',
				},
			})
		}
	} catch (error) {
		reportHandledError('public-advertisement-upstream', error)
		// Fall through to a locally generated advertisement. Upload-pack still
		// needs Artifacts; advertising the published snapshot lets clients try.
	}

	return new Response(Uint8Array.from(localAdvertisement()), {
		status: 200,
		headers: {
			'Content-Type': 'application/x-git-upload-pack-advertisement',
			'Cache-Control': 'no-store',
		},
	})
}

/**
 * Read a `kody_at_…` or `kody_gr1.…` password from Basic or Bearer
 * Authorization. Missing credentials are anonymous; invalid present
 * credentials are distinguished via `{ kind: 'invalid' }`.
 */
export function readGitHttpCredential(
	authorization: string | null,
):
	| { kind: 'absent' }
	| { kind: 'invalid' }
	| { kind: 'api_token'; token: string }
	| { kind: 'package_git_remote'; token: string } {
	if (!authorization?.trim()) return { kind: 'absent' }
	const bearer = readBearerApiToken(authorization)
	if (bearer) {
		if (looksLikePackageGitRemoteCredential(bearer)) {
			return { kind: 'package_git_remote', token: bearer }
		}
		if (parseApiToken(bearer)) {
			return { kind: 'api_token', token: bearer }
		}
		return { kind: 'invalid' }
	}
	const basic = /^Basic\s+(\S+)\s*$/i.exec(authorization)
	if (!basic?.[1]) return { kind: 'invalid' }
	try {
		const decoded = atob(basic[1])
		const colon = decoded.indexOf(':')
		const password = colon >= 0 ? decoded.slice(colon + 1) : decoded
		if (looksLikePackageGitRemoteCredential(password)) {
			return { kind: 'package_git_remote', token: password }
		}
		if (parseApiToken(password)) {
			return { kind: 'api_token', token: password }
		}
		return { kind: 'invalid' }
	} catch {
		return { kind: 'invalid' }
	}
}

type AuthenticatedGitTargetResult =
	| { kind: 'ok'; target: ProxiedGitTarget }
	| { kind: 'not_found' }
	| { kind: 'unauthorized'; message?: string }
	| { kind: 'forbidden'; message: string }
	| { kind: 'unavailable'; message: string }
	| { kind: 'rate_limited'; error: WalletGuardLimitError }

type CredentialedGitTargetResult =
	| AuthenticatedGitTargetResult
	| { kind: 'redirect'; to: string }

type GitTargetAccess = NonNullable<
	Awaited<ReturnType<typeof resolveGitHttpTargetAccess>>
>

function gitAccountAccessRefusal(input: {
	emailVerified: boolean
	suspended: boolean
}): { kind: 'forbidden'; message: string } | null {
	if (!input.emailVerified) {
		return {
			kind: 'forbidden',
			message:
				'Your account email address is not verified, so git access is disabled. Verify it from your account settings.',
		}
	}
	if (input.suspended) {
		return {
			kind: 'forbidden',
			message:
				'This account is suspended, so git access is disabled. Contact the operator of this Kody deployment to appeal.',
		}
	}
	return null
}

async function resolveGitTargetWithAccess(input: {
	env: Env
	access: GitTargetAccess | null
	actorUserId: string
	needWrite: boolean
	recordActivity?: () => Promise<boolean>
}): Promise<AuthenticatedGitTargetResult> {
	const access = input.access
	if (!access) return { kind: 'not_found' }
	if (input.needWrite && !access.canWrite) {
		return {
			kind: 'forbidden',
			message:
				access.resourceKind === 'package'
					? 'You can clone this package but not push. Need package:write on the package (token scope and org permission). A push moves live HEAD, and reconcile publishes it within minutes unless the package is locked, waits on an owner approval, or fails its checks.'
					: 'You can clone this repository but not push. Need package:write on the repo (token scope and org permission).',
		}
	}
	if (!input.needWrite && !access.canRead) {
		return { kind: 'not_found' }
	}

	if (input.recordActivity && !(await input.recordActivity())) {
		return inactiveGitToken
	}
	const repo = await resolveExistingArtifactSourceRepo(input.env, access.repoId)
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
		await enforceWalletGuard({
			env: input.env,
			ownerId: ownerIdFromStored(access.resourceOrgId),
			email: null,
			actorUserId: input.actorUserId,
			guard: 'git',
		})
	} catch (error) {
		if (isWalletGuardLimitError(error)) return { kind: 'rate_limited', error }
		throw error
	}

	const artifactsScope = access.canWrite ? 'write' : 'read'
	let token: Awaited<ReturnType<typeof repo.createToken>>
	try {
		token = await withDeadline(
			{
				label: 'artifacts.create_token',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => repo.createToken(artifactsScope, authenticatedGitTokenTtlSeconds),
		)
	} catch {
		return {
			kind: 'unavailable',
			message: `Failed to mint a ${artifactsScope} token for the artifact repository.`,
		}
	}
	if (typeof token.plaintext !== 'string' || token.plaintext.length === 0) {
		return {
			kind: 'unavailable',
			message: 'Artifact access token was empty.',
		}
	}

	const publishedCommit = access.publishedCommit ?? null
	const unreconciled =
		access.resourceKind === 'package' &&
		(input.needWrite
			? await hasTransferWriteBlock({
					db: input.env.APP_DB,
					sourceId: access.sourceId,
					repoId: access.repoId,
					publishedCommit,
					async readHead() {
						const head = await resolveArtifactDefaultBranchHead({
							repo,
							info,
							token: token.plaintext,
						})
						return {
							branch: head?.defaultBranch ?? '',
							commit: head?.commit ?? null,
						}
					},
				})
			: await hasUnreconciledTransfer(
					input.env.APP_DB,
					access.sourceId,
					publishedCommit,
				))
	if (unreconciled && input.needWrite) {
		return { kind: 'forbidden', message: transferBranchLagMessage }
	}

	return {
		kind: 'ok',
		target: {
			username: access.ownerHandle,
			kodyId: access.repoName,
			defaultBranch: info.defaultBranch?.trim() || 'main',
			remote: info.remote,
			tokenPlaintext: token.plaintext,
			snapshotCommit: unreconciled ? publishedCommit : null,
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
							personId: input.actorUserId,
							sourceId: access.sourceId,
						}
					: null,
		},
	}
}

async function resolveAuthenticatedGitTarget(input: {
	env: Env
	username: string
	kodyId: string
	apiToken: string
	needWrite: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<CredentialedGitTargetResult> {
	const authentication = await authenticateApiToken({
		db: input.env.APP_DB,
		token: input.apiToken,
	})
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
	const authContext = await buildMcpUserContextFromGrantProps(input.env, {
		userId: record.user_id,
	})
	if (!authContext?.user) {
		return { kind: 'unauthorized', message: 'Invalid API token.' }
	}
	const accountRefusal = gitAccountAccessRefusal(authContext)
	if (accountRefusal) return accountRefusal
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

	let profileChain: Array<string> | null = null
	if (record.profile_id) {
		const chain = await loadProfileChain(input.env.APP_DB, {
			orgId: record.org_id,
			profileId: record.profile_id,
		})
		if (
			chain[0]?.parent_profile_id !== null ||
			chain.at(-1)?.id !== record.profile_id ||
			profileStatus(chain, new Date().toISOString()) !== 'active'
		) {
			return {
				kind: 'unauthorized',
				message:
					'The API token profile or a parent profile is no longer active.',
			}
		}
		profileChain = chain.map((row) => row.id)
	}

	const access = await resolveGitHttpTargetAccess({
		env: input.env,
		viewer: authContext.user,
		ownerHandle: input.username,
		repoName: input.kodyId,
		scopes: record.scopes,
		tokenOrgId: record.org_binding === 'user' ? null : record.org_id,
		profile: {
			profileId: record.profile_id,
			profileChain,
			profileOrgId: ownerIdFromStored(record.org_id),
		},
		needWrite: input.needWrite,
	})
	let activity: Promise<boolean> | undefined
	const recordActivity = () =>
		(activity ??= recordApiTokenUse({
			db: input.env.APP_DB,
			record,
			waitUntil: input.waitUntil,
			deferredErrorLabel: 'resolve-authenticated-git-target-touch-token',
		}).then(Boolean))
	const result = await resolveGitTargetWithAccess({
		env: input.env,
		access,
		actorUserId: authContext.user.userId,
		needWrite: input.needWrite,
		recordActivity,
	})
	// Without private access, credentialed reads can use the public snapshot.
	if (result.kind === 'not_found' && !input.needWrite) {
		const publicTarget = await resolvePublicGitTarget({
			...input,
			recordActivity,
		})
		if (publicTarget.kind !== 'ok') return publicTarget
		return { kind: 'ok', target: toProxiedPublicTarget(publicTarget.target) }
	}
	return result
}

async function resolvePackageGitRemoteTarget(input: {
	env: Env
	username: string
	kodyId: string
	token: string
	needWrite: boolean
}): Promise<AuthenticatedGitTargetResult> {
	const claims = await verifyPackageGitRemoteCredential({
		env: input.env,
		token: input.token,
	})
	if (!claims) {
		return {
			kind: 'unauthorized',
			message:
				'Git remote credential expired or invalid. Call packageGetGitRemote again.',
		}
	}
	const authContext = await buildMcpUserContextFromGrantProps(input.env, {
		userId: claims.per,
	})
	if (!authContext?.user) {
		return {
			kind: 'unauthorized',
			message:
				'Git remote credential expired or invalid. Call packageGetGitRemote again.',
		}
	}
	const accountRefusal = gitAccountAccessRefusal(authContext)
	if (accountRefusal) return accountRefusal
	const access = await resolveGitHttpTargetAccess({
		env: input.env,
		viewer: authContext.user,
		ownerHandle: input.username,
		repoName: input.kodyId,
		scopes:
			claims.scp === 'write'
				? ['package:read', 'package:write']
				: ['package:read'],
		needWrite: input.needWrite,
	})
	if (
		!access ||
		access.resourceKind !== 'package' ||
		access.resourceId !== claims.pkg ||
		access.resourceOrgId !== claims.own
	) {
		return { kind: 'not_found' }
	}
	return resolveGitTargetWithAccess({
		env: input.env,
		access,
		actorUserId: authContext.user.userId,
		needWrite: input.needWrite,
	})
}

async function resolveGitHttpProxyTarget(input: {
	env: Env
	username: string
	kodyId: string
	authorization: string | null
	needWrite: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<CredentialedGitTargetResult | { kind: 'auth_required' }> {
	const credential = readGitHttpCredential(input.authorization)

	if (credential.kind === 'api_token') {
		return resolveAuthenticatedGitTarget({
			env: input.env,
			username: input.username,
			kodyId: input.kodyId,
			apiToken: credential.token,
			needWrite: input.needWrite,
			waitUntil: input.waitUntil,
		})
	}
	if (credential.kind === 'package_git_remote') {
		return resolvePackageGitRemoteTarget({
			env: input.env,
			username: input.username,
			kodyId: input.kodyId,
			token: credential.token,
			needWrite: input.needWrite,
		})
	}
	if (credential.kind === 'invalid') {
		return { kind: 'unauthorized', message: 'Invalid API token.' }
	}

	// Anonymous: write always challenges; read uses public snapshot when listed.
	if (input.needWrite) return { kind: 'auth_required' }

	const publicResolved = await resolvePublicGitTarget({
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
	if (publicResolved.kind === 'unauthorized') return publicResolved
	return { kind: 'auth_required' }
}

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
	resolved: Awaited<ReturnType<typeof resolveGitHttpProxyTarget>>,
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
 * Authenticated `kody_at_…` and package-bound `kody_gr1.…` credentials (Basic
 * or Bearer) use live HEAD with access-based read/write. Package credentials
 * are bound to a package and re-check the person's live permission on each
 * request. Package pushes move HEAD only (no auto-publish).
 */
export async function handlePublicPackageGitHttpRequest(
	request: Request,
	env: Env,
	waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response | null> {
	const url = new URL(request.url)
	const parsed = parsePublicPackageGitHttpPath(url.pathname)
	if (!parsed) return null

	const rate = await enforcePublicGitRateLimit({ env, request })
	if (!rate.allowed) {
		return rateLimitedResponse(
			rate.retryAfterSeconds ?? publicGitRateLimit.windowSeconds,
		)
	}

	if (parsed.kind === 'receive-pack') {
		if (request.method !== 'POST') {
			return methodNotAllowedResponse('POST')
		}
		const resolved = await resolveGitHttpProxyTarget({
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
		try {
			const { plainRepo } = resolved.target
			if (plainRepo) {
				return await proxyPlainRepoReceivePack({
					env,
					sourceId: plainRepo.sourceId,
					ownerId: plainRepo.ownerId,
					remote: resolved.target.remote,
					request,
					token: resolved.target.tokenPlaintext,
				})
			}
			return await proxyArtifactsReceivePack({
				env,
				target: resolved.target,
				request,
			})
		} catch {
			return gitResultErrorResponse(
				gitReceivePackService,
				'Failed to proxy git-receive-pack to the artifact repository.',
			)
		}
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

		const resolved = await resolveGitHttpProxyTarget({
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

		try {
			return await proxyArtifactsInfoRefs({
				target: resolved.target,
				service:
					service === gitReceivePackService
						? gitReceivePackService
						: gitUploadPackService,
			})
		} catch {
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
		}
	}

	if (parsed.kind === 'upload-pack') {
		if (request.method !== 'POST') {
			return methodNotAllowedResponse('POST')
		}
		const resolved = await resolveGitHttpProxyTarget({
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
		try {
			return await proxyArtifactsUploadPack({
				target: resolved.target,
				request,
			})
		} catch {
			return gitResultErrorResponse(
				gitUploadPackService,
				'Failed to proxy git-upload-pack to the artifact repository.',
			)
		}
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
		const resolved = await resolveGitHttpProxyTarget({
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
}
