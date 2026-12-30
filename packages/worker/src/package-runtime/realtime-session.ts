import { recordOutputUse } from '#worker/jobs/output-use.ts'
import {
	meterNamedWrites,
	withWriteAttribution,
} from '#worker/usage/write-scope.ts'
import { isPackagePreviewRunnable } from '#worker/package-previews/prod-review.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { DurableObject } from 'cloudflare:workers'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppVisitSession } from '@kody-internal/shared/runtime-worker.ts'
import { revokedVisitRecipients } from '#app/auth-session-revocation.ts'
import { isPackageAppFrameRevoked } from '#app/package-app-session.ts'
import {
	checkPackageAppVisitSession,
	type PackageAppVisitAuthorizations,
	type PackageAppVisitSessionStatus,
} from '#app/package-app-visit-authorization.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { buildFacetName } from '#mcp/app-runner-facet-names.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import {
	accountSuspendedErrorCode,
	isAccountSuspendedError,
} from '#worker/account/account-suspension.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { packageRealtimeSessionDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	loadPublishedCredentialNeeds,
	PublishedCredentialNeedsMissingError,
} from '#worker/credentials/credential-needs-closure.ts'
import { loadPackagePreviewArtifact } from '#worker/package-previews/artifact.ts'
import {
	getActivePackagePreview,
	isPackagePreviewStoragePurgeable,
} from '#worker/package-previews/repo.ts'
import { loadPreviewMember } from '#worker/package-previews/origin.ts'
import { readOrgAccessEpoch } from '#worker/authorization/org-access-epoch.ts'
import type { PackagePreviewRuntimeIdentity } from '#worker/package-previews/runtime-identity.ts'
import { resolveInternetVisibleApprovedCommit } from '#worker/app/package-app-internet-visible.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import {
	isComputeOverageLimitError,
	isMonthlySafetyCapError,
} from '#worker/entitlements/errors.ts'
import {
	loadPackageAppRunsAs,
	PackageAppRunsAsUnavailableError,
} from './package-app-authority.ts'
import {
	buildPackageAppWorker,
	createPackageAppCallerContext,
	resolvePackageAppWorkerPublicInput,
} from './package-app.ts'
import {
	endPackageAppVisit,
	endPackageAppVisits,
	type PackageAppRequestVisit,
} from './package-app-visit-ticket.ts'
import type { RunStartedBy } from '#worker/run-records/run-started-by.ts'
import { isWebSocketUpgradeRequest } from '#worker/package-runtime/websocket-upgrade.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const includeUsedUpCloseReason = 'include-used-up'
const monthlySafetyCapCloseReason = 'monthly-safety-cap'

// Pre-per-socket layout: one record holding the binding and every session.
const legacySessionStateStorageKey = 'package-realtime-state'
const bindingStorageKey = 'package-realtime-binding'
const sessionStoragePrefix = 'session-state:'
const sessionTagPrefix = 'session:'
const facetTagPrefix = 'facet:'
const publicSocketTag = 'public'
const ipTagPrefix = 'ip:'
// Refresh source-version lookups periodically so long-lived sessions can pick up
// publishes without paying a D1 round trip on every websocket event.
const packageAppWorkerCacheKeyRefreshMs = 5_000

/**
 * Platform caps on public sockets: ones opened through the app's
 * `kody.app.realtime.anonymous` opt-in by visitors who are not signed in to
 * the owning org. Org members keep the uncapped behavior.
 */
export const anonymousRealtimeLimits = {
	socketsPerApp: 2_000,
	socketsPerIp: 20,
	connectsPerIpPerMinute: 30,
	maxSessionMs: 24 * 60 * 60 * 1000,
	/** Inbound frames and each emit / broadcast delivered to a public socket. */
	maxPayloadBytes: 64 * 1024,
	/** Soft cap: broadcasts over it skip public sockets, members still get them. */
	broadcastsPerSecond: 20,
	/** Two-way only; a socket over it is closed with 1008. */
	inboundMessagesPerSecond: 10,
	inboundMessageBurst: 20,
} as const

/**
 * How often the access alarm re-authorizes open sockets: public ones against
 * the app's approved commit, member ones against their visit session. This
 * bounds how long a socket outlives revoked access (sign-out closes at once,
 * cookie expiry exactly at expiry).
 */
export const realtimeAccessRecheckMs = 60 * 1000
/**
 * How long one org `access_epoch` read gates deliveries to member sockets.
 * Membership, role, team, and grant writes bump the epoch, so a removed
 * member stops receiving within this window instead of at the next alarm.
 */
export const memberAccessEpochTtlMs = 1_000

export const realtimeBackpressureLimits = {
	maxOutboundBufferedBytes: 256 * 1024,
	coalesceHighWaterBytes: 64 * 1024,
	maxCoalescedKeysPerSocket: 256,
	coalesceFlushIntervalMs: 25,
	maxCoalescedFlushAttempts: 20,
} as const

const sessionExpiredCloseReason = 'session-expired'
const accessRevokedCloseReason = 'access-revoked'
const signedOutCloseReason = 'signed-out'

/** Text frame the platform answers without waking the app or its hooks. */
export const packageRealtimePingMessage = 'kody:ping'
export const packageRealtimePongMessage = 'kody:pong'

/** Who may open sockets and whether app hooks run for their messages. */
type PackageRealtimeAccess = 'member' | 'receive' | 'two-way'

/** Signed-in Kody user behind a socket; `role` is null outside the org. */
type PackageRealtimeVisitor = {
	userId: string
	username: string
	role: string | null
	/** The agent profile visiting for the person, as on `X-Kody-Visitor`. */
	profile?: { id: string; name: string } | null
}

type PackageRealtimeSocketAttachment = {
	v: 2
	id: string
	facet: string
	connectedAt: string
	access: PackageRealtimeAccess
	visitor: PackageRealtimeVisitor | null
	/** Commit the owner approved for public visitors when the socket opened. */
	approvedCommit: string | null
	/** Member sockets only: the session to re-authorize while it is open. */
	visitSession?: RuntimePackageAppVisitSession | null
	/** Member sockets only: org `access_epoch` access was last verified at. */
	accessEpoch?: number
}

type PersistedPackageRealtimeSession = PackageRealtimeSocketAttachment & {
	lastSeenAt: string
	topics: Array<string>
}

type StoredPackageRealtimeSessionState = {
	topics: Array<string>
	lastSeenAt: string
}

type PackageRealtimeBindingState = {
	userId: OwnerId
	packageId: string
	kodyId: string
	sourceId: string
	baseUrl: string
	preview?: PackagePreviewRuntimeIdentity & { origin: string }
}

type PackageRealtimeState = {
	binding: PackageRealtimeBindingState | null
	sessions: Record<string, PersistedPackageRealtimeSession>
}

type PackageRealtimeSessionRecord = {
	id: string
	facet: string
	topics: Array<string>
	connectedAt: string
	lastSeenAt: string
	/** True when the visitor is not signed in to Kody at all. */
	anonymous: boolean
	visitor: PackageRealtimeVisitor | null
}

type PackageRealtimeSessionOutput = {
	session_id: string
	facet: string
	topics: Array<string>
	connected_at: string
	last_seen_at: string
	anonymous: boolean
	visitor: PackageRealtimeVisitor | null
}

export type PackageRealtimeEmitResult = {
	delivered: boolean
	reason?: string
}

export type PackageRealtimeBroadcastResult = {
	deliveredCount: number
	sessionIds: Array<string>
	/** Public sockets skipped by the payload or broadcast-rate cap. */
	limitedCount?: number
}

export type PackageRealtimeListResult = {
	sessions: Array<PackageRealtimeSessionOutput>
}

type PackageRealtimeEventRequestInfo = {
	url: string
	method: string
	headers: Record<string, string>
}

type PackageRealtimeIncomingMessage =
	| {
			kind: 'text'
			text: string
			json: unknown | null
	  }
	| {
			kind: 'binary'
			text: string | null
			json: unknown | null
	  }

type PackageRealtimeAction =
	| {
			type: 'send'
			data: unknown
			coalesceKey?: string | null
	  }
	| {
			type: 'subscribe'
			topic: string
	  }
	| {
			type: 'unsubscribe'
			topic: string
	  }
	| {
			type: 'emit'
			sessionId: string
			data: unknown
			coalesceKey?: string | null
	  }
	| {
			type: 'broadcast'
			data: unknown
			topic?: string | null
			facet?: string | null
			coalesceKey?: string | null
	  }
	| {
			type: 'close'
			code?: number | null
			reason?: string | null
	  }

type PackageRealtimeHookResult =
	| {
			actions?: Array<PackageRealtimeAction> | null
	  }
	| Array<PackageRealtimeAction>
	| null
	| undefined

type PackageRealtimeHookInput = {
	event: 'connect' | 'message' | 'disconnect'
	facet: string
	/**
	 * The signed-in Kody user behind the socket, or null for an anonymous
	 * visitor, matching `X-Kody-Visitor` on HTTP requests.
	 */
	visitor: PackageRealtimeVisitor | null
	session: PackageRealtimeSessionRecord
	request?: PackageRealtimeEventRequestInfo | null
	message?: PackageRealtimeIncomingMessage | null
	close?: {
		code: number
		reason: string
		wasClean: boolean
	} | null
}

type PackageRealtimeHookContext = {
	userId: OwnerId
	packageId: string
	kodyId: string
	baseUrl: string
	__kodyMintVisit?: () => Promise<string | null>
	__kodyRunStartedBy?: RunStartedBy | null
}

type PackageRealtimeConnectPayload = {
	binding: PackageRealtimeBindingState
	facet?: string | null
	request: PackageRealtimeEventRequestInfo
	/** Defaults to `member`. */
	access?: PackageRealtimeAccess
	visitor?: PackageRealtimeVisitor | null
	/** Public access only; required for `receive` and `two-way`. */
	approvedCommit?: string | null
	/** Public access only: hashed client IP for the per-IP caps. */
	ipHash?: string | null
	/** Member access only, and required for it. */
	visitSession?: RuntimePackageAppVisitSession | null
}

export type PackageRealtimeConnectOptions = Pick<
	PackageRealtimeConnectPayload,
	'access' | 'visitor' | 'approvedCommit' | 'ipHash' | 'visitSession'
>

type PackageRealtimeEndVisitPayload = Pick<
	RuntimePackageAppVisitSession,
	'stableUserId' | 'issuedAt' | 'expiresAt'
>

type PackageRealtimeEmitPayload = {
	binding: PackageRealtimeBindingState
	sessionId: string
	data: unknown
	coalesceKey?: string | null
}

type PackageRealtimeBroadcastPayload = {
	binding: PackageRealtimeBindingState
	data: unknown
	topic?: string | null
	facet?: string | null
	coalesceKey?: string | null
}

type PendingRealtimeMessages = {
	messages: Map<string, string>
	bytes: number
	attempts: number
	cancel: () => void
}

