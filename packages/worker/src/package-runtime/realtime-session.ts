// effect-edge: PackageRealtimeSession is a Durable Object whose fetch, RPC, WebSocket and alarm handlers must return Promises
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { durableObject } from '@kody-internal/shared/effect/outbound.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { DurableObject } from 'cloudflare:workers'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppVisitSession } from '@kody-internal/shared/runtime-worker.ts'
import {
	checkPackageAppVisitSession,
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
import { resolveInternetVisibleApprovedCommit } from '#worker/app/package-app-internet-visible.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import {
	computeOverageLimitErrorCode,
	isComputeOverageLimitError,
} from '#worker/entitlements/errors.ts'
import {
	loadPackageAppRunsAs,
	PackageAppRunsAsUnavailableError,
} from './package-app-authority.ts'
import { buildPackageAppWorker } from './package-app.ts'
import { endPackageAppVisit } from './package-app-visit-ticket.ts'
import { isWebSocketUpgradeRequest } from '#worker/package-runtime/websocket-upgrade.ts'

const includeUsedUpCloseReason = 'include-used-up'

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

const sessionExpiredCloseReason = 'session-expired'
const accessRevokedCloseReason = 'access-revoked'
const signedOutCloseReason = 'signed-out'

/** Text frame the platform answers without waking the app or its hooks. */
export const packageRealtimePingMessage = 'kody:ping'
export const packageRealtimePongMessage = 'kody:pong'

/** Who may open sockets and whether app hooks run for their messages. */
export type PackageRealtimeAccess = 'member' | 'receive' | 'two-way'

/** Signed-in Kody user behind a socket; `role` is null outside the org. */
export type PackageRealtimeVisitor = {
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
	  }
	| {
			type: 'broadcast'
			data: unknown
			topic?: string | null
			facet?: string | null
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
	__kodyVisitTicket?: string | null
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
}

type PackageRealtimeBroadcastPayload = {
	binding: PackageRealtimeBindingState
	data: unknown
	topic?: string | null
	facet?: string | null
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
	now = DateTime.nowUnsafe().epochMilliseconds,
) {
	if (isPublicAccess(session.access)) return false
	return !session.visitSession || session.visitSession.expiresAt <= now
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
	private updatedAt = DateTime.nowUnsafe().epochMilliseconds
	constructor(ratePerSecond: number, burst: number) {
		this.ratePerSecond = ratePerSecond
		this.burst = burst
		this.tokens = burst
	}
	take() {
		const now = DateTime.nowUnsafe().epochMilliseconds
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

function closeSocket(socket: WebSocket, code: number, reason: string) {
	Option.liftThrowable(() => socket.close(code, reason))()
}

function outboundByteLength(message: string | undefined) {
	return typeof message === 'string' ? payloadByteLength(message) : 0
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
	const parseJson = Option.liftThrowable(JSON.parse)
	if (typeof message === 'string') {
		return {
			kind: 'text',
			text: message,
			json: Option.getOrNull(parseJson(message)),
		}
	}
	const text = Option.getOrNull(
		Option.liftThrowable(() => new TextDecoder().decode(message))(),
	)
	if (text == null) {
		return {
			kind: 'binary',
			text: null,
			json: null,
		}
	}
	return {
		kind: 'binary',
		text,
		json: Option.getOrNull(parseJson(text)),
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
	])
}

export const resolvePackageAppWorkerBuildInput = Effect.fn(
	'realtime-session.resolvePackageAppWorkerBuildInput',
)(function* (input: { env: Env; binding: PackageRealtimeBindingState }) {
	// What a hook asks Kody to do runs as the app's runs-as person in the org
	// that owns it, the same person its HTTP calls run as: the app worker
	// resolves that person live on each call. With nobody to run as the hook
	// is refused here.
	const runsAs = yield* loadPackageAppRunsAs({
		env: input.env,
		scope: {
			orgId: input.binding.userId,
			packageId: input.binding.packageId,
		},
	})
	if (runsAs.status !== 'ready') {
		return yield* Effect.fail(
			new PackageAppRunsAsUnavailableError(runsAs.reason),
		)
	}
	const savedPackage = yield* getSavedPackageById(input.env.APP_DB, {
		userId: input.binding.userId,
		packageId: input.binding.packageId,
	})
	if (!savedPackage || !savedPackage.hasApp) {
		return yield* Effect.fail(new Error('Saved package app was not found.'))
	}
	const packageSource = yield* loadServingPackageSourceBySourceId({
		env: input.env,
		baseUrl: input.binding.baseUrl,
		userId: input.binding.userId,
		sourceId: input.binding.sourceId,
	})
	const personalOrg = yield* isPersonalOrg(
		input.env.APP_DB,
		input.binding.userId,
	)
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
		sourceFiles: packageSource.files,
		runtime: {
			callerContext,
			// With no visitor the visit has no org of its own, so name the
			// owning org for what the hook reads about its publisher.
			...(personalOrg || !runsAs.request.org.slug
				? {}
				: { servingUsername: runsAs.request.org.slug }),
		},
	}
})

/**
 * The approved internet-visible commit when it is also the serving commit,
 * else null. Same rule as `refuseUnapprovedAnonymousServe`.
 */
