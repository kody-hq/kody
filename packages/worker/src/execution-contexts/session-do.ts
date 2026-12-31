import {
	meterSessionWrites,
	withWriteAttribution,
} from '#worker/usage/write-scope.ts'
import type {
	HopDiagnosticOwner,
	LeaseRunDiagnostic,
} from './hop-diagnostic.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { endRunAccountWriteLease } from '#worker/account/deletion-state.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	ownerIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import {
	IllegalStateTransitionError,
	sqlSourcesOf,
	isState,
	nextState,
} from '@kody-internal/shared/state-machine.ts'
import {
	runDispatchState,
	type RunDispatchState,
} from './run-dispatch-state.ts'
import { queuedRunState, type QueuedRunState } from './queued-run-state.ts'
import type { AutomationInternalHandler } from './automation-settings.ts'
import { fitAuditStrings } from './audit-detail.ts'
import * as Sentry from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import { applyDoMigrations } from '#worker/durable-object-migrations.ts'
import { sessionDoMigrations } from './session-do-migrations.ts'
import {
	classifyFrameText,
	ecpCommitGraceMs,
	ecpContextKeyId,
	ecpDefaultAcceptWindowMs,
	ecpFramesPerSecond,
	ecpBuildLogLineLimit,
	ecpBuildLogMaxChars,
	ecpBuildLogMaxLines,
	ecpHopRecordingChunkSize,
	ecpHttpClockSkewMs,
	ecpHttpNonceWindowMs,
	ecpHttpSignaturePrefix,
	ecpLivenessFreshMs,
	ecpDeadlineCancelGraceMs,
	ecpLostAfterDeadlineMs,
	ecpGrantMaximums,
	ecpRunReadyWindowMs,
	ecpRunStartAckFeature,
	ecpSandboxFeature,
	ecpCancelTimingFeature,
	ecpMaxConcurrentRunsCap,
	ecpCancelReasons,
	ecpPingFrame,
	ecpPingIntervalMs,
	ecpPongFrame,
	ecpPongTimeoutMs,
	ecpProtocolVersion,
	importEd25519PrivateKey,
	importEd25519PublicKey,
	negotiateProtocol,
	parseFrameSigningKeys,
	selectFrameSigningKey,
	signFrame,
	unknownFrameTypeDisposition,
	verifyDetached,
	verifyFrame,
	type EcpCancelReason,
	type EcpFramePayload,
	type EcpGrant,
	type EcpHttpSignature,
	type EcpRunRequestBody,
	type Ed25519PublicJwk,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	defaultExecutionResponseLimitBytes,
	limitExecutionContextRunResult,
} from '@kody-internal/shared/execution-result-limit.ts'
import {
	ensureRunRecordStarted,
	finishRunRecord,
	recoverQueuedRunTerminal,
	runLogRpc,
} from '#worker/run-records/service.ts'
import type { CredentialCallMapJson } from '#worker/credentials/credential-call-map.ts'
import {
	mergeRunPackages,
	type ExecutionContextRunPackages,
} from './run-packages.ts'
import {
	type ExecuteRequirement,
	contextRunTimeoutMs,
	grantRefusal,
	hostCommandSandbox,
	markQueuedAttemptExpired,
	markQueuedAttemptRan,
	queuedProfileRefusal,
	withRunTiming,
	withLostRunTiming,
} from './routing.ts'
import { contextRunCancelledSummary } from '#mcp/execution-timeout-next-step.ts'
import {
	getExecutionContext,
	loadContextAccess,
	parseCapabilities,
	parseGrant,
} from './store.ts'
import {
	asksBeforeWholeNetwork,
	wholeNetworkDaemonUpgradeMessage,
} from './whole-network-daemon.ts'
import { runTiming, type ExecutionContextRunTiming } from './run-timing.ts'
import {
	countHopRecordingFailure,
	hopRecordingKey,
	hopRecordingRetentionMs,
	hopRecordingWindowMs,
	readHopRecordingChunk,
} from './hop-recording.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import {
	type RunRecordHandle,
	runRecordStaleRunningTtlMsShortLived,
} from '#worker/run-records/types.ts'

const executionContextsUnavailableCode = 'execution_contexts_unavailable'

const ticketLifetimeMs = 30_000
const historyRetentionMs = 30 * 24 * 60 * 60 * 1000
const historyMaxRows = 1_000
const maxRunOutcomeBytes = 1024 * 1024
const maxBufferedHopRecordingBytes = 16 * 1024 * 1024
const queuedRetryMs = 30_000

type QueuedRow = {
	run_id: string
	request_json: string
	lease_json: string
	run_record_json: string | null
	requires_json: string
	position: number
	expires_at: number
}

/** What origin hands the session about the registered context. */
export type ExecutionContextSnapshot = {
	ecid: string
	name: string
	orgId: string
	operatorUserId: string
	publicKeyJwk: Ed25519PublicJwk
	grant: EcpGrant
	grantVersion: number
}

export type ExecutionContextLease = {
	runId: string
	/** Server-selected destination and replay offset for a publish builder. */
	buildWorkflowId?: string
	buildLogOffset?: number
	buildLogChars?: number
	ecid: string
	requester: { userId: string; handle: string | null }
	orgId: string
	/** The requester's caller credential scopes (null does not narrow). */
	callerScopes: Array<string> | null
	/** Profile (ADR 0092) the requester acted as; callbacks act as it too. */
	profileId?: string | null
	runtime: EcpGrant['runtime']
	deadline: number
	/** The time budget (ms) the deadline enforces; older leases omit it. */
	timeoutMs?: number
	/** The surface's Kody cloud budget (ms); older leases omit it. */
	surfaceTimeoutMs?: number
	/** A workflow step's run, so deadline copy says to split the step. */
	workflowStep?: boolean
	sharedRun: boolean
	/**
	 * The run's credential call map, held here so Kody applies it to the run's
	 * callbacks; the machine never supplies or changes it.
	 */
	credentials?: CredentialCallMapJson | null
	/**
	 * Saved packages Kody served to this run through the package graph, held
	 * here because code on the machine cannot be trusted to say which package
	 * it is. Absent means the run loaded none (ad hoc code).
	 */
	packages?: ExecutionContextRunPackages
	/**
	 * Declared non-exported automation handler this run is authorized to
	 * import via an internal package-graph specifier, for this run only.
	 */
	automationHandler?: AutomationInternalHandler | null
	/** Server-authoritative package name owning this automation run. */
	automationPackageName?: string | null
	/**
	 * The trigger enablement Kody routed this automation run for. Callbacks
	 * read that enablement's credential mappings, as the run would on cloud;
	 * the run still acts as the requester with the same scopes.
	 */
	enablementId?: string | null
	/** The activation that a delayed credential denial may pause. */
	enablementRevision?: number
}

export type DispatchOutcome =
	| 'committed'
	| 'offline'
	| 'busy'
	| 'rejected'
	| 'aborted'
	| 'timeout'

export type ExecutionContextRunResult = {
	isError: boolean
	content: Array<unknown>
	structuredContent: Record<string, unknown>
	timing?: ExecutionContextRunTiming
}

export type RunHistoryOutcome =
	| Exclude<RunDispatchState, 'dispatched' | 'committed'>
	| 'offline'
	| 'busy'
	| 'timeout'

export type ExecutionContextAuditInput = {
	event: string
	actor?: { userId: string; handle: string | null } | null
	orgId?: string | null
	detail?: Record<string, unknown>
}

export type ExecutionContextAuditRow = {
	id: number
	at: string
	event: string
	actor: { userId: string; handle: string | null } | null
	orgId: string | null
	/** JSON text; kept as a string so the row stays RPC-serializable. */
	detailJson: string | null
}

export type RunHistoryRow = {
	runId: string
	requester: { userId: string; handle: string | null }
	runOrgId: string
	dispatchedAt: string
	startedAt: string | null
	endedAt: string | null
	durationMs: number | null
	outcome: RunHistoryOutcome | null
	cancelReason: string | null
	/** Why a run that started here ended badly (failed, lost, cancelled). */
	failureReason: string | null
	/** Short, bounded error text for that failure. */
	errorSummary: string | null
	fallback: { position: number; ranOn?: string }
}

type SocketAttachment = {
	sid: string
	inSeq: number
	outSeq: number
	connectedAt: number
	accepting: boolean
	running: number
	maxConcurrent: number
	helloed: boolean
	asksBeforeWholeNetwork?: boolean
	welcomed?: boolean
	/** The daemon starts a run on `run.start`, after its `run.ready`. */
	startAck?: boolean
	sandboxHostCommands?: boolean
	cancelTiming?: boolean
	/** When getStatus last wrote last_seen_at; survives hibernation. */
	lastSeenWrittenAt?: number
	/** Open API origin the daemon connected through; run requests name it. */
	apiOrigin?: string
	/** The daemon answers `control.request` (it advertised `daemon-control`). */
	control?: boolean
	/**
	 * A run offer went unanswered at this time. The socket reads as offline
	 * until a heartbeat newer than this, so a sleeping machine costs one
	 * accept wait and later runs fall through to the next context at once.
	 */
	unansweredAt?: number
}

/** A server-side pause, as the daemon and status views see it. */
export type ExecutionContextPause = {
	at: string
	by: string | null
	reason: string | null
}

export type DaemonControlResult =
	| { ok: true; data: Record<string, unknown> }
	| { ok: false; code: string; message?: string }

const daemonControlFeature = 'daemon-control'
const controlTimeoutMs = 15_000

const redispatchGuard = sqlSourcesOf(runDispatchState, 'OFFER', [
	'aborted',
	'rejected',
])
const commitDispatchGuard = sqlSourcesOf(runDispatchState, 'COMMIT', [
	'dispatched',
])
const abortDispatchGuard = sqlSourcesOf(runDispatchState, 'ABORT', [
	'dispatched',
])
const finishDispatchGuard = sqlSourcesOf(runDispatchState, 'SUCCEED', [
	'committed',
])
const rejectDispatchGuard = sqlSourcesOf(runDispatchState, 'REJECT', [
	'dispatched',
])

type RunRow = {
	run_id: string
	state: string
	lease_json: string
	deadline: number
	accept_by: number
	run_record_json: string | null
	result_json: string | null
	cancel_reason: string | null
	started_at: number | null
	ended_at: number | null
}

function leaseRunDiagnostic(
	run: Pick<RunRow, 'state' | 'cancel_reason' | 'ended_at' | 'deadline'> | null,
	now: number,
): LeaseRunDiagnostic {
	const endedAt =
		run?.state === 'succeeded' ||
		run?.state === 'failed' ||
		run?.state === 'cancelled' ||
		run?.state === 'lost'
			? run.ended_at
			: null
	const cancelReason =
		ecpCancelReasons.find((reason) => reason === run?.cancel_reason) ?? null
	return {
		rowMissing: run === null,
		outcome: run?.state ?? null,
		cancelReason,
		// A failed run's stored error code can come from its result payload.
		failureReason:
			run?.state === 'lost'
				? 'execution_context_lost'
				: run?.state === 'failed'
					? 'run_error'
					: cancelReason,
		endedAt: endedAt === null ? null : new Date(endedAt).toISOString(),
		deadline: run ? new Date(run.deadline).toISOString() : null,
		msSinceEndedAt: endedAt === null ? null : Math.max(0, now - endedAt),
	}
}

type Waiter<T> = { resolve: (value: T) => void }
type OfferAnswer = { accepted: boolean; code?: string } | null
type OfferWaiter = Waiter<OfferAnswer> & {
	sid: string
	seq?: number
}
type HopRecordingRunIdentity = Pick<RunRecordHandle, 'id' | 'userId'>
type RunRecordOutcome =
	| ExecutionContextRunResult
	| { lost: true }
	| { cancelled: string; timing?: ExecutionContextRunTiming }