type PackageRealtimeListPayload = {
	binding: PackageRealtimeBindingState
	facet?: string | null
	topic?: string | null
}

function createInitialState(): PackageRealtimeState {
	return {
		binding: null,
		sessions: {},
	}
}

function sessionTag(sessionId: string) {
	return `${sessionTagPrefix}${sessionId}`
}

function sessionStorageKey(sessionId: string) {
	return `${sessionStoragePrefix}${sessionId}`
}

function ipTag(ipHash: string) {
	return `${ipTagPrefix}${ipHash}`
}

function isPublicAccess(access: PackageRealtimeAccess | undefined) {
	return access === 'receive' || access === 'two-way'
}

function visitSessionExpired(
	session: PersistedPackageRealtimeSession,
	now = Date.now(),
) {
	if (isPublicAccess(session.access)) return false
	return !session.visitSession || session.visitSession.expiresAt <= now
}

async function frameHookAccess(env: Env, visit: RuntimePackageAppVisitSession) {
	if (visit.expiresAt <= Date.now()) return 'ended'
	try {
		return (await isPackageAppFrameRevoked(env, visit)) ? 'ended' : 'live'
	} catch (error) {
		console.warn('package-realtime-frame-check-failed', error)
		return 'unavailable'
	}
}

function readSocketAttachment(
	value: unknown,
): PackageRealtimeSocketAttachment | null {
	if (!value || typeof value !== 'object') return null
	const attachment = value as Partial<PackageRealtimeSocketAttachment>
	if (attachment.v !== 2 || typeof attachment.id !== 'string') return null
	return attachment as PackageRealtimeSocketAttachment
}

const utf8Encoder = new TextEncoder()

function payloadByteLength(message: string | ArrayBuffer) {
	if (typeof message !== 'string') return message.byteLength
	// UTF-8 needs at most 3 bytes per UTF-16 code unit.
	if (message.length * 3 <= anonymousRealtimeLimits.maxPayloadBytes) {
		return message.length
	}
	return utf8Encoder.encode(message).byteLength
}

/** Token bucket in memory; it resets when the object is evicted. */
class RateBucket {
	private readonly ratePerSecond: number
	private readonly burst: number
	private tokens: number
	private updatedAt = Date.now()
	constructor(ratePerSecond: number, burst: number) {
		this.ratePerSecond = ratePerSecond
		this.burst = burst
		this.tokens = burst
	}
	take() {
		const now = Date.now()
		this.tokens = Math.min(
			this.burst,
			this.tokens + ((now - this.updatedAt) / 1000) * this.ratePerSecond,
		)
		this.updatedAt = now
		if (this.tokens < 1) return false
		this.tokens -= 1
		return true
	}
}

function facetTag(facet: string) {
	return `${facetTagPrefix}${facet}`
}

function pickString(...values: Array<unknown>) {
	for (const value of values) {
		if (typeof value === 'string' && value.trim().length > 0) {
			return value.trim()
		}
	}
	return null
}

function toPlainHeaders(headers: Headers) {
	return Object.fromEntries(headers.entries())
}

// workerd sends a `fetch` carrying `Upgrade: websocket` as a WebSocket
// handshake and drops the request body, so the connect payload travels in a
// header instead.
const packageRealtimeConnectHeaderName = 'X-Kody-Realtime-Connect'

function isSendableCloseCode(code: number): boolean {
	if (!Number.isInteger(code)) return false
	if (code === 1004 || code === 1005 || code === 1006 || code === 1015) {
		return false
	}
	return (code >= 1000 && code <= 1014) || (code >= 3000 && code <= 4999)
}

function closeSocket(socket: WebSocket, code: number, reason: string) {
	try {
		socket.close(code, reason)
	} catch {
		// Ignore sockets that are already closing.
	}
}

function echoCloseFrame(socket: WebSocket, code: number, reason: string) {
	try {
		if (isSendableCloseCode(code)) {
			socket.close(code, reason)
		} else {
			socket.close()
		}
	} catch {
		try {
			socket.close()
		} catch {
			// Ignore sockets that are already closing or closed.
		}
	}
}

function outboundByteLength(message: string | undefined) {
	return typeof message === 'string' ? payloadByteLength(message) : 0
}

function coalescedEntryByteLength(key: string, message: string) {
	return (
		utf8Encoder.encode(key).byteLength + utf8Encoder.encode(message).byteLength
	)
}

function serializeOutboundMessage(value: unknown) {
	if (typeof value === 'string') {
		return value
	}
	return JSON.stringify(value)
}

function decodeInboundMessage(
	message: string | ArrayBuffer,
): PackageRealtimeIncomingMessage {
	if (typeof message === 'string') {
		try {
			return {
				kind: 'text',
				text: message,
				json: JSON.parse(message),
			}
		} catch {
			return {
				kind: 'text',
				text: message,
				json: null,
			}
		}
	}
	const text = (() => {
		try {
			return new TextDecoder().decode(message)
		} catch {
			return null
		}
	})()
	if (text == null) {
		return {
			kind: 'binary',
			text: null,
			json: null,
		}
	}
	try {
		return {
			kind: 'binary',
			text,
			json: JSON.parse(text),
		}
	} catch {
		return {
			kind: 'binary',
			text,
			json: null,
		}
	}
}

function normalizeHookActions(result: PackageRealtimeHookResult) {
	if (Array.isArray(result)) {
		return result
	}
	if (!result || typeof result !== 'object') {
		return []
	}
	return Array.isArray(result.actions) ? result.actions : []
}

function createSessionRecord(
	session: PersistedPackageRealtimeSession,
): PackageRealtimeSessionRecord {
	return {
		id: session.id,
		facet: session.facet,
		topics: [...session.topics],
		connectedAt: session.connectedAt,
		lastSeenAt: session.lastSeenAt,
		anonymous: isPublicAccess(session.access) && session.visitor === null,
		visitor: session.visitor,
	}
}

function createSessionOutput(
	session: PersistedPackageRealtimeSession,
): PackageRealtimeSessionOutput {
	return {
		session_id: session.id,
		facet: session.facet,
		topics: [...session.topics],
		connected_at: session.connectedAt,
		last_seen_at: session.lastSeenAt,
		anonymous: isPublicAccess(session.access) && session.visitor === null,
		visitor: session.visitor,
	}
}

class PackageRealtimePinMismatchError extends Error {
	constructor() {
		super(
			'The running app version is not the one approved for public visitors.',
		)
		this.name = 'PackageRealtimePinMismatchError'
	}
}

function createPackageAppWorkerBindingIdentity(
	binding: PackageRealtimeBindingState,
) {
	return JSON.stringify([
		binding.userId,
		binding.packageId,
		binding.sourceId,
		binding.baseUrl,
		binding.preview,
	])
}

export async function resolvePackageAppWorkerBuildInput(input: {
	env: Env
	binding: PackageRealtimeBindingState
}): Promise<Omit<Parameters<typeof buildPackageAppWorker>[0], 'env'>> {
	if (input.binding.preview) {
		const { binding, env } = input
		const sealed = await loadPackagePreviewArtifact({
			env,
			id: binding.preview!.id,
		})
		const saved = await getSavedPackageById(env.APP_DB, {
			userId: binding.userId,
			packageId: binding.packageId,
		})
		if (
			!sealed ||
			!saved ||
			sealed.row.org_id !== binding.userId ||
			sealed.preview.artifactDigest !== binding.preview!.artifactDigest ||
			sealed.row.source_package_id !== binding.packageId ||
			sealed.row.source_id !== saved.sourceId
		)
			throw new Error('Preview runtime is unavailable.')
		return {
			userId: binding.userId,
			baseUrl: binding.baseUrl,
			preview: sealed.preview,
			savedPackage: {
				...saved,
				publishedCommit: sealed.row.source_commit,
				manifestPath: 'package.json',
				sourceRoot: '',
			},
			runtime: {
				callerContext: createMcpCallerContext({
					baseUrl: binding.baseUrl,
					executionOrigin: 'background',
					source: { kind: 'package-app' },
				}),
				hostedOrigin: binding.preview!.origin,
				mount: 'custom-hostname' as const,
			},
		}
	}
	// What a hook asks Kody to do runs as the app's runs-as person in the org
	// that owns it, the same person its HTTP calls run as: the app worker
	// resolves that person live on each call. With nobody to run as the hook
	// is refused here.
	const runsAs = await loadPackageAppRunsAs({
		env: input.env,
		scope: {
			orgId: input.binding.userId,
			packageId: input.binding.packageId,
		},
	})
	if (runsAs.status !== 'ready') {
		throw new PackageAppRunsAsUnavailableError(runsAs.reason)
	}
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.binding.userId,
		packageId: input.binding.packageId,
	})
	if (!savedPackage || !savedPackage.hasApp) {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
		throw new Error('Saved package app was not found.')
	}
	const packageSource = await loadServingPackageSourceBySourceId({
		env: input.env,
		baseUrl: input.binding.baseUrl,
		userId: input.binding.userId,
		sourceId: input.binding.sourceId,
	})
	const personalOrg = await isPersonalOrg(
		input.env.APP_DB,
		input.binding.userId,
	)
	const needsAnonymousCredentialVisit =
		!personalOrg &&
		(await loadPublishedCredentialNeeds({
			env: input.env,
			userId: input.binding.userId,
			sourceId: savedPackage.sourceId,
			source: packageSource.source,
			manifest: packageSource.manifest,
			packageAppCache: true,
		}).then(
			(needs) => needs.length > 0,
			(error: unknown) => {
				if (error instanceof PublishedCredentialNeedsMissingError) return true
				throw error
			},
		))
	const callerContext = createMcpCallerContext({
		baseUrl: input.binding.baseUrl,
		executionOrigin: 'background',
		// The visit a hook carries names a person only in a personal org, where
		// the owner is the one person the app has. A team-org hook serves every
		// socket, so it carries no visitor: naming the runs-as person would hand
		// their identity, storage and consent to whoever sent the frame.
		...(personalOrg
			? {
					user: {
						userId: runsAs.personId,
						email: runsAs.email,
						username: runsAs.username,
						displayName: runsAs.displayName,
					},
					orgBinding: {
						org: { id: input.binding.userId, slug: runsAs.request.org.slug },
						role: runsAs.role,
					},
				}
			: { user: null }),
		storageContext: {
			sessionId: null,
			appId: input.binding.packageId,
			packageId: input.binding.packageId,
			storageId: input.binding.packageId,
		},
		repoContext: null,
		source: { kind: 'package-app' },
	})
	return {
		baseUrl: input.binding.baseUrl,
		userId: input.binding.userId,
		savedPackage: {
			id: savedPackage.id,
			kodyId: savedPackage.kodyId,
			name: savedPackage.name,
			sourceId: savedPackage.sourceId,
			publishedCommit: packageSource.source.published_commit,
			manifestPath: packageSource.source.manifest_path,
			sourceRoot: packageSource.source.source_root,
		},
		manifest: packageSource.manifest,
		sourceFiles: packageSource.files,
		runtime: {
			callerContext,
			needsAnonymousCredentialVisit,
			// With no visitor the visit has no org of its own, so name the
			// owning org for what the hook reads about its publisher.
			...(personalOrg || !runsAs.request.org.slug
				? {}
				: { servingUsername: runsAs.request.org.slug }),
		},
	}
}