export const resolvePublicRealtimeCommit = Effect.fn(
	'realtime-session.resolvePublicRealtimeCommit',
)(function* (input: { env: Env; binding: PackageRealtimeBindingState }) {
	const savedPackage = yield* getSavedPackageById(input.env.APP_DB, {
		userId: input.binding.userId,
		packageId: input.binding.packageId,
	})
	if (!savedPackage) return null
	const [approvedCommit, source] = yield* Effect.all(
		[
			resolveInternetVisibleApprovedCommit({
				env: input.env,
				// effect-migration: needs packages/worker/src/app/package-app-internet-visible.ts:PackageAppSlugLookup Awaited<ReturnType> of an Effect fn; should be Effect.Success
				lookup: { savedPackage, retired: false } as unknown as Parameters<
					typeof resolveInternetVisibleApprovedCommit
				>[0]['lookup'],
			}),
			getEntitySourceById(input.env.APP_DB, savedPackage.sourceId),
		],
		{ concurrency: 'unbounded' },
	)
	if (
		!approvedCommit ||
		!source ||
		servingCommitForSource(source) !== approvedCommit
	) {
		return null
	}
	return approvedCommit
})

export const resolvePackageAppWorkerCacheKey = Effect.fn(
	'realtime-session.resolvePackageAppWorkerCacheKey',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	binding: PackageRealtimeBindingState
}) {
	// The build input carries the runs-as person, their role and whether the
	// org is personal (a personal-org hook carries its owner as the visitor),
	// so a change to any of them rebuilds it. With nobody to run as, the hook is refused the
	// way the app's HTTP calls are.
	const [source, personalOrg, runsAs] = yield* Effect.all(
		[
			getEntitySourceById(input.env.APP_DB, input.binding.sourceId),
			isPersonalOrg(input.env.APP_DB, input.binding.userId),
			loadPackageAppRunsAs({
				env: input.env,
				scope: {
					orgId: input.binding.userId,
					packageId: input.binding.packageId,
				},
			}),
		],
		{ concurrency: 'unbounded' },
	)
	if (!source || source.user_id !== input.binding.userId) {
		return yield* Effect.fail(new Error('Saved package source was not found.'))
	}
	if (runsAs.status !== 'ready') {
		return yield* Effect.fail(
			new PackageAppRunsAsUnavailableError(runsAs.reason),
		)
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
})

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
	private publicAccessLookup: {
		commit: Effect.Effect<string | null, unknown>
		expiresAt: number
	} | null = null
	private cachedAppWorkerKey: string | null = null
	private cachedAppWorkerKeyLookup: {
		bindingIdentity: string
		cacheKey: string
		expiresAt: number
	} | null = null
	// Caches only the build *input* (D1 rows + source files + caller context).
	// The worker stub itself is request-bound and must be re-acquired per
	// event via buildPackageAppWorker, which reuses cached worker options and
	// warm loader isolates internally.
	private cachedAppWorkerBuildInputEffect: Effect.Effect<
		Effect.Success<ReturnType<typeof resolvePackageAppWorkerBuildInput>>,
		unknown
	> | null = null

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		// Answered by the runtime without waking the object, so idle public
		// sockets can keep their connection alive for free.
		this.ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair(
				packageRealtimePingMessage,
				packageRealtimePongMessage,
			),
		)
		this.ctx.blockConcurrencyWhile(() => runEdge(this.restoreState()))
	}

	private restoreState() {
		const self = this
		return Effect.gen(function* () {
			const [binding, legacy, stored] = yield* Effect.all(
				[
					durableObject('package_realtime.storage_get_binding', () =>
						self.ctx.storage.get<PackageRealtimeBindingState>(
							bindingStorageKey,
						),
					),
					durableObject('package_realtime.storage_get_legacy', () =>
						self.ctx.storage.get<LegacyPackageRealtimeState>(
							legacySessionStateStorageKey,
						),
					),
					durableObject('package_realtime.storage_list_sessions', () =>
						self.ctx.storage.list<StoredPackageRealtimeSessionState>({
							prefix: sessionStoragePrefix,
						}),
					),
				],
				{ concurrency: 'unbounded' },
			)
			self.stateSnapshot = {
				binding: binding ?? legacy?.binding ?? null,
				sessions: {},
			}
			const legacySessions = legacy?.sessions ?? {}
			for (const ws of self.ctx.getWebSockets()) {
				const raw: unknown = Option.getOrNull(
					Option.liftThrowable(() => ws.deserializeAttachment())(),
				)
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
				self.stateSnapshot.sessions[attachment.id] = {
					...attachment,
					topics: [...(persisted?.topics ?? [])],
					lastSeenAt: persisted?.lastSeenAt ?? attachment.connectedAt,
				}
				self.sessionIds.set(ws, attachment.id)
			}
			const staleKeys: Array<string> = []
			for (const key of stored.keys()) {
				const sessionId = key.slice(sessionStoragePrefix.length)
				if (self.stateSnapshot.sessions[sessionId]) {
					self.persistedSessionIds.add(sessionId)
				} else {
					staleKeys.push(key)
				}
			}
			if (legacy) {
				if (!binding && self.stateSnapshot.binding) {
					yield* durableObject('package_realtime.storage_put', () =>
						self.ctx.storage.put(bindingStorageKey, self.stateSnapshot.binding),
					)
				}
				for (const session of Object.values(self.stateSnapshot.sessions)) {
					if (
						!self.persistedSessionIds.has(session.id) &&
						session.topics.length
					) {
						yield* self.persistSession(session)
					}
				}
				staleKeys.push(legacySessionStateStorageKey)
			}
			for (let i = 0; i < staleKeys.length; i += storageDeleteBatchSize) {
				yield* durableObject('package_realtime.storage_delete', () =>
					self.ctx.storage.delete(
						staleKeys.slice(i, i + storageDeleteBatchSize),
					),
				)
			}
		})
	}

	/** One small record per socket, written only when its topics change. */
	private persistSession(session: PersistedPackageRealtimeSession) {
		const self = this
		return Effect.gen(function* () {
			yield* durableObject('package_realtime.storage_put', () =>
				self.ctx.storage.put<StoredPackageRealtimeSessionState>(
					sessionStorageKey(session.id),
					{ topics: [...session.topics], lastSeenAt: session.lastSeenAt },
				),
			)
			self.persistedSessionIds.add(session.id)
		})
	}

	private forgetSession(sessionId: string) {
		const self = this
		return Effect.gen(function* () {
			delete self.stateSnapshot.sessions[sessionId]
			if (!self.persistedSessionIds.delete(sessionId)) return
			yield* durableObject('package_realtime.storage_delete', () =>
				self.ctx.storage.delete(sessionStorageKey(sessionId)),
			)
		})
	}

	private purgeSessionState() {
		const self = this
		return Effect.gen(function* () {
			self.closeAllSockets(1000, 'account-deleted')
			self.stateSnapshot = createInitialState()
			self.persistedSessionIds.clear()
			self.cachedAppWorkerKey = null
			self.cachedAppWorkerKeyLookup = null
			self.cachedAppWorkerBuildInputEffect = null
			self.publicAccessLookup = null
			yield* durableObject('package_realtime.storage_deleteAll', () =>
				self.ctx.storage.deleteAll(),
			)
		})
	}

	private initializeBinding(binding: PackageRealtimeBindingState) {
		const self = this
		return Effect.gen(function* () {
			if (!self.stateSnapshot.binding) {
				self.stateSnapshot.binding = binding
				yield* durableObject('package_realtime.storage_put', () =>
					self.ctx.storage.put(bindingStorageKey, binding),
				)
				return
			}
			const existing = self.stateSnapshot.binding
			if (
				existing.userId !== binding.userId ||
				existing.packageId !== binding.packageId ||
				existing.sourceId !== binding.sourceId
			) {
				return yield* Effect.fail(
					new Error('Realtime session binding mismatch.'),
				)
			}
			if (
				existing.baseUrl !== binding.baseUrl ||
				existing.kodyId !== binding.kodyId
			) {
				self.stateSnapshot.binding = {
					...existing,
					baseUrl: binding.baseUrl,
					kodyId: binding.kodyId,
				}
				yield* durableObject('package_realtime.storage_put', () =>
					self.ctx.storage.put(bindingStorageKey, self.stateSnapshot.binding),
				)
			}
		})
	}

	private getPackageAppWorker(
		binding: PackageRealtimeBindingState,
		requiredCommit: string | null,
	) {
		const self = this
		return Effect.gen(function* () {
			const cacheKey = yield* self.getResolvedPackageAppWorkerCacheKey(binding)
			if (
				self.cachedAppWorkerKey !== cacheKey ||
				!self.cachedAppWorkerBuildInputEffect
			) {
				self.cachedAppWorkerKey = cacheKey
				Object.assign(self, {
					cachedAppWorkerBuildInputEffect: yield* Effect.cached(
						resolvePackageAppWorkerBuildInput({
							env: self.env,
							binding,
						}).pipe(
							Effect.tapError(() =>
								Effect.sync(() => {
									if (self.cachedAppWorkerKey === cacheKey) {
										self.cachedAppWorkerKey = null
										self.cachedAppWorkerBuildInputEffect = null
									}
								}),
							),
						),
					),
				})
			}
			const buildInputEffect = self.cachedAppWorkerBuildInputEffect
			if (!buildInputEffect) {
				return yield* Effect.fail(
					new Error('Package app worker build input cache was not initialized'),
				)
			}
			const buildInput = yield* buildInputEffect
			// Public sockets run only the commit the owner approved (ADR 0069).
			if (
				requiredCommit !== null &&
				buildInput.savedPackage.publishedCommit !== requiredCommit
			) {
				return yield* Effect.fail(new PackageRealtimePinMismatchError())
			}
			return yield* buildPackageAppWorker({
				env: self.env,
				...buildInput,
				surface: 'app_realtime',
				waitUntil: (promise) => {
					self.ctx.waitUntil(promise)
				},
			})
		})
	}

	private getResolvedPackageAppWorkerCacheKey(
		binding: PackageRealtimeBindingState,
	) {
		const self = this
		return Effect.gen(function* () {
			const bindingIdentity = createPackageAppWorkerBindingIdentity(binding)
			const cachedLookup = self.cachedAppWorkerKeyLookup
			const now = yield* Clock.currentTimeMillis
			if (
				cachedLookup &&
				cachedLookup.bindingIdentity === bindingIdentity &&
				cachedLookup.expiresAt > now
			) {
				return cachedLookup.cacheKey
			}
			const cacheKey = yield* resolvePackageAppWorkerCacheKey({
				env: self.env,
				binding,
			})
			self.cachedAppWorkerKeyLookup = {
				bindingIdentity,
				cacheKey,
				expiresAt: now + packageAppWorkerCacheKeyRefreshMs,
			}
			return cacheKey
		})
	}

	/**
	 * The commit public sockets may run right now: the app's approved
	 * internet-visible commit when it is also the live published commit, the
	 * same rule anonymous HTTP applies. Null when public access is off.
	 */
	private resolvePublicAccessCommit(binding: PackageRealtimeBindingState) {
		const self = this
		return Effect.gen(function* () {
			const now = DateTime.nowUnsafe().epochMilliseconds
			const cached = self.publicAccessLookup
			if (cached && cached.expiresAt > now) return yield* cached.commit
			let lookup:
				| {
						commit: Effect.Effect<string | null, unknown>
						expiresAt: number
				  }
				| null = null
			const commit = yield* Effect.cached(
				resolvePublicRealtimeCommit({ env: self.env, binding }).pipe(
					Effect.tapError(() =>
						Effect.sync(() => {
							if (self.publicAccessLookup === lookup) {
								self.publicAccessLookup = null
							}
						}),
					),
				),
			)
			lookup = {
				commit,
				expiresAt: now + packageAppWorkerCacheKeyRefreshMs,
			}
			self.publicAccessLookup = lookup
			return yield* commit
		})
	}

	private publicAccessAllowed(
		binding: PackageRealtimeBindingState,
		session: PersistedPackageRealtimeSession,
	) {
		const self = this
		return Effect.gen(function* () {
			const commit = yield* self.resolvePublicAccessCommit(binding)
			return commit !== null && commit === session.approvedCommit
		})
	}

	private stashSession(
		ws: WebSocket,
		attachment: PackageRealtimeSocketAttachment,
	) {
		this.sessionIds.set(ws, attachment.id)
		// Best effort; keep in-memory map for local runtimes without attachments.
		Option.liftThrowable(() => ws.serializeAttachment(attachment))()
	}

	private loadSessionId(ws: WebSocket) {
		if (this.sessionIds.has(ws)) {
			return this.sessionIds.get(ws) ?? null
		}
		const attachment = Option.liftThrowable((): unknown =>
			ws.deserializeAttachment(),
		)()
		let sessionId: string | null = null
		if (Option.isSome(attachment)) {
			const parsed = readSocketAttachment(attachment.value)
			if (parsed) {
				sessionId = parsed.id
			} else if (
				typeof attachment.value === 'string' &&
				attachment.value.trim().length > 0
			) {
				sessionId = attachment.value.trim()
			}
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

	private sendToSession(sessionId: string, message: string) {
		const self = this
		return Effect.gen(function* () {
			const socket = self.getSocketBySessionId(sessionId)
			if (!socket) {
				yield* self.forgetSession(sessionId)
				return { delivered: false, reason: 'session_not_connected' as const }
			}
			const session = self.stateSnapshot.sessions[sessionId]
			if (session && visitSessionExpired(session)) {
				closeSocket(socket, 1008, sessionExpiredCloseReason)
				return { delivered: false, reason: 'session_not_connected' as const }
			}
			if (Option.isNone(Option.liftThrowable(() => socket.send(message))())) {
				yield* self.forgetSession(sessionId)
				return { delivered: false, reason: 'session_not_connected' as const }
			}
			return { delivered: true as const }
		})
	}

	private emitToSession(
		sessionId: string,
		data: unknown,
	): Effect.Effect<PackageRealtimeEmitResult, unknown> {
		const self = this
		return Effect.gen(function* () {
			const message = serializeOutboundMessage(data)
			const session = self.stateSnapshot.sessions[sessionId]
			if (
				session &&
				isPublicAccess(session.access) &&
				outboundByteLength(message) > anonymousRealtimeLimits.maxPayloadBytes
			) {
				return { delivered: false, reason: 'payload_too_large' }
			}
			return yield* self.sendToSession(sessionId, message)
		})
	}

	private broadcast(input: {
		facet?: string | null
		topic?: string | null
		data: unknown
	}): Effect.Effect<PackageRealtimeBroadcastResult, unknown> {
		const self = this
		return Effect.gen(function* () {
			const sessions = self.listSessions({
				facet: input.facet,
				topic: input.topic,
			})
			const message = serializeOutboundMessage(input.data)
			// Decided once per broadcast: every public socket gets it or none do.
			let publicAllowed: boolean | null = null
			let deliveredCount = 0
			let limitedCount = 0
			const sessionIds: Array<string> = []
			for (const output of sessions) {
				const session = self.stateSnapshot.sessions[output.session_id]
				if (session && isPublicAccess(session.access)) {
					publicAllowed ??=
						outboundByteLength(message) <=
							anonymousRealtimeLimits.maxPayloadBytes &&
						self.broadcastBucket.take()
					if (!publicAllowed) {
						limitedCount += 1
						continue
					}
				}
				const delivered = yield* self.sendToSession(output.session_id, message)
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
		})
	}

	private resolveRealtimeHookResult(input: {
		binding: PackageRealtimeBindingState
		payload: PackageRealtimeHookInput
		/** Approved commit a public socket's hooks must run at. */
		requiredCommit: string | null
	}) {
		const self = this
		return Effect.gen(function* () {
			// The build input (including its caller identity) outlives a single
			// event, so re-check suspension per hook; the resolver's short cache
			// keeps this off the D1 hot path.
			yield* resolveBackgroundMcpUser(self.env.APP_DB, input.binding.userId)
			let visitNonce: string | null = null
			return yield* Effect.gen(function* () {
				const appWorker = yield* self.getPackageAppWorker(
					input.binding,
					input.requiredCommit,
				)
				visitNonce = appWorker.visit.nonce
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
				const handleRealtimeEvent = entrypoint.handleRealtimeEvent
				const result = yield* durableObject(
					'package_realtime.handleRealtimeEvent',
					() =>
						handleRealtimeEvent({
							...input.payload,
							userId: input.binding.userId,
							packageId: input.binding.packageId,
							kodyId: input.binding.kodyId,
							baseUrl: input.binding.baseUrl,
							__kodyVisitTicket: appWorker.visit.ticket,
						}),
				)
				return normalizeHookActions(result)
			}).pipe(
				Effect.ensuring(Effect.suspend(() => endPackageAppVisit(visitNonce))),
			)
		})
	}

	private applyHookActions(
		sessionId: string,
		actions: Array<PackageRealtimeAction>,
		sessionOverride?: PersistedPackageRealtimeSession | null,
	) {
		const self = this
		return Effect.gen(function* () {
			const session = sessionOverride ?? self.stateSnapshot.sessions[sessionId]
			if (!session) return
			let shouldPersist = false
			for (const action of actions) {
				if (!action || typeof action !== 'object' || !('type' in action))
					continue
				switch (action.type) {
					case 'send':
						yield* self.emitToSession(sessionId, action.data)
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
						yield* self.emitToSession(action.sessionId, action.data)
						break
					case 'broadcast':
						yield* self.broadcast({
							facet: action.facet,
							topic: action.topic,
							data: action.data,
						})
						break
					case 'close': {
						const socket = self.getSocketBySessionId(sessionId)
						if (socket) {
							// Ignore duplicate close attempts on sockets that are already closing.
							Option.liftThrowable(() =>
								socket.close(action.code ?? 1000, action.reason ?? 'closed'),
							)()
						}
						break
					}
				}
			}
			if (shouldPersist && self.stateSnapshot.sessions[sessionId]) {
				self.stateSnapshot.sessions[sessionId] = session
				yield* self.persistSession(session)
			}
		})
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
		const now = DateTime.nowUnsafe().epochMilliseconds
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
	alarm() {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const binding = self.stateSnapshot.binding
				if (!binding) return
				const sockets = self.ctx.getWebSockets()
				if (sockets.length === 0) return
				const now = yield* Clock.currentTimeMillis
				const visitChecks = new Map<
					string,
					PackageAppVisitSessionStatus | null
				>()
				let publicCommit:
					| { ok: true; value: string | null }
					| { ok: false }
					| null = null
				for (const ws of sockets) {
					const session = self.sessionForSocket(ws)
					if (!session) continue
					if (!isPublicAccess(session.access)) {
						const closure = yield* self.memberAccessClosure(
							binding,
							session,
							now,
							visitChecks,
						)
						if (closure) closeSocket(ws, 1008, closure)
						continue
					}
					if (
						now - Date.parse(session.connectedAt) >=
						anonymousRealtimeLimits.maxSessionMs
					) {
						closeSocket(ws, 1001, 'max-session-duration')
						continue
					}
					publicCommit ??= yield* self.recheckPublicAccessCommit(binding)
					const commit = publicCommit
					if (commit.ok && commit.value !== session.approvedCommit) {
						closeSocket(ws, 1012, 'app-updated')
					}
				}
				yield* self.scheduleAccessAlarm()
			}),
		)
	}

	private recheckPublicAccessCommit(binding: PackageRealtimeBindingState) {
		this.publicAccessLookup = null
		return this.resolvePublicAccessCommit(binding).pipe(
			Effect.map((value) => ({ ok: true as const, value })),
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('package-realtime-access-recheck-failed', error)
					return { ok: false as const }
				}),
			),
		)
	}

	/**
	 * Why a member socket must close, or null while its visit session holds.
	 * Sockets sharing a session share one check per alarm. A failed check
	 * keeps the socket open until the next alarm.
	 */
	private memberAccessClosure(
		binding: PackageRealtimeBindingState,
		session: PersistedPackageRealtimeSession,
		now: number,
		checks: Map<string, PackageAppVisitSessionStatus | null>,
	) {
		const self = this
		return Effect.gen(function* () {
			const visit = session.visitSession
			if (!visit || visitSessionExpired(session, now)) {
				return sessionExpiredCloseReason
			}
			const key = JSON.stringify(visit)
			if (!checks.has(key)) {
				checks.set(
					key,
					yield* self.checkVisitSession(binding, visit).pipe(
						Effect.catch((error) =>
							Effect.sync(() => {
								console.warn('package-realtime-visit-recheck-failed', error)
								return null
							}),
						),
					),
				)
			}
			const status = checks.get(key) ?? null
			if (status === 'expired') return sessionExpiredCloseReason
			if (status === 'revoked') return accessRevokedCloseReason
			return null
		})
	}

	private checkVisitSession(
		binding: PackageRealtimeBindingState,
		session: RuntimePackageAppVisitSession,
	) {
		return checkPackageAppVisitSession({
			env: this.env,
			session,
			appId: binding.packageId,
		})
	}

	private scheduleAccessAlarm() {
		const self = this
		return Effect.gen(function* () {
			const sockets = self.ctx.getWebSockets()
			if (sockets.length === 0) return
			const now = yield* Clock.currentTimeMillis
			let next = now + realtimeAccessRecheckMs
			for (const ws of sockets) {
				const session = self.sessionForSocket(ws)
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
			const current = yield* durableObject(
				'package_realtime.storage_getAlarm',
				() => self.ctx.storage.getAlarm(),
			)
			if (current === null || current > next) {
				yield* durableObject('package_realtime.storage_setAlarm', () =>
					self.ctx.storage.setAlarm(next),
				)
			}
		})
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

	private handleConnectRequest(payload: PackageRealtimeConnectPayload) {
		const self = this
		return Effect.gen(function* () {
			yield* self.initializeBinding(payload.binding)
			const access = payload.access ?? 'member'
			const isPublic = isPublicAccess(access)
			const visitSession = isPublic ? null : (payload.visitSession ?? null)
			if (!isPublic && !visitSession) {
				return new Response(
					'Member realtime needs the visit session it was opened from.',
					{ status: 403 },
				)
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
				const refusal = self.admitPublicSocket(ipHash)
				if (refusal) return refusal
			}
			const pair = new WebSocketPair()
			const sockets = Object.values(pair)
			const client = sockets[0]
			const server = sockets[1]
			if (!client || !server) {
				return yield* Effect.fail(new Error('Failed to create WebSocket pair.'))
			}
			const sessionId = crypto.randomUUID()
			const now = new Date(yield* Clock.currentTimeMillis).toISOString()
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
			self.ctx.acceptWebSocket(server, tags)
			self.stashSession(server, attachment)
			const session: PersistedPackageRealtimeSession = {
				...attachment,
				topics: [],
				lastSeenAt: now,
			}
			self.stateSnapshot.sessions[sessionId] = session
			yield* self.scheduleAccessAlarm()
			// Receive-only sockets never run app code: no connect hook either.
			if (access === 'receive') {
				return new Response(null, { status: 101, webSocket: client })
			}
			const refused = yield* Effect.gen(function* () {
				const actions = yield* self.resolveRealtimeHookResult({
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
				yield* self.applyHookActions(sessionId, actions)
				return null
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)
						yield* self.forgetSession(sessionId)
						if (isAccountSuspendedError(error)) {
							self.closeAllSockets(1008, 'account-suspended')
							return Response.json(
								{
									ok: false,
									error: { code: error.code, message: error.message },
								},
								{ status: 403 },
							)
						}
						if (isComputeOverageLimitError(error)) {
							self.closeAllSockets(1008, includeUsedUpCloseReason)
							return Response.json(
								{
									ok: false,
									error: {
										code: computeOverageLimitErrorCode,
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
						// Best effort cleanup for failed upgrade setup.
						Option.liftThrowable(() =>
							server.close(1011, 'connect hook failed'),
						)()
						return yield* Effect.failCause(cause)
					}),
				),
			)
			if (refused) return refused
			return new Response(null, {
				status: 101,
				webSocket: client,
			})
		})
	}

	fetch(request: Request): Promise<Response> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const url = new URL(request.url)
				if (isWebSocketUpgradeRequest(request)) {
					const payload = request.headers.get(packageRealtimeConnectHeaderName)
					if (!payload) {
						return new Response('Missing realtime connect payload.', {
							status: 400,
						})
					}
					return yield* self.handleConnectRequest(
						JSON.parse(
							decodeURIComponent(payload),
						) as PackageRealtimeConnectPayload,
					)
				}

				if (request.method === 'POST' && url.pathname.endsWith('/sessions')) {
					const body = (yield* durableObject(
						'package_realtime.read_request_body',
						() => request.json(),
					)) as PackageRealtimeListPayload
					yield* self.initializeBinding(body.binding)
					return Response.json({
						sessions: self.listSessions({
							facet: body.facet,
							topic: body.topic,
						}),
					})
				}

				if (request.method === 'POST' && url.pathname.endsWith('/emit')) {
					const body = (yield* durableObject(
						'package_realtime.read_request_body',
						() => request.json(),
					)) as PackageRealtimeEmitPayload
					yield* self.initializeBinding(body.binding)
					if (yield* self.closeSocketsIfOwnerSuspended(body.binding)) {
						return Response.json({
							delivered: false,
							reason: accountSuspendedErrorCode,
						} satisfies PackageRealtimeEmitResult)
					}
					return Response.json(
						yield* self.emitToSession(body.sessionId, body.data),
					)
				}

				if (request.method === 'POST' && url.pathname.endsWith('/broadcast')) {
					const body = (yield* durableObject(
						'package_realtime.read_request_body',
						() => request.json(),
					)) as PackageRealtimeBroadcastPayload
					yield* self.initializeBinding(body.binding)
					if (yield* self.closeSocketsIfOwnerSuspended(body.binding)) {
						return Response.json({
							deliveredCount: 0,
							sessionIds: [],
						} satisfies PackageRealtimeBroadcastResult)
					}
					return Response.json(
						yield* self.broadcast({
							facet: body.facet,
							topic: body.topic,
							data: body.data,
						}),
					)
				}

				if (request.method === 'POST' && url.pathname.endsWith('/disconnect')) {
					const body = (yield* durableObject(
						'package_realtime.read_request_body',
						() => request.json(),
					)) as {
						binding: PackageRealtimeBindingState
						sessionId: string
						code?: number | null
						reason?: string | null
					}
					yield* self.initializeBinding(body.binding)
					const socket = self.getSocketBySessionId(body.sessionId)
					if (socket) {
						// Ignore duplicate close attempts on sockets that are already closing.
						Option.liftThrowable(() =>
							socket.close(body.code ?? 1000, body.reason ?? 'closed'),
						)()
					}
					return Response.json({ ok: true })
				}

				if (request.method === 'POST' && url.pathname.endsWith('/end-visit')) {
					const body = (yield* durableObject(
						'package_realtime.read_request_body',
						() => request.json(),
					)) as PackageRealtimeEndVisitPayload
					return Response.json({ closed: self.endVisitSession(body) })
				}

				if (request.method === 'POST' && url.pathname.endsWith('/purge')) {
					const body = (yield* durableObject(
						'package_realtime.read_request_body',
						() => request.json(),
					)) as {
						binding: PackageRealtimeBindingState
					}
					yield* self.initializeBinding(body.binding)
					yield* self.purgeSessionState()
					return Response.json({ ok: true })
				}

				return new Response('Not found', { status: 404 })
			}),
		)
	}

	webSocketMessage(
		ws: WebSocket,
		message: string | ArrayBuffer,
	): void | Promise<void> {
		return runEdge(this.handleWebSocketMessage(ws, message))
	}

	webSocketClose(
		ws: WebSocket,
		_code: number,
		reason: string,
		wasClean: boolean,
	): void | Promise<void> {
		return runEdge(
			this.handleDisconnect(ws, {
				code: _code,
				reason,
				wasClean,
			}),
		)
	}

	webSocketError(ws: WebSocket, error: unknown): void | Promise<void> {
		return runEdge(
			this.handleDisconnect(ws, {
				code: 1011,
				reason:
					error instanceof Error ? error.message : String(error ?? 'error'),
				wasClean: false,
			}),
		)
	}

	private handleWebSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
		const self = this
		return Effect.gen(function* () {
			const sessionId = self.loadSessionId(ws)
			if (!sessionId) return
			const session = self.stateSnapshot.sessions[sessionId]
			const binding = self.stateSnapshot.binding
			if (!session || !binding) return
			if (visitSessionExpired(session)) {
				closeSocket(ws, 1008, sessionExpiredCloseReason)
				return
			}
			if (isPublicAccess(session.access)) {
				const refusal = yield* self.checkPublicInbound(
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
			session.lastSeenAt = new Date(
				yield* Clock.currentTimeMillis,
			).toISOString()
			const actions = yield* self
				.resolveRealtimeHookResult({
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
				.pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)
							if (error instanceof PackageRealtimePinMismatchError) {
								closeSocket(ws, 1012, 'app-updated')
								return null
							}
							if (isComputeOverageLimitError(error)) {
								self.closeAllSockets(1008, includeUsedUpCloseReason)
								return null
							}
							if (!isAccountSuspendedError(error))
								return yield* Effect.failCause(cause)
							self.closeAllSockets(1008, 'account-suspended')
							return null
						}),
					),
				)
			if (!actions) return
			yield* self.applyHookActions(sessionId, actions)
		})
	}

	/** Why a public socket's inbound frame closes it, or null to deliver it. */
	private checkPublicInbound(
		ws: WebSocket,
		binding: PackageRealtimeBindingState,
		session: PersistedPackageRealtimeSession,
		message: string | ArrayBuffer,
	) {
		const self = this
		return Effect.gen(function* () {
			if (session.access === 'receive') {
				return { code: 1008, reason: 'receive-only' }
			}
			if (
				(yield* Clock.currentTimeMillis) - Date.parse(session.connectedAt) >=
				anonymousRealtimeLimits.maxSessionMs
			) {
				return { code: 1001, reason: 'max-session-duration' }
			}
			if (
				payloadByteLength(message) > anonymousRealtimeLimits.maxPayloadBytes
			) {
				return { code: 1009, reason: 'message-too-big' }
			}
			let bucket = self.inboundBuckets.get(ws)
			if (!bucket) {
				bucket = new RateBucket(
					anonymousRealtimeLimits.inboundMessagesPerSecond,
					anonymousRealtimeLimits.inboundMessageBurst,
				)
				self.inboundBuckets.set(ws, bucket)
			}
			if (!bucket.take()) return { code: 1008, reason: 'rate-limited' }
			if (!(yield* self.publicAccessAllowed(binding, session))) {
				return { code: 1012, reason: 'app-updated' }
			}
			return null
		})
	}

	private closeSocketsIfOwnerSuspended(binding: PackageRealtimeBindingState) {
		const self = this
		return Effect.gen(function* () {
			const suspended = yield* resolveBackgroundMcpUser(
				self.env.APP_DB,
				binding.userId,
			).pipe(
				Effect.as(false),
				Effect.catch((error) => Effect.succeed(isAccountSuspendedError(error))),
			)
			if (suspended) self.closeAllSockets(1008, 'account-suspended')
			return suspended
		})
	}

	private closeAllSockets(code: number, reason: string) {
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
			runEdge(
				recordUsage(this.env, {
					userId: binding.userId,
					eventType: 'realtime_session',
					entityId: session.id,
					durationMs: Math.max(
						0,
						DateTime.nowUnsafe().epochMilliseconds -
							Date.parse(session.connectedAt),
					),
					outcome: 'success',
					packageId: binding.packageId,
					packageAppVisitorUserId: visitorUserId,
					packageAppVisitorProfileId: session.visitor?.profile?.id,
					actorUserId: visitorUserId,
				}),
			),
		)
	}

	private handleDisconnect(
		ws: WebSocket,
		close: {
			code: number
			reason: string
			wasClean: boolean
		},
	) {
		const self = this
		return Effect.gen(function* () {
			const sessionId = self.loadSessionId(ws)
			if (!sessionId) return
			const session = self.stateSnapshot.sessions[sessionId]
			const binding = self.stateSnapshot.binding
			yield* self.forgetSession(sessionId)
			if (!session || !binding) return
			self.recordSessionUsage(binding, session)
			if (session.access === 'receive') return
			if (
				isPublicAccess(session.access) &&
				!(yield* self
					.publicAccessAllowed(binding, session)
					.pipe(Effect.catch(() => Effect.succeed(false))))
			) {
				return
			}
			const actions = yield* self
				.resolveRealtimeHookResult({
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
				.pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)
							if (
								isAccountSuspendedError(error) ||
								isComputeOverageLimitError(error) ||
								error instanceof PackageRealtimePinMismatchError
							) {
								return null
							}
							return yield* Effect.failCause(cause)
						}),
					),
				)
			if (!actions) return
			yield* self.applyHookActions(sessionId, actions, session)
		})
	}
}