function randomId(prefix: string) {
	const bytes = new Uint8Array(16)
	crypto.getRandomValues(bytes)
	return `${prefix}${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(text),
	)
	return Array.from(new Uint8Array(digest), (b) =>
		b.toString(16).padStart(2, '0'),
	).join('')
}

const maxErrorSummaryChars = 500
const maxFailureReasonChars = 100

type HistorySqlRow = {
	run_id: string
	requester_user_id: string
	requester_handle: string | null
	run_org_id: string
	dispatched_at: number
	started_at: number | null
	ended_at: number | null
	outcome: string | null
	cancel_reason: string | null
	failure_reason: string | null
	error_summary: string | null
	position: number
	ran_on: string | null
}

function historyRowFromSql(
	row: HistorySqlRow,
	ecid: string | null,
): RunHistoryRow {
	const ranOn = row.ran_on === 'here' ? (ecid ?? 'here') : row.ran_on
	return {
		runId: row.run_id,
		requester: {
			userId: row.requester_user_id,
			handle: row.requester_handle,
		},
		runOrgId: row.run_org_id,
		dispatchedAt: new Date(row.dispatched_at).toISOString(),
		startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
		endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
		durationMs:
			row.started_at && row.ended_at ? row.ended_at - row.started_at : null,
		outcome: (row.outcome ?? terminalOutcome('')) as RunHistoryOutcome | null,
		cancelReason: row.cancel_reason,
		failureReason: row.failure_reason ?? null,
		errorSummary: row.error_summary ?? null,
		fallback: { position: row.position, ...(ranOn ? { ranOn } : {}) },
	}
}

function boundedSummary(text: string) {
	const trimmed = text.trim()
	return trimmed.length > maxErrorSummaryChars
		? `${trimmed.slice(0, maxErrorSummaryChars - 1)}…`
		: trimmed
}

/** Failure reason code and bounded summary for a failed run's result. */
function summarizeRunFailure(result: ExecutionContextRunResult): {
	failureReason: string
	errorSummary: string
} {
	const structured = result.structuredContent
	const error = structured.error
	const errorText =
		typeof error === 'string'
			? error
			: error && typeof error === 'object' && 'message' in error
				? String((error as { message: unknown }).message)
				: ''
	const firstText = result.content
		.map((block) =>
			block &&
			typeof block === 'object' &&
			typeof (block as { text?: unknown }).text === 'string'
				? (block as { text: string }).text
				: '',
		)
		.find((text) => text.trim())
	const code = structured.errorCode
	return {
		failureReason:
			typeof code === 'string' && code.trim()
				? code.trim().slice(0, maxFailureReasonChars)
				: 'run_error',
		errorSummary: boundedSummary(errorText || firstText || 'Run failed.'),
	}
}

/**
 * This context ends a queued run by its expiry and a committed run by its
 * deadline (the alarm), so the run's records and an attached parent's must not
 * read as stranded at the surface's short TTL. They still heal one TTL later if
 * that final write is lost.
 */
function runRecordHoldUntil(deadline: number) {
	return new Date(
		deadline + ecpDeadlineCancelGraceMs + runRecordStaleRunningTtlMsShortLived,
	).toISOString()
}

const lostSummary =
	'The execution context disconnected after the run started and did not report a result (execution_context_lost).'

const lostBeforeStartSummary =
	'The execution context disconnected before it started the run (execution_context_lost).'

function readLeaseDetails(
	run?: Pick<RunRow, 'lease_json'> | null,
): Partial<ExecutionContextLease> {
	try {
		return run?.lease_json ? (JSON.parse(run.lease_json) ?? {}) : {}
	} catch {
		// Permanent: missing attribution or budget details cannot block settlement.
		return {}
	}
}

function cancelledSummary(
	context: string | null,
	reason: string,
	run?: Pick<RunRow, 'lease_json'> | null,
	timing?: ExecutionContextRunTiming,
) {
	const lease = readLeaseDetails(run)
	return contextRunCancelledSummary({
		reason,
		context,
		timeoutMs: typeof lease.timeoutMs === 'number' ? lease.timeoutMs : null,
		surfaceTimeoutMs:
			typeof lease.surfaceTimeoutMs === 'number'
				? lease.surfaceTimeoutMs
				: null,
		workflowStep: lease.workflowStep === true,
		timing,
	})
}

function terminalOutcome(state: string): RunHistoryOutcome | null {
	if (
		!isState(runDispatchState, state) ||
		state === 'dispatched' ||
		state === 'committed'
	)
		return null
	return state
}

/**
 * Platform-owned session for one execution context (`idFromName(ecid)`).
 * Holds the hibernating WebSocket, verifies every signed frame, runs the
 * two-phase dispatch state machine in SQLite (so a reset mid-run still
 * answers `runGet` with the persisted result or `execution_context_lost`),
 * authorizes each CapabilityProxy hop against the run's lease, and keeps a
 * bounded per-context run history (30 days, 1,000 rows, metadata only).
 */
/** How often a live session refreshes execution_contexts.last_seen_at. */
const lastSeenWriteEveryMs = 60_000

class ExecutionContextSessionV1Base extends DurableObject<Env> {
	#acceptWaiters = new Map<string, OfferWaiter>()
	#outbound = new WeakMap<WebSocket, Promise<boolean>>()
	#abortSends = new Map<string, Promise<void>>()
	#resultWaiters = new Map<string, Array<Waiter<boolean>>>()
	#frameBudget = new Map<string, { windowStart: number; count: number }>()
	#signer: Promise<{ kid: string; key: CryptoKey } | null> | null = null
	#contextKey: Promise<CryptoKey> | null = null
	#lastSeenWrittenAt = 0

	readonly #writeMeter: ReturnType<typeof meterSessionWrites>

	constructor(original: DurableObjectState, env: Env) {
		super(original, env)
		const meter = meterSessionWrites(this.ctx, env, 'ExecutionContextSessionV1')
		const ctx = meter.ctx
		this.ctx = ctx
		this.#writeMeter = meter
		ctx.blockConcurrencyWhile(async () => {
			this.#migrate()
			const snapshot = this.#snapshot()
			if (snapshot) meter.bind(snapshot.orgId, snapshot.operatorUserId)
		})
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair(ecpPingFrame, ecpPongFrame),
		)
	}

	#migrate() {
		applyDoMigrations(this.ctx.storage.sql, sessionDoMigrations)
	}

	// ---------- snapshot and keys ----------

	#contextName(): string | null {
		return this.#snapshot()?.name ?? null
	}

	#snapshot(): ExecutionContextSnapshot | null {
		const row = this.ctx.storage.sql
			.exec<{ value: string }>(`SELECT value FROM meta WHERE key = 'snapshot'`)
			.toArray()[0]
		return row ? (JSON.parse(row.value) as ExecutionContextSnapshot) : null
	}

	#saveSnapshot(snapshot: ExecutionContextSnapshot) {
		this.#writeMeter.bind(snapshot.orgId, snapshot.operatorUserId)
		this.ctx.storage.sql.exec(
			`INSERT INTO meta (key, value) VALUES ('snapshot', ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value
			 WHERE meta.value IS NOT excluded.value`,
			JSON.stringify(snapshot),
		)
		this.#contextKey = null
	}

	#paused(): ExecutionContextPause | null {
		const row = this.ctx.storage.sql
			.exec<{ value: string }>(`SELECT value FROM meta WHERE key = 'paused'`)
			.toArray()[0]
		return row ? (JSON.parse(row.value) as ExecutionContextPause) : null
	}

	#revokedReason(): string | null {
		const row = this.ctx.storage.sql
			.exec<{ value: string }>(`SELECT value FROM meta WHERE key = 'revoked'`)
			.toArray()[0]
		return row?.value ?? null
	}

	async #contextPublicKey() {
		const snapshot = this.#snapshot()
		if (!snapshot) throw new Error('Execution context is not registered here.')
		this.#contextKey ??= importEd25519PublicKey(snapshot.publicKeyJwk)
		return await this.#contextKey
	}

	async #frameSigner() {
		this.#signer ??= (async () => {
			const raw = this.env.ECP_FRAME_SIGNING_KEYS
			if (!raw) return null
			const key = selectFrameSigningKey(parseFrameSigningKeys(raw), Date.now())
			if (!key) return null
			return {
				kid: key.kid,
				key: await importEd25519PrivateKey(key.privateKeyJwk),
			}
		})().catch((error: unknown) => {
			// Retry on the next frame so a fixed secret heals without a restart.
			this.#signer = null
			throw error
		})
		return await this.#signer
	}

	// ---------- connect ----------

	/**
	 * Origin has verified the signed connect-ticket request against the
	 * registered key. Consume its nonce here (unique per context for 120 s),
	 * refresh the snapshot, and mint a single-use 30 s ticket.
	 */
	async issueConnectTicket(input: {
		snapshot: ExecutionContextSnapshot
		nonce: string
	}): Promise<
		| { ok: true; ticket: string; expiresAt: number }
		| { ok: false; code: 'replay' | 'revoked' | 'rate_limited' }
	> {
		if (this.#revokedReason()) return { ok: false, code: 'revoked' }
		const now = Date.now()
		if (!this.#consumeNonce(input.nonce, now)) {
			return { ok: false, code: 'replay' }
		}
		const recent = this.ctx.storage.sql
			.exec<{ n: number }>(
				`SELECT COUNT(*) AS n FROM tickets WHERE expires_at > ?`,
				now + ticketLifetimeMs - 60_000,
			)
			.one().n
		if (recent >= 10) return { ok: false, code: 'rate_limited' }
		this.#saveSnapshot(input.snapshot)
		const ticket = `${input.snapshot.ecid}.${randomId('')}`
		const expiresAt = now + ticketLifetimeMs
		this.ctx.storage.sql.exec(
			`INSERT INTO tickets (hash, expires_at) VALUES (?, ?)`,
			await sha256Hex(ticket),
			expiresAt,
		)
		await this.#ensureAlarm(now + 60_000)
		return { ok: true, ticket, expiresAt }
	}

	#consumeNonce(nonce: string, now: number) {
		this.ctx.storage.sql.exec(`DELETE FROM nonces WHERE expires_at <= ?`, now)
		const existing = this.ctx.storage.sql
			.exec(`SELECT nonce FROM nonces WHERE nonce = ?`, nonce)
			.toArray()
		if (existing.length) return false
		this.ctx.storage.sql.exec(
			`INSERT INTO nonces (nonce, expires_at) VALUES (?, ?)`,
			nonce,
			now + ecpHttpNonceWindowMs,
		)
		return true
	}

	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url)
		if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
			return Response.json(
				{
					ok: false,
					error: {
						code: executionContextsUnavailableCode,
						message: 'Connect with a WebSocket upgrade.',
					},
				},
				{ status: 426 },
			)
		}
		const ticket = url.searchParams.get('ticket') ?? ''
		const now = Date.now()
		const hash = await sha256Hex(ticket)
		const consumed = this.ctx.storage.sql
			.exec(
				`DELETE FROM tickets WHERE hash = ? AND expires_at > ? RETURNING hash`,
				hash,
				now,
			)
			.toArray()
		const snapshot = this.#snapshot()
		if (!consumed.length || !snapshot || this.#revokedReason()) {
			return Response.json(
				{
					ok: false,
					error: {
						code: 'unauthorized',
						message: 'The connect ticket is invalid or expired.',
					},
				},
				{ status: 401 },
			)
		}
		const pair = new WebSocketPair()
		const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
		for (const existing of this.ctx.getWebSockets()) {
			this.#dropOffers(existing)
			existing.close(1012, 'replaced')
		}
		this.ctx.acceptWebSocket(server)
		const attachment: SocketAttachment = {
			sid: randomId('ses_'),
			inSeq: 0,
			outSeq: 0,
			connectedAt: now,
			accepting: false,
			running: 0,
			maxConcurrent: 1,
			helloed: false,
			apiOrigin: url.origin,
		}
		server.serializeAttachment(attachment)
		this.ctx.waitUntil(this.#onConnected(server, snapshot))
		return new Response(null, { status: 101, webSocket: client })
	}

	async #onConnected(ws: WebSocket, snapshot: ExecutionContextSnapshot) {
		const sent = await this.#send(ws, 'welcome', {
			sid: (ws.deserializeAttachment() as SocketAttachment).sid,
			protocol: ecpProtocolVersion,
			serverTime: Date.now(),
			pingMs: ecpPingIntervalMs,
			pongTimeoutMs: ecpPongTimeoutMs,
			grant: snapshot.grant,
			grantVersion: snapshot.grantVersion,
			paused: this.#paused(),
			limits: { maxFrameBytes: 6 * 1024 * 1024, maxConcurrentRuns: 4 },
		})
		if (!sent) return
		try {
			const attachment = ws.deserializeAttachment() as SocketAttachment
			attachment.welcomed = true
			ws.serializeAttachment(attachment)
		} catch {
			// Closed before the welcome landed; webSocketClose skips last-seen.
		}
		await this.#touchLastSeen(snapshot.ecid)
	}

	async #touchLastSeen(ecid: string, at = Date.now()) {
		this.#lastSeenWrittenAt = at
		try {
			await this.env.APP_DB.prepare(
				`UPDATE execution_contexts SET last_seen_at = ?1 WHERE id = ?2 AND last_seen_at IS NOT ?1`,
			)
				.bind(new Date(at).toISOString(), ecid)
				.run()
		} catch (error) {
			reportHandledError('touch-execution-context-last-seen', error)
			// Best effort: liveness lives in this session, last_seen_at is display only.
		}
	}

	#socket(): WebSocket | null {
		return this.ctx.getWebSockets()[0] ?? null
	}

	// Reserve the send order before any asynchronous signing. In particular,
	// an abort must reach this socket before a retry that reuses the run ID.
	#send(
		ws: WebSocket,
		type: string,
		body: Record<string, unknown>,
		re?: number,
	) {
		const previous = this.#outbound.get(ws) ?? Promise.resolve(true)
		const sent = previous.then(async (open) => {
			if (!open) return false
			const result = await this.#sendFrame(ws, type, body, re).then(
				(sent) => ({ ok: true as const, sent }),
				(error: unknown) => ({ ok: false as const, error }),
			)
			return result.ok
				? result.sent
				: this.#failSend(ws, type, 'frame send failed', result.error)
		})
		this.#outbound.set(ws, sent)
		return sent
	}

	async #sendFrame(
		ws: WebSocket,
		type: string,
		body: Record<string, unknown>,
		re?: number,
	) {
		const signed = await this.#frameSigner().then(
			(signer) => ({ ok: true as const, signer }),
			(error: unknown) => ({ ok: false as const, error }),
		)
		if (!signed.ok) {
			return this.#failSend(ws, type, 'server keys invalid', signed.error)
		}
		const { signer } = signed
		const snapshot = this.#snapshot()
		if (!signer || !snapshot) {
			return this.#failSend(
				ws,
				type,
				'server keys unavailable',
				new Error(
					signer
						? 'Execution context session has no snapshot.'
						: 'ECP_FRAME_SIGNING_KEYS is unset or has no unexpired key.',
				),
			)
		}
		const attachment = ws.deserializeAttachment() as SocketAttachment
		const payload: EcpFramePayload = {
			v: 1,
			t: type,
			ec: snapshot.ecid,
			sid: attachment.sid,
			seq: attachment.outSeq + 1,
			ts: Date.now(),
			...(re === undefined ? {} : { re }),
			body,
		}
		const sent = await signFrame({
			privateKey: signer.key,
			kid: signer.kid,
			payload,
		})
			.then((frame) => {
				// Signing may have yielded to an incoming status update. Don't
				// overwrite it or leave a sequence gap on reset during signing.
				const current = ws.deserializeAttachment() as SocketAttachment
				current.outSeq = payload.seq
				ws.serializeAttachment(current)
				if (type === 'run.request' && typeof body.runId === 'string') {
					const waiter = this.#acceptWaiters.get(body.runId)
					if (waiter?.sid === current.sid) waiter.seq = payload.seq
				}
				ws.send(frame)
				return { ok: true as const }
			})
			.catch((error: unknown) => ({ ok: false as const, error }))
		if (!sent.ok) {
			return this.#failSend(ws, type, 'frame send failed', sent.error)
		}
		return true
	}

	/** A frame the server cannot send ends the session loudly: log, Sentry, 1011. */
	#failSend(ws: WebSocket, type: string, reason: string, error: unknown) {
		const ecid = this.#snapshot()?.ecid ?? null
		if (
			ws.readyState === WebSocket.CLOSING ||
			ws.readyState === WebSocket.CLOSED
		) {
			// The peer hung up first (KODY-CW); nothing to close or page on.
			console.warn('execution_context_frame_send_skipped_closed', {
				ecid,
				frameType: type,
				reason,
			})
			return false
		}
		console.error('execution_context_frame_send_failed', {
			ecid,
			frameType: type,
			reason,
			error: error instanceof Error ? error.message : String(error),
		})
		Sentry.withScope((scope) => {
			scope.setTag('execution_context.operation', 'frame_send')
			scope.setTag('execution_context.frame_type', type)
			scope.setContext('execution_context', { ecid, frameType: type, reason })
			Sentry.captureException(error)
		})
		try {
			ws.close(1011, reason)
		} catch {
			// Already closed: the failure above is what matters.
		}
		return false
	}

	async #sendError(ws: WebSocket, code: string, message: string, close = true) {
		const sent = await this.#send(ws, 'error', {
			code,
			message,
			retryable: !close,
		})
		if (close && sent) ws.close(1008, code)
	}

	override async webSocketMessage(
		ws: WebSocket,
		message: string | ArrayBuffer,
	) {
		if (typeof message !== 'string') {
			ws.close(1003, 'binary frames are not accepted')
			return
		}
		const attachment = ws.deserializeAttachment() as SocketAttachment
		if (!this.#withinFrameBudget(attachment.sid)) {
			await this.#sendError(ws, 'rate_limited', 'Too many frames.', false)
			return
		}
		const classified = classifyFrameText(message)
		if (classified.kind === 'ping') return
		if (classified.kind === 'invalid') {
			await this.#sendError(ws, classified.code, 'Frame rejected.')
			return
		}
		const snapshot = this.#snapshot()
		if (!snapshot) {
			ws.close(1011, 'not registered')
			return
		}
		const verified = await verifyFrame({
			envelope: classified.envelope,
			publicKey: await this.#contextPublicKey(),
			expect: {
				ec: snapshot.ecid,
				sid: attachment.sid,
				lastSeq: attachment.inSeq,
				kid: ecpContextKeyId,
			},
			now: Date.now(),
		})
		if (!verified.ok) {
			await this.#sendError(ws, verified.code, 'Frame rejected.')
			return
		}
		const current = ws.deserializeAttachment() as SocketAttachment
		current.inSeq = verified.frame.seq
		ws.serializeAttachment(current)
		await this.#handleFrame(ws, verified.frame)
	}

	#withinFrameBudget(sid: string) {
		const now = Date.now()
		const entry = this.#frameBudget.get(sid)
		if (!entry || now - entry.windowStart >= 1000) {
			this.#frameBudget.set(sid, { windowStart: now, count: 1 })
			return true
		}
		entry.count += 1
		return entry.count <= ecpFramesPerSecond
	}

	#updateStatus(ws: WebSocket, status: unknown) {
		if (!status || typeof status !== 'object') return
		const s = status as Record<string, unknown>
		const attachment = ws.deserializeAttachment() as SocketAttachment
		if (typeof s.acceptingRuns === 'boolean')
			attachment.accepting = s.acceptingRuns
		if (typeof s.running === 'number') attachment.running = s.running
		if (typeof s.maxConcurrent === 'number') {
			attachment.maxConcurrent = Math.max(
				0,
				Math.min(ecpMaxConcurrentRunsCap, Math.floor(s.maxConcurrent)),
			)
		}
		ws.serializeAttachment(attachment)
	}

	async #handleFrame(ws: WebSocket, frame: EcpFramePayload) {
		const body = frame.body
		const runId = typeof body.runId === 'string' ? body.runId : ''
		switch (frame.t) {
			case 'hello': {
				const protocol = negotiateProtocol(body.protocol)
				if (protocol === null) {
					await this.#send(ws, 'error', {
						code: 'protocol_unsupported',
						message: 'No common protocol version.',
						supported: [ecpProtocolVersion],
						retryable: false,
					})
					ws.close(1008, 'protocol_unsupported')
					return
				}
				const attachment = ws.deserializeAttachment() as SocketAttachment
				attachment.helloed = true
				const client = body.client as {
					name?: unknown
					version?: unknown
				} | null
				attachment.asksBeforeWholeNetwork = asksBeforeWholeNetwork({
					client_name: typeof client?.name === 'string' ? client.name : null,
					client_version:
						typeof client?.version === 'string' ? client.version : null,
				})
				const features = (body.capabilities as { features?: unknown } | null)
					?.features
				attachment.control =
					Array.isArray(features) && features.includes(daemonControlFeature)
				attachment.sandboxHostCommands =
					Array.isArray(features) && features.includes(ecpSandboxFeature)
				attachment.startAck =
					Array.isArray(features) && features.includes(ecpRunStartAckFeature)
				attachment.cancelTiming =
					Array.isArray(features) && features.includes(ecpCancelTimingFeature)
				ws.serializeAttachment(attachment)
				this.#updateStatus(ws, body.status)
				await this.#reconcileHeldRuns(ws, body)
				await this.#recordCapabilities(body)
				this.ctx.waitUntil(this.#drainQueue())
				return
			}
			case 'status':
				this.#updateStatus(ws, body)
				this.ctx.waitUntil(this.#drainQueue())
				return
			case 'capabilities.update':
				await this.#recordCapabilities(body)
				return
			case 'run.accept':
			case 'run.reject': {
				const waiter = this.#acceptWaiters.get(runId)
				if (waiter) {
					// A retry reuses the run ID. A previous socket or offer must
					// not answer it. Older peers may omit the reply sequence.
					if (
						frame.sid !== waiter.sid ||
						(frame.re !== undefined && frame.re !== waiter.seq)
					)
						return
					waiter.resolve({
						accepted: frame.t === 'run.accept',
						...(typeof body.code === 'string' ? { code: body.code } : {}),
					})
					return
				}
				// A late accept (after acceptBy) gets run.abort; the context never
				// starts without run.commit, so nothing runs twice.
				if (
					frame.t === 'run.accept' &&
					this.#run(runId)?.state !== 'committed'
				) {
					await this.#send(ws, 'run.abort', { runId }, frame.seq)
				}
				return
			}
			case 'run.ready':
				await this.#onRunReady(ws, runId, frame.seq)
				return
			case 'run.log':
				await this.#onBuildLog(runId, body)
				return
			case 'run.result':
				await this.#onRunResult(ws, frame)
				return
			case 'run.hops':
				this.#onRunHops(body)
				return
			case 'command.finished':
				await this.#onCommandFinished(frame.body)
				return
			case 'control.result':
				this.#onControlResult(frame.body)
				return
			case 'run.cancel.ack':
				this.#rememberCancelTiming(runId, body.timing, Date.now())
				return
			case 'grant.ack':
			case 'error':
				return
			default:
				if (unknownFrameTypeDisposition(frame.t) === 'unknown_type') {
					await this.#send(
						ws,
						'error',
						{
							code: 'unknown_type',
							message: `Unknown frame ${frame.t}.`,
							retryable: true,
						},
						frame.seq,
					)
				}
		}
	}

	async #recordCapabilities(body: Record<string, unknown>) {
		const capabilities =
			body.capabilities && typeof body.capabilities === 'object'
				? body.capabilities
				: null
		const client =
			body.client && typeof body.client === 'object'
				? (body.client as Record<string, unknown>)
				: null
		const snapshot = this.#snapshot()
		if (!snapshot || (!capabilities && !client)) return
		try {
			await this.env.APP_DB.prepare(
				`UPDATE execution_contexts
				 SET capabilities_json = COALESCE(?, capabilities_json),
				     client_name = COALESCE(?, client_name),
				     client_version = COALESCE(?, client_version)
				 WHERE id = ?`,
			)
				.bind(
					capabilities ? JSON.stringify(capabilities).slice(0, 8192) : null,
					typeof client?.name === 'string' ? client.name.slice(0, 100) : null,
					typeof client?.version === 'string'
						? client.version.slice(0, 50)
						: null,
					snapshot.ecid,
				)
				.run()
		} catch (error) {
			reportHandledError('record-execution-context-capabilities', error)
			// Best effort: capabilities are display metadata.
		}
	}

	#dropOffers(ws: WebSocket) {
		const attachment = ws.deserializeAttachment() as SocketAttachment | null
		for (const waiter of this.#acceptWaiters.values()) {
			if (waiter.sid !== attachment?.sid) continue
			waiter.resolve(null)
		}
	}

	override async webSocketClose(ws: WebSocket) {
		this.#dropOffers(ws)
		const snapshot = this.#snapshot()
		const attachment = ws.deserializeAttachment() as SocketAttachment | null
		const welcomed = attachment?.welcomed
		if (snapshot && welcomed) await this.#touchLastSeen(snapshot.ecid)
		// A run this socket never confirmed cannot start any more.
		if (attachment) {
			for (const run of this.#unreadyRuns('ready_sid = ?', attachment.sid)) {
				await this.#loseRun(run)
			}
		}
		try {
			ws.close(1000, 'closed')
		} catch {
			// already closed
		}
	}

	override async webSocketError(ws: WebSocket) {
		await this.webSocketClose(ws)
	}

	// ---------- status and dispatch ----------

	#liveSocket(): {
		ws: WebSocket
		attachment: SocketAttachment
		heardAt: number
	} | null {
		const ws = this.#socket()
		if (!ws) return null
		const attachment = ws.deserializeAttachment() as SocketAttachment
		if (!attachment.helloed) return null
		const lastProbe = this.ctx.getWebSocketAutoResponseTimestamp(ws)
		const freshAt = lastProbe ? lastProbe.getTime() : attachment.connectedAt
		if (Date.now() - freshAt > ecpLivenessFreshMs) return null
		if (
			attachment.unansweredAt !== undefined &&
			freshAt <= attachment.unansweredAt
		) {
			return null
		}
		return { ws, attachment, heardAt: freshAt }
	}

	#markUnanswered(ws: WebSocket) {
		try {
			const attachment = ws.deserializeAttachment() as SocketAttachment
			ws.serializeAttachment({ ...attachment, unansweredAt: Date.now() })
		} catch {
			// The socket closed meanwhile; it is offline either way.
		}
	}

	/**
	 * Runs holding a slot: committed ones plus those dispatched and awaiting
	 * the daemon's accept, so concurrent dispatches cannot overshoot the cap.
	 */
	#activeRunCount() {
		return this.ctx.storage.sql
			.exec<{ n: number }>(
				`SELECT COUNT(*) AS n FROM runs WHERE state IN ('dispatched', 'committed')`,
			)
			.one().n
	}

	async getStatus(): Promise<{
		online: boolean
		acceptingRuns: boolean
		revoked: boolean
		lastSeenAt: string | null
	}> {
		const live = this.#liveSocket()
		// Heartbeat pings are auto-responses that never wake this object, so
		// last_seen_at catches up here, at most once a minute.
		const snapshot = live ? this.#snapshot() : null
		const writtenAt = live
			? Math.max(
					this.#lastSeenWrittenAt,
					live.attachment.lastSeenWrittenAt ?? live.attachment.connectedAt,
				)
			: 0
		if (live && snapshot && live.heardAt - writtenAt >= lastSeenWriteEveryMs) {
			live.ws.serializeAttachment({
				...live.attachment,
				lastSeenWrittenAt: live.heardAt,
			})
			await this.#touchLastSeen(snapshot.ecid, live.heardAt)
		}
		return {
			online: Boolean(live),
			acceptingRuns: Boolean(
				live &&
				live.attachment.accepting &&
				this.#activeRunCount() < live.attachment.maxConcurrent,
			),
			revoked: Boolean(this.#revokedReason()),
			lastSeenAt: live ? new Date(live.heardAt).toISOString() : null,
		}
	}

	#recordHistory(input: {
		lease: ExecutionContextLease
		attempt: number
		position: number
		outcome: RunHistoryOutcome | null
		dispatchedAt: number
	}) {
		this.ctx.storage.sql.exec(
			`INSERT OR REPLACE INTO history
			 (run_id, attempt, requester_user_id, requester_handle, run_org_id,
			  dispatched_at, outcome, position)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			input.lease.runId,
			input.attempt,
			input.lease.requester.userId,
			input.lease.requester.handle,
			input.lease.orgId,
			input.dispatchedAt,
			input.outcome,
			input.position,
		)
	}

	// Check ownership synchronously with the queue insert or offer. The durable
	// failure row owns the ID through both record writes, even after a reset.
	// A busy or rejected answer would let routing try this run on another target.
	#runAdmission(runId: string, operation: 'dispatch' | 'handoff' | 'enqueue') {
		const row = this.ctx.storage.sql
			.exec<{
				state: string | null
				queued: number
				settling: number
				ended: number
			}>(
				`SELECT (SELECT state FROM runs WHERE run_id = ?1) AS state,
				 EXISTS(SELECT 1 FROM queued WHERE run_id = ?1) AS queued,
				 EXISTS(SELECT 1 FROM queued_failures WHERE run_id = ?1) AS settling,
				 EXISTS(SELECT 1 FROM queued_outcomes WHERE run_id = ?1) AS ended`,
				runId,
			)
			.one()
		if (row.settling) {
			throw new Error(
				'The queued run has ended and its failure is being recorded.',
			)
		}
		if (row.ended) throw new Error('The queued run has ended.')
		if (row.queued && operation === 'dispatch') {
			throw new Error('This run is already queued for dispatch.')
		}
		return row
	}

	/**
	 * Dispatch is the liveness and load probe: offline or busy answer at once;
	 * otherwise send `run.request`, wait for accept until `acceptBy`, then
	 * commit. Every attempt writes one history row.
	 */
	async dispatch(input: {
		request: EcpRunRequestBody
		lease: ExecutionContextLease
		runRecord: RunRecordHandle | null
		hopRecordingExpiresAt?: number
		position: number
		/**
		 * No caller waits on this run (a queued run), so nobody could send it
		 * to another target: it starts on `run.commit` and its loss is
		 * recorded here.
		 */
		unattended?: true
	}): Promise<{ outcome: DispatchOutcome; code?: string }> {
		return withWriteAttribution(
			{ actorUserId: input.lease.requester.userId },
			() => this.#dispatch(input),
		)
	}

	async #dispatch(
		input: Parameters<ExecutionContextSessionV1Base['dispatch']>[0],
	): Promise<{ outcome: DispatchOutcome; code?: string }> {
		const { lease } = input
		const operation = input.unattended ? 'handoff' : 'dispatch'
		// A reset can keep the socket and lose the promise sending its abort.
		// Flush that decision before reserving a new attempt for the same ID.
		const release = this.ctx.storage.sql
			.exec<{ sid: string }>(
				'SELECT sid FROM pending_aborts WHERE run_id = ?',
				lease.runId,
			)
			.toArray()[0]
		if (release) {
			// A queued failure may finish during the send. Reject the duplicate
			// now and recheck ownership before offering the run below.
			this.#runAdmission(lease.runId, operation)
			await this.#retryAbort(lease.runId, release.sid)
			if (input.unattended && !this.#stillQueued(lease.runId, Date.now())) {
				return { outcome: 'aborted' }
			}
		}
		const now = Date.now()
		const attempt =
			this.ctx.storage.sql
				.exec<{ n: number }>(
					`SELECT COUNT(*) AS n FROM history WHERE run_id = ?`,
					lease.runId,
				)
				.one().n + 1
		const record = (outcome: RunHistoryOutcome | null) =>
			this.#recordHistory({
				lease,
				attempt,
				position: input.position,
				outcome,
				dispatchedAt: now,
			})
		// The run is already offered, committed, or ended here (a queue drain
		// that restarted before deleting its row). Re-offering it would abort
		// or overwrite the live run, and a full context must not read as busy.
		const existing = this.#runAdmission(lease.runId, operation)
		if (
			existing.state !== null &&
			existing.state !== 'aborted' &&
			existing.state !== 'rejected'
		) {
			return {
				outcome: existing.state === 'dispatched' ? 'busy' : 'committed',
			}
		}
		if (this.#acceptWaiters.has(lease.runId)) return { outcome: 'busy' }
		if (this.#revokedReason()) {
			record('offline')
			return { outcome: 'offline', code: 'revoked' }
		}
		if (this.#paused()) {
			record('rejected')
			return { outcome: 'rejected', code: 'paused' }
		}
		const live = this.#liveSocket()
		if (!live) {
			record('offline')
			return { outcome: 'offline' }
		}
		if (
			input.request.sandboxHostCommands &&
			live.attachment.sandboxHostCommands !== true
		) {
			record('rejected')
			return { outcome: 'rejected', code: 'sandbox_daemon_outdated' }
		}
		if (
			this.#snapshot()?.grant.egress.mode === 'public-and-lan' &&
			live.attachment.asksBeforeWholeNetwork !== true
		) {
			record('rejected')
			return { outcome: 'rejected', code: 'whole_lan_daemon_outdated' }
		}
		if (
			!live.attachment.accepting ||
			this.#activeRunCount() >= live.attachment.maxConcurrent
		) {
			record('busy')
			return { outcome: 'busy' }
		}
		// Waiting for an earlier abort can consume the entire acceptance
		// window. This says nothing about whether the daemon responds.
		if (now >= input.request.acceptBy) {
			record('timeout')
			return { outcome: 'timeout', code: 'timeout' }
		}
		if (existing.state !== null && isState(runDispatchState, existing.state))
			nextState(runDispatchState, existing.state, { type: 'OFFER' })
		this.ctx.storage.sql.exec(
			`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by,
			   run_record_json, created_at)
			 VALUES (?, 'dispatched', ?, ?, ?, ?, ?)
			 ON CONFLICT(run_id) DO UPDATE SET state = 'dispatched',
			   lease_json = excluded.lease_json, deadline = excluded.deadline,
			   accept_by = excluded.accept_by,
			   run_record_json = excluded.run_record_json, ended_at = NULL
			 WHERE runs.state IN ${redispatchGuard}`,
			lease.runId,
			JSON.stringify(lease),
			input.request.deadline,
			input.request.acceptBy,
			input.runRecord ? JSON.stringify(input.runRecord) : null,
			now,
		)
		const accepted = new Promise<OfferAnswer>((resolve) => {
			const waiter = { resolve, sid: live.attachment.sid }
			this.#acceptWaiters.set(lease.runId, waiter)
			setTimeout(
				() => {
					if (this.#acceptWaiters.get(lease.runId) === waiter) {
						resolve({ accepted: false, code: 'timeout' })
					}
				},
				Math.max(0, input.request.acceptBy - Date.now()),
			)
		})
		let answer: OfferAnswer
		let sentInTime = false
		try {
			// A reset loses the in-memory timer. The alarm must still release the slot.
			await this.#ensureAlarm(input.request.acceptBy + ecpCommitGraceMs)
			if (this.#run(lease.runId)?.state !== 'dispatched') {
				record('aborted')
				return { outcome: 'aborted' }
			}
			// The caller's base URL is the app origin (kody.codes), but the daemon
			// only trusts the API origin it connected to.
			const sent = await this.#send(live.ws, 'run.request', {
				...input.request,
				apiUrl: live.attachment.apiOrigin ?? input.request.apiUrl,
				...(input.hopRecordingExpiresAt !== undefined &&
				input.hopRecordingExpiresAt > now
					? { hopRecordingExpiresAt: input.hopRecordingExpiresAt }
					: {}),
			})
			// Signing and other queued frames can also consume that window.
			sentInTime = sent && Date.now() < input.request.acceptBy
			answer = sent ? await accepted : null
		} finally {
			// Hold the run ID until this dispatch resumes, even if an earlier
			// timeout or socket replacement resolved the waiter during send.
			this.#acceptWaiters.delete(lease.runId)
		}
		if (!answer || live.ws.readyState !== WebSocket.OPEN) {
			this.#setRunState(lease.runId, 'aborted')
			record('offline')
			return { outcome: 'offline' }
		}
		if (!answer.accepted) {
			if (answer.code === 'busy') {
				this.#setRunState(lease.runId, 'rejected')
				record('busy')
				return { outcome: 'busy' }
			}
			const timedOut = answer.code === 'timeout'
			this.#setRunState(lease.runId, timedOut ? 'aborted' : 'rejected')
			record(timedOut ? 'timeout' : 'rejected')
			if (timedOut) {
				if (sentInTime) this.#markUnanswered(live.ws)
				await this.#abortOffer(live.ws, lease.runId)
			}
			return {
				outcome: timedOut ? 'timeout' : 'rejected',
				...(answer.code ? { code: answer.code } : {}),
			}
		}
		const acceptedAt = Date.now()
		if (
			acceptedAt > input.request.acceptBy ||
			this.#revokedReason() ||
			this.#paused() ||
			(input.unattended && !this.#stillQueued(lease.runId, acceptedAt))
		) {
			this.#setRunState(lease.runId, 'aborted')
			record('aborted')
			await this.#abortOffer(live.ws, lease.runId)
			return { outcome: 'aborted' }
		}
		nextState(runDispatchState, 'dispatched', { type: 'COMMIT' })
		const readySid =
			live.attachment.startAck && !input.unattended ? live.attachment.sid : null
		const committed = this.ctx.storage.sql.exec(
			`UPDATE runs SET state = 'committed', started_at = ?, ready_sid = ? WHERE run_id = ? AND state IN ${commitDispatchGuard}`,
			Date.now(),
			readySid,
			lease.runId,
		).rowsWritten
		if (committed === 0) {
			record('aborted')
			await this.#abortOffer(live.ws, lease.runId)
			return { outcome: 'aborted' }
		}
		// Hand off the queue row in the same storage turn as the commit. An
		// alarm or pause while run.commit is in flight cannot expire it too.
		if (input.unattended) {
			this.#assertQueuedTransition(lease.runId, 'finished')
			this.ctx.storage.sql.exec(
				'DELETE FROM queued WHERE run_id = ?',
				lease.runId,
			)
		}
		record(null)
		this.ctx.storage.sql.exec(
			`UPDATE history SET started_at = ?, ran_on = 'here' WHERE run_id = ? AND attempt = ?`,
			Date.now(),
			lease.runId,
			attempt,
		)
		await this.#ensureAlarm(
			readySid
				? Date.now() + ecpRunReadyWindowMs
				: input.request.deadline + ecpDeadlineCancelGraceMs,
		)
		await this.#send(live.ws, 'run.commit', {
			runId: lease.runId,
			...(readySid ? { startAck: true } : {}),
		})
		const staleAfter = runRecordHoldUntil(input.request.deadline)
		await Promise.all(
			[input.runRecord, this.#attachedParentRunRecord(lease.runId)].map(
				(handle) =>
					ensureRunRecordStarted({ env: this.env, handle, staleAfter }),
			),
		)
		return { outcome: 'committed' }
	}

	/**
	 * Holds a run that found this context offline until it reconnects, up to
	 * `expiresAt`. Dispatch on reconnect re-checks access and the grant.
	 */
	async enqueue(input: {
		request: EcpRunRequestBody
		lease: ExecutionContextLease
		runRecord: RunRecordHandle | null
		requires: Array<ExecuteRequirement>
		position: number
		expiresAt: number
	}) {
		const existing = this.#runAdmission(input.lease.runId, 'enqueue')
		if (
			!existing.queued &&
			existing.state !== null &&
			existing.state !== 'aborted' &&
			existing.state !== 'rejected'
		) {
			throw new Error('This run has already been offered or completed.')
		}
		this.ctx.storage.sql.exec(
			`INSERT INTO queued (run_id, request_json, lease_json, run_record_json,
			   requires_json, position, expires_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(run_id) DO NOTHING`,
			input.lease.runId,
			JSON.stringify(input.request),
			JSON.stringify(input.lease),
			input.runRecord ? JSON.stringify(input.runRecord) : null,
			JSON.stringify(input.requires),
			input.position,
			input.expiresAt,
			Date.now(),
		)
		await this.#ensureAlarm(this.#queueRecheckAt(Date.now(), input.expiresAt))
		// Expiry or dispatch settles a queued run, so its record waits that long.
		await ensureRunRecordStarted({
			env: this.env,
			handle: input.runRecord,
			staleAfter: runRecordHoldUntil(input.expiresAt),
		})
		// It may have come back between the offline probe and now.
		if (this.#liveSocket()) this.ctx.waitUntil(this.#drainQueue())
		return { queued: true }
	}

	/**
	 * A connected but silent daemon comes back through heartbeats, which the
	 * runtime answers without waking this object, so queued runs recheck it.
	 */
	#queueRecheckAt(now: number, expiresAt: number) {
		return this.#socket() ? Math.min(expiresAt, now + queuedRetryMs) : expiresAt
	}

	/** Queued runs waiting for this context, oldest first. */
	listQueued(): Array<{ runId: string; expiresAt: number; queuedAt: number }> {
		return this.ctx.storage.sql
			.exec<{ run_id: string; expires_at: number; created_at: number }>(
				`SELECT run_id, expires_at, created_at FROM queued ORDER BY created_at`,
			)
			.toArray()
			.map((row) => ({
				runId: row.run_id,
				expiresAt: row.expires_at,
				queuedAt: row.created_at,
			}))
	}

	#draining = false

	async #drainQueue() {
		if (this.#draining) return
		this.#draining = true
		try {
			const now = Date.now()
			await this.#expireQueued(now)
			const rows = this.ctx.storage.sql
				.exec<QueuedRow>(
					`SELECT run_id, request_json, lease_json, run_record_json,
					   requires_json, position, expires_at
					 FROM queued ORDER BY created_at`,
				)
				.toArray()
			for (const queued of rows) {
				if (!this.#liveSocket()) return
				// The drain runs under waitUntil: a throw (e.g. a D1 error) would be
				// an uncaught rejection that leaves the row without a retry (#4905).
				const outcome = await this.#dispatchQueued(queued).catch((error) => {
					Sentry.captureException(error, {
						tags: { 'execution_context.operation': 'queue_drain' },
					})
					return 'keep' as const
				})
				if (outcome === 'keep') {
					await this.#ensureAlarm(Date.now() + queuedRetryMs)
					return
				}
				if (!this.#stillQueued(queued.run_id)) continue
				this.#assertQueuedTransition(queued.run_id, 'finished')
				this.ctx.storage.sql.exec(
					`DELETE FROM queued WHERE run_id = ?`,
					queued.run_id,
				)
			}
		} finally {
			this.#draining = false
		}
	}

	// The connection can survive an object reset. Stage each decision in the
	// same storage turn as the state change, before waiting on the first send.
	#abortOffer(ws: WebSocket, runId: string) {
		const { sid } = ws.deserializeAttachment() as SocketAttachment
		const key = `${sid}:${runId}`
		const active = this.#abortSends.get(key)
		if (active) return active
		this.ctx.storage.sql.exec(
			'INSERT OR REPLACE INTO pending_aborts (run_id, sid) VALUES (?, ?)',
			runId,
			sid,
		)
		// This can itself run in the alarm that consumed the last wake-up.
		const task = this.#ensureAlarm(Date.now() + queuedRetryMs)
			.catch((error: unknown) => {
				// A retry wake is a fallback for a reset during signing. Failure to
				// schedule it must not strand the offer on a still-open socket.
				reportHandledError('execution-context-abort-alarm', error)
			})
			.then(() => this.#send(ws, 'run.abort', { runId }))
			.then(() => {
				// A send failure closes the socket, releasing its uncommitted holds.
				this.#forgetAbort(runId, sid)
			})
			.finally(() => this.#abortSends.delete(key))
		this.#abortSends.set(key, task)
		return task
	}

	#forgetAbort(runId: string, sid: string) {
		this.ctx.storage.sql.exec(
			'DELETE FROM pending_aborts WHERE run_id = ? AND sid = ?',
			runId,
			sid,
		)
	}

	#retryAbort(runId: string, sid: string) {
		const ws = this.#socket()
		if (!ws || (ws.deserializeAttachment() as SocketAttachment).sid !== sid) {
			this.#forgetAbort(runId, sid)
			return
		}
		return this.#abortOffer(ws, runId)
	}

	async #releaseOffers(offers: Array<{ run_id: string }>) {
		const ws = this.#socket()
		if (ws)
			await Promise.all(
				offers.map(({ run_id }) => this.#abortOffer(ws, run_id)),
			)
	}

	async #failAllQueued(message: string, name: string, reason: string) {
		// A pause can be lifted while record writes are still in flight.
		// Fence attended and queued offers before the first await.
		const offers = this.ctx.storage.sql
			.exec<{ run_id: string }>(
				`UPDATE runs SET state = 'aborted', ended_at = ?
			 WHERE state IN ${abortDispatchGuard} RETURNING run_id`,
				Date.now(),
			)
			.toArray()
		const rows = this.ctx.storage.sql
			.exec<{ run_id: string }>('SELECT run_id FROM queued')
			.toArray()
		for (const row of rows) {
			this.#assertQueuedTransition(row.run_id, 'finished')
			this.#stageQueuedFailure(row.run_id, message, name, reason)
		}
		await this.#releaseOffers(offers)
		for (const row of rows) await this.#settleQueuedFailure(row.run_id)
	}

	// Keep the outcome durable before the first external write. A resume
	// cannot dispatch it again and the alarm can retry after a reset.
	#stageQueuedFailure(
		runId: string,
		message: string,
		name: string,
		reason: string | null,
	) {
		const endedAt = Date.now()
		const staged = this.ctx.storage.transactionSync(() => {
			const inserted = this.ctx.storage.sql.exec(
				`INSERT INTO queued_failures (run_id, run_record_json, message, name, reason, ended_at)
				 SELECT run_id, run_record_json, ?, ?, ?, ? FROM queued WHERE run_id = ?
				 ON CONFLICT(run_id) DO NOTHING`,
				message,
				name,
				reason,
				endedAt,
				runId,
			).rowsWritten
			// Keep a bounded outcome for a parent that has not arrived yet.
			// No request, credentials or record handles outlive settlement.
			this.ctx.storage.sql.exec(
				`INSERT INTO queued_outcomes (run_id, requester_user_id, message, name, reason, ended_at)
				 SELECT f.run_id, json_extract(q.lease_json, '$.requester.userId'), f.message, f.name, f.reason, f.ended_at
				 FROM queued q JOIN queued_failures f ON q.run_id = f.run_id
				 WHERE f.run_id = ? AND f.ended_at IS NOT NULL
				 ON CONFLICT(run_id) DO NOTHING`,
				runId,
			)
			this.ctx.storage.sql.exec('DELETE FROM queued WHERE run_id = ?', runId)
			return inserted > 0
		})
		if (staged) {
			this.#logRunTerminal(runId, {
				outcome:
					reason === 'queue_expired'
						? 'expired'
						: reason === 'user_cancelled'
							? 'cancelled'
							: 'failed',
				failureReason: reason,
				cancelReason: reason === 'user_cancelled' ? reason : null,
				endedAt: new Date(endedAt).toISOString(),
				deadline: null,
			})
		}
	}

	// The handle stays durable through notification handoff. If a remote
	// write already won, preserve it and resume its pending handoff only.
	async #terminalRecord(
		handle: RunRecordHandle,
		error: unknown,
		finishedAt: string,
	) {
		return await recoverQueuedRunTerminal({
			env: this.env,
			handle,
			error,
			finishedAt,
		}).catch((error: unknown) => {
			// The alarm owns the retry. A failed read of one outcome must
			// not stop cancellation, notification or the next settlement.
			reportHandledError('execution-context-terminal-record-read', error)
			return undefined
		})
	}

	#settlingQueueFailures = new Set<string>()

	async #settleQueuedFailure(runId: string) {
		if (this.#settlingQueueFailures.has(runId)) {
			// An alarm can fire or a parent can join after the active write
			// read its handle. Keep a wake for any work it leaves behind.
			await this.#ensureAlarm(Date.now() + queuedRetryMs)
			return
		}
		const row = this.ctx.storage.sql
			.exec<{
				run_record_json: string | null
				name: string
				message: string
				reason: string | null
				ended_at: number | null
			}>(
				'SELECT run_record_json, name, message, reason, ended_at FROM queued_failures WHERE run_id = ?',
				runId,
			)
			.toArray()[0]
		if (!row) return
		// A previous version could have re-enqueued this ID while the original
		// failure was pending. Never dispatch that copy once the alarm settles it.
		this.ctx.storage.sql.exec('DELETE FROM queued WHERE run_id = ?', runId)
		this.#settlingQueueFailures.add(runId)
		try {
			// Keep a durable wake while either record is being written.
			await this.#ensureAlarm(Date.now() + queuedRetryMs)
			// Settlement may be retried well after a more recent occurrence has
			// finished. Older preview rows have no end time, so use the handle's
			// start as a conservative lower bound rather than stamp them as new.
			const finishedAt =
				row.ended_at === null ? undefined : new Date(row.ended_at).toISOString()
			const error = Object.assign(new Error(row.message), { name: row.name })
			const metadataForFailure = (metadata: Record<string, unknown>) =>
				row.reason ? markQueuedAttemptExpired(metadata, row.reason) : metadata
			if (row.run_record_json) {
				const handle = JSON.parse(row.run_record_json) as RunRecordHandle
				handle.context.metadata = metadataForFailure(
					handle.context.metadata ?? {},
				)
				const finished = await finishRunRecord({
					env: this.env,
					handle,
					status: 'error',
					error,
					skipIfTerminal: true,
					finishedAt: finishedAt ?? handle.startedAt,
				})
				if (
					!finished &&
					!(await this.#terminalRecord(
						handle,
						error,
						finishedAt ?? handle.startedAt,
					))
				)
					return
				this.ctx.storage.sql.exec(
					'UPDATE queued_failures SET run_record_json = NULL WHERE run_id = ?',
					runId,
				)
			}
			if (
				(await this.#finishAttachedParentRunRecord(
					runId,
					{ status: 'error', error, skipIfTerminal: true, finishedAt },
					metadataForFailure,
				)) &&
				!this.#attachedParentRunRecord(runId)
			) {
				this.ctx.storage.sql.exec(
					'DELETE FROM queued_failures WHERE run_id = ?',
					runId,
				)
			}
		} finally {
			this.#settlingQueueFailures.delete(runId)
		}
	}

	/** Queued runs being handed to the daemon now; a cancel waits them out. */
	#dispatchingQueued = new Set<string>()

	#assertQueuedTransition(runId: string, to: QueuedRunState) {
		nextState(
			queuedRunState,
			this.#dispatchingQueued.has(runId) ? 'starting' : 'queued',
			{
				type: (() => {
					switch (to as string) {
						case 'queued':
							return 'RELEASE_HANDOFF' as const
						case 'starting':
							return 'START_HANDOFF' as const
						case 'finished':
							return 'FINISH' as const
						case 'cancelled':
							return 'CANCEL' as const
						case 'expired':
							return 'EXPIRE' as const
						default:
							throw new IllegalStateTransitionError(
								queuedRunState.id,
								this.#dispatchingQueued.has(runId) ? 'starting' : 'queued',
								{ type: String(to) },
							)
					}
				})(),
			},
		)
	}

	#stillQueued(runId: string, unexpiredAt?: number) {
		const row = this.ctx.storage.sql
			.exec<{ expires_at: number }>(
				`SELECT expires_at FROM queued WHERE run_id = ?`,
				runId,
			)
			.toArray()[0]
		return (
			row !== undefined &&
			(unexpiredAt === undefined || row.expires_at > unexpiredAt)
		)
	}

	async #dispatchQueued(queued: QueuedRow): Promise<'done' | 'keep'> {
		const lease = JSON.parse(queued.lease_json) as ExecutionContextLease
		const request = JSON.parse(queued.request_json) as EcpRunRequestBody
		const requires = JSON.parse(
			queued.requires_json,
		) as Array<ExecuteRequirement>
		const handle = queued.run_record_json
			? (JSON.parse(queued.run_record_json) as RunRecordHandle)
			: null
		const fail = async (message: string, name: string) => {
			// A person may have cancelled it meanwhile; that already ended it.
			if (!this.#stillQueued(queued.run_id)) return 'done' as const
			this.#assertQueuedTransition(queued.run_id, 'finished')
			this.#stageQueuedFailure(queued.run_id, message, name, null)
			await this.#settleQueuedFailure(queued.run_id)
			return 'done' as const
		}
		const row = await getExecutionContext(this.env.APP_DB, lease.ecid)
		if (!row || row.revoked_at) {
			return await fail(
				'The execution context this run was queued for was removed before it reconnected (execution_context_unavailable).',
				'ExecutionContextUnavailable',
			)
		}
		const member = await this.env.APP_DB.prepare(
			`SELECT 1 AS ok FROM org_memberships m JOIN users u ON u.stable_user_id = m.user_id
			 WHERE m.org_id = ? AND m.user_id = ? AND m.deleted_at IS NULL AND u.deleted_at IS NULL`,
		)
			.bind(lease.orgId, lease.requester.userId)
			.first()
		if (!member) {
			return await fail(
				`${row.name} reconnected, but the person this run acts as no longer has an active membership in the org, so it did not run (execution_context_access_lost).`,
				'ExecutionContextAccessLost',
			)
		}
		const access = await loadContextAccess(this.env.APP_DB, row, {
			userId: lease.requester.userId,
			orgId: lease.orgId,
		})
		if (!access.usable) {
			return await fail(
				`${row.name} reconnected, but the person this run acts as can no longer use it (${access.unusableReason ?? 'not_granted'}), so it did not run (execution_context_access_lost).`,
				'ExecutionContextAccessLost',
			)
		}
		const profileRefusal = await queuedProfileRefusal({
			env: this.env,
			lease,
			context: row,
		})
		if (profileRefusal) {
			return await fail(
				`${row.name} reconnected, but ${profileRefusal}, so it did not run (execution_context_access_lost).`,
				'ExecutionContextAccessLost',
			)
		}
		const grant = parseGrant(row)
		const refusal = grantRefusal({
			grant,
			requires,
			capabilities: parseCapabilities(row),
			sharedRun: lease.sharedRun,
		})
		if (refusal) {
			return await fail(
				`${row.name} reconnected, but its grant no longer allows this run (${refusal}), so it did not run (context_not_usable).`,
				'ExecutionContextNotUsable',
			)
		}
		if (request.source.kind === 'code') {
			const sandbox = await hostCommandSandbox(
				this.env.APP_DB,
				row,
				{ orgId: lease.orgId, userId: lease.requester.userId },
				request.sandboxHostCommands === true,
			)
			if (sandbox === 'outdated')
				return await fail(
					'Update this daemon to support sandboxed team commands.',
					'ExecutionContextNotUsable',
				)
			if (sandbox === 'required') request.sandboxHostCommands = true
		}
		if (!this.#stillQueued(queued.run_id)) return 'done'
		if (this.#paused()) return 'keep'
		if (queued.expires_at <= Date.now()) {
			await this.#expireQueued(Date.now())
			return 'done'
		}
		this.#assertQueuedTransition(queued.run_id, 'starting')
		this.#dispatchingQueued.add(queued.run_id)
		const now = Date.now()
		// The lease carries the surface's cloud budget; the grant, which may
		// have changed while queued, caps or overrides it only when explicit.
		const queuedTimeoutMs = Math.min(
			contextRunTimeoutMs({
				grant,
				surfaceTimeoutMs:
					typeof lease.surfaceTimeoutMs === 'number'
						? lease.surfaceTimeoutMs
						: typeof request.limits?.timeoutMs === 'number'
							? request.limits.timeoutMs
							: grant.limits.timeoutMs,
			}),
			ecpGrantMaximums.timeoutMs,
		)
		const deadline = now + queuedTimeoutMs
		let dispatched: Awaited<
			ReturnType<ExecutionContextSessionV1Base['dispatch']>
		>
		try {
			dispatched = await this.dispatch({
				request: {
					...request,
					deadline,
					acceptBy: now + ecpDefaultAcceptWindowMs,
					grantVersion: row.grant_version,
					limits: {
						timeoutMs: queuedTimeoutMs,
						maxResultBytes: grant.payload.maxResultBytes,
						memoryMb: grant.limits.memoryMb,
					},
				},
				lease: {
					...lease,
					deadline,
					timeoutMs: queuedTimeoutMs,
					runtime: grant.runtime,
				},
				runRecord: handle
					? {
							...handle,
							context: {
								...handle.context,
								metadata: markQueuedAttemptRan(handle.context.metadata ?? {}),
							},
						}
					: null,
				position: queued.position,
				hopRecordingExpiresAt: row.hop_recording_expires_at ?? undefined,
				unattended: true,
			})
		} finally {
			if (this.#stillQueued(queued.run_id))
				this.#assertQueuedTransition(queued.run_id, 'queued')
			this.#dispatchingQueued.delete(queued.run_id)
		}
		switch (dispatched.outcome) {
			case 'committed':
				return 'done'
			case 'rejected':
				return await fail(
					dispatched.code === 'whole_lan_daemon_outdated'
						? `${row.name}: ${wholeNetworkDaemonUpgradeMessage}`
						: `${row.name} reconnected and refused this run (${dispatched.code ?? 'rejected'}).`,
					'ExecutionContextRejected',
				)
			default:
				return 'keep'
		}
	}

	async #expireQueued(now: number) {
		const expired = this.ctx.storage.sql
			.exec<{ run_id: string; created_at: number }>(
				`SELECT run_id, created_at FROM queued WHERE expires_at <= ?`,
				now,
			)
			.toArray()
		const name = this.#snapshot()?.name ?? 'The execution context'
		for (const row of expired) {
			this.#assertQueuedTransition(row.run_id, 'expired')
			const minutes = Math.round((now - row.created_at) / 60_000)
			this.#stageQueuedFailure(
				row.run_id,
				`${name} did not take the queued run within ${minutes} minutes (offline or busy), so it expired without running (execution_context_queue_expired).`,
				'ExecutionContextQueueExpired',
				'queue_expired',
			)
		}
		for (const row of expired) await this.#settleQueuedFailure(row.run_id)
	}

	#setRunState(
		runId: string,
		state: Extract<RunDispatchState, 'aborted' | 'rejected'>,
	) {
		const guard = state === 'aborted' ? abortDispatchGuard : rejectDispatchGuard
		this.ctx.storage.sql.exec(
			`UPDATE runs SET state = ?, ended_at = ? WHERE run_id = ?
			   AND state IN ${guard}`,
			state,
			Date.now(),
			runId,
		)
	}

	#run(runId: string): RunRow | null {
		return (
			this.ctx.storage.sql
				.exec<RunRow>(
					`SELECT run_id, state, lease_json, deadline, accept_by, run_record_json,
					   result_json, cancel_reason, started_at, ended_at
					 FROM runs WHERE run_id = ?`,
					runId,
				)
				.toArray()[0] ?? null
		)
	}

	/** First terminal state wins; every later one is recorded, not returned. */
	/**
	 * False only when the daemon had to confirm it was ready and never did,
	 * so it cannot have started the run.
	 */
	#runMayHaveStarted(runId: string) {
		const row = this.ctx.storage.sql
			.exec<{ ready_sid: string | null; ready_at: number | null }>(
				`SELECT ready_sid, ready_at FROM runs WHERE run_id = ?`,
				runId,
			)
			.toArray()[0]
		return !row || row.ready_sid === null || row.ready_at !== null
	}

	/** The daemon is ready: tell it to start, or to drop a run that ended. */
	async #onRunReady(ws: WebSocket, runId: string, seq: number) {
		const sid = (ws.deserializeAttachment() as SocketAttachment).sid
		const now = Date.now()
		// The window closes on the clock, not when the alarm gets to it.
		const marked = this.ctx.storage.sql.exec(
			`UPDATE runs SET ready_at = ?
			 WHERE run_id = ? AND state = 'committed' AND ready_sid = ?
			   AND ready_at IS NULL AND started_at + ? > ?`,
			now,
			runId,
			sid,
			ecpRunReadyWindowMs,
			now,
		).rowsWritten
		if (marked > 0) {
			await this.#send(ws, 'run.start', { runId }, seq)
			return
		}
		const late = this.#unreadyRuns(
			'run_id = ? AND ready_sid = ?',
			runId,
			sid,
		)[0]
		if (late) {
			await this.#loseRun(late)
			return
		}
		// A duplicate ready may race the start frame. A run that already
		// started or a different, still-open offer must not be aborted.
		const state = this.#run(runId)?.state
		if (state !== 'committed' && state !== 'dispatched') {
			await this.#send(ws, 'run.abort', { runId }, seq)
		}
	}

	/** Committed runs whose daemon never said it was ready. */
	#unreadyRuns(where: string, ...bindings: Array<string | number>) {
		return this.ctx.storage.sql
			.exec<RunRow>(
				`SELECT run_id, state, lease_json, deadline, accept_by, run_record_json,
				   result_json, cancel_reason, started_at, ended_at
				 FROM runs
				 WHERE state = 'committed' AND ready_sid IS NOT NULL
				   AND ready_at IS NULL AND ${where}`,
				...bindings,
			)
			.toArray()
	}

	/**
	 * Ends a committed run whose context is gone. A run that never started
	 * can still go to a later target, which finishes the same run record, so
	 * its record is left for the caller: `recordLostRun` when no target takes
	 * it. A caller that never comes back leaves the record to the run log's
	 * stale running pass.
	 */
	async #loseRun(run: RunRow) {
		const mayHaveStarted = this.#runMayHaveStarted(run.run_id)
		const ended = this.#finishRun(run.run_id, 'lost', {
			failureReason: 'execution_context_lost',
			errorSummary: mayHaveStarted ? lostSummary : lostBeforeStartSummary,
		})
		if (!ended) return
		if (mayHaveStarted) {
			await this.#finishRunRecord(run, { lost: true })
		} else {
			const { ready_sid } = this.ctx.storage.sql
				.exec<{ ready_sid: string }>(
					'SELECT ready_sid FROM runs WHERE run_id = ?',
					run.run_id,
				)
				.one()
			await this.#retryAbort(run.run_id, ready_sid)
		}
	}

	/** Writes the lost run record the caller was left to settle. */
	async recordLostRun(input: { runId: string }) {
		const run = this.#run(input.runId)
		if (run?.state !== 'lost') return { recorded: false }
		await this.#finishRunRecord(run, { lost: true })
		return { recorded: true }
	}

	#finishRun(
		runId: string,
		state: 'succeeded' | 'failed' | 'cancelled' | 'lost',
		extra: {
			resultJson?: string
			cancelReason?: string
			failureReason?: string
			errorSummary?: string
		} = {},
	) {
		nextState(runDispatchState, 'committed', {
			type: (() => {
				switch (state as string) {
					case 'dispatched':
						return 'OFFER' as const
					case 'committed':
						return 'COMMIT' as const
					case 'succeeded':
						return 'SUCCEED' as const
					case 'failed':
						return 'FAIL' as const
					case 'cancelled':
						return 'CANCEL' as const
					case 'lost':
						return 'LOSE' as const
					case 'rejected':
						return 'REJECT' as const
					case 'aborted':
						return 'ABORT' as const
					default:
						throw new IllegalStateTransitionError(
							runDispatchState.id,
							'committed',
							{ type: String(state) },
						)
				}
			})(),
		})
		const now = Date.now()
		const changed = this.ctx.storage.sql
			.exec<{ deadline: number }>(
				`UPDATE runs SET state = ?, ended_at = ?,
				   result_json = COALESCE(?, result_json),
				   cancel_reason = COALESCE(?, cancel_reason)
				 WHERE run_id = ? AND state IN ${finishDispatchGuard} RETURNING deadline`,
				state,
				now,
				extra.resultJson ?? null,
				extra.cancelReason ?? null,
				runId,
			)
			.toArray()[0]
		if (!changed) return false
		this.ctx.storage.sql.exec(
			`UPDATE history SET outcome = ?, ended_at = ?, cancel_reason = ?,
			   failure_reason = ?, error_summary = ?, ran_on = 'here'
			 WHERE run_id = ? AND started_at IS NOT NULL AND outcome IS NULL`,
			state,
			now,
			extra.cancelReason ?? null,
			extra.failureReason ?? null,
			extra.errorSummary ?? null,
			runId,
		)
		this.#logRunTerminal(
			runId,
			leaseRunDiagnostic(
				{
					state,
					cancel_reason: extra.cancelReason ?? null,
					ended_at: now,
					deadline: changed.deadline,
				},
				now,
			),
		)
		for (const waiter of this.#resultWaiters.get(runId) ?? []) {
			waiter.resolve(true)
		}
		this.#resultWaiters.delete(runId)
		this.ctx.waitUntil(this.#endRunWriteLease(runId))
		return true
	}

	#logRunTerminal(
		runId: string,
		{
			outcome,
			failureReason,
			cancelReason,
			endedAt,
			deadline,
		}: Pick<
			LeaseRunDiagnostic,
			'outcome' | 'failureReason' | 'cancelReason' | 'endedAt' | 'deadline'
		>,
	) {
		console.info({
			event: 'execution_context_run_terminal',
			runId,
			executionContextId: this.#snapshot()?.ecid ?? null,
			outcome,
			failureReason,
			cancelReason,
			endedAt,
			deadline,
		})
	}

	/** Ends the write lease the run's hops shared (it lapses on its own otherwise). */
	async #endRunWriteLease(runId: string) {
		try {
			const row = this.ctx.storage.sql
				.exec<{ lease_json: string }>(
					`SELECT lease_json FROM runs WHERE run_id = ?`,
					runId,
				)
				.toArray()[0]
			if (!row) return
			const lease = JSON.parse(row.lease_json) as ExecutionContextLease
			const person = await this.env.APP_DB.prepare(
				`SELECT personal_org_id FROM users
				 WHERE stable_user_id = ? AND deleted_at IS NULL`,
			)
				.bind(lease.requester.userId)
				.first<{ personal_org_id: string | null }>()
			await endRunAccountWriteLease({
				env: this.env,
				ownerId: personalOrgIdForPerson({
					userId: lease.requester.userId as PersonId,
					personalOrgId: (person?.personal_org_id ?? null) as OwnerId | null,
				}),
				runKey: `${lease.ecid}:${lease.runId}`,
			})
		} catch (error) {
			reportHandledError('end-run-account-write-lease', error)
		}
	}

	/**
	 * The daemon reports each host command's end (ADR 0093). The start was
	 * audited when Kody authorized it; this closes the record by commandId.
	 */
	async #onCommandFinished(body: Record<string, unknown>) {
		const text = (value: unknown, max: number) =>
			typeof value === 'string' ? value.slice(0, max) : null
		const num = (value: unknown) =>
			typeof value === 'number' && Number.isFinite(value) ? value : null
		const runId = text(body.runId, 128)
		let actor: ExecutionContextAuditInput['actor'] = null
		let orgId: string | null = null
		if (runId) {
			const row = this.ctx.storage.sql
				.exec<{ lease_json: string }>(
					`SELECT lease_json FROM runs WHERE run_id = ? LIMIT 1`,
					runId,
				)
				.toArray()[0]
			if (row) {
				const lease = JSON.parse(row.lease_json) as ExecutionContextLease
				actor = lease.requester
				orgId = lease.orgId
			}
		}
		await this.recordAudit({
			event: 'command_finished',
			actor,
			orgId,
			detail: fitAuditStrings(
				{
					commandId: text(body.commandId, 80),
					runId,
					command: text(body.command, 500),
					cwd: text(body.cwd, 1024),
					exitCode: num(body.exitCode),
					signal: text(body.signal, 32),
					durationMs: num(body.durationMs),
					background: body.background === true,
					reason: text(body.reason, 64),
				},
				['cwd', 'command'],
			),
		})
	}

	#settlingRunRecords = new Set<string>()
	#pendingHopRecordings = new Map<
		string,
		{
			expiresAt: number
			offset: number
			bytes: number
			chunks: Array<string>
			done: boolean
		}
	>()
	#bufferedHopRecordingBytes = 0

	// WebSocket handlers can overlap while a run log RPC is in flight.
	// Serialize only the writes for this build, leaving other runs free.
	#buildWrites = new Map<
		string,
		{
			next: number
			chars: number
			write: Promise<boolean>
		}
	>()

	async #onBuildLog(runId: string, body: Record<string, unknown>) {
		const { offset, lines } = body
		if (
			typeof offset !== 'number' ||
			!Number.isSafeInteger(offset) ||
			offset < 0 ||
			!Array.isArray(lines) ||
			!lines.length ||
			offset + lines.length > ecpBuildLogMaxLines ||
			!lines.every(
				(line) =>
					typeof line === 'string' && line.length <= ecpBuildLogLineLimit,
			)
		)
			return
		const run = this.#run(runId)
		if (
			!run ||
			run.state !== 'committed' ||
			run.deadline < Date.now() ||
			!this.#runMayHaveStarted(runId)
		)
			return
		const lease = JSON.parse(run.lease_json) as ExecutionContextLease
		const pending = this.#buildWrites.get(runId)
		// Reserve positions only in memory while writes are queued. A failed
		// queue or a session restart must replay from the last confirmed write.
		const cursor = pending?.next ?? lease.buildLogOffset ?? 0
		// Only the committed lease identifies the owner and workflow. An
		// ordinary run or a different run ID cannot supply a destination.
		if (
			!lease.buildWorkflowId ||
			lease.sharedRun ||
			offset > cursor ||
			offset + lines.length <= cursor
		)
			return
		const fresh: Array<string> = lines.slice(cursor - offset)
		const chars = fresh.reduce(
			(sum, line) => sum + line.length,
			pending?.chars ?? lease.buildLogChars ?? 0,
		)
		if (chars > ecpBuildLogMaxChars) return
		const next = offset + lines.length
		const buildId = lease.buildWorkflowId
		const write = (pending?.write ?? Promise.resolve(true))
			.then(async (available) => {
				if (!available) return false
				const { reportBuilderOutput } =
					await import('#worker/run-records/build-progress.ts')
				const deliver = () =>
					reportBuilderOutput(
						this.env,
						ownerIdFromStored(lease.orgId),
						buildId,
						fresh,
						{ offset: cursor, contextRunId: runId, upload: body.upload },
					)
				// A lost response can hide a committed append. RunLog deduplicates
				// by lease and offset, including partial multi-batch replays.
				if (!(await deliver()) && !(await deliver())) return false
				this.ctx.storage.sql.exec(
					`UPDATE runs SET lease_json = json_set(lease_json, '$.buildLogOffset', ?, '$.buildLogChars', ?)
					 WHERE run_id = ? AND state = 'committed'`,
					next,
					chars,
					runId,
				)
				return true
			})
			.catch((error: unknown) => {
				reportHandledError('context-build-output', error)
				return false
			})
		this.#buildWrites.set(runId, { next, chars, write })
		try {
			await write
		} finally {
			if (this.#buildWrites.get(runId)?.write === write)
				this.#buildWrites.delete(runId)
		}
	}

	async #onRunResult(ws: WebSocket, frame: EcpFramePayload) {
		const runId = typeof frame.body.runId === 'string' ? frame.body.runId : ''
		const receivedAt = Date.now()
		// Persist the outcome before the alarm can win or the daemon can
		// discard its copy. A slow log store must never cancel a completed run.
		await this.#applyRunResult(frame.body, receivedAt)
		await this.#send(ws, 'run.result.ack', { runId }, frame.seq)
	}

	#discardHopRecording(runId: string) {
		const pending = this.#pendingHopRecordings.get(runId)
		if (pending) this.#bufferedHopRecordingBytes -= pending.bytes
		this.#pendingHopRecordings.delete(runId)
	}

	#onRunHops(body: Record<string, unknown>) {
		const now = Date.now()
		for (const [id, pending] of this.#pendingHopRecordings)
			if (pending.expiresAt <= now) this.#discardHopRecording(id)
		const { runId, expiresAt, offset, done } = body
		if (
			typeof runId !== 'string' ||
			typeof expiresAt !== 'number' ||
			!Number.isSafeInteger(expiresAt) ||
			expiresAt <= now ||
			expiresAt > now + hopRecordingWindowMs
		)
			return
		const run = this.#run(runId)
		if (
			!run?.started_at ||
			run.started_at < expiresAt - hopRecordingWindowMs ||
			run.started_at >= expiresAt
		)
			return
		const pending = this.#pendingHopRecordings.get(runId) ?? {
			expiresAt,
			offset: 0,
			bytes: 0,
			chunks: [],
			done: false,
		}
		if (pending.done) return
		const samples = readHopRecordingChunk(body.samples)
		if (
			pending.expiresAt !== expiresAt ||
			offset !== pending.offset ||
			!samples ||
			typeof done !== 'boolean' ||
			(!done && samples.length !== ecpHopRecordingChunkSize)
		) {
			this.#discardHopRecording(runId)
			countHopRecordingFailure('chunk')
			return
		}
		const chunk = JSON.stringify(samples).slice(1, -1)
		const bytes = chunk.length + 1
		if (
			this.#bufferedHopRecordingBytes + bytes >
			maxBufferedHopRecordingBytes
		) {
			this.#discardHopRecording(runId)
			countHopRecordingFailure('buffer')
			return
		}
		pending.chunks.push(chunk)
		pending.bytes += bytes
		pending.offset += samples.length
		pending.done = done
		this.#bufferedHopRecordingBytes += bytes
		this.#pendingHopRecordings.set(runId, pending)
		if (done && run.state !== 'committed')
			this.#publishSettledHopRecording(runId)
	}

	#publishSettledHopRecording(runId: string) {
		const pending = this.#pendingHopRecordings.get(runId)
		if (!pending?.done || this.#settlingRunRecords.has(runId)) return
		this.#discardHopRecording(runId)
		if (pending.expiresAt <= Date.now()) return
		this.ctx.waitUntil(
			this.#publishHopRecording(runId, pending.expiresAt, pending.chunks).catch(
				() => countHopRecordingFailure('publish'),
			),
		)
	}

	async #publishHopRecording(
		runId: string,
		expiresAt: number,
		chunks: Array<string>,
	) {
		const run = this.#run(runId)
		const contextId = this.#snapshot()?.ecid
		if (
			!run ||
			!contextId ||
			!['succeeded', 'failed', 'cancelled'].includes(run.state)
		)
			return
		const current = async () => {
			const row = await getExecutionContext(this.env.APP_DB, contextId)
			return (
				row &&
				!row.revoked_at &&
				row.hop_recording_expires_at === expiresAt &&
				expiresAt > Date.now()
			)
		}
		if (!(await current())) return
		const parentJson = this.ctx.storage.sql
			.exec<{ hop_recording_parent_json: string | null }>(
				`SELECT hop_recording_parent_json FROM runs WHERE run_id = ?`,
				runId,
			)
			.toArray()[0]?.hop_recording_parent_json
		const parent = parentJson
			? (JSON.parse(parentJson) as HopRecordingRunIdentity)
			: null
		const own = run.run_record_json
			? (JSON.parse(run.run_record_json) as HopRecordingRunIdentity)
			: null
		const samples = `[${chunks.filter(Boolean).join(',')}]`
		const publish = (handle: HopRecordingRunIdentity) =>
			this.#writeHopRecording(contextId, handle, samples, current).catch(() =>
				countHopRecordingFailure('publish'),
			)
		await Promise.all([
			...(own ? [publish(own)] : []),
			...(parent && (parent.id !== own?.id || parent.userId !== own.userId)
				? [publish(parent)]
				: []),
		])
	}

	async #writeHopRecording(
		contextId: string,
		handle: HopRecordingRunIdentity,
		samples: string,
		current: () => Promise<boolean | null>,
	) {
		const bucket = this.env.REPO_SESSION_BLOBS
		if (!bucket) throw new Error('Hop recording bucket is unavailable.')
		const key = hopRecordingKey(contextId, handle.userId, handle.id)
		const artifactExpiresAt = Date.now() + hopRecordingRetentionMs
		const artifact = await withDeadline(
			{ label: 'hop_recording.write', timeoutMs: outboundTimeoutMs.r2 },
			() =>
				bucket.put(key, samples, {
					onlyIf: { etagDoesNotMatch: '*' },
					httpMetadata: { contentType: 'application/json' },
				}),
		)
		if (!artifact) return
		let linked = false
		try {
			if (!(await current())) return
			const result = await withDeadline(
				{
					label: 'hop_recording.link',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					runLogRpc({
						env: this.env,
						userId: handle.userId,
					}).linkHopRecording({
						runId: handle.id,
						contextId,
						key,
						expiresAt: artifactExpiresAt,
					}),
			)
			linked = result.linked
		} finally {
			if (!linked)
				await withDeadline(
					{ label: 'hop_recording.discard', timeoutMs: outboundTimeoutMs.r2 },
					() => bucket.delete(key),
				)
		}
	}

	/**
	 * A daemon that lists the committed runs it still holds in hello lets the
	 * rest end now instead of at deadline + grace. Older daemons omit
	 * `heldRuns`, so the alarm still decides for them. A run is never re-run.
	 * A held run Kody already ended while the daemon was away (a cancel it
	 * missed, or lost at its deadline) gets a `run.cancel` so it stops.
	 */
	async #reconcileHeldRuns(ws: WebSocket, body: Record<string, unknown>) {
		if (!Array.isArray(body.heldRuns)) return
		const held = new Set(
			body.heldRuns.filter((id): id is string => typeof id === 'string'),
		)
		// Snapshot first: a run committed while results apply is not stale.
		const committed = this.ctx.storage.sql
			.exec<RunRow>(
				`SELECT run_id, state, lease_json, deadline, accept_by, run_record_json,
				   result_json, cancel_reason, started_at, ended_at
				 FROM runs WHERE state = 'committed'`,
			)
			.toArray()
		const pending = Array.isArray(body.pendingResults)
			? body.pendingResults
			: []
		const receivedAt = Date.now()
		for (const result of pending) {
			if (result && typeof result === 'object') {
				await this.#applyRunResult(
					result as Record<string, unknown>,
					receivedAt,
				)
			}
		}
		for (const runId of held) {
			const run = this.#run(runId)
			if (run?.state !== 'cancelled' && run?.state !== 'lost') continue
			const reason =
				ecpCancelReasons.find((known) => known === run.cancel_reason) ??
				'deadline'
			await this.#send(ws, 'run.cancel', { runId, reason })
		}
		for (const run of committed) {
			if (held.has(run.run_id)) continue
			await this.#loseRun(run)
		}
	}

	async #applyRunResult(body: Record<string, unknown>, receivedAt: number) {
		const runId = typeof body.runId === 'string' ? body.runId : ''
		const run = this.#run(runId)
		if (!run || run.state !== 'committed') return
		return withWriteAttribution(
			{ actorUserId: readLeaseDetails(run).requester?.userId },
			() => this.#settleResult(run, body, receivedAt),
		)
	}

	async #settleResult(
		run: RunRow,
		body: Record<string, unknown>,
		receivedAt: number,
	) {
		const runId = run.run_id
		const timing = runTiming(body.timing, run.started_at, receivedAt)
		const result: ExecutionContextRunResult = {
			isError: body.isError === true,
			content: Array.isArray(body.content) ? body.content : [],
			structuredContent:
				body.structuredContent && typeof body.structuredContent === 'object'
					? (body.structuredContent as Record<string, unknown>)
					: {},
		}
		let boundedResult: ExecutionContextRunResult = result
		let resultJson = JSON.stringify(boundedResult)
		let resultBytes = new TextEncoder().encode(resultJson).byteLength
		const limit = maxRunOutcomeBytes
		if (resultBytes > limit && !boundedResult.isError) {
			boundedResult = limitExecutionContextRunResult(
				boundedResult,
				defaultExecutionResponseLimitBytes,
			)
			resultJson = JSON.stringify(boundedResult)
			resultBytes = new TextEncoder().encode(resultJson).byteLength
		}
		if (resultBytes > limit) {
			resultJson = JSON.stringify({
				isError: true,
				content: [{ type: 'text', text: 'Error: payload_too_large' }],
				structuredContent: {
					error: `The run's result was ${resultBytes} bytes; the maximum is ${limit} bytes (payload_too_large).`,
					errorCode: 'payload_too_large',
				},
			} satisfies ExecutionContextRunResult)
		}
		// Sanitized timing has its own bounds and does not consume the outcome budget.
		if (timing) {
			resultJson = `${resultJson.slice(0, -1)},"timing":${JSON.stringify(timing)}}`
		}
		const finalResult = JSON.parse(resultJson) as ExecutionContextRunResult
		if (finalResult.isError && body.cancelReason === 'deadline') {
			const ended = this.#finishRun(runId, 'cancelled', {
				resultJson,
				cancelReason: 'deadline',
				failureReason: 'deadline',
				errorSummary: cancelledSummary(
					this.#contextName(),
					'deadline',
					run,
					timing,
				),
			})
			if (ended) {
				await this.#settleRunRecord(run, { cancelled: 'deadline', timing })
			}
			return
		}
		const finished = this.#finishRun(
			runId,
			finalResult.isError ? 'failed' : 'succeeded',
			{
				resultJson,
				...(finalResult.isError ? summarizeRunFailure(finalResult) : {}),
			},
		)
		if (finished) await this.#settleRunRecord(run, finalResult)
	}

	async #settleRunRecord(run: RunRow, result: RunRecordOutcome) {
		this.#settlingRunRecords.add(run.run_id)
		try {
			await this.#finishRunRecord(run, result)
		} finally {
			this.#settlingRunRecords.delete(run.run_id)
			this.#publishSettledHopRecording(run.run_id)
		}
	}

	#pendingCancelRecords = new Map<string, () => void>()

	#rememberCancelTiming(runId: string, reported: unknown, receivedAt: number) {
		const acknowledge = this.#pendingCancelRecords.get(runId)
		if (!acknowledge) return
		const run = this.#run(runId)
		const timing = run && runTiming(reported, run.started_at, receivedAt)
		if (timing) {
			this.ctx.storage.sql.exec(
				`UPDATE runs SET result_json = ? WHERE run_id = ? AND state = 'cancelled' AND result_json IS NULL`,
				JSON.stringify({ timing }),
				runId,
			)
		}
		acknowledge()
	}

	#cancelledRunTiming(run: RunRow): ExecutionContextRunTiming | undefined {
		return JSON.parse(run.result_json ?? '{}').timing
	}

	#runFinishedAt(runId: string) {
		// The RunRow passed to settlement was read before #finishRun. Read
		// the time committed with the state, including for late attachments.
		const endedAt = this.ctx.storage.sql
			.exec<{ ended_at: number | null }>(
				'SELECT ended_at FROM runs WHERE run_id = ?',
				runId,
			)
			.toArray()[0]?.ended_at
		return endedAt == null ? undefined : new Date(endedAt).toISOString()
	}

	async #finishRunRecord(run: RunRow, result: RunRecordOutcome) {
		const outcome = this.#runRecordInputForResult(result, run)
		outcome.input.finishedAt = this.#runFinishedAt(run.run_id)
		const updateMetadata = outcome.timing
			? (metadata: Record<string, unknown>) =>
					withRunTiming(metadata, outcome.timing!)
			: 'lost' in result
				? withLostRunTiming
				: undefined
		if (run.run_record_json) {
			const handle = JSON.parse(run.run_record_json) as RunRecordHandle
			if (updateMetadata)
				handle.context.metadata = updateMetadata(handle.context.metadata ?? {})
			await this.#writeRunRecord(handle, outcome.input)
		}
		await this.#finishAttachedParentRunRecord(
			run.run_id,
			outcome.input,
			updateMetadata,
		)
	}

	#runRecordInputForResult(
		result:
			| ExecutionContextRunResult
			| { lost: true }
			| { cancelled: string; timing?: ExecutionContextRunTiming },
		run?: RunRow,
	): {
		input: Omit<Parameters<typeof finishRunRecord>[0], 'env' | 'handle'>
		timing?: ExecutionContextRunTiming
	} {
		if ('lost' in result) {
			return {
				input: {
					status: 'error',
					error: Object.assign(new Error(lostSummary), {
						name: 'ExecutionContextLost',
					}),
				},
			}
		}
		if ('cancelled' in result) {
			return {
				timing: result.timing,
				input: {
					status: 'error',
					error: Object.assign(
						new Error(
							cancelledSummary(
								this.#contextName(),
								result.cancelled,
								run,
								result.timing,
							),
						),
						{
							name: 'ExecutionContextRunCancelled',
						},
					),
				},
			}
		}
		const structured = result.structuredContent
		const failure = result.isError ? summarizeRunFailure(result) : null
		return {
			timing: result.timing,
			input: {
				status: failure ? 'error' : 'success',
				...(failure
					? {
							error: Object.assign(new Error(failure.errorSummary), {
								name: 'ExecutionContextRunFailed',
							}),
						}
					: { result: structured.result }),
			},
		}
	}

	/**
	 * Attach a parent automation run record (job, webhook, subscription) to a
	 * deferred context run so its terminal outcome updates the parent record
	 * and job scheduling status when the context run ends.
	 */
	async attachParentRunRecord(input: {
		runId: string
		parentRunRecord: RunRecordHandle
	}): Promise<{ attached: boolean }> {
		const attached = this.ctx.storage.transactionSync(() => {
			const outcome = this.ctx.storage.sql
				.exec<{ parent_run_id: string | null }>(
					'SELECT parent_run_id FROM queued_outcomes WHERE run_id = ?',
					input.runId,
				)
				.toArray()[0]
			if (outcome?.parent_run_id === input.parentRunRecord.id) return true
			this.ctx.storage.sql.exec(
				`INSERT INTO parent_run_records (run_id, handle_json)
				 VALUES (?, ?)
				 ON CONFLICT(run_id) DO UPDATE SET handle_json = excluded.handle_json
				 WHERE parent_run_records.handle_json IS NOT excluded.handle_json`,
				input.runId,
				JSON.stringify(input.parentRunRecord),
			)
			// Reuse the same durable settlement for parents that arrive after
			// cleanup. If the child still needs a write, leave its handle intact.
			if (outcome)
				this.ctx.storage.sql.exec(
					`INSERT INTO queued_failures (run_id,message,name,reason,ended_at)
				 SELECT run_id,message,name,reason,ended_at FROM queued_outcomes WHERE run_id = ?
				 ON CONFLICT(run_id) DO NOTHING`,
					input.runId,
				)
			return false
		})
		if (attached) return { attached: true }
		if (
			this.ctx.storage.sql
				.exec('SELECT 1 FROM queued_failures WHERE run_id = ?', input.runId)
				.toArray().length
		) {
			// Join the durable settlement. The current owner (or its retry)
			// finishes this parent with the original error and metadata.
			await this.#settleQueuedFailure(input.runId)
			return { attached: true }
		}
		const run = this.#run(input.runId)
		const queuedUntil = this.ctx.storage.sql
			.exec<{
				expires_at: number
			}>(`SELECT expires_at FROM queued WHERE run_id = ?`, input.runId)
			.toArray()[0]?.expires_at
		if (run) {
			if (run.state === 'succeeded' || run.state === 'failed') {
				const parsed = JSON.parse(
					run.result_json ?? '{}',
				) as ExecutionContextRunResult
				const outcome = this.#runRecordInputForResult(parsed, run)
				const settled = await this.#finishAttachedParentRunRecord(
					input.runId,
					outcome.input,
					outcome.timing
						? (metadata) => withRunTiming(metadata, outcome.timing!)
						: undefined,
				)
				return { attached: settled }
			}
			if (run.state === 'cancelled') {
				if (this.#settlingRunRecords.has(input.runId)) {
					return { attached: true }
				}
				const outcome = this.#runRecordInputForResult(
					{
						cancelled: run.cancel_reason ?? 'cancelled',
						timing: this.#cancelledRunTiming(run),
					},
					run,
				)
				const settled = await this.#finishAttachedParentRunRecord(
					input.runId,
					outcome.input,
					outcome.timing
						? (metadata) => withRunTiming(metadata, outcome.timing!)
						: undefined,
				)
				return { attached: settled }
			}
			if (run.state === 'lost') {
				const outcome = this.#runRecordInputForResult({ lost: true })
				const settled = await this.#finishAttachedParentRunRecord(
					input.runId,
					outcome.input,
					withLostRunTiming,
				)
				return { attached: settled }
			}
		}
		// A deferred run can still settle its parent only if it committed or
		// still has a queue row. A dropped offer can outlive that row.
		const holdUntil = run?.state === 'committed' ? run.deadline : queuedUntil
		if (holdUntil !== undefined) {
			await ensureRunRecordStarted({
				env: this.env,
				handle: input.parentRunRecord,
				staleAfter: runRecordHoldUntil(holdUntil),
			})
			return { attached: true }
		}
		// Run already left `queued` (expired, rejected, cancelled, or dropped)
		// before attachment arrived: finish the parent record as an error so it
		// never stays stuck in `running`.
		const historyRow = this.ctx.storage.sql
			.exec<{
				error_summary: string | null
				cancel_reason: string | null
				ended_at: number | null
			}>(
				`SELECT error_summary, cancel_reason, ended_at FROM history WHERE run_id = ? ORDER BY attempt DESC LIMIT 1`,
				input.runId,
			)
			.toArray()[0]
		const message =
			historyRow?.error_summary ??
			(historyRow?.cancel_reason
				? cancelledSummary(this.#contextName(), historyRow.cancel_reason)
				: 'Execution context run ended before its terminal result could be attached.')
		const settled = await this.#finishAttachedParentRunRecord(input.runId, {
			status: 'error',
			finishedAt:
				historyRow?.ended_at == null
					? input.parentRunRecord.startedAt
					: new Date(historyRow.ended_at).toISOString(),
			error: Object.assign(new Error(message), {
				name: 'ExecutionContextRunFailed',
			}),
		})
		return { attached: settled }
	}

	#attachedParentRunRecord(runId: string): RunRecordHandle | null {
		const row = this.ctx.storage.sql
			.exec<{ handle_json: string }>(
				`SELECT handle_json FROM parent_run_records WHERE run_id = ?`,
				runId,
			)
			.toArray()[0]
		return row ? (JSON.parse(row.handle_json) as RunRecordHandle) : null
	}

	async #finishAttachedParentRunRecord(
		runId: string,
		input: Omit<Parameters<typeof finishRunRecord>[0], 'env' | 'handle'>,
		metadataTransform?: (
			metadata: Record<string, unknown>,
		) => Record<string, unknown>,
	): Promise<boolean> {
		const parentHandle = this.#attachedParentRunRecord(runId)
		if (!parentHandle) return true
		const original = JSON.stringify(parentHandle)
		if (metadataTransform) {
			parentHandle.context.metadata = metadataTransform(
				parentHandle.context.metadata ?? {},
			)
		}
		let finished = false
		let status = input.status
		let finishedAt =
			input.finishedAt ??
			(input.skipIfTerminal ? undefined : this.#runFinishedAt(runId)) ??
			parentHandle.startedAt
		try {
			finished = await finishRunRecord({
				env: this.env,
				handle: parentHandle,
				...input,
				finishedAt,
			})
			if (!finished && input.skipIfTerminal) {
				const recorded = await this.#terminalRecord(
					parentHandle,
					input.error,
					finishedAt,
				)
				if (recorded) {
					status = recorded.status
					// Replaying a terminal record must not give the old job
					// occurrence a newer timestamp than a subsequent success.
					finishedAt = recorded.finishedAt ?? parentHandle.startedAt
					finished = true
				}
			}
		} catch (error) {
			console.warn('execution-context-parent-run-record-finish-error', {
				runId,
				parentRunId: parentHandle.id,
				status: input.status,
				error: error instanceof Error ? error.message : String(error),
			})
			return false
		}
		if (!finished) {
			console.warn('execution-context-parent-run-record-finish-missed', {
				runId,
				parentRunId: parentHandle.id,
				status: input.status,
			})
			return false
		}
		const jobId = parentHandle.context.jobId
		if (jobId && parentHandle.userId && (this.env.JOBS || this.env.APP_DB)) {
			const nowIso = new Date().toISOString()
			const jobStatus = status === 'error' ? 'error' : 'success'
			try {
				await jobsData(this.env).recordDeferredJobTerminalStatus({
					userId: parentHandle.userId,
					jobId,
					lastRunStatus: jobStatus,
					lastRunAt: finishedAt,
					updatedAt: nowIso,
				})
			} catch (error) {
				console.warn('execution-context-parent-job-status-update-failed', {
					jobId,
					runId,
					jobStatus,
					error: error instanceof Error ? error.message : String(error),
				})
				return false
			}
		}
		this.ctx.storage.transactionSync(() => {
			this.ctx.storage.sql.exec(
				`UPDATE runs SET hop_recording_parent_json = ?
				 WHERE run_id = ? AND state IN ('succeeded', 'failed', 'cancelled')`,
				JSON.stringify({ id: parentHandle.id, userId: parentHandle.userId }),
				runId,
			)
			if (input.skipIfTerminal)
				this.ctx.storage.sql.exec(
					'UPDATE queued_outcomes SET parent_run_id = ? WHERE run_id = ?',
					parentHandle.id,
					runId,
				)
			this.ctx.storage.sql.exec(
				`DELETE FROM parent_run_records WHERE run_id = ? AND handle_json = ?`,
				runId,
				original,
			)
		})
		return true
	}

	/** Completes the caller's main run record; a missed write is logged. */
	async #writeRunRecord(
		handle: RunRecordHandle,
		input: Omit<Parameters<typeof finishRunRecord>[0], 'env' | 'handle'>,
	) {
		const wrote = await finishRunRecord({ env: this.env, handle, ...input })
		if (!wrote) {
			console.warn('execution-context-run-record-finish-missed', {
				runId: handle.id,
				status: input.status,
			})
		}
	}

	/** Wait up to `waitMs` for a committed run's terminal state. */
	async awaitResult(input: { runId: string; waitMs: number }): Promise<
		| { state: 'pending' }
		| { state: 'succeeded' | 'failed'; result: ExecutionContextRunResult }
		| {
				state: 'cancelled'
				reason: string | null
				timing?: ExecutionContextRunTiming
		  }
		| { state: 'lost'; mayHaveStarted: boolean }
		| { state: 'unknown' }
	> {
		const until = Date.now() + input.waitMs
		// The caller seals the upload on return. Let already accepted batches
		// finish within its wait budget, only after saving the terminal state.
		const flushBuildOutput = async () => {
			const pending = this.#buildWrites.get(input.runId)
			const timeoutMs = Math.min(2000, until - Date.now())
			if (!pending || timeoutMs <= 0) return
			await withDeadline(
				{ label: 'context.build_output', timeoutMs },
				() => pending.write,
			).catch((error: unknown) =>
				reportHandledError('context-build-output', error),
			)
		}
		const read = () => {
			const run = this.#run(input.runId)
			if (!run) return { state: 'unknown' as const }
			switch (run.state) {
				case 'succeeded':
				case 'failed':
					return {
						state: run.state,
						result: JSON.parse(
							run.result_json ?? '{}',
						) as ExecutionContextRunResult,
					}
				case 'cancelled': {
					const { timing } = JSON.parse(
						run.result_json ?? '{}',
					) as Partial<ExecutionContextRunResult>
					return {
						state: 'cancelled' as const,
						reason: run.cancel_reason,
						...(timing ? { timing } : {}),
					}
				}
				case 'lost':
					return {
						state: 'lost' as const,
						mayHaveStarted: this.#runMayHaveStarted(run.run_id),
					}
				default:
					return null
			}
		}
		const first = read()
		if (first) {
			await flushBuildOutput()
			return first
		}
		const done = await new Promise<boolean>((resolve) => {
			const waiters = this.#resultWaiters.get(input.runId) ?? []
			const waiter = { resolve }
			waiters.push(waiter)
			this.#resultWaiters.set(input.runId, waiters)
			setTimeout(
				() => {
					// A caller that stopped waiting no longer settles the run.
					const left = (this.#resultWaiters.get(input.runId) ?? []).filter(
						(entry) => entry !== waiter,
					)
					if (left.length > 0) this.#resultWaiters.set(input.runId, left)
					else this.#resultWaiters.delete(input.runId)
					resolve(false)
				},
				Math.max(0, input.waitMs),
			)
		})
		if (done) await flushBuildOutput()
		return read() ?? { state: 'pending' }
	}

	/** End the lease now, so the next hop fails even if the kill is slow. */
	async cancel(input: { runId: string; reason: EcpCancelReason }) {
		const { ended, finishRecord } = await this.#cancelRun(input)
		await finishRecord()
		return { cancelled: ended }
	}

	/** Ends the run and tells the daemon; the run record is left to the caller. */
	async #cancelRun(input: { runId: string; reason: EcpCancelReason }) {
		const run = this.#run(input.runId)
		if (!run) return { ended: false, finishRecord: async () => {} }
		const ended = this.#finishRun(input.runId, 'cancelled', {
			cancelReason: input.reason,
			failureReason: input.reason,
			errorSummary: cancelledSummary(this.#contextName(), input.reason, run),
		})
		if (ended) this.#settlingRunRecords.add(input.runId)
		const ws = this.#socket()
		const ack =
			ended &&
			ws &&
			(ws.deserializeAttachment() as SocketAttachment).cancelTiming
				? new Promise<void>((resolve) =>
						this.#pendingCancelRecords.set(input.runId, resolve),
					)
				: undefined
		const sent = ws && (await this.#send(ws, 'run.cancel', input))
		return {
			ended,
			finishRecord: async () => {
				if (!ended) return
				const finish = async () => {
					this.#pendingCancelRecords.delete(input.runId)
					await this.#settleRunRecord(run, {
						cancelled: input.reason,
						timing: this.#cancelledRunTiming(this.#run(input.runId) ?? run),
					})
				}
				if (!sent || !ack) return finish()
				this.ctx.waitUntil(
					(async () => {
						let timer: ReturnType<typeof setTimeout> | undefined
						await Promise.race([
							ack,
							new Promise<void>((resolve) => {
								timer = setTimeout(resolve, 1_000)
							}),
						])
						clearTimeout(timer)
						await finish()
					})(),
				)
			},
		}
	}

	/**
	 * A person cancels one run here (`user_cancelled`): a started run is
	 * stopped on the machine; a queued one is dropped before it runs. With
	 * `requesterUserId`, only that person's runs match.
	 */
	async cancelRunFor(input: {
		runId: string
		orgId: string
		requesterUserId?: string
	}): Promise<{
		status: 'cancelled' | 'starting' | 'not_found' | 'finished'
		queued?: boolean
		requesterUserId?: string
		/** The run's terminal state when it had already ended. */
		state?: string
	}> {
		const matches = (leaseJson: string) => {
			const lease = JSON.parse(leaseJson) as ExecutionContextLease
			return lease.orgId === input.orgId &&
				(!input.requesterUserId ||
					lease.requester.userId === input.requesterUserId)
				? lease
				: null
		}
		const run = this.#run(input.runId)
		const lease = run ? matches(run.lease_json) : null
		if (run && lease && run.state === 'dispatched') {
			return { status: 'starting' }
		}
		if (run && lease && run.state === 'committed') {
			const { cancelled } = await this.cancel({
				runId: input.runId,
				reason: 'user_cancelled',
			})
			return cancelled
				? {
						status: 'cancelled',
						queued: false,
						requesterUserId: lease.requester.userId,
					}
				: { status: 'finished', state: this.#run(input.runId)?.state ?? '' }
		}
		// A queued run whose earlier attempt was rejected keeps its queued row.
		const queued = this.ctx.storage.sql
			.exec<{ lease_json: string }>(
				`SELECT lease_json FROM queued WHERE run_id = ?`,
				input.runId,
			)
			.toArray()[0]
		const queuedLease = queued ? matches(queued.lease_json) : null
		if (!queued || !queuedLease) {
			return run && lease
				? { status: 'finished', state: run.state }
				: { status: 'not_found' }
		}
		if (this.#dispatchingQueued.has(input.runId)) return { status: 'starting' }
		this.#assertQueuedTransition(input.runId, 'cancelled')
		this.#stageQueuedFailure(
			input.runId,
			cancelledSummary(this.#contextName(), 'user_cancelled'),
			'ExecutionContextRunCancelled',
			'user_cancelled',
		)
		await this.#settleQueuedFailure(input.runId)
		return {
			status: 'cancelled',
			queued: true,
			requesterUserId: queuedLease.requester.userId,
		}
	}

	/**
	 * End every committed lease whose requester is in `userIds` (or every
	 * lease bound to `orgId`, or all of them when neither is given).
	 */
	async endLeases(input: {
		userIds?: Array<string>
		orgId?: string
		reason: EcpCancelReason
	}) {
		const rows = this.ctx.storage.sql
			.exec<{ run_id: string; lease_json: string; state: string }>(
				`SELECT run_id, lease_json, state FROM runs WHERE state IN ('committed', 'dispatched')`,
			)
			.toArray()
		const committed: Array<string> = []
		const offers: Array<{ run_id: string }> = []
		for (const row of rows) {
			const lease = JSON.parse(row.lease_json) as ExecutionContextLease
			if (input.userIds && !input.userIds.includes(lease.requester.userId)) {
				continue
			}
			if (input.orgId && lease.orgId !== input.orgId) continue
			// An offer can commit while cancel awaits the socket. Fence every
			// pending offer before sending the first cancellation.
			if (row.state === 'dispatched') {
				this.#setRunState(row.run_id, 'aborted')
				offers.push(row)
			} else committed.push(row.run_id)
		}
		await this.#releaseOffers(offers)
		let ended = 0
		for (const runId of committed) {
			const result = await this.cancel({ runId, reason: input.reason })
			if (result.cancelled) ended += 1
		}
		return { ended }
	}

	async revoke(input: { reason: string }) {
		this.ctx.storage.sql.exec(
			`INSERT INTO meta (key, value) VALUES ('revoked', ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value
			 WHERE meta.value IS NOT excluded.value`,
			input.reason,
		)
		await this.endLeases({ reason: 'revoked' })
		await this.#failAllQueued(
			'The execution context this run was queued for was revoked, so it did not run (execution_context_unavailable).',
			'ExecutionContextUnavailable',
			'context_revoked',
		)
		for (const ws of this.ctx.getWebSockets()) {
			await this.#send(ws, 'revoke', { reason: input.reason })
			ws.close(1008, 'revoked')
		}
		return { ok: true }
	}

	#controlWaiters = new Map<string, Waiter<DaemonControlResult>>()

	#onControlResult(body: Record<string, unknown>) {
		const id = typeof body.id === 'string' ? body.id : ''
		const waiter = this.#controlWaiters.get(id)
		if (!waiter) return
		this.#controlWaiters.delete(id)
		const data =
			body.data && typeof body.data === 'object' && !Array.isArray(body.data)
				? (body.data as Record<string, unknown>)
				: {}
		waiter.resolve(
			body.ok === true
				? { ok: true, data }
				: {
						ok: false,
						code:
							typeof body.code === 'string'
								? body.code
								: 'daemon_control_failed',
						...(typeof body.message === 'string'
							? { message: body.message.slice(0, 2000) }
							: {}),
					},
		)
	}

	/**
	 * Server-side pause: stored here (for welcome and queue drains) and in D1
	 * (for routing). Pausing fails queued runs instead of holding them,
	 * since a pause may last indefinitely. The daemon stays connected.
	 */
	async setPaused(input: {
		paused: ExecutionContextPause | null
		name: string
	}) {
		if (input.paused) {
			this.ctx.storage.sql.exec(
				`INSERT INTO meta (key, value) VALUES ('paused', ?)
				 ON CONFLICT(key) DO UPDATE SET value = excluded.value
				 WHERE meta.value IS NOT excluded.value`,
				JSON.stringify(input.paused),
			)
			await this.#failAllQueued(
				`${input.name} was paused, so it did not take this queued run. Resume it with \`kody daemon resume --context ${input.name}\` or executionContextResume, then run it again.`,
				'ExecutionContextUnavailable',
				'context_paused',
			)
		} else {
			this.ctx.storage.sql.exec(`DELETE FROM meta WHERE key = 'paused'`)
		}
		const ws = this.#socket()
		if (ws) await this.#send(ws, 'state.update', { paused: this.#paused() })
		return { ok: true }
	}

	/** One live daemon operation over the signed socket (restart, update, logs, ...). */
	async control(input: {
		op: string
		args?: Record<string, unknown>
		timeoutMs?: number
	}): Promise<DaemonControlResult> {
		if (this.#revokedReason()) return { ok: false, code: 'context_revoked' }
		const live = this.#liveSocket()
		if (!live) return { ok: false, code: 'context_offline' }
		if (!live.attachment.control) return { ok: false, code: 'daemon_outdated' }
		const id = randomId('ctl_')
		const result = new Promise<DaemonControlResult>((resolve) => {
			this.#controlWaiters.set(id, { resolve })
			setTimeout(
				() => {
					if (this.#controlWaiters.delete(id))
						resolve({ ok: false, code: 'daemon_timeout' })
				},
				Math.max(1_000, Math.min(input.timeoutMs ?? controlTimeoutMs, 60_000)),
			)
		})
		const sent = await this.#send(live.ws, 'control.request', {
			id,
			op: input.op,
			args: input.args ?? {},
		})
		if (!sent) {
			this.#controlWaiters.delete(id)
			return { ok: false, code: 'context_offline' }
		}
		return await result
	}

	async updateGrant(input: {
		snapshot: ExecutionContextSnapshot
		/** Runs whose requesters are no longer admitted by the new grant. */
		cancelRunIds?: Array<string>
	}) {
		this.#saveSnapshot(input.snapshot)
		for (const runId of input.cancelRunIds ?? []) {
			await this.cancel({ runId, reason: 'grant_narrowed' })
		}
		const ws = this.#socket()
		if (ws) {
			const attachment = ws.deserializeAttachment() as SocketAttachment
			const { grant } = input.snapshot
			await this.#send(ws, 'grant.update', {
				grant:
					grant.egress.mode === 'public-and-lan' &&
					attachment.helloed &&
					attachment.asksBeforeWholeNetwork !== true
						? { ...grant, egress: { mode: 'public' } }
						: grant,
				grantVersion: input.snapshot.grantVersion,
			})
		}
		return { ok: true }
	}

	/** One-use nonce for a signed request from the machine (host-commands opt-in). */
	async consumeMachineNonce(input: { nonce: string }) {
		if (this.#revokedReason()) return { ok: false as const, code: 'revoked' }
		return this.#consumeNonce(input.nonce, Date.now())
			? { ok: true as const }
			: { ok: false as const, code: 'replay' }
	}

	async activeLeases(): Promise<Array<ExecutionContextLease>> {
		return this.ctx.storage.sql
			.exec<{ lease_json: string }>(
				`SELECT lease_json FROM runs WHERE state = 'committed'`,
			)
			.toArray()
			.map((row) => JSON.parse(row.lease_json) as ExecutionContextLease)
	}

	// ---------- per-hop authorization ----------

	/**
	 * Verify the signed HTTP hop with the registered key, consume its nonce,
	 * and return the run's live lease. Origin then runs the access backstop.
	 */
	async authorizeRunCall(input: {
		runId: string
		signature: EcpHttpSignature
		method: string
		pathAndQuery: string
		bodySha256: string
	}): Promise<
		| { ok: true; lease: ExecutionContextLease; sessionMs: number }
		| {
				ok: false
				code: 'revoked' | 'bad_signature' | 'clock_skew' | 'replay'
		  }
		| {
				ok: false
				code: 'lease_ended'
				normalCompletion: boolean
				leaseRun: LeaseRunDiagnostic
				owner?: HopDiagnosticOwner
		  }
	> {
		const startedAt = Date.now()
		const snapshot = this.#snapshot()
		if (!snapshot || this.#revokedReason())
			return { ok: false, code: 'revoked' }
		if (input.signature.ec !== snapshot.ecid) {
			return { ok: false, code: 'bad_signature' }
		}
		const now = Date.now()
		if (Math.abs(now - input.signature.ts) > ecpHttpClockSkewMs) {
			return { ok: false, code: 'clock_skew' }
		}
		const message = [
			input.method.toUpperCase(),
			input.pathAndQuery,
			String(input.signature.ts),
			input.signature.n,
			input.bodySha256,
		].join('\n')
		const ok = await verifyDetached({
			prefix: ecpHttpSignaturePrefix,
			message,
			signature: input.signature.s,
			publicKey: await this.#contextPublicKey(),
		})
		if (!ok) return { ok: false, code: 'bad_signature' }
		if (!this.#consumeNonce(input.signature.n, now)) {
			return { ok: false, code: 'replay' }
		}
		const run = this.#run(input.runId)
		if (!run || run.state !== 'committed' || now > run.deadline) {
			const leaseRun = leaseRunDiagnostic(run, Date.now())
			if (!run || run.started_at === null) {
				return {
					ok: false,
					code: 'lease_ended',
					normalCompletion: false,
					leaseRun,
				}
			}
			const lease = JSON.parse(run.lease_json) as ExecutionContextLease
			return {
				ok: false,
				code: 'lease_ended',
				normalCompletion: run.state === 'succeeded' || run.state === 'failed',
				leaseRun,
				owner: {
					runId: lease.runId,
					orgId: lease.orgId,
					requesterId: lease.requester.userId,
				},
			}
		}
		return {
			ok: true,
			lease: JSON.parse(run.lease_json) as ExecutionContextLease,
			// Time inside the session; the rest of `lease` is the round trip.
			sessionMs: Date.now() - startedAt,
		}
	}

	/**
	 * Add the packages a package graph served to a committed run's lease.
	 * Later graphs for the same run only add.
	 */
	async recordRunPackages(input: {
		runId: string
		entryPackageIds: Array<string>
		packageIds: Array<string>
		firstBundleMissingDependencyIds?: Parameters<
			typeof mergeRunPackages
		>[1]['firstBundleMissingDependencyIds']
	}): Promise<{ ok: boolean }> {
		const run = this.#run(input.runId)
		if (!run || run.state !== 'committed') return { ok: false }
		const lease = JSON.parse(run.lease_json) as ExecutionContextLease
		const packages = mergeRunPackages(lease.packages, input)
		const next = JSON.stringify({ ...lease, packages })
		if (next === run.lease_json) return { ok: true }
		this.ctx.storage.sql.exec(
			`UPDATE runs SET lease_json = ? WHERE run_id = ? AND state = 'committed'`,
			next,
			input.runId,
		)
		return { ok: true }
	}

	// ---------- history ----------

	/** Rows of this context. `viewerUserId` limits to that requester; `orgId` to runs bound to it. */
	async listHistory(input: {
		viewerUserId?: string
		orgId?: string
		requester?: string
		outcome?: string
		since?: number
		cursor?: number
		limit?: number
	}): Promise<{ rows: Array<RunHistoryRow>; nextCursor: number | null }> {
		this.#pruneHistory(Date.now())
		const limit = Math.min(100, Math.max(1, input.limit ?? 20))
		const clauses = ['1 = 1']
		const binds: Array<string | number> = []
		if (input.viewerUserId) {
			clauses.push('requester_user_id = ?')
			binds.push(input.viewerUserId)
		}
		if (input.requester) {
			clauses.push('requester_user_id = ?')
			binds.push(input.requester)
		}
		if (input.orgId) {
			clauses.push('run_org_id = ?')
			binds.push(input.orgId)
		}
		if (input.outcome) {
			clauses.push('outcome = ?')
			binds.push(input.outcome)
		}
		if (input.since) {
			clauses.push('dispatched_at >= ?')
			binds.push(input.since)
		}
		if (input.cursor) {
			clauses.push('dispatched_at < ?')
			binds.push(input.cursor)
		}
		const rows = this.ctx.storage.sql
			.exec<HistorySqlRow>(
				`SELECT * FROM history WHERE ${clauses.join(' AND ')}
				 ORDER BY dispatched_at DESC, attempt DESC LIMIT ?`,
				...binds,
				limit + 1,
			)
			.toArray()
		const snapshot = this.#snapshot()
		const page = rows
			.slice(0, limit)
			.map((row) => historyRowFromSql(row, snapshot?.ecid ?? null))
		const last = rows[limit - 1]
		return {
			rows: page,
			nextCursor: rows.length > limit && last ? last.dispatched_at : null,
		}
	}

	/**
	 * The attempt of one requester's run that started here, so `runGet` can
	 * still answer after the general run record was pruned.
	 */
	async getStartedRun(input: {
		runId: string
		requesterUserId: string
		orgId: string
	}): Promise<{
		ecid: string | null
		name: string | null
		row: RunHistoryRow
	} | null> {
		this.#pruneHistory(Date.now())
		const found = this.ctx.storage.sql
			.exec<HistorySqlRow>(
				`SELECT * FROM history
				 WHERE run_id = ? AND requester_user_id = ? AND run_org_id = ?
				   AND started_at IS NOT NULL
				 ORDER BY attempt DESC LIMIT 1`,
				input.runId,
				input.requesterUserId,
				input.orgId,
			)
			.toArray()[0]
		if (!found) return null
		const snapshot = this.#snapshot()
		return {
			ecid: snapshot?.ecid ?? null,
			name: snapshot?.name ?? null,
			row: historyRowFromSql(found, snapshot?.ecid ?? null),
		}
	}

	/** Where a run that skipped this context ran instead (`ranOn`). */
	async noteRanOn(input: { runId: string; ranOn: string }) {
		this.ctx.storage.sql.exec(
			`UPDATE history SET ran_on = ? WHERE run_id = ? AND ran_on IS NULL AND started_at IS NULL`,
			input.ranOn,
			input.runId,
		)
		return { ok: true }
	}

	/** Management events (registration, grants, sharing, opt-ins, revoke). */
	async recordAudit(input: ExecutionContextAuditInput) {
		this.ctx.storage.sql.exec(
			`INSERT INTO audit (at, event, actor_user_id, actor_handle, org_id, detail_json)
			 VALUES (?, ?, ?, ?, ?, ?)`,
			Date.now(),
			input.event,
			input.actor?.userId ?? null,
			input.actor?.handle ?? null,
			input.orgId ?? null,
			input.detail ? JSON.stringify(input.detail).slice(0, 2048) : null,
		)
		return { ok: true }
	}

	async listAudit(input: {
		orgId?: string
		cursor?: number
		limit?: number
	}): Promise<{
		rows: Array<ExecutionContextAuditRow>
		nextCursor: number | null
	}> {
		this.#pruneHistory(Date.now())
		const limit = Math.min(100, Math.max(1, input.limit ?? 20))
		const rows = this.ctx.storage.sql
			.exec<{
				id: number
				at: number
				event: string
				actor_user_id: string | null
				actor_handle: string | null
				org_id: string | null
				detail_json: string | null
			}>(
				`SELECT id, at, event, actor_user_id, actor_handle, org_id, detail_json FROM audit
				 WHERE (?1 IS NULL OR org_id IS NULL OR org_id = ?1)
				   AND (?2 IS NULL OR id < ?2)
				 ORDER BY id DESC LIMIT ?3`,
				input.orgId ?? null,
				input.cursor ?? null,
				limit + 1,
			)
			.toArray()
		const page = rows.slice(0, limit).map((row) => ({
			id: row.id,
			at: new Date(row.at).toISOString(),
			event: row.event,
			actor: row.actor_user_id
				? { userId: row.actor_user_id, handle: row.actor_handle }
				: null,
			orgId: row.org_id,
			detailJson: row.detail_json,
		}))
		return {
			rows: page,
			nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
		}
	}

	/**
	 * The newest shell commands in the audit log, for suggesting what to
	 * narrow an unrestricted shell to. Named commands are left out.
	 */
	async listShellCommands(input: { orgId: string; limit: number }) {
		this.#pruneHistory(Date.now())
		const limit = Math.min(2000, Math.max(1, input.limit))
		const rows = this.ctx.storage.sql
			.exec<{ at: number; detail_json: string }>(
				`SELECT at, detail_json FROM audit
				 WHERE event = 'command_started' AND org_id = ?1
				   AND detail_json IS NOT NULL AND json_valid(detail_json)
				   AND json_extract(detail_json, '$.capability') IS NULL
				 ORDER BY id DESC LIMIT ?2`,
				input.orgId,
				limit + 1,
			)
			.toArray()
		return {
			rows: rows.slice(0, limit).map((row) => ({
				at: new Date(row.at).toISOString(),
				detailJson: row.detail_json,
			})),
			more: rows.length > limit,
		}
	}

	async purgeRequester(input: { userId: string }) {
		this.ctx.storage.sql.exec(
			`DELETE FROM queued_outcomes WHERE requester_user_id = ?`,
			input.userId,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM history WHERE requester_user_id = ?`,
			input.userId,
		)
		this.ctx.storage.sql.exec(
			`UPDATE audit SET actor_user_id = NULL, actor_handle = NULL WHERE actor_user_id = ?`,
			input.userId,
		)
		return { ok: true }
	}

	#pruneHistory(now: number) {
		this.ctx.storage.sql.exec(
			`DELETE FROM queued_outcomes WHERE ended_at < ? OR rowid NOT IN (
				SELECT rowid FROM queued_outcomes ORDER BY ended_at DESC LIMIT ?)`,
			now - historyRetentionMs,
			historyMaxRows,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM history WHERE dispatched_at < ?`,
			now - historyRetentionMs,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM audit WHERE at < ?`,
			now - historyRetentionMs,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM history WHERE rowid NOT IN (
			   SELECT rowid FROM history ORDER BY dispatched_at DESC LIMIT ?)`,
			historyMaxRows,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM runs WHERE created_at < ? AND state NOT IN ('dispatched', 'committed')`,
			now - historyRetentionMs,
		)
	}

	async #ensureAlarm(at: number) {
		await this.ctx.storage.transaction(async (tx) => {
			const current = await tx.getAlarm()
			if (current === null || current > at) await tx.setAlarm(at)
		})
	}

	override async alarm() {
		const pendingAborts = this.ctx.storage.sql
			.exec<{ run_id: string; sid: string }>(
				'SELECT run_id, sid FROM pending_aborts',
			)
			.toArray()
		if (pendingAborts.length) {
			await Promise.all(
				pendingAborts.map(({ run_id, sid }) => this.#retryAbort(run_id, sid)),
			)
		}
		const now = Date.now()
		this.ctx.storage.sql.exec(`DELETE FROM tickets WHERE expires_at <= ?`, now)
		this.ctx.storage.sql.exec(`DELETE FROM nonces WHERE expires_at <= ?`, now)
		const stale = this.ctx.storage.sql
			.exec<RunRow>(
				`SELECT run_id, state, lease_json, deadline, accept_by, run_record_json,
				   result_json, cancel_reason, started_at, ended_at
				 FROM runs WHERE state = 'committed' AND deadline <= ?`,
				now - ecpLostAfterDeadlineMs,
			)
			.toArray()
		const overdue = this.ctx.storage.sql
			.exec<{ run_id: string }>(
				`SELECT run_id FROM runs WHERE state = 'committed' AND deadline <= ?`,
				now - ecpDeadlineCancelGraceMs,
			)
			.toArray()
		if (this.#liveSocket()) {
			// The daemon is still connected but missed its own deadline stop.
			// A late alarm still cancels; only runs with no live daemon are lost.
			// Frames go out in order; record writes don't hold up the next cancel.
			const records: Array<Promise<void>> = []
			for (const { run_id } of overdue) {
				const { finishRecord } = await this.#cancelRun({
					runId: run_id,
					reason: 'deadline',
				})
				records.push(finishRecord())
			}
			await Promise.all(records)
		}
		const unready = this.#unreadyRuns(
			'started_at <= ?',
			now - ecpRunReadyWindowMs,
		)
		for (const run of [...stale, ...unready]) {
			await this.#loseRun(run)
		}
		nextState(runDispatchState, 'dispatched', { type: 'ABORT' })
		const abandoned = this.ctx.storage.sql
			.exec<{ run_id: string }>(
				`UPDATE runs SET state = 'aborted', ended_at = ?
			 WHERE state IN ${abortDispatchGuard} AND accept_by <= ? RETURNING run_id`,
				now,
				now - ecpCommitGraceMs,
			)
			.toArray()
		await this.#releaseOffers(abandoned)
		this.#pruneHistory(now)
		const failures = this.ctx.storage.sql
			.exec<{ run_id: string }>('SELECT run_id FROM queued_failures')
			.toArray()
		for (const row of failures) await this.#settleQueuedFailure(row.run_id)
		await this.#expireQueued(now)
		if (this.#liveSocket()) await this.#drainQueue()
		// Another event can have queued a release while this alarm drained.
		if (
			this.ctx.storage.sql
				.exec('SELECT 1 FROM pending_aborts LIMIT 1')
				.toArray().length
		) {
			await this.#ensureAlarm(Date.now() + queuedRetryMs)
		}
		const offeredUntil = this.ctx.storage.sql
			.exec<{ at: number | null }>(
				`SELECT MIN(accept_by) AS at FROM runs WHERE state = 'dispatched'`,
			)
			.one().at
		if (offeredUntil !== null)
			await this.#ensureAlarm(offeredUntil + ecpCommitGraceMs)
		const queuedNext = this.ctx.storage.sql
			.exec<{ at: number | null }>(`SELECT MIN(expires_at) AS at FROM queued`)
			.one().at
		if (queuedNext !== null)
			await this.#ensureAlarm(
				Math.max(now + 1000, this.#queueRecheckAt(now, queuedNext)),
			)
		const next = this.ctx.storage.sql
			.exec<{ deadline: number | null }>(
				`SELECT MIN(deadline) AS deadline FROM runs WHERE state = 'committed'`,
			)
			.one().deadline
		if (next !== null) {
			const cancelAt = next + ecpDeadlineCancelGraceMs
			// An overdue run waiting on a reconnect is rechecked before it is lost.
			const recheckAt =
				cancelAt > now
					? cancelAt
					: Math.min(
							now + ecpDeadlineCancelGraceMs,
							next + ecpLostAfterDeadlineMs,
						)
			await this.#ensureAlarm(Math.max(now + 1000, recheckAt))
		}
		const unreadySince = this.ctx.storage.sql
			.exec<{ at: number | null }>(
				`SELECT MIN(started_at) AS at FROM runs
				 WHERE state = 'committed' AND ready_sid IS NOT NULL AND ready_at IS NULL`,
			)
			.one().at
		if (unreadySince !== null) {
			await this.#ensureAlarm(unreadySince + ecpRunReadyWindowMs)
		}
	}
}

export const ExecutionContextSessionV1 =
	Sentry.instrumentDurableObjectWithSentry(
		(env: Env) => buildSentryOptions(env),
		ExecutionContextSessionV1Base,
	)
export type ExecutionContextSessionV1 = InstanceType<
	typeof ExecutionContextSessionV1
>