/**
 * The approved internet-visible commit when it is also the serving commit,
 * else null. Same rule as `refuseUnapprovedAnonymousServe`.
 */
async function resolvePublicRealtimeCommit(input: {
	env: Env
	binding: PackageRealtimeBindingState
}) {
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.binding.userId,
		packageId: input.binding.packageId,
	})
	if (!savedPackage) return null
	const [approvedCommit, source] = await Promise.all([
		resolveInternetVisibleApprovedCommit({
			env: input.env,
			lookup: { savedPackage, retired: false },
		}),
		getEntitySourceById(input.env.APP_DB, savedPackage.sourceId),
	])
	if (
		!approvedCommit ||
		!source ||
		servingCommitForSource(source) !== approvedCommit
	) {
		return null
	}
	return approvedCommit
}

export async function resolvePackageAppWorkerCacheKey(input: {
	env: Pick<Env, 'APP_DB'>
	binding: PackageRealtimeBindingState
}) {
	if (input.binding.preview)
		return createPackageAppWorkerBindingIdentity(input.binding)
	// The build input carries the runs-as person, their role and whether the
	// org is personal (a personal-org hook carries its owner as the visitor),
	// so a change to any of them rebuilds it. With nobody to run as, the hook is refused the
	// way the app's HTTP calls are.
	const [source, personalOrg, runsAs] = await Promise.all([
		getEntitySourceById(input.env.APP_DB, input.binding.sourceId),
		isPersonalOrg(input.env.APP_DB, input.binding.userId),
		loadPackageAppRunsAs({
			env: input.env,
			scope: {
				orgId: input.binding.userId,
				packageId: input.binding.packageId,
			},
		}),
	])
	if (!source || source.user_id !== input.binding.userId) {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
		throw new Error('Saved package source was not found.')
	}
	if (runsAs.status !== 'ready') {
		throw new PackageAppRunsAsUnavailableError(runsAs.reason)
	}
	return JSON.stringify([
		personalOrg,
		runsAs.personId,
		runsAs.role,
		input.binding.userId,
		input.binding.packageId,
		input.binding.sourceId,
		input.binding.baseUrl,
		servingCommitForSource(source),
	])
}

type LegacyPersistedPackageRealtimeSession = {
	id: string
	facet: string
	connectedAt: string
	lastSeenAt: string
	topics: Array<string>
}

type LegacyPackageRealtimeState = {
	binding?: PackageRealtimeBindingState | null
	sessions?: Record<string, LegacyPersistedPackageRealtimeSession>
}

const maxPublicFacetLength = 128
// DurableObjectStorage.delete accepts at most 128 keys per call.
const storageDeleteBatchSize = 128
const connectWindowMs = 60_000
const maxTrackedConnectIps = 10_000

function publicConnectRefusal(message: string, retryAfterSeconds?: number) {
	return new Response(message, {
		status: 429,
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'no-store',
			...(retryAfterSeconds
				? { 'Retry-After': String(retryAfterSeconds) }
				: {}),
		},
	})
}

export class PackageRealtimeSession extends DurableObject<Env> {
	private stateSnapshot: PackageRealtimeState = createInitialState()
	private sessionIds = new WeakMap<WebSocket, string | null>()
	// Session ids with a `session-state:` record in storage.
	private persistedSessionIds = new Set<string>()
	private inboundBuckets = new WeakMap<WebSocket, RateBucket>()
	private broadcastBucket = new RateBucket(
		anonymousRealtimeLimits.broadcastsPerSecond,
		anonymousRealtimeLimits.broadcastsPerSecond,
	)
	private connectsByIp = new Map<string, Array<number>>()
	private accessEpochLookup: {
		epoch: Promise<number | null>
		expiresAt: number
	} | null = null
	// In-flight delivery-time member checks, shared per visit session and epoch.
	private memberVisitChecks: {
		epoch: number | null
		checks: Map<string, Promise<PackageAppVisitSessionStatus | null>>
	} | null = null
	private publicAccessLookup: {
		commit: Promise<string | null>
		expiresAt: number
	} | null = null
	private cachedAppWorkerKey: string | null = null
	private cachedAppWorkerKeyLookup: {
		bindingIdentity: string
		cacheKey: Promise<string>
		expiresAt: number
	} | null = null
	// Caches only the build *input* (D1 rows + source files + caller context).
	// The worker stub itself is request-bound and must be re-acquired per
	// event via buildPackageAppWorker, which reuses cached worker options and
	// warm loader isolates internally.
	private cachedAppWorkerBuildInputPromise: Promise<
		Awaited<ReturnType<typeof resolvePackageAppWorkerBuildInput>>
	> | null = null
	private cachedAppWorkerPublicInput: {
		lookup: Promise<string>
		publicInput: ReturnType<typeof resolvePackageAppWorkerPublicInput>
	} | null = null
	private readonly pendingRealtimeMessages = new Map<
		string,
		PendingRealtimeMessages
	>()
	private readonly pendingVisitEnds = new Set<string>()
	private pendingVisitEndFlush: Promise<void> | null = null