type PackageRealtimeSessionRpc = {
	fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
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

/**
 * Close the realtime sockets a package-app visit session opened on one app,
 * when that session signs out. Other access changes reach open sockets
 * through the access alarm.
 */
export const endPackageRealtimeVisitSession = Effect.fnUntraced(
	function* (input: {
		env: Env
		userId: OwnerId
		packageId: string
		session: PackageRealtimeEndVisitPayload
	}) {
		const response = yield* durableObject('package_realtime.end_visit', () =>
			getPackageRealtimeStub(input).fetch(
				new Request('https://package-realtime.invalid/session/end-visit', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						stableUserId: input.session.stableUserId,
						issuedAt: input.session.issuedAt,
						expiresAt: input.session.expiresAt,
					} satisfies PackageRealtimeEndVisitPayload),
				}),
			),
		)
		return (yield* durableObject('package_realtime.end_visit_json', () =>
			response.json(),
		)) as { closed: number }
	},
)

export function packageRealtimeSessionRpc(input: {
	env: Env
	userId: OwnerId
	packageId: string
	kodyId: string
	sourceId: string
	baseUrl: string
}) {
	const binding: PackageRealtimeBindingState = {
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
		sourceId: input.sourceId,
		baseUrl: input.baseUrl,
	}
	const stub = getPackageRealtimeStub(input)
	return {
		connect: Effect.fnUntraced(function* (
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
			return yield* durableObject('package_realtime.rpc_fetch', () =>
				stub.fetch(request.url, {
					headers: {
						Upgrade: 'websocket',
						[packageRealtimeConnectHeaderName]: encodeURIComponent(
							JSON.stringify(payload),
						),
					},
				}),
			)
		}),
		emit: Effect.fnUntraced(function* (
			sessionId: string,
			data: unknown,
		): Effect.fn.Return<PackageRealtimeEmitResult, unknown> {
			const response = yield* durableObject('package_realtime.rpc_fetch', () =>
				stub.fetch(
					new Request('https://package-realtime.invalid/session/emit', {
						method: 'POST',
						headers: {
							'Content-Type': 'application/json',
						},
						body: JSON.stringify({
							binding,
							sessionId,
							data,
						} satisfies PackageRealtimeEmitPayload),
					}),
				),
			)
			return (yield* durableObject('package_realtime.rpc_json', () =>
				response.json(),
			)) as PackageRealtimeEmitResult
		}),
		broadcast: Effect.fnUntraced(function* (input2: {
			data: unknown
			topic?: string | null
			facet?: string | null
		}): Effect.fn.Return<PackageRealtimeBroadcastResult, unknown> {
			const response = yield* durableObject('package_realtime.rpc_fetch', () =>
				stub.fetch(
					new Request('https://package-realtime.invalid/session/broadcast', {
						method: 'POST',
						headers: {
							'Content-Type': 'application/json',
						},
						body: JSON.stringify({
							binding,
							data: input2.data,
							topic: input2.topic,
							facet: input2.facet,
						} satisfies PackageRealtimeBroadcastPayload),
					}),
				),
			)
			return (yield* durableObject('package_realtime.rpc_json', () =>
				response.json(),
			)) as PackageRealtimeBroadcastResult
		}),
		listSessions: Effect.fnUntraced(function* (input2?: {
			topic?: string | null
			facet?: string | null
		}): Effect.fn.Return<PackageRealtimeListResult, unknown> {
			const response = yield* durableObject('package_realtime.rpc_fetch', () =>
				stub.fetch(
					new Request('https://package-realtime.invalid/session/sessions', {
						method: 'POST',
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
			return (yield* durableObject('package_realtime.rpc_json', () =>
				response.json(),
			)) as PackageRealtimeListResult
		}),
		disconnect: Effect.fnUntraced(function* (
			sessionId: string,
			input2?: { code?: number; reason?: string },
		) {
			const response = yield* durableObject('package_realtime.rpc_fetch', () =>
				stub.fetch(
					new Request('https://package-realtime.invalid/session/disconnect', {
						method: 'POST',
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
			return yield* durableObject('package_realtime.rpc_json', () =>
				response.json(),
			)
		}),
		purge: Effect.fnUntraced(function* () {
			const response = yield* durableObject('package_realtime.rpc_fetch', () =>
				stub.fetch(
					new Request('https://package-realtime.invalid/session/purge', {
						method: 'POST',
						headers: {
							'Content-Type': 'application/json',
						},
						body: JSON.stringify({
							binding,
						}),
					}),
				),
			)
			return (yield* durableObject('package_realtime.rpc_json', () =>
				response.json(),
			)) as { ok: true }
		}),
	}
}