	constructor(original: DurableObjectState, env: Env) {
		super(original, env)
		this.ctx = meterNamedWrites(this.ctx, env, 'PackageRealtimeSession')
		// Answered by the runtime without waking the object, so idle public
		// sockets can keep their connection alive for free.
		this.ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair(
				packageRealtimePingMessage,
				packageRealtimePongMessage,
			),
		)
		this.ctx.blockConcurrencyWhile(async () => {
			await this.restoreState()
		})
	}

	private async restoreState() {
		const [binding, legacy, stored] = await Promise.all([
			this.ctx.storage.get<PackageRealtimeBindingState>(bindingStorageKey),
			this.ctx.storage.get<LegacyPackageRealtimeState>(
				legacySessionStateStorageKey,
			),
			this.ctx.storage.list<StoredPackageRealtimeSessionState>({
				prefix: sessionStoragePrefix,
			}),
		])
		this.stateSnapshot = {
			binding: binding ?? legacy?.binding ?? null,
			sessions: {},
		}
		const legacySessions = legacy?.sessions ?? {}
		for (const ws of this.ctx.getWebSockets()) {
			let raw: unknown = null
			try {
				raw = ws.deserializeAttachment()
			} catch {
				// Ignore missing attachment support.
			}
			let attachment = readSocketAttachment(raw)
			if (!attachment && typeof raw === 'string') {
				const legacySession = legacySessions[raw.trim()]
				if (legacySession) {
					attachment = {
						v: 2,
						id: legacySession.id,
						facet: legacySession.facet,
						connectedAt: legacySession.connectedAt,
						access: 'member',
						visitor: null,
						approvedCommit: null,
					}
				}
			}
			if (!attachment) continue
			const persisted =
				stored.get(sessionStorageKey(attachment.id)) ??
				legacySessions[attachment.id]
			this.stateSnapshot.sessions[attachment.id] = {
				...attachment,
				topics: [...(persisted?.topics ?? [])],
				lastSeenAt: persisted?.lastSeenAt ?? attachment.connectedAt,
			}
			this.sessionIds.set(ws, attachment.id)
		}
		const staleKeys: Array<string> = []
		for (const key of stored.keys()) {
			const sessionId = key.slice(sessionStoragePrefix.length)
			if (this.stateSnapshot.sessions[sessionId]) {
				this.persistedSessionIds.add(sessionId)
			} else {
				staleKeys.push(key)
			}
		}
		if (legacy) {
			if (!binding && this.stateSnapshot.binding) {
				await this.ctx.storage.put(
					bindingStorageKey,
					this.stateSnapshot.binding,
				)
			}
			for (const session of Object.values(this.stateSnapshot.sessions)) {
				if (
					!this.persistedSessionIds.has(session.id) &&
					session.topics.length
				) {
					await this.persistSession(session)
				}
			}
			staleKeys.push(legacySessionStateStorageKey)
		}
		for (let i = 0; i < staleKeys.length; i += storageDeleteBatchSize) {
			await this.ctx.storage.delete(
				staleKeys.slice(i, i + storageDeleteBatchSize),
			)
		}
	}

	/** One small record per socket, written only when its topics change. */
	private async persistSession(session: PersistedPackageRealtimeSession) {
		await this.ctx.storage.put<StoredPackageRealtimeSessionState>(
			sessionStorageKey(session.id),
			{ topics: [...session.topics], lastSeenAt: session.lastSeenAt },
		)
		this.persistedSessionIds.add(session.id)
	}

	private async forgetSession(sessionId: string) {
		this.clearPendingRealtimeMessages(sessionId)
		delete this.stateSnapshot.sessions[sessionId]
		if (!this.persistedSessionIds.delete(sessionId)) return
		await this.ctx.storage.delete(sessionStorageKey(sessionId))
	}

	private async purgeSessionState() {
		this.closeAllSockets(1000, 'account-deleted')
		this.stateSnapshot = createInitialState()
		this.persistedSessionIds.clear()
		this.cachedAppWorkerKey = null
		this.cachedAppWorkerKeyLookup = null
		this.cachedAppWorkerBuildInputPromise = null
		this.cachedAppWorkerPublicInput = null
		this.publicAccessLookup = null
		await this.ctx.storage.deleteAll()
		await this.ctx.storage.deleteAlarm()
	}

	async purgePreviewRealtime() {
		const name = this.ctx.id.name
		if (!name?.includes(',"preview:')) return { purged: false }
		const [orgId, packageId] = JSON.parse(name) as [string, string]
		if (
			!packageId.startsWith('preview:') ||
			!(await isPackagePreviewStoragePurgeable({
				db: this.env.APP_DB,
				id: packageId.slice('preview:'.length),
				orgId,
			}))
		)
			return { purged: false }
		this.previewPurged = true
		await this.purgeSessionState()
		return { purged: true }
	}

	private previewPurged = false

	private async initializeBinding(binding: PackageRealtimeBindingState) {
		if (binding.preview) {
			const row = await getActivePackagePreview({
				db: this.env.APP_DB,
				id: binding.preview.id,
			})
			if (
				this.previewPurged ||
				row?.org_id !== binding.userId ||
				row.source_package_id !== binding.packageId ||
				row.source_id !== binding.sourceId ||
				!(await isPackagePreviewRunnable(this.env, row)) ||
				row.artifact_digest !== binding.preview.artifactDigest
			)
				throw new Error('Preview unavailable.')
			const current = this.stateSnapshot.binding?.preview
			if (
				current?.id === binding.preview.id &&
				current.artifactDigest !== binding.preview.artifactDigest
			)
				await this.purgeSessionState()
		}
		if (!this.stateSnapshot.binding) {
			this.stateSnapshot.binding = binding
			await this.ctx.storage.put(bindingStorageKey, binding)
			return
		}
		const existing = this.stateSnapshot.binding
		if (
			existing.userId !== binding.userId ||
			existing.packageId !== binding.packageId ||
			existing.sourceId !== binding.sourceId ||
			existing.preview?.id !== binding.preview?.id ||
			existing.preview?.artifactDigest !== binding.preview?.artifactDigest
		) {
			throw new Error('Realtime session binding mismatch.')
		}
		if (
			existing.baseUrl !== binding.baseUrl ||
			existing.kodyId !== binding.kodyId
		) {
			this.stateSnapshot.binding = {
				...existing,
				baseUrl: binding.baseUrl,
				kodyId: binding.kodyId,
			}
			await this.ctx.storage.put(bindingStorageKey, this.stateSnapshot.binding)
		}
	}

	private async getPackageAppWorker(
		binding: PackageRealtimeBindingState,
		requiredCommit: string | null,
		visitor: PackageRealtimeVisitor | null,
	) {
		const lookup = this.getResolvedPackageAppWorkerCacheKey(binding)
		const cacheKey = await lookup
		if (
			this.cachedAppWorkerKey !== cacheKey ||
			!this.cachedAppWorkerBuildInputPromise
		) {
			this.cachedAppWorkerKey = cacheKey
			this.cachedAppWorkerBuildInputPromise = resolvePackageAppWorkerBuildInput(
				{
					env: this.env,
					binding,
				},
			).catch((error) => {
				if (this.cachedAppWorkerKey === cacheKey) {
					this.cachedAppWorkerKey = null
					this.cachedAppWorkerBuildInputPromise = null
				}
				throw error
			})
		}
		const buildInput = await this.cachedAppWorkerBuildInputPromise
		// Public sockets run only the commit the owner approved (ADR 0069).
		if (
			requiredCommit !== null &&
			buildInput.savedPackage.publishedCommit !== requiredCommit
		) {
			throw new PackageRealtimePinMismatchError()
		}
		return await buildPackageAppWorker({
			env: this.env,
			...buildInput,
			deferVisit: true,
			publicInput: () => {
				if (this.cachedAppWorkerPublicInput?.lookup === lookup) {
					return this.cachedAppWorkerPublicInput.publicInput
				}
				const publicInput = resolvePackageAppWorkerPublicInput({
					env: this.env,
					...buildInput,
				}).catch((error: unknown) => {
					if (this.cachedAppWorkerPublicInput?.publicInput === publicInput) {
						this.cachedAppWorkerPublicInput = null
					}
					throw error
				})
				if (this.cachedAppWorkerKeyLookup?.cacheKey === lookup) {
					this.cachedAppWorkerPublicInput = { lookup, publicInput }
				}
				return publicInput
			},
			...(buildInput.preview?.target === 'prod' && {
				runtime: {
					...buildInput.runtime,
					callerContext: await createPackageAppCallerContext({
						baseUrl: binding.baseUrl,
						owner: { userId: binding.userId, username: '', email: '' },
						visitor: visitor
							? await loadPreviewMember({
									env: this.env,
									orgId: binding.userId,
									stableUserId: visitor.userId,
									issuedAt: Date.now(),
								})
							: null,
						packageId: binding.packageId,
					}),
				},
			}),
			surface: 'app_realtime',
			waitUntil: (promise) => {
				this.ctx.waitUntil(promise)
			},
		})
	}

	private getResolvedPackageAppWorkerCacheKey(
		binding: PackageRealtimeBindingState,
	) {
		const bindingIdentity = createPackageAppWorkerBindingIdentity(binding)
		const cachedLookup = this.cachedAppWorkerKeyLookup
		const now = Date.now()
		if (
			cachedLookup &&
			cachedLookup.bindingIdentity === bindingIdentity &&
			cachedLookup.expiresAt > now
		) {
			return cachedLookup.cacheKey
		}
		const cacheKey = resolvePackageAppWorkerCacheKey({
			env: this.env,
			binding,
		}).then(
			(key) => {
				lookup.expiresAt = Date.now() + packageAppWorkerCacheKeyRefreshMs
				return key
			},
			(error: unknown) => {
				if (this.cachedAppWorkerKeyLookup === lookup) {
					this.cachedAppWorkerKeyLookup = null
				}
				throw error
			},
		)
		const lookup = {
			bindingIdentity,
			cacheKey,
			expiresAt: Number.POSITIVE_INFINITY,
		}
		this.cachedAppWorkerKeyLookup = lookup
		return cacheKey
	}

	/**
	 * The commit public sockets may run right now: the app's approved
	 * internet-visible commit when it is also the live published commit, the
	 * same rule anonymous HTTP applies. Null when public access is off.
	 */
	private resolvePublicAccessCommit(binding: PackageRealtimeBindingState) {
		const now = Date.now()
		const cached = this.publicAccessLookup
		if (cached && cached.expiresAt > now) return cached.commit
		const commit: Promise<string | null> = resolvePublicRealtimeCommit({
			env: this.env,
			binding,
		}).catch((error: unknown) => {
			if (this.publicAccessLookup?.commit === commit) {
				this.publicAccessLookup = null
			}
			throw error
		})
		this.publicAccessLookup = {
			commit,
			expiresAt: now + packageAppWorkerCacheKeyRefreshMs,
		}
		return commit
	}

	private async publicAccessAllowed(
		binding: PackageRealtimeBindingState,
		session: PersistedPackageRealtimeSession,
	) {
		const commit = await this.resolvePublicAccessCommit(binding)
		return commit !== null && commit === session.approvedCommit
	}

	private stashSession(
		ws: WebSocket,
		attachment: PackageRealtimeSocketAttachment,
	) {
		this.sessionIds.set(ws, attachment.id)
		try {
			ws.serializeAttachment(attachment)
		} catch {
			// Best effort; keep in-memory map for local runtimes without attachments.
		}
	}

	private loadSessionId(ws: WebSocket) {
		if (this.sessionIds.has(ws)) {
			return this.sessionIds.get(ws) ?? null
		}
		let sessionId: string | null = null
		try {
			const attachment: unknown = ws.deserializeAttachment()
			const parsed = readSocketAttachment(attachment)
			if (parsed) {
				sessionId = parsed.id
			} else if (
				typeof attachment === 'string' &&
				attachment.trim().length > 0
			) {
				sessionId = attachment.trim()
			}
		} catch {
			// Ignore missing attachment support.
		}
		this.sessionIds.set(ws, sessionId)
		return sessionId
	}

	private getSocketBySessionId(sessionId: string) {
		return this.ctx.getWebSockets(sessionTag(sessionId))[0] ?? null
	}

	private listSessions(input?: {
		facet?: string | null
		topic?: string | null
	}): Array<PackageRealtimeSessionOutput> {
		const facet = buildFacetName(input?.facet)
		const topic = pickString(input?.topic)
		return Object.values(this.stateSnapshot.sessions)
			.filter((session) => {
				if (input?.facet != null && session.facet !== facet) return false
				if (topic && !session.topics.includes(topic)) return false
				return this.getSocketBySessionId(session.id) != null
			})
			.map(createSessionOutput)
	}

	private clearPendingRealtimeMessages(sessionId: string) {
		const pending = this.pendingRealtimeMessages.get(sessionId)
		if (!pending) return
		this.pendingRealtimeMessages.delete(sessionId)
		pending.cancel()
	}

	private closeSlowConsumer(sessionId: string, socket: WebSocket) {
		this.clearPendingRealtimeMessages(sessionId)
		closeSocket(socket, 1008, 'slow-consumer')
		return { delivered: false, reason: 'slow_consumer' as const }
	}

	private removePendingRealtimeMessage(
		pending: PendingRealtimeMessages,
		key: string,
	) {
		const message = pending.messages.get(key)
		if (message === undefined) return
		pending.messages.delete(key)
		pending.bytes -= coalescedEntryByteLength(key, message)
	}

	private schedulePendingRealtimeFlush(
		sessionId: string,
		pending: PendingRealtimeMessages,
	) {
		this.ctx.waitUntil(
			new Promise<void>((resolve) => {
				const timer = setTimeout(() => {
					pending.cancel = () => {}
					this.ctx.waitUntil(
						this.flushPendingRealtimeMessages(sessionId, pending)
							.catch((error: unknown) => {
								if (this.pendingRealtimeMessages.get(sessionId) === pending) {
									this.clearPendingRealtimeMessages(sessionId)
								}
								console.warn('package-realtime-coalesced-flush-failed', error)
							})
							.finally(resolve),
					)
				}, realtimeBackpressureLimits.coalesceFlushIntervalMs)
				pending.cancel = () => {
					clearTimeout(timer)
					resolve()
				}
			}),
		)
	}

	private async flushPendingRealtimeMessages(
		sessionId: string,
		pending: PendingRealtimeMessages,
	) {
		if (this.pendingRealtimeMessages.get(sessionId) !== pending) return
		const socket = this.getSocketBySessionId(sessionId)
		const session = this.stateSnapshot.sessions[sessionId]
		if (!socket || !session) {
			this.clearPendingRealtimeMessages(sessionId)
			return
		}
		if (visitSessionExpired(session)) {
			this.clearPendingRealtimeMessages(sessionId)
			closeSocket(socket, 1008, sessionExpiredCloseReason)
			return
		}
		pending.attempts++
		const { maxOutboundBufferedBytes, coalesceHighWaterBytes } =
			realtimeBackpressureLimits
		if (socket.bufferedAmount > maxOutboundBufferedBytes) {
			this.closeSlowConsumer(sessionId, socket)
			return
		}
		if (socket.bufferedAmount <= coalesceHighWaterBytes) {
			if ((await this.closeRevokedMembers([sessionId])).has(sessionId)) {
				if (this.pendingRealtimeMessages.get(sessionId) === pending) {
					this.clearPendingRealtimeMessages(sessionId)
				}
				return
			}
			for (const key of Array.from(pending.messages.keys())) {
				if (this.pendingRealtimeMessages.get(sessionId) !== pending) return
				if (socket.bufferedAmount > maxOutboundBufferedBytes) {
					this.closeSlowConsumer(sessionId, socket)
					return
				}
				if (socket.bufferedAmount > coalesceHighWaterBytes) break
				const message = pending.messages.get(key)
				if (message === undefined) continue
				this.removePendingRealtimeMessage(pending, key)
				if (!(await this.sendToSession(sessionId, message)).delivered) break
				pending.attempts = 0
			}
		}
		if (this.pendingRealtimeMessages.get(sessionId) !== pending) return
		if (pending.messages.size === 0) {
			this.clearPendingRealtimeMessages(sessionId)
		} else if (
			pending.attempts >= realtimeBackpressureLimits.maxCoalescedFlushAttempts
		) {
			if (socket.bufferedAmount > coalesceHighWaterBytes) {
				this.closeSlowConsumer(sessionId, socket)
			} else {
				this.clearPendingRealtimeMessages(sessionId)
			}
		} else {
			this.schedulePendingRealtimeFlush(sessionId, pending)
		}
	}

	private async sendToSession(
		sessionId: string,
		message: string,
		coalesceKey?: string | null,
	) {
		const socket = this.getSocketBySessionId(sessionId)
		if (!socket) {
			await this.forgetSession(sessionId)
			return { delivered: false, reason: 'session_not_connected' as const }
		}
		if (
			socket.readyState === WebSocket.CLOSING ||
			socket.readyState === WebSocket.CLOSED
		) {
			this.clearPendingRealtimeMessages(sessionId)
			return { delivered: false, reason: 'session_not_connected' as const }
		}
		const session = this.stateSnapshot.sessions[sessionId]
		if (session && visitSessionExpired(session)) {
			this.clearPendingRealtimeMessages(sessionId)
			closeSocket(socket, 1008, sessionExpiredCloseReason)
			return { delivered: false, reason: 'session_not_connected' as const }
		}
		const {
			maxOutboundBufferedBytes,
			coalesceHighWaterBytes,
			maxCoalescedKeysPerSocket,
		} = realtimeBackpressureLimits
		const bufferedAmount = socket.bufferedAmount
		if (bufferedAmount > maxOutboundBufferedBytes) {
			return this.closeSlowConsumer(sessionId, socket)
		}
		if (typeof coalesceKey === 'string') {
			const existing = this.pendingRealtimeMessages.get(sessionId)
			if (existing) this.removePendingRealtimeMessage(existing, coalesceKey)
			if (bufferedAmount > coalesceHighWaterBytes) {
				const pending = existing ?? {
					messages: new Map<string, string>(),
					bytes: 0,
					attempts: 0,
					cancel: () => {},
				}
				const bytes = coalescedEntryByteLength(coalesceKey, message)
				if (
					pending.messages.size >= maxCoalescedKeysPerSocket ||
					pending.bytes + bytes > maxOutboundBufferedBytes
				) {
					return this.closeSlowConsumer(sessionId, socket)
				}
				pending.messages.set(coalesceKey, message)
				pending.bytes += bytes
				if (!existing) {
					this.pendingRealtimeMessages.set(sessionId, pending)
					this.schedulePendingRealtimeFlush(sessionId, pending)
				}
				return { delivered: false, reason: 'coalesced' as const }
			}
			if (existing?.messages.size === 0)
				this.clearPendingRealtimeMessages(sessionId)
		}
		try {
			socket.send(message)
		} catch {
			await this.forgetSession(sessionId)
			return { delivered: false, reason: 'session_not_connected' as const }
		}
		return { delivered: true as const }
	}

	private async emitToSession(
		sessionId: string,
		data: unknown,
		coalesceKey?: string | null,
	): Promise<PackageRealtimeEmitResult> {
		const message = serializeOutboundMessage(data)
		const session = this.stateSnapshot.sessions[sessionId]
		if (
			session &&
			isPublicAccess(session.access) &&
			outboundByteLength(message) > anonymousRealtimeLimits.maxPayloadBytes
		) {
			return { delivered: false, reason: 'payload_too_large' }
		}
		if ((await this.closeRevokedMembers([sessionId])).has(sessionId)) {
			return { delivered: false, reason: 'session_not_connected' }
		}
		return await this.sendToSession(sessionId, message, coalesceKey)
	}

	private async broadcast(input: {
		facet?: string | null
		topic?: string | null
		data: unknown
		coalesceKey?: string | null
	}): Promise<PackageRealtimeBroadcastResult> {
		const sessions = this.listSessions({
			facet: input.facet,
			topic: input.topic,
		})
		const message = serializeOutboundMessage(input.data)
		const revoked = await this.closeRevokedMembers(
			sessions.map((output) => output.session_id),
		)
		// Decided once per broadcast: every public socket gets it or none do.
		let publicAllowed: boolean | null = null
		let deliveredCount = 0
		let limitedCount = 0
		const sessionIds: Array<string> = []
		for (const output of sessions) {
			if (revoked.has(output.session_id)) continue
			const session = this.stateSnapshot.sessions[output.session_id]
			if (session && isPublicAccess(session.access)) {
				publicAllowed ??=
					outboundByteLength(message) <=
						anonymousRealtimeLimits.maxPayloadBytes &&
					this.broadcastBucket.take()
				if (!publicAllowed) {
					limitedCount += 1
					continue
				}
			}
			const delivered = await this.sendToSession(
				output.session_id,
				message,
				input.coalesceKey,
			)
			if (delivered.delivered) {
				deliveredCount += 1
				sessionIds.push(output.session_id)
			}
		}
		return {
			deliveredCount,
			sessionIds,
			...(limitedCount > 0 ? { limitedCount } : {}),
		}
	}

	private scheduleVisitEnd(nonce: string) {
		this.pendingVisitEnds.add(nonce)
		if (this.pendingVisitEndFlush) return this.pendingVisitEndFlush
		const flush = Promise.resolve().then(async () => {
			try {
				while (this.pendingVisitEnds.size) {
					const nonces = [...this.pendingVisitEnds]
					this.pendingVisitEnds.clear()
					await endPackageAppVisits(this.env.APP_DB, nonces)
				}
			} finally {
				this.pendingVisitEndFlush = null
			}
		})
		this.pendingVisitEndFlush = flush
		this.ctx.waitUntil(flush)
		return flush
	}

	private async resolveRealtimeHookResult(input: {
		binding: PackageRealtimeBindingState
		payload: PackageRealtimeHookInput
		/** Approved commit a public socket's hooks must run at. */
		requiredCommit: string | null
	}) {
		// The build input (including its caller identity) outlives a single
		// event, so re-check suspension per hook; the resolver's short cache
		// keeps this off the D1 hot path.
		if (!input.binding.preview)
			await resolveBackgroundMcpUser(this.env.APP_DB, input.binding.userId)
		const visit: {
			pending?: Promise<PackageAppRequestVisit>
			closed?: boolean
		} = {}
		try {
			const appWorker = await this.getPackageAppWorker(
				input.binding,
				input.requiredCommit,
				input.payload.visitor,
			)
			const createVisit = appWorker.deferredVisit
			const entrypoint = appWorker.stub.getEntrypoint(
				appWorker.entrypointName,
			) as {
				handleRealtimeEvent?: (
					payload: PackageRealtimeHookInput & PackageRealtimeHookContext,
				) => Promise<PackageRealtimeHookResult>
			}
			if (typeof entrypoint.handleRealtimeEvent !== 'function') {
				return []
			}
			if (!input.binding.preview)
				await recordOutputUse(this.env, input.binding.packageId)
			// Count dispatched hooks independently of best-effort CPU tails.
			if (!input.binding.preview && this.env.USAGE_EVENTS) {
				await recordUsage(this.env, {
					userId: input.binding.userId,
					eventType: 'package_app_dispatch',
					packageId: input.binding.packageId,
					surface: 'app_realtime',
					outcome: 'success',
				})
			}
			const result = await entrypoint.handleRealtimeEvent({
				...input.payload,
				userId: input.binding.userId,
				packageId: input.binding.preview
					? `preview:${input.binding.preview.id}`
					: input.binding.packageId,
				kodyId: input.binding.kodyId,
				baseUrl: input.binding.baseUrl,
				__kodyRunStartedBy: appWorker.realtimeStartedBy,
				...(createVisit && {
					__kodyMintVisit: async () => {
						if (visit.closed) throw new Error('Realtime visit is closed.')
						visit.pending ??= createVisit()
						return (await visit.pending).ticket
					},
				}),
			})
			return normalizeHookActions(result)
		} finally {
			visit.closed = true
			if (visit.pending) {
				this.ctx.waitUntil(
					visit.pending.then(
						(result) => {
							if (!result.nonce) return
							if (result.lazy) {
								return endPackageAppVisit(this.env.APP_DB, result.nonce, result)
							}
							this.scheduleVisitEnd(result.nonce)
						},
						(error: unknown) => {
							reportHandledError('package-realtime-visit-mint', error)
						},
					),
				)
			}
		}
	}

	private async applyHookActions(
		sessionId: string,
		actions: Array<PackageRealtimeAction>,
		sessionOverride?: PersistedPackageRealtimeSession | null,
	) {
		const session = sessionOverride ?? this.stateSnapshot.sessions[sessionId]
		if (!session) return
		let shouldPersist = false
		for (const action of actions) {
			if (!action || typeof action !== 'object' || !('type' in action)) continue
			switch (action.type) {
				case 'send':
					await this.emitToSession(sessionId, action.data, action.coalesceKey)
					break
				case 'subscribe': {
					const topic = pickString(action.topic)
					if (!topic || session.topics.includes(topic)) break
					session.topics.push(topic)
					shouldPersist = true
					break
				}
				case 'unsubscribe': {
					const topic = pickString(action.topic)
					if (!topic) break
					const nextTopics = session.topics.filter((value) => value !== topic)
					if (nextTopics.length === session.topics.length) break
					session.topics = nextTopics
					shouldPersist = true
					break
				}
				case 'emit':
					await this.emitToSession(
						action.sessionId,
						action.data,
						action.coalesceKey,
					)
					break
				case 'broadcast':
					await this.broadcast({
						facet: action.facet,
						topic: action.topic,
						data: action.data,
						coalesceKey: action.coalesceKey,
					})
					break
				case 'close': {
					const socket = this.getSocketBySessionId(sessionId)
					if (socket) {
						try {
							socket.close(action.code ?? 1000, action.reason ?? 'closed')
						} catch {
							// Ignore duplicate close attempts on sockets that are already closing.
						}
					}
					break
				}
			}
		}
		if (shouldPersist && this.stateSnapshot.sessions[sessionId]) {
			this.stateSnapshot.sessions[sessionId] = session
			await this.persistSession(session)
		}
	}

	private socketCount(tag: string) {
		return this.ctx.getWebSockets(tag).length
	}

	/** Per-app and per-IP caps, checked before a public socket is accepted. */
	private admitPublicSocket(ipHash: string) {
		if (
			this.socketCount(publicSocketTag) >= anonymousRealtimeLimits.socketsPerApp
		) {
			return publicConnectRefusal(
				'This app has reached its limit of anonymous realtime connections. Try again later.',
				60,
			)
		}
		if (
			this.socketCount(ipTag(ipHash)) >= anonymousRealtimeLimits.socketsPerIp
		) {
			return publicConnectRefusal(
				'Too many realtime connections to this app from your network.',
			)
		}
		const now = Date.now()
		const recent = (this.connectsByIp.get(ipHash) ?? []).filter(
			(at) => now - at < connectWindowMs,
		)
		if (recent.length >= anonymousRealtimeLimits.connectsPerIpPerMinute) {
			this.connectsByIp.set(ipHash, recent)
			return publicConnectRefusal(
				'Too many realtime connection attempts from your network. Try again in a minute.',
				60,
			)
		}
		recent.push(now)
		this.connectsByIp.delete(ipHash)
		this.connectsByIp.set(ipHash, recent)
		if (this.connectsByIp.size > maxTrackedConnectIps) {
			const oldest = this.connectsByIp.keys().next().value
			if (oldest !== undefined) this.connectsByIp.delete(oldest)
		}
		return null
	}

	private sessionForSocket(ws: WebSocket) {
		const sessionId = this.loadSessionId(ws)
		return sessionId ? (this.stateSnapshot.sessions[sessionId] ?? null) : null
	}

	/**
	 * Re-authorize every open socket. A public socket closes past the session
	 * cap or once its approved commit is no longer what the app serves to
	 * public visitors. A member socket closes once its visit session expires
	 * or would be refused by the next HTTP request from the same session.
	 */
	async alarm() {
		const binding = this.stateSnapshot.binding
		if (!binding) return
		const sockets = this.ctx.getWebSockets()
		if (sockets.length === 0) return
		const now = Date.now()
		const visitChecks = new Map<
			string,
			Promise<PackageAppVisitSessionStatus | null>
		>()
		const authorizations: PackageAppVisitAuthorizations = new Map()
		// Read before the checks so a live result is stamped no later than it.
		let accessEpoch: Promise<number | null> | null = null
		let publicCommit: Promise<
			{ ok: true; value: string | null } | { ok: false }
		> | null = null
		for (const ws of sockets) {
			const session = this.sessionForSocket(ws)
			if (!session) continue
			if (!isPublicAccess(session.access)) {
				accessEpoch ??= this.readAccessEpoch(binding, { fresh: true })
				const epoch = await accessEpoch
				const access = await this.memberAccessCheck(
					binding,
					session,
					now,
					visitChecks,
					authorizations,
				)
				if (access.closure) closeSocket(ws, 1008, access.closure)
				else if (access.verified && epoch !== null) {
					this.stampAccessEpoch(ws, session, epoch)
				}
				continue
			}
			if (
				now - Date.parse(session.connectedAt) >=
				anonymousRealtimeLimits.maxSessionMs
			) {
				closeSocket(ws, 1001, 'max-session-duration')
				continue
			}
			publicCommit ??= this.recheckPublicAccessCommit(binding)
			const commit = await publicCommit
			if (commit.ok && commit.value !== session.approvedCommit) {
				closeSocket(ws, 1012, 'app-updated')
			}
		}
		await this.scheduleAccessAlarm()
	}

	private recheckPublicAccessCommit(binding: PackageRealtimeBindingState) {
		this.publicAccessLookup = null
		return this.resolvePublicAccessCommit(binding).then(
			(value) => ({ ok: true as const, value }),
			(error: unknown) => {
				console.warn('package-realtime-access-recheck-failed', error)
				return { ok: false as const }
			},
		)
	}

	/**
	 * Why a member socket must close (`closure`, null while its visit session
	 * holds) and whether its access was verified. Sockets sharing a session
	 * share one check in `checks`. A failed check keeps the socket open
	 * unverified.
	 */
	private async memberAccessCheck(
		binding: PackageRealtimeBindingState,
		session: PersistedPackageRealtimeSession,
		now: number,
		checks: Map<string, Promise<PackageAppVisitSessionStatus | null>>,
		authorizations?: PackageAppVisitAuthorizations,
	): Promise<{ closure: string | null; verified: boolean }> {
		const visit = session.visitSession
		if (!visit || visitSessionExpired(session, now)) {
			return { closure: sessionExpiredCloseReason, verified: true }
		}
		const key = JSON.stringify(visit)
		let check = checks.get(key)
		if (!check) {
			check = this.checkVisitSession(binding, visit, authorizations).catch(
				(error: unknown) => {
					console.warn('package-realtime-visit-recheck-failed', error)
					return null
				},
			)
			checks.set(key, check)
		}
		const status = await check
		if (status === 'expired') {
			return { closure: sessionExpiredCloseReason, verified: true }
		}
		if (status === 'revoked') {
			return { closure: accessRevokedCloseReason, verified: true }
		}
		return { closure: null, verified: status === 'live' }
	}

	/**
	 * The owner org's `access_epoch`, read at most once per
	 * {@link memberAccessEpochTtlMs} unless `fresh`. Null once the org is gone.
	 */
	private readAccessEpoch(
		binding: PackageRealtimeBindingState,
		options?: { fresh?: boolean },
	) {
		const now = Date.now()
		const cached = this.accessEpochLookup
		if (!options?.fresh && cached && cached.expiresAt > now) {
			return cached.epoch
		}
		const epoch = readOrgAccessEpoch(this.env.APP_DB, binding.userId).catch(
			(error: unknown) => {
				if (this.accessEpochLookup?.epoch === epoch) {
					this.accessEpochLookup = null
				}
				console.warn('package-realtime-access-epoch-failed', error)
				return null
			},
		)
		this.accessEpochLookup = { epoch, expiresAt: now + memberAccessEpochTtlMs }
		return epoch
	}

	/**
	 * Close the member sockets among `sessionIds` that lost access, and
	 * return their ids. The org epoch covers membership and grants. An
	 * account change ends the embedded visit without changing that epoch.
	 */
	private async closeRevokedMembers(sessionIds: ReadonlyArray<string>) {
		const revoked = new Set<string>()
		const binding = this.stateSnapshot.binding
		if (!binding) return revoked
		const members: Array<PersistedPackageRealtimeSession> = []
		for (const sessionId of sessionIds) {
			const session = this.stateSnapshot.sessions[sessionId]
			if (session && !isPublicAccess(session.access)) members.push(session)
		}
		if (members.length === 0) return revoked
		const epoch = await this.readAccessEpoch(binding)
		const stale = members.filter(
			(session) => epoch === null || session.accessEpoch !== epoch,
		)
		if (stale.length) {
			await this.recheckMemberAccess(binding, stale, epoch, revoked)
		}
		// Only share a read within this delivery. An earlier delivery can still
		// be in flight when a switch or sign-out commits.
		const frames = members.flatMap(({ id, visitSession: visit }) =>
			visit?.frame && !revoked.has(id)
				? [{ ...visit.frame, personId: visit.stableUserId, id }]
				: [],
		)
		if (!frames.length) return revoked
		const ended = await revokedVisitRecipients(this.env.APP_DB, frames).catch(
			(error: unknown) => {
				console.warn('package-realtime-frame-check-failed', error)
				return null
			},
		)
		for (const { id } of frames) {
			if (ended && !ended.has(id)) continue
			revoked.add(id)
			this.clearPendingRealtimeMessages(id)
			const socket = this.getSocketBySessionId(id)
			if (!socket) continue
			if (ended) closeSocket(socket, 1008, accessRevokedCloseReason)
			else closeSocket(socket, 1011, 'access-check-failed')
		}
		return revoked
	}

	private async recheckMemberAccess(
		binding: PackageRealtimeBindingState,
		stale: Array<PersistedPackageRealtimeSession>,
		epoch: number | null,
		revoked: Set<string>,
	) {
		const now = Date.now()
		if (this.memberVisitChecks?.epoch !== epoch) {
			this.memberVisitChecks = { epoch, checks: new Map() }
		}
		const { checks } = this.memberVisitChecks
		const used = new Map<
			string,
			Promise<PackageAppVisitSessionStatus | null> | undefined
		>()
		await Promise.all(
			stale.map(async (session) => {
				const key = JSON.stringify(session.visitSession)
				const access = await this.memberAccessCheck(
					binding,
					session,
					now,
					checks,
				)
				used.set(key, checks.get(key))
				const socket = this.getSocketBySessionId(session.id)
				if (access.closure) {
					revoked.add(session.id)
					this.clearPendingRealtimeMessages(session.id)
					if (socket) closeSocket(socket, 1008, access.closure)
				} else if (access.verified && epoch !== null && socket) {
					this.stampAccessEpoch(socket, session, epoch)
				}
			}),
		)
		// Only in-flight checks are shared: a verified socket is stamped, and a
		// failed check is retried on the next delivery.
		for (const [key, check] of used) {
			if (check && checks.get(key) === check) checks.delete(key)
		}
	}

	private stampAccessEpoch(
		ws: WebSocket,
		session: PersistedPackageRealtimeSession,
		epoch: number,
	) {
		if (session.accessEpoch === epoch) return
		session.accessEpoch = epoch
		let attachment: PackageRealtimeSocketAttachment | null = null
		try {
			attachment = readSocketAttachment(ws.deserializeAttachment())
		} catch {
			// Local runtimes without attachments keep the in-memory stamp only.
		}
		if (attachment) this.stashSession(ws, { ...attachment, accessEpoch: epoch })
	}

	private async checkVisitSession(
		binding: PackageRealtimeBindingState,
		session: RuntimePackageAppVisitSession,
		authorizations?: PackageAppVisitAuthorizations,
	): Promise<PackageAppVisitSessionStatus> {
		if (binding.preview) {
			const row = await getActivePackagePreview({
				db: this.env.APP_DB,
				id: binding.preview.id,
			})
			if (
				!row ||
				row.org_id !== binding.userId ||
				row.source_package_id !== binding.packageId ||
				row.source_id !== binding.sourceId ||
				!(await isPackagePreviewRunnable(this.env, row)) ||
				row.artifact_digest !== binding.preview.artifactDigest ||
				session.expiresAt <= Date.now()
			)
				return 'revoked'
			return (await loadPreviewMember({
				env: this.env,
				orgId: row.org_id,
				stableUserId: session.stableUserId,
				issuedAt: session.issuedAt,
			}))
				? 'live'
				: 'revoked'
		}
		return checkPackageAppVisitSession({
			env: this.env,
			session,
			appId: binding.packageId,
			authorizations,
		})
	}

	private async scheduleAccessAlarm() {
		const sockets = this.ctx.getWebSockets()
		if (sockets.length === 0) return
		const now = Date.now()
		let next = now + realtimeAccessRecheckMs
		for (const ws of sockets) {
			const session = this.sessionForSocket(ws)
			if (!session) continue
			next = Math.min(
				next,
				isPublicAccess(session.access)
					? Date.parse(session.connectedAt) +
							anonymousRealtimeLimits.maxSessionMs
					: (session.visitSession?.expiresAt ?? now),
			)
		}
		next = Math.max(next, now + 1_000)
		const current = await this.ctx.storage.getAlarm()
		if (current === null || current > next) {
			await this.ctx.storage.setAlarm(next)
		}
	}

	/** Sign-out: close the sockets opened from one visit session. */
	private endVisitSession(ended: PackageRealtimeEndVisitPayload) {
		let closed = 0
		for (const ws of this.ctx.getWebSockets()) {
			const visit = this.sessionForSocket(ws)?.visitSession
			if (
				visit?.stableUserId === ended.stableUserId &&
				visit.issuedAt === ended.issuedAt &&
				visit.expiresAt === ended.expiresAt
			) {
				closeSocket(ws, 1008, signedOutCloseReason)
				closed += 1
			}
		}
		return closed
	}

	private async handleConnectRequest(payload: PackageRealtimeConnectPayload) {
		await this.initializeBinding(payload.binding)
		const access = payload.access ?? 'member'
		const isPublic = isPublicAccess(access)
		const visitSession = isPublic ? null : (payload.visitSession ?? null)
		if (
			payload.binding.preview &&
			(!visitSession ||
				(await this.checkVisitSession(payload.binding, visitSession)) ===
					'revoked')
		) {
			return new Response('Preview unavailable.', { status: 403 })
		}
		if (!isPublic && !visitSession) {
			return new Response(
				'Member realtime needs the visit session it was opened from.',
				{ status: 403 },
			)
		}
		if (visitSession?.frame) {
			const status = await frameHookAccess(this.env, visitSession)
			if (status !== 'live') {
				return new Response('Visit unavailable.', {
					status: status === 'ended' ? 403 : 503,
				})
			}
		}
		const approvedCommit = isPublic ? (payload.approvedCommit ?? null) : null
		const facet = buildFacetName(payload.facet)
		const ipHash = pickString(payload.ipHash) ?? 'unknown'
		if (isPublic) {
			if (!approvedCommit) {
				return new Response('Public realtime needs an approved commit.', {
					status: 403,
				})
			}
			if (facet.length > maxPublicFacetLength) {
				return new Response('Realtime facet name is too long.', {
					status: 400,
				})
			}
			const refusal = this.admitPublicSocket(ipHash)
			if (refusal) return refusal
		}
		const pair = new WebSocketPair()
		const sockets = Object.values(pair)
		const client = sockets[0]
		const server = sockets[1]
		if (!client || !server) {
			throw new Error('Failed to create WebSocket pair.')
		}
		const sessionId = crypto.randomUUID()
		const now = new Date().toISOString()
		const attachment: PackageRealtimeSocketAttachment = {
			v: 2,
			id: sessionId,
			facet,
			connectedAt: now,
			access,
			visitor: payload.visitor ?? null,
			approvedCommit,
			visitSession,
		}
		const tags = [sessionTag(sessionId), facetTag(facet)]
		if (isPublic) tags.push(publicSocketTag, ipTag(ipHash))
		this.ctx.acceptWebSocket(server, tags)
		this.stashSession(server, attachment)
		const session: PersistedPackageRealtimeSession = {
			...attachment,
			topics: [],
			lastSeenAt: now,
		}
		this.stateSnapshot.sessions[sessionId] = session
		await this.scheduleAccessAlarm()
		// Receive-only sockets never run app code: no connect hook either.
		if (access === 'receive') {
			return new Response(null, { status: 101, webSocket: client })
		}
		try {
			const actions = await this.resolveRealtimeHookResult({
				binding: payload.binding,
				requiredCommit: approvedCommit,
				payload: {
					event: 'connect',
					facet,
					visitor: session.visitor,
					session: createSessionRecord(session),
					request: payload.request,
				},
			})
			await this.applyHookActions(sessionId, actions)
		} catch (error) {
			await this.forgetSession(sessionId)
			if (isAccountSuspendedError(error)) {
				this.closeAllSockets(1008, 'account-suspended')
				return Response.json(
					{ ok: false, error: { code: error.code, message: error.message } },
					{ status: 403 },
				)
			}
			if (isComputeOverageLimitError(error) || isMonthlySafetyCapError(error)) {
				this.closeAllSockets(
					1008,
					isMonthlySafetyCapError(error)
						? monthlySafetyCapCloseReason
						: includeUsedUpCloseReason,
				)
				return Response.json(
					{
						ok: false,
						error: {
							code: error.details.code,
							message: error.message,
							details: error.details,
						},
					},
					{ status: 429 },
				)
			}
			if (error instanceof PackageRealtimePinMismatchError) {
				closeSocket(server, 1012, 'app-updated')
				return new Response(error.message, { status: 403 })
			}
			try {
				server.close(1011, 'connect hook failed')
			} catch {
				// Best effort cleanup for failed upgrade setup.
			}
			throw error
		}
		return new Response(null, {
			status: 101,
			webSocket: client,
		})
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url)
		if (isWebSocketUpgradeRequest(request)) {
			const payload = request.headers.get(packageRealtimeConnectHeaderName)
			if (!payload) {
				return new Response('Missing realtime connect payload.', {
					status: 400,
				})
			}
			const connect = JSON.parse(
				decodeURIComponent(payload),
			) as PackageRealtimeConnectPayload
			return await withWriteAttribution(
				{ actorUserId: connect.visitor?.userId },
				() => this.handleConnectRequest(connect),
			)
		}

		if (request.method === 'POST' && url.pathname.endsWith('/sessions')) {
			const body = (await request.json()) as PackageRealtimeListPayload
			await this.initializeBinding(body.binding)
			return Response.json({
				sessions: this.listSessions({
					facet: body.facet,
					topic: body.topic,
				}),
			})
		}

		if (request.method === 'POST' && url.pathname.endsWith('/emit')) {
			const body = (await request.json()) as PackageRealtimeEmitPayload
			await this.initializeBinding(body.binding)
			if (await this.closeSocketsIfOwnerSuspended(body.binding)) {
				return Response.json({
					delivered: false,
					reason: accountSuspendedErrorCode,
				} satisfies PackageRealtimeEmitResult)
			}
			return Response.json(
				await this.emitToSession(body.sessionId, body.data, body.coalesceKey),
			)
		}

		if (request.method === 'POST' && url.pathname.endsWith('/broadcast')) {
			const body = (await request.json()) as PackageRealtimeBroadcastPayload
			await this.initializeBinding(body.binding)
			if (await this.closeSocketsIfOwnerSuspended(body.binding)) {
				return Response.json({
					deliveredCount: 0,
					sessionIds: [],
				} satisfies PackageRealtimeBroadcastResult)
			}
			return Response.json(
				await this.broadcast({
					facet: body.facet,
					topic: body.topic,
					data: body.data,
					coalesceKey: body.coalesceKey,
				}),
			)
		}

		if (request.method === 'POST' && url.pathname.endsWith('/disconnect')) {
			const body = (await request.json()) as {
				binding: PackageRealtimeBindingState
				sessionId: string
				code?: number | null
				reason?: string | null
			}
			await this.initializeBinding(body.binding)
			const socket = this.getSocketBySessionId(body.sessionId)
			if (socket) {
				try {
					socket.close(body.code ?? 1000, body.reason ?? 'closed')
				} catch {
					// Ignore duplicate close attempts on sockets that are already closing.
				}
			}
			return Response.json({ ok: true })
		}

		if (request.method === 'POST' && url.pathname.endsWith('/end-visit')) {
			const body = (await request.json()) as PackageRealtimeEndVisitPayload
			return Response.json({ closed: this.endVisitSession(body) })
		}

		if (request.method === 'POST' && url.pathname.endsWith('/purge')) {
			const body = (await request.json()) as {
				binding: PackageRealtimeBindingState
			}
			await this.initializeBinding(body.binding)
			await this.purgeSessionState()
			return Response.json({ ok: true })
		}

		return new Response('Not found', { status: 404 })
	}

	private withSocketVisitor(
		ws: WebSocket,
		work: (sessionId: string) => Promise<void>,
	) {
		const sessionId = this.loadSessionId(ws)
		if (!sessionId) return
		const actorUserId = this.stateSnapshot.sessions[sessionId]?.visitor?.userId
		return withWriteAttribution({ actorUserId }, () => work(sessionId))
	}

	webSocketMessage(
		ws: WebSocket,
		message: string | ArrayBuffer,
	): void | Promise<void> {
		return this.handleWebSocketMessage(ws, message)
	}

	webSocketClose(
		ws: WebSocket,
		code: number,
		reason: string,
		wasClean: boolean,
	): void | Promise<void> {
		this.loadSessionId(ws)
		echoCloseFrame(ws, code, reason)
		return this.withSocketVisitor(ws, (id) =>
			this.handleDisconnect(id, {
				code,
				reason,
				wasClean,
			}),
		)
	}

	webSocketError(ws: WebSocket, error: unknown): void | Promise<void> {
		this.loadSessionId(ws)
		closeSocket(ws, 1011, 'error')
		return this.withSocketVisitor(ws, (id) =>
			this.handleDisconnect(id, {
				code: 1011,
				reason:
					error instanceof Error ? error.message : String(error ?? 'error'),
				wasClean: false,
			}),
		)
	}

	private async handleWebSocketMessage(
		ws: WebSocket,
		message: string | ArrayBuffer,
	) {
		return this.withSocketVisitor(ws, (id) =>
			this.processMessage(id, ws, message),
		)
	}

	private async processMessage(
		sessionId: string,
		ws: WebSocket,
		message: string | ArrayBuffer,
	) {
		const session = this.stateSnapshot.sessions[sessionId]
		const binding = this.stateSnapshot.binding
		if (!session || !binding) return
		if (
			binding.preview &&
			(!session.visitSession ||
				(await this.checkVisitSession(binding, session.visitSession)) ===
					'revoked')
		) {
			closeSocket(ws, 1008, accessRevokedCloseReason)
			return
		}
		if (visitSessionExpired(session)) {
			closeSocket(ws, 1008, sessionExpiredCloseReason)
			return
		}
		if ((await this.closeRevokedMembers([sessionId])).has(sessionId)) return
		if (isPublicAccess(session.access)) {
			const refusal = await this.checkPublicInbound(
				ws,
				binding,
				session,
				message,
			)
			if (refusal) {
				closeSocket(ws, refusal.code, refusal.reason)
				return
			}
		}
		session.lastSeenAt = new Date().toISOString()
		let actions: Array<PackageRealtimeAction>
		try {
			actions = await this.resolveRealtimeHookResult({
				binding,
				requiredCommit: session.approvedCommit,
				payload: {
					event: 'message',
					facet: session.facet,
					visitor: session.visitor,
					session: createSessionRecord(session),
					message: decodeInboundMessage(message),
				},
			})
		} catch (error) {
			if (error instanceof PackageRealtimePinMismatchError) {
				closeSocket(ws, 1012, 'app-updated')
				return
			}
			if (isComputeOverageLimitError(error) || isMonthlySafetyCapError(error)) {
				this.closeAllSockets(
					1008,
					isMonthlySafetyCapError(error)
						? monthlySafetyCapCloseReason
						: includeUsedUpCloseReason,
				)
				return
			}
			if (!isAccountSuspendedError(error)) throw error
			this.closeAllSockets(1008, 'account-suspended')
			return
		}
		await this.applyHookActions(sessionId, actions)
	}

	/** Why a public socket's inbound frame closes it, or null to deliver it. */
	private async checkPublicInbound(
		ws: WebSocket,
		binding: PackageRealtimeBindingState,
		session: PersistedPackageRealtimeSession,
		message: string | ArrayBuffer,
	) {
		if (session.access === 'receive') {
			return { code: 1008, reason: 'receive-only' }
		}
		if (
			Date.now() - Date.parse(session.connectedAt) >=
			anonymousRealtimeLimits.maxSessionMs
		) {
			return { code: 1001, reason: 'max-session-duration' }
		}
		if (payloadByteLength(message) > anonymousRealtimeLimits.maxPayloadBytes) {
			return { code: 1009, reason: 'message-too-big' }
		}
		let bucket = this.inboundBuckets.get(ws)
		if (!bucket) {
			bucket = new RateBucket(
				anonymousRealtimeLimits.inboundMessagesPerSecond,
				anonymousRealtimeLimits.inboundMessageBurst,
			)
			this.inboundBuckets.set(ws, bucket)
		}
		if (!bucket.take()) return { code: 1008, reason: 'rate-limited' }
		if (!(await this.publicAccessAllowed(binding, session))) {
			return { code: 1012, reason: 'app-updated' }
		}
		return null
	}

	private async closeSocketsIfOwnerSuspended(
		binding: PackageRealtimeBindingState,
	) {
		const suspended = await resolveBackgroundMcpUser(
			this.env.APP_DB,
			binding.userId,
		).then(
			() => false,
			(error: unknown) => {
				if (isAccountSuspendedError(error)) return true
				// The suspension gate must not fail open when the lookup fails.
				throw error
			},
		)
		if (suspended) this.closeAllSockets(1008, 'account-suspended')
		return suspended
	}

	private closeAllSockets(code: number, reason: string) {
		for (const sessionId of this.pendingRealtimeMessages.keys()) {
			this.clearPendingRealtimeMessages(sessionId)
		}
		for (const socket of this.ctx.getWebSockets()) {
			closeSocket(socket, code, reason)
		}
	}

	private recordSessionUsage(
		binding: PackageRealtimeBindingState,
		session: PersistedPackageRealtimeSession,
	) {
		// Owner-billed like every public-app unit (ADR 0095); no credit debit.
		const visitorUserId = session.visitor?.userId ?? ''
		this.ctx.waitUntil(
			recordUsage(this.env, {
				userId: binding.userId,
				eventType: 'realtime_session',
				entityId: session.id,
				durationMs: Math.max(0, Date.now() - Date.parse(session.connectedAt)),
				outcome: 'success',
				packageId: binding.packageId,
				packageAppVisitorUserId: visitorUserId,
				packageAppVisitorProfileId: session.visitor?.profile?.id,
				actorUserId: visitorUserId,
			}),
		)
	}

	private async handleDisconnect(
		sessionId: string,
		close: {
			code: number
			reason: string
			wasClean: boolean
		},
	) {
		const session = this.stateSnapshot.sessions[sessionId]
		const binding = this.stateSnapshot.binding
		await this.forgetSession(sessionId)
		if (!session || !binding) return
		if (binding.preview) {
			if (
				!session.visitSession ||
				(await this.checkVisitSession(binding, session.visitSession)) ===
					'revoked'
			)
				return
		} else {
			this.recordSessionUsage(binding, session)
		}
		if (session.access === 'receive') return
		// Closing an ended visit must not dispatch another hook as that visitor.
		if (
			session.visitSession?.frame &&
			(await frameHookAccess(this.env, session.visitSession)) !== 'live'
		)
			return
		if (
			isPublicAccess(session.access) &&
			!(await this.publicAccessAllowed(binding, session).catch(
				(error: unknown) => {
					reportHandledError('handle-disconnect-public-access-check', error)
					return false
				},
			))
		) {
			return
		}
		let actions: Array<PackageRealtimeAction>
		try {
			actions = await this.resolveRealtimeHookResult({
				binding,
				requiredCommit: session.approvedCommit,
				payload: {
					event: 'disconnect',
					facet: session.facet,
					visitor: session.visitor,
					session: createSessionRecord(session),
					close,
				},
			})
		} catch (error) {
			if (
				isAccountSuspendedError(error) ||
				isComputeOverageLimitError(error) ||
				isMonthlySafetyCapError(error) ||
				error instanceof PackageRealtimePinMismatchError
			) {
				return
			}
			throw error
		}
		await this.applyHookActions(sessionId, actions, session)
	}
}

type PackageRealtimeSessionRpc = {
	fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
	purgePreviewRealtime: () => Promise<{ purged: boolean }>
}

function getPackageRealtimeNamespace(env: Env) {
	return env.PACKAGE_REALTIME_SESSION
}

function getPackageRealtimeStub(input: {
	env: Env
	userId: OwnerId
	packageId: string
}): PackageRealtimeSessionRpc {
	const namespace = getPackageRealtimeNamespace(input.env)
	if (!namespace) {
		throw new Error('Missing PACKAGE_REALTIME_SESSION binding.')
	}
	const id = namespace.idFromName(
		packageRealtimeSessionDurableObjectName({
			userId: input.userId,
			packageId: input.packageId,
		}),
	)
	return namespace.get(id) as unknown as PackageRealtimeSessionRpc
}

export function purgePackagePreviewRealtime(input: {
	env: Env
	userId: OwnerId
	previewId: string
	timeoutMs: number
}) {
	const stub = getPackageRealtimeStub({
		...input,
		packageId: `preview:${input.previewId}`,
	})
	return withDeadline(
		{ label: 'preview_realtime.purge', timeoutMs: input.timeoutMs },
		() => stub.purgePreviewRealtime(),
	)
}

/**
 * Close the realtime sockets a package-app visit session opened on one app,
 * when that session signs out. Other access changes reach open sockets
 * through the access alarm.
 */
export async function endPackageRealtimeVisitSession(input: {
	env: Env
	userId: OwnerId
	packageId: string
	session: PackageRealtimeEndVisitPayload
}) {
	const response = await withDeadline(
		{
			label: 'package_realtime.end_visit',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		(signal) =>
			getPackageRealtimeStub(input).fetch(
				new Request('https://package-realtime.invalid/session/end-visit', {
					method: 'POST',
					signal,
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						stableUserId: input.session.stableUserId,
						issuedAt: input.session.issuedAt,
						expiresAt: input.session.expiresAt,
					} satisfies PackageRealtimeEndVisitPayload),
				}),
			),
	)
	return (await response.json()) as { closed: number }
}

export function packageRealtimeSessionRpc(input: {
	env: Env
	userId: OwnerId
	packageId: string
	kodyId: string
	sourceId: string
	baseUrl: string
	preview?: PackageRealtimeBindingState['preview']
}) {
	const binding: PackageRealtimeBindingState = {
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
		sourceId: input.sourceId,
		baseUrl: input.baseUrl,
		preview: input.preview,
	}
	const stub = getPackageRealtimeStub({
		...input,
		packageId: input.preview ? `preview:${input.preview.id}` : input.packageId,
	})
	return {
		async connect(
			request: Request,
			facet?: string | null,
			options?: PackageRealtimeConnectOptions,
		) {
			const payload: PackageRealtimeConnectPayload = {
				...options,
				binding,
				facet,
				request: {
					url: request.url,
					method: request.method,
					headers: toPlainHeaders(request.headers),
				},
			}
			// Plain-object headers survive Sentry's Fetcher instrumentation merge.
			// No signal: the deadline covers only the wait for the 101.
			return await withDeadline(
				{
					label: 'package_realtime.connect',
					timeoutMs: outboundTimeoutMs.http,
				},
				() =>
					stub.fetch(request.url, {
						headers: {
							Upgrade: 'websocket',
							[packageRealtimeConnectHeaderName]: encodeURIComponent(
								JSON.stringify(payload),
							),
						},
					}),
			)
		},
		async emit(
			sessionId: string,
			data: unknown,
			coalesceKey?: string | null,
		): Promise<PackageRealtimeEmitResult> {
			const response = await withDeadline(
				{
					label: 'package_realtime.emit',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				(signal) =>
					stub.fetch(
						new Request('https://package-realtime.invalid/session/emit', {
							method: 'POST',
							signal,
							headers: {
								'Content-Type': 'application/json',
							},
							body: JSON.stringify({
								binding,
								sessionId,
								data,
								coalesceKey,
							} satisfies PackageRealtimeEmitPayload),
						}),
					),
			)
			return (await response.json()) as PackageRealtimeEmitResult
		},
		async broadcast(input2: {
			data: unknown
			topic?: string | null
			facet?: string | null
			coalesceKey?: string | null
		}): Promise<PackageRealtimeBroadcastResult> {
			const response = await withDeadline(
				{
					label: 'package_realtime.broadcast',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				(signal) =>
					stub.fetch(
						new Request('https://package-realtime.invalid/session/broadcast', {
							method: 'POST',
							signal,
							headers: {
								'Content-Type': 'application/json',
							},
							body: JSON.stringify({
								binding,
								data: input2.data,
								topic: input2.topic,
								facet: input2.facet,
								coalesceKey: input2.coalesceKey,
							} satisfies PackageRealtimeBroadcastPayload),
						}),
					),
			)
			return (await response.json()) as PackageRealtimeBroadcastResult
		},
		async listSessions(input2?: {
			topic?: string | null
			facet?: string | null
		}): Promise<PackageRealtimeListResult> {
			const response = await withDeadline(
				{
					label: 'package_realtime.list_sessions',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				(signal) =>
					stub.fetch(
						new Request('https://package-realtime.invalid/session/sessions', {
							method: 'POST',
							signal,
							headers: {
								'Content-Type': 'application/json',
							},
							body: JSON.stringify({
								binding,
								topic: input2?.topic,
								facet: input2?.facet,
							} satisfies PackageRealtimeListPayload),
						}),
					),
			)
			return (await response.json()) as PackageRealtimeListResult
		},
		async disconnect(
			sessionId: string,
			input2?: { code?: number; reason?: string },
		) {
			const response = await withDeadline(
				{
					label: 'package_realtime.disconnect',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				(signal) =>
					stub.fetch(
						new Request('https://package-realtime.invalid/session/disconnect', {
							method: 'POST',
							signal,
							headers: {
								'Content-Type': 'application/json',
							},
							body: JSON.stringify({
								binding,
								sessionId,
								code: input2?.code,
								reason: input2?.reason,
							}),
						}),
					),
			)
			return await response.json()
		},
		async purge() {
			const response = await withDeadline(
				{
					label: 'package_realtime.purge',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				(signal) =>
					stub.fetch(
						new Request('https://package-realtime.invalid/session/purge', {
							method: 'POST',
							signal,
							headers: {
								'Content-Type': 'application/json',
							},
							body: JSON.stringify({
								binding,
							}),
						}),
					),
			)
			return (await response.json()) as { ok: true }
		},
	}
}
