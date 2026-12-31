import {
	capabilityProxyCallPath,
	capabilityProxyFetch,
	capabilityProxyOperationPath,
	readHopTransportTiming,
	type CapabilityProxyRequestInit,
} from '../capability-proxy.js'
import {
	contextBuildOutput,
	type BuilderLine,
	type SendBuildLog,
} from './build-output.js'
import { isConnectTimeoutError } from '../network-error.js'
import type { HostCommandFinished, HostCommands } from './host-commands.js'
import { type EffectiveFs, emptyEffectiveFs, fsFeatures } from './fs-access.js'
import {
	classifyFrameText,
	decodeEnvelopePayload,
	ecpContextKeyId,
	ecpPingFrame,
	ecpPingIntervalMs,
	ecpPongTimeoutMs,
	ecpProtocolVersion,
	importEd25519PublicKey,
	ecpDefaultGrant,
	ecpMaxConcurrentRunsCap,
	ecpSandboxFeature,
	ecpHostOperatorOnlyFeature,
	ecpTypeScriptSourceFeature,
	ecpPackageRuntimeStoreFeature,
	ecpRunStartAckFeature,
	ecpCancelTimingFeature,
	capabilityProxyGatewayFetchPath,
	ecpGatewayHopTimingHeader,
	ecpLostAfterDeadlineMs,
	ecpHopOpMaxLength,
	ecpHopRecordingChunkSize,
	ecpHopOperationLimit,
	ecpHttpClockSkewMs,
	ecpSlowHopLimit,
	ecpStorageInventoryRegionPattern,
	boundHopAttribution,
	publishedKeyJwk,
	signFrame,
	verifyFrame,
	type EcpFramePayload,
	type EcpGrant,
	type EcpHopSample,
	type EcpPublishedKey,
	type EcpRunRequestBody,
	type EcpRunTiming,
	type EcpHopOperation,
	type EcpSlowHop,
	type EcpCryptoKey,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	executionContextsPath,
	isPermanentContextRefusal,
	requestConnectTicket,
	signedFetch,
} from './client.js'

export type ContextRunExecutor = (input: {
	request: EcpRunRequestBody
	onBuildLog?: BuilderLine
	fetchFn: typeof fetch
	signal: AbortSignal
	hostCommands?: HostCommands
	/** Current grant egress (welcome / grant.update); the run enforces it. */
	egress: EcpGrant['egress']
	/** Host folders this run may use right now (server grant ∩ local policy). */
	hostFs?: () => EffectiveFs
}) => Promise<{
	content?: Array<unknown>
	structuredContent?: Record<string, unknown>
	isError: boolean
	timing?: Omit<EcpRunTiming, 'queueMs' | 'daemonMs'>
}>

export type RunHopStats = {
	count: number
	totalMs: number
	wireMs?: number
	startedAt?: number
	readCount?: number
	writeCount?: number
	failedCount?: number
	totals?: Partial<Record<(typeof hopSumFields)[number], number>>
	slowestOverflow?: Array<HopSample>
	/** Slowest hop, new connections, and connect time across every hop. */
	maxMs?: number
	newConnections?: number
	connectMs?: number
	/** Per-hop breakdown for medians, capped at {@link maxHopSamples} per run. */
	samples?: Array<HopSample>
	recording?: Array<HopSample>
}

/** One CapabilityProxy hop: client wall time, connection use, and Kody's Server-Timing phases. */
export type HopSample = EcpHopSample & {
	failed: boolean
	/** Absent when the hop failed before a response arrived. */
	newConnection?: boolean
}

const maxHopSamples = 2000

/** `name;dur=12, other;dur=3` → `{ name: 12, other: 3 }` (first entry of a name wins). */
export function parseServerTimingDurations(header: string | null) {
	const durations = new Map<string, number>()
	for (const part of (header ?? '').split(',')) {
		const [rawName, ...params] = part.split(';')
		const name = rawName?.trim()
		if (!name || durations.has(name)) continue
		const dur = params
			.map((param) => param.trim())
			.find((param) => param.startsWith('dur='))
		const value = Number(dur?.slice(4))
		if (Number.isFinite(value) && value >= 0) durations.set(name, value)
	}
	return durations
}

/** Top-level phases the Open API handler records around a CapabilityProxy call. */
const serverTopLevelPhases = [
	'auth',
	'authorize',
	'accountState',
	'write_lease',
	'operation',
]

function hopOperationKey(
	path: string,
	parts: ReadonlyArray<string> | undefined,
) {
	return (
		parts?.length && parts.every((part) => /^[\w@./:\x2D]+$/.test(part))
			? parts.join('.')
			: path
	).slice(0, ecpHopOpMaxLength)
}

function hopSample(
	response: Response,
	base: HopSample,
	timingHeader: string,
): HopSample {
	const transport = readHopTransportTiming(response)
	const header = response.headers.get(timingHeader)
	const timing = parseServerTimingDurations(header)
	const sample: HopSample = {
		...base,
		failed: !response.ok,
		newConnection: transport?.newConnection ?? false,
		connectMs: Math.round(transport?.connectMs ?? 0),
	}
	// On writes, `operation` runs inside `write_lease`, so only the lease counts.
	const exclusiveLease = timing.has('write_lease_exclusive')
	const phases = serverTopLevelPhases.filter(
		(name) =>
			timing.has(name) &&
			!(name === 'operation' && timing.has('write_lease') && !exclusiveLease),
	)
	if (phases.length > 0) {
		sample.serverMs = phases.reduce((sum, name) => sum + timing.get(name)!, 0)
	}
	const named = {
		leaseMs: 'lease',
		leaseSessionMs: 'lease_session',
		accessMs: 'run_access',
		dispatchMs: 'dispatch',
		operationMs: 'operation',
		writeLeaseMs: 'write_lease',
		storageAuthorityMs: 'storage_authority',
		storageLimitMs: 'storage_limit',
		storageUsageMs: 'storage_usage',
		storageUsageMeterMs: 'storage_usage_meter',
		storageUsageInventoryMs: 'storage_usage_inventory',
		storageInventorySqlMs: 'storage_inventory_sql',
		storageInventoryRowsRead: 'storage_inventory_rows_read',
		storageInventoryRetryCount: 'storage_inventory_retries',
		storageInventoryD1RetryCount: 'storage_inventory_d1_retries',
		storageInventoryBackoffMs: 'storage_inventory_backoff',
		storageUsageProbeMs: 'storage_usage_probe',
		storageSetRpcMs: 'storage_set_rpc',
		storageSetSetupMs: 'storage_set_setup',
		storageSetToDoEntryMs: 'storage_set_to_do_entry',
		storageSetSqliteMs: 'storage_set_sqlite',
		storageSetPostWriteMs: 'storage_set_post_write',
	} as const
	for (const [key, name] of Object.entries(named)) {
		const value = timing.get(name)
		if (value !== undefined) sample[key as keyof typeof named] = value
	}
	const region = header?.match(
		/(?:^|,)\s*storage_inventory_region;dur=0;desc="([^"]+)"/,
	)?.[1]
	if (region && ecpStorageInventoryRegionPattern.test(region)) {
		sample.storageInventoryRegion = region
	}
	const primary = timing.get('storage_inventory_primary')
	if (primary === 0 || primary === 1) {
		sample.storageInventoryPrimary = primary === 1
	}
	if (sample.leaseMs !== undefined && sample.leaseSessionMs !== undefined) {
		sample.leaseOutsideSessionMs = Math.max(
			0,
			sample.leaseMs - sample.leaseSessionMs,
		)
	}
	const account = timing.get('accountState')
	const authAccount = timing.get('accountState_auth')
	if (account !== undefined || authAccount !== undefined) {
		sample.accountStateMs = (account ?? 0) + (authAccount ?? 0)
	}
	return sample
}

function percentile(values: Array<number>, fraction = 0.5) {
	if (values.length === 0) return undefined
	const sorted = [...values].sort((a, b) => a - b)
	return Math.round(
		sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!,
	)
}

const hopSumFields = [
	'serverMs',
	'accountStateMs',
	'writeLeaseMs',
	'operationMs',
	'dispatchMs',
	'leaseMs',
] as const

const wireMs = (sample: HopSample) =>
	sample.serverMs === undefined
		? undefined
		: Math.max(0, sample.ms - sample.serverMs)

function summarizeHopMedians(stats: RunHopStats) {
	const samples = stats.samples ?? []
	if (samples.length === 0) return {}
	const p50 = (pick: (sample: HopSample) => number | undefined) =>
		percentile(
			samples.map(pick).filter((value): value is number => value !== undefined),
		)
	const summary = {
		hopP50Ms: p50((sample) => sample.ms),
		hopMaxMs: Math.round(
			stats.maxMs ?? Math.max(...samples.map((sample) => sample.ms)),
		),
		hopNewConnections: stats.newConnections ?? 0,
		hopConnectMs: Math.round(stats.connectMs ?? 0),
		hopServerP50Ms: p50((sample) => sample.serverMs),
		hopWireP50Ms: p50(wireMs),
		hopLeaseP50Ms: p50((sample) => sample.leaseMs),
		hopLeaseSessionP50Ms: p50((sample) => sample.leaseSessionMs),
		hopAccessP50Ms: p50((sample) => sample.accessMs),
		hopAccountP50Ms: p50(
			(sample) => sample.accountStateMs ?? sample.writeLeaseMs,
		),
		hopAccountStateP50Ms: p50((sample) => sample.accountStateMs),
		hopWriteLeaseP50Ms: p50((sample) => sample.writeLeaseMs),
		hopOperationP50Ms: p50((sample) => sample.operationMs),
		hopDispatchP50Ms: p50((sample) => sample.dispatchMs),
	}
	return Object.fromEntries(
		Object.entries(summary).filter(([, value]) => value !== undefined),
	) as Partial<Record<keyof typeof summary, number>>
}

function operationSummary(
	op: string,
	samples: Array<HopSample>,
): EcpHopOperation {
	const durations = samples.map((sample) => sample.ms)
	const sum = (field: (typeof hopSumFields)[number] | 'ms') =>
		Math.round(
			samples.reduce((total, sample) => total + (sample[field] ?? 0), 0),
		)
	return {
		op,
		count: samples.length,
		totalMs: sum('ms'),
		p50Ms: percentile(durations) ?? 0,
		p95Ms: percentile(durations, 0.95) ?? 0,
		maxMs: Math.round(Math.max(...durations)),
		serverMs: sum('serverMs'),
		accountStateMs: sum('accountStateMs'),
		writeLeaseMs: sum('writeLeaseMs'),
		dispatchMs: sum('dispatchMs'),
		failed: samples.filter((sample) => sample.failed).length,
	}
}

export function summarizeHops(stats: RunHopStats) {
	const samples = stats.samples ?? []
	const groups = new Map<string, Array<HopSample>>()
	for (const sample of samples) {
		const group = groups.get(sample.op) ?? []
		group.push(sample)
		groups.set(sample.op, group)
	}
	const operations = [...groups.entries()]
		.map(([op, group]) => operationSummary(op, group))
		.sort((a, b) => b.totalMs - a.totalMs || a.op.localeCompare(b.op))
	const hopOps = operations.slice(0, ecpHopOperationLimit)
	if (operations.length > ecpHopOperationLimit) {
		hopOps.push(
			operationSummary(
				'other',
				operations
					.slice(ecpHopOperationLimit)
					.flatMap(({ op }) => groups.get(op)!),
			),
		)
	}
	const hopSlowest = [...samples, ...(stats.slowestOverflow ?? [])]
		.sort((a, b) => b.ms - a.ms)
		.slice(0, ecpSlowHopLimit)
		.map(
			({
				op,
				ms,
				atMs,
				serverMs,
				accountStateMs,
				writeLeaseMs,
				dispatchMs,
				leaseMs,
				newConnection,
				failed,
			}): EcpSlowHop => ({
				op,
				ms: Math.round(ms),
				atMs: Math.round(atMs),
				serverMs,
				accountStateMs,
				writeLeaseMs,
				dispatchMs,
				leaseMs,
				newConnection,
				failed,
			}),
		)
	const sum = (field: (typeof hopSumFields)[number]) =>
		Math.round(stats.totals?.[field] ?? 0)
	return {
		...summarizeHopMedians(stats),
		hopP95Ms: percentile(
			samples.map((sample) => sample.ms),
			0.95,
		),
		hopServerMs: sum('serverMs'),
		hopWireMs: Math.round(stats.wireMs ?? 0),
		hopAccountStateMs: sum('accountStateMs'),
		hopWriteLeaseMs: sum('writeLeaseMs'),
		hopOperationMs: sum('operationMs'),
		hopDispatchMs: sum('dispatchMs'),
		hopLeaseMs: sum('leaseMs'),
		hopReadCount: stats.readCount ?? 0,
		hopWriteCount: stats.writeCount ?? 0,
		hopFailedCount: stats.failedCount ?? 0,
		hopSamplesDropped: stats.count - samples.length,
		...boundHopAttribution(hopOps, hopSlowest),
	}
}
/** One daemon log line per run with hops: where hop time went, no run data. */
export function hopSummaryLogLine(
	runId: string,
	stats: RunHopStats,
	daemonMs: number,
) {
	const summary = summarizeHopMedians(stats)
	const parts = [
		`Run ${runId} finished in ${daemonMs} ms: ${stats.count} hop(s), ${Math.round(stats.totalMs)} ms in hops`,
	]
	if (summary.hopP50Ms !== undefined) {
		parts.push(`p50 ${summary.hopP50Ms} ms, max ${summary.hopMaxMs} ms`)
		parts.push(
			`${summary.hopNewConnections} new connection(s) (${summary.hopConnectMs} ms connecting)`,
		)
	}
	if (summary.hopServerP50Ms !== undefined) {
		parts.push(
			`Kody p50 ${summary.hopServerP50Ms} ms (lease ${summary.hopLeaseP50Ms ?? '-'} with ${summary.hopLeaseSessionP50Ms ?? '-'} in session, access ${summary.hopAccessP50Ms ?? '-'}, account ${summary.hopAccountP50Ms ?? '-'}, dispatch ${summary.hopDispatchP50Ms ?? '-'}), wire p50 ${summary.hopWireP50Ms} ms`,
		)
	}
	const slowest = (stats.samples ?? []).reduce<HopSample | undefined>(
		(worst, sample) => (!worst || sample.ms > worst.ms ? sample : worst),
		undefined,
	)
	if (slowest && (stats.samples?.length ?? 0) > 1) {
		parts.push(
			`slowest ${Math.round(slowest.ms)} ms (Kody ${slowest.serverMs ?? '-'}, lease ${slowest.leaseMs ?? '-'}, ${slowest.newConnection === undefined ? 'no response' : slowest.newConnection ? 'new connection' : 'reused connection'})`,
		)
	}
	return `${parts.join('; ')}.`
}

/**
 * Fetch for one run: calls to Kody's API carry the context signature and
 * run id instead of a bearer token, so the API checks the requester's
 * access on every hop. Other hosts go out from this machine unchanged.
 */
export function runScopedFetch(input: {
	apiUrl: string
	ecid: string
	runId: string
	privateKey: EcpCryptoKey
	fetchFn?: typeof fetch
	hopStats?: RunHopStats
	/** Aborts every hop still in flight when the run is cancelled or ends. */
	signal?: AbortSignal
}): typeof fetch {
	const apiOrigin = new URL(input.apiUrl).origin
	const base = input.fetchFn ?? capabilityProxyFetch()
	return async (resource, init?: CapabilityProxyRequestInit) => {
		const request = new Request(resource, init)
		const signal = input.signal
			? AbortSignal.any([input.signal, request.signal])
			: request.signal
		const url = new URL(request.url)
		if (url.origin !== apiOrigin)
			return (input.fetchFn ?? fetch)(request, { signal })
		const body = new Uint8Array(await request.arrayBuffer())
		const headers: Record<string, string> = {}
		request.headers.forEach((value, name) => {
			if (name !== 'authorization') headers[name] = value
		})
		const isCapabilityHop = url.pathname.startsWith('/v1/capability-proxy/')
		const isGatewayFetch = url.pathname === capabilityProxyGatewayFetchPath
		const hopStartedAt = isCapabilityHop ? performance.now() : 0
		const sendHop = () =>
			signedFetch({
				apiUrl: input.apiUrl,
				ecid: input.ecid,
				privateKey: input.privateKey,
				method: request.method,
				pathAndQuery: `${url.pathname}${url.search}`,
				body,
				runId: input.runId,
				headers,
				fetchFn: base,
				signal,
			})
		let response: Response | undefined
		try {
			const sendStartedAt = Date.now()
			try {
				response = await sendHop()
			} catch (error) {
				if (!isConnectTimeoutError(error) || signal.aborted) throw error
				// Connect-phase timeout occurred before any request bytes left the
				// machine, so one retry within the run is safe for reads and writes.
				response = await sendHop()
			}
			if (
				url.pathname === `/${capabilityProxyCallPath}` &&
				Date.now() - sendStartedAt > ecpHttpClockSkewMs &&
				(await isHopClockSkewRejection(response)) &&
				!signal.aborted
			) {
				// Lease validation rejected the first request before dispatch.
				response = await sendHop()
			}
			if (isGatewayFetch && response.headers.has(ecpGatewayHopTimingHeader)) {
				const headers = new Headers(response.headers)
				headers.delete(ecpGatewayHopTimingHeader)
				return new Response(response.body, {
					status: response.status,
					statusText: response.statusText,
					headers,
				})
			}
			return response
		} finally {
			if (isCapabilityHop && input.hopStats) {
				const ms = Math.max(0, performance.now() - hopStartedAt)
				input.hopStats.count += 1
				input.hopStats.totalMs += ms
				const stats = input.hopStats
				const base = {
					op: hopOperationKey(
						url.pathname,
						init?.[capabilityProxyOperationPath],
					),
					atMs: Math.max(0, hopStartedAt - (stats.startedAt ?? hopStartedAt)),
					ms,
					failed: true,
				}
				const sample: HopSample = response
					? hopSample(
							response,
							base,
							isGatewayFetch ? ecpGatewayHopTimingHeader : 'server-timing',
						)
					: base
				stats.maxMs = Math.max(stats.maxMs ?? 0, ms)
				if (sample.newConnection) {
					stats.newConnections = (stats.newConnections ?? 0) + 1
					stats.connectMs = (stats.connectMs ?? 0) + (sample.connectMs ?? 0)
				}
				if (sample.failed) stats.failedCount = (stats.failedCount ?? 0) + 1
				if (sample.writeLeaseMs !== undefined) {
					stats.writeCount = (stats.writeCount ?? 0) + 1
				} else if (
					request.method === 'GET' ||
					sample.operationMs !== undefined
				) {
					stats.readCount = (stats.readCount ?? 0) + 1
				}
				const totals = (stats.totals ??= {})
				for (const field of hopSumFields) {
					totals[field] = (totals[field] ?? 0) + (sample[field] ?? 0)
				}
				stats.wireMs = (stats.wireMs ?? 0) + (wireMs(sample) ?? 0)
				const samples = (stats.samples ??= [])
				stats.recording?.push(sample)
				if (samples.length < maxHopSamples) {
					samples.push(sample)
				} else {
					const slowest = (stats.slowestOverflow ??= [])
					if (slowest.length < ecpSlowHopLimit || ms > slowest.at(-1)!.ms) {
						const at = slowest.findIndex((entry) => ms > entry.ms)
						slowest.splice(at === -1 ? slowest.length : at, 0, sample)
						if (slowest.length > ecpSlowHopLimit) slowest.pop()
					}
				}
			}
		}
	}
}

async function isHopClockSkewRejection(response: Response) {
	if (response.status !== 401) return false
	const body = (await response
		.clone()
		.json()
		.catch(() => null)) as {
		error?: { code?: string; details?: { reason?: string } }
	} | null
	return (
		body?.error?.code === 'execution_context_lease_invalid' &&
		body.error.details?.reason === 'clock_skew'
	)
}

function originOf(url: string) {
	try {
		return new URL(url).origin
	} catch {
		return null
	}
}

/** Why the daemon refuses a run request, or null when it can accept it. */
export function runRequestRefusal(
	request: Pick<EcpRunRequestBody, 'acceptBy' | 'apiUrl'>,
	apiUrl: string,
	now = Date.now(),
) {
	const origin = originOf(request.apiUrl)
	if (!origin || origin !== originOf(apiUrl)) return 'grant_mismatch' as const
	if (now > request.acceptBy) return 'deadline_passed' as const
	return null
}

type DaemonInput = {
	apiUrl: string
	ecid: string
	privateKey: EcpCryptoKey
	serverKeys: Array<EcpPublishedKey>
	client: { name: string; version: string }
	capabilities: Record<string, unknown>
	execute: ContextRunExecutor
	/** Host commands (ADR 0093); lives across reconnects so background jobs survive them. */
	hostCommands?: HostCommands
	log: (line: string) => void
	fetchFn?: typeof fetch
	WebSocketImpl?: typeof WebSocket
	signal?: AbortSignal
	welcomeTimeoutMs?: number
	/** Host-folder access: the server grant.fs intersected with local policy. */
	fs?: DaemonFsAccess
	closeSettleMs?: number
	pingMs?: number
	pongTimeoutMs?: number
	/**
	 * Aborts to drain: refuse new runs, let runs in flight finish, then close
	 * (a service stop or `kody update`). `signal` still stops at once.
	 */
	drainSignal?: AbortSignal
	/** While draining, keeps the connection open while this returns true (auto-update waits for background commands). */
	drainHold?: () => boolean
	drainHoldPollMs?: number
	/**
	 * Updated with the runs this daemon holds, so callers can wait for idle,
	 * and with the run limit Kody's grant set (`kody daemon config`).
	 */
	activity?: { runs: number; maxConcurrent?: number }
	/** Capabilities that can change while connected (sent on the next policy change). */
	extraCapabilities?: () => Record<string, unknown>
	/**
	 * Remote daemon management (`control.request`): returns the result data,
	 * or throws a {@link DaemonControlError}. Advertises `daemon-control`.
	 */
	control?: (
		op: string,
		args: Record<string, unknown>,
	) => Promise<Record<string, unknown>>
	/** Kody's server-side pause for this context (welcome and state.update). */
	onPaused?: (paused: DaemonPause | null) => void
	/** Updated with the connection's liveness, for `kody daemon health`. */
	connection?: DaemonConnection
	/**
	 * Give up after this long without a working connection (counted while
	 * this process runs, not while the machine sleeps), so a supervisor
	 * restarts the process. Unset: keep trying forever.
	 */
	maxOfflineMs?: number
}

/** What the daemon knows about its link to Kody right now. */
export type DaemonConnection = {
	/** Kody welcomed the current socket and it has not ended. */
	connected: boolean
	/** When `connected` last changed (epoch ms). */
	since: number
	/** Last frame or pong from Kody on any socket (epoch ms). */
	lastHeardAt: number | null
}

export function daemonConnection(): DaemonConnection {
	return { connected: false, since: Date.now(), lastHeardAt: null }
}

const daemonControlFeature = 'daemon-control'

export type DaemonPause = {
	at: string
	by: string | null
	reason: string | null
}

export class DaemonControlError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message)
		this.name = 'DaemonControlError'
	}
}

function pauseOf(value: unknown): DaemonPause | null {
	const pause = value as Partial<DaemonPause> | null
	return pause && typeof pause.at === 'string'
		? {
				at: pause.at,
				by: typeof pause.by === 'string' ? pause.by : null,
				reason: typeof pause.reason === 'string' ? pause.reason : null,
			}
		: null
}

/** Why runDaemon returned. `revoked` and `unknown_context` are permanent. */
/** `replaced`: another daemon connected for this context, so this one stands down. */
/** `unreachable`: no working connection for too long; a restart may help. */
export type DaemonStop =
	| 'shutdown'
	| 'revoked'
	| 'unknown_context'
	| 'replaced'
	| 'unreachable'

type DaemonFsAccess = {
	effective: (
		grantFs: Array<{ path: string; mode: string }>,
	) => Promise<EffectiveFs>
	/** Subscribes to local policy edits; returns an unsubscribe. */
	onChange?: (listener: () => void) => () => void
}

function grantFsOf(grant: unknown) {
	const fs = (grant as { fs?: unknown } | null)?.fs
	if (!Array.isArray(fs)) return []
	return fs.filter(
		(entry): entry is { path: string; mode: string } =>
			typeof entry?.path === 'string' && typeof entry?.mode === 'string',
	)
}

const layerLabel = {
	server_grant: 'server grant',
	credential_denylist: 'credential denylist',
	local_policy: 'local policy',
}

const welcomeTimeoutMs = 15_000
export const welcomeTimeoutCloseCode = 4000
/** Bounds both the close handshake and any final inbound frame verification. */
const closeSettleMs = 5_000
const hopRecordingDrainMs = 5_000
const connectTicketTimeoutMs = 30_000
/** A restart is the last resort for a process that cannot reach Kody. */
export const restartWhenOfflineMs = 30 * 60_000
/** One loop turn counts at most this much, so sleep is not time offline. */
const offlineTurnCapMs = 2 * 60_000
/** Kody stopped answering pings: the socket is half-dead. */
export const heartbeatTimeoutCloseCode = 4001
/**
 * A server frame failed verification. Browser-style WebSockets (Node's
 * included) only accept 1000 or 3000-4999 from the client; 1008 throws
 * `InvalidAccessError: invalid code` and leaves the socket open.
 */
export const frameRejectedCloseCode = 4008

function heartbeatSetting(value: unknown, fallback: number) {
	return typeof value === 'number' &&
		Number.isFinite(value) &&
		value >= 1_000 &&
		value <= 300_000
		? value
		: fallback
}

type HeldRun = {
	request: EcpRunRequestBody
	abort: AbortController
	committed: boolean
	committedAt?: number
	snapshotTiming?: () => EcpRunTiming
}

/**
 * What outlives one socket. Kody keeps a committed run until its deadline
 * plus {@link ecpLostAfterDeadlineMs}, so after a drop the next connection
 * lists it in hello (`heldRuns`) and reports its result.
 */
type DaemonRunState = {
	runs: Map<string, HeldRun>
	/** Runs whose executor has not settled yet, including ones whose slot was already released. */
	executing: Map<string, HeldRun>
	/** Finished runs whose `run.result` Kody has not acked yet. */
	results: Map<
		string,
		{
			body: Record<string, unknown>
			expiresAt: number
			recording?: { expiresAt: number; samples: Array<HopSample> }
		}
	>
	hostFs: EffectiveFs
	grantFs: Array<{ path: string; mode: string }>
	/** Sends a queued result over the live connection; null between sockets. */
	report: ((runId: string) => void) | null
	buildLogs: Map<string, ReturnType<typeof contextBuildOutput>>
	sendBuildLog: SendBuildLog | null
	/** Connections Kody welcomed so far. */
	welcomes: number
	/** Runs at once, from the grant's `limits.maxConcurrent` (the online config). */
	maxConcurrent: number
}

function daemonRunState(): DaemonRunState {
	return {
		runs: new Map(),
		executing: new Map(),
		results: new Map(),
		hostFs: emptyEffectiveFs,
		grantFs: [],
		report: null,
		buildLogs: new Map(),
		sendBuildLog: null,
		welcomes: 0,
		maxConcurrent: ecpDefaultGrant.limits.maxConcurrent,
	}
}

/** Drops results Kody has already ended as lost; returns how many remain. */
function pruneResults(state: DaemonRunState, now = Date.now()) {
	for (const [runId, result] of state.results) {
		if (result.expiresAt <= now) {
			state.results.delete(runId)
			state.buildLogs.delete(runId)
		}
	}
	return state.results.size
}

/**
 * One connection: resolves when the socket closes. Pass the state of the
 * previous connection so runs in flight carry over a reconnect; a lone
 * connection has no next socket to report over, so it ends its runs.
 */
export async function runDaemonConnection(
	input: DaemonInput,
	carried?: DaemonRunState,
) {
	const state = carried ?? daemonRunState()
	const Socket = input.WebSocketImpl ?? globalThis.WebSocket
	if (!Socket) {
		throw new Error(
			'This Node.js has no global WebSocket. Use Node 22.19 or newer.',
		)
	}
	const ticketTimeout = AbortSignal.timeout(connectTicketTimeoutMs)
	const { ticket } = await requestConnectTicket({
		...input,
		signal: input.signal
			? AbortSignal.any([input.signal, ticketTimeout])
			: ticketTimeout,
	})
	if (input.signal?.aborted) {
		return { code: 1000, reason: 'shutdown' }
	}
	const url = new URL(`${executionContextsPath}/connect`, input.apiUrl)
	url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:'
	url.searchParams.set('ticket', ticket)
	const ws = new Socket(url.toString())
	let welcomed = false
	let connectionEnded = false
	const effectiveFsNow = async () => {
		if (!input.fs) return emptyEffectiveFs
		try {
			return await input.fs.effective(state.grantFs)
		} catch (error) {
			input.log(
				`Host folders are off: ${error instanceof Error ? error.message : String(error)}`,
			)
			return emptyEffectiveFs
		}
	}
	const capabilities = () => {
		const base = Array.isArray(input.capabilities.features)
			? (input.capabilities.features as Array<string>)
			: []
		return {
			...input.capabilities,
			...input.extraCapabilities?.(),
			maxConcurrent: state.maxConcurrent,
			features: [
				...base.filter(
					(feature) =>
						feature !== 'fs' &&
						feature !== ecpSandboxFeature &&
						feature !== ecpHostOperatorOnlyFeature &&
						feature !== ecpTypeScriptSourceFeature &&
						feature !== ecpPackageRuntimeStoreFeature,
				),
				ecpSandboxFeature,
				ecpHostOperatorOnlyFeature,
				ecpTypeScriptSourceFeature,
				ecpPackageRuntimeStoreFeature,
				ecpRunStartAckFeature,
				ecpCancelTimingFeature,
				...(input.control ? [daemonControlFeature] : []),
				...fsFeatures(state.hostFs),
			],
		}
	}
	const applyFs = async () => {
		if (!input.fs) return
		const next = await effectiveFsNow()
		if (connectionEnded) return
		state.hostFs = next
		for (const mount of state.hostFs.mounts) {
			input.log(
				`Host folder ${mount.path} is available to runs (${mount.mode}).`,
			)
		}
		for (const refusal of state.hostFs.refused) {
			input.log(
				`Host folder ${refusal.path} is not available: ${refusal.reason} (${layerLabel[refusal.layer]}).`,
			)
		}
	}
	const refreshFs = async (before = JSON.stringify(capabilities())) => {
		await applyFs()
		const next = capabilities()
		if (welcomed && JSON.stringify(next) !== before) {
			await send('capabilities.update', { capabilities: next })
		}
	}
	const unsubscribeFs = input.fs?.onChange?.(() => {
		if (welcomed) void refreshFs().catch(() => {})
	})
	const serverKeys = new Map(input.serverKeys.map((key) => [key.kid, key]))
	let sid = ''
	let inSeq = 0
	let outSeq = 0
	const runs = state.runs
	// Kody's grant (the online daemon config) sets how many runs this daemon
	// takes. It changes live on grant.update; runs in flight keep running.
	const applyLimits = (grant: unknown) => {
		const limit = (grant as { limits?: { maxConcurrent?: unknown } } | null)
			?.limits?.maxConcurrent
		const previous = state.maxConcurrent
		state.maxConcurrent =
			typeof limit === 'number' && Number.isFinite(limit) && limit >= 1
				? Math.min(ecpMaxConcurrentRunsCap, Math.floor(limit))
				: ecpDefaultGrant.limits.maxConcurrent
		if (input.activity) input.activity.maxConcurrent = state.maxConcurrent
		const changed = state.maxConcurrent !== previous
		if (state.welcomes === 0 || changed) {
			input.log(
				changed && state.welcomes > 0
					? `Kody changed max-concurrent from ${previous} to ${state.maxConcurrent}; taking at most ${state.maxConcurrent} run(s) at once now (${runs.size} in flight keep running).`
					: `Taking at most ${state.maxConcurrent} run(s) at once (max-concurrent from Kody).`,
			)
		}
		return changed
	}

	let outbound: Promise<void> = Promise.resolve()
	let recordings: Promise<void> = Promise.resolve()
	let sendingResults = 0
	let uploadingRecordings = 0
	let outboundFailed = false
	const send = (t: string, body: Record<string, unknown>, re?: number) => {
		// Signing is async; chain it so concurrent runs' frames reach the
		// socket in sequence order (the server rejects an out-of-order seq).
		const sent = outbound.then(async () => {
			if (outboundFailed) throw new Error('This connection already failed.')
			if (ws.readyState !== ws.OPEN)
				throw new Error('This connection is not open.')
			const payload: EcpFramePayload = {
				v: 1,
				t,
				ec: input.ecid,
				sid,
				seq: outSeq + 1,
				ts: Date.now(),
				...(re === undefined ? {} : { re }),
				body,
			}
			ws.send(
				await signFrame({
					privateKey: input.privateKey,
					kid: ecpContextKeyId,
					payload,
				}),
			)
			outSeq = payload.seq
		})
		// A failed send would leave a sequence gap the server rejects, so it
		// ends this connection; the reconnect starts a fresh sequence.
		outbound = sent.catch(() => {
			if (t === 'run.hops') return
			if (outboundFailed) return
			outboundFailed = true
			closeSocket(4000, 'send failed')
		})
		return sent
	}
	let grantEgress: EcpGrant['egress'] = ecpDefaultGrant.egress
	const applyGrant = (grant: unknown) => {
		const egress = (grant as { egress?: unknown } | null)?.egress as
			| EcpGrant['egress']
			| undefined
		if (egress && typeof egress.mode === 'string') grantEgress = egress
		input.hostCommands?.setGrantEnabled(
			(grant as { commands?: { enabled?: unknown } } | null)?.commands
				?.enabled === true,
		)
	}
	// Installed after `hello` and cleared when this connection ends. A failed
	// send requeues the finish; the next connection's setReporter sends it.
	const reporter = async (finished: HostCommandFinished) => {
		await send('command.finished', finished)
	}
	let rearmHeartbeat: ((pingMs: number, pongTimeoutMs: number) => void) | null =
		null
	const status = () => ({
		running: runs.size,
		maxConcurrent: state.maxConcurrent,
		acceptingRuns:
			!input.drainSignal?.aborted && runs.size < state.maxConcurrent,
	})
	let closeWhenDrained = () => {}
	let closeSocket = (_code: number, _reason: string) => {}
	// A failed send already ends this connection, and the result stays
	// queued until Kody acks it, so the next hello carries it over.
	const sendBuildLog: SendBuildLog = (runId, offset, lines, upload) => {
		void send('run.log', {
			runId,
			offset,
			lines,
			...(upload ? { upload } : {}),
		}).catch(() => {})
	}
	const reportResult = (runId: string) => {
		const result = state.results.get(runId)
		if (!result) return
		sendingResults++
		void send('run.result', result.body)
			.then(() => send('status', status()))
			.catch(() => {})
			.finally(() => {
				sendingResults--
				if (!outboundFailed) closeWhenDrained()
			})
	}

	/** A cancelled or timed-out run stops counting against max-concurrent at once. */
	const releaseSlot = (run: HeldRun) => {
		const { runId } = run.request
		if (runs.get(runId) !== run) return
		runs.delete(runId)
		if (input.activity) input.activity.runs = runs.size
	}

	const startRun = async (run: HeldRun) => {
		const startedAt = Date.now()
		const committedAt = run.committedAt ?? startedAt
		let deadlineHit = false
		const timer = setTimeout(
			() => {
				deadlineHit = true
				run.abort.abort()
				releaseSlot(run)
			},
			Math.max(0, run.request.deadline - Date.now()),
		)
		const hopStats: RunHopStats = {
			count: 0,
			totalMs: 0,
			startedAt: performance.now(),
			...(run.request.hopRecordingExpiresAt !== undefined
				? { recording: [] }
				: {}),
		}
		run.snapshotTiming = () => ({
			queueMs: startedAt - committedAt,
			setupMs: 0,
			executeMs: Date.now() - startedAt,
			hopCount: hopStats.count,
			hopMs: Math.round(hopStats.totalMs),
			...summarizeHops(hopStats),
			daemonMs: Date.now() - committedAt,
		})
		state.executing.set(run.request.runId, run)
		const { runId, source } = run.request
		const output =
			source.kind === 'publish-build' &&
			source.streamOutput &&
			!run.request.sharedRun
				? contextBuildOutput(runId, source, (...args) =>
						state.sendBuildLog?.(...args),
					)
				: null
		if (output) state.buildLogs.set(runId, output)
		let result: Awaited<ReturnType<ContextRunExecutor>>
		try {
			if (input.fs) state.hostFs = await effectiveFsNow()
			// Host folders are for the operator's own runs only. Another person's
			// run gets host commands limited to the named ones (run-executor).
			const operatorRun = run.request.sharedRun !== true
			result = await input.execute({
				request: run.request,
				...(output ? { onBuildLog: output.line } : {}),
				// A getter, so a grant.update or policy change narrows runs already in flight.
				...(input.fs && operatorRun ? { hostFs: () => state.hostFs } : {}),
				signal: run.abort.signal,
				...(input.hostCommands ? { hostCommands: input.hostCommands } : {}),
				egress: grantEgress,
				fetchFn: runScopedFetch({
					apiUrl: input.apiUrl,
					ecid: input.ecid,
					runId: run.request.runId,
					privateKey: input.privateKey,
					hopStats,
					signal: run.abort.signal,
					...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
				}),
			})
		} catch (error) {
			result = {
				isError: true,
				content: [
					{
						type: 'text',
						text: error instanceof Error ? error.message : String(error),
					},
				],
			}
		} finally {
			clearTimeout(timer)
			state.executing.delete(run.request.runId)
		}
		output?.finish(result.isError)
		const endedAt = Date.now()
		const { timing: executorTiming, ...outcome } = result
		const resultBytes = new TextEncoder().encode(
			JSON.stringify(outcome),
		).byteLength
		const timing: EcpRunTiming = {
			...run.snapshotTiming(),
			setupMs: executorTiming?.setupMs ?? 0,
			...(executorTiming?.packageGraphMs !== undefined
				? {
						packageGraphMs: executorTiming.packageGraphMs,
						packageGraphCached: executorTiming.packageGraphCached === true,
						packageGraphCacheMiss: executorTiming.packageGraphCacheMiss,
					}
				: {}),
			executeMs: executorTiming?.executeMs ?? endedAt - startedAt,
			daemonMs: endedAt - committedAt,
		}
		if (hopStats.count > 0) {
			input.log(hopSummaryLogLine(run.request.runId, hopStats, timing.daemonMs))
		}
		releaseSlot(run)
		state.results.set(run.request.runId, {
			body: {
				runId: run.request.runId,
				...outcome,
				// The local deadline stopped it: a cancel, not a code error.
				...(deadlineHit && result.isError ? { cancelReason: 'deadline' } : {}),
				startedAt,
				endedAt,
				resultBytes,
				timing,
			},
			expiresAt: run.request.deadline + ecpLostAfterDeadlineMs,
			...(hopStats.recording && run.request.hopRecordingExpiresAt !== undefined
				? {
						recording: {
							expiresAt: run.request.hopRecordingExpiresAt,
							samples: hopStats.recording,
						},
					}
				: {}),
		})
		state.report?.(run.request.runId)
	}

	const handle = async (frame: EcpFramePayload, closing: boolean) => {
		const body = frame.body
		const runId = typeof body.runId === 'string' ? body.runId : ''
		switch (frame.t) {
			case 'welcome':
				clearTimeout(welcomeTimer)
				applyGrant(body.grant)
				applyLimits(body.grant)
				if (input.pingMs === undefined && input.pongTimeoutMs === undefined) {
					rearmHeartbeat?.(
						heartbeatSetting(body.pingMs, ecpPingIntervalMs),
						heartbeatSetting(body.pongTimeoutMs, ecpPongTimeoutMs),
					)
				}
				state.grantFs = grantFsOf(body.grant)
				await applyFs()
				input.onPaused?.(pauseOf(body.paused))
				welcomed = true
				state.welcomes += 1
				if (input.connection) {
					input.connection.connected = true
					input.connection.since = Date.now()
				}
				await send('hello', {
					protocol: { min: ecpProtocolVersion, max: ecpProtocolVersion },
					client: input.client,
					capabilities: capabilities(),
					grantVersion: body.grantVersion,
					status: status(),
					// Kody ends committed runs this daemon no longer holds right away.
					// Finished ones count: their results follow as run.result.
					heldRuns: [
						...[...runs.values()]
							.filter((run) => run.committed)
							.map((run) => run.request.runId),
						...(pruneResults(state) > 0 ? state.results.keys() : []),
					],
					pendingResults: [],
				})
				if (!connectionEnded) {
					input.hostCommands?.setReporter(reporter)
					state.sendBuildLog = sendBuildLog
					for (const log of state.buildLogs.values()) log.replay()
					state.report = reportResult
					for (const queued of state.results.keys()) reportResult(queued)
				}
				input.log('Connected. Waiting for runs.')
				return
			case 'run.result.ack': {
				const recording = state.results.get(runId)?.recording
				state.results.delete(runId)
				state.buildLogs.delete(runId)
				if (recording) {
					uploadingRecordings++
					recordings = recordings
						.then(async () => {
							for (
								let offset = 0;
								offset <= recording.samples.length;
								offset += ecpHopRecordingChunkSize
							) {
								await new Promise<void>((resolve) => setTimeout(resolve, 50))
								if (Date.now() >= recording.expiresAt || connectionEnded) return
								const samples = recording.samples
									.slice(offset, offset + ecpHopRecordingChunkSize)
									.map(
										({
											failed: _failed,
											newConnection: _newConnection,
											...sample
										}) => sample,
									)
								const done =
									offset + samples.length === recording.samples.length
								await send('run.hops', {
									runId,
									expiresAt: recording.expiresAt,
									offset,
									samples,
									done,
								})
								if (done) return
							}
						})
						.catch(() => input.log('Hop recording upload did not finish.'))
						.finally(() => {
							uploadingRecordings--
							closeWhenDrained()
						})
				}
				return
			}
			case 'run.request': {
				const request = body as unknown as EcpRunRequestBody
				if (
					input.drainSignal?.aborted ||
					runs.size >= state.maxConcurrent ||
					runs.has(runId)
				) {
					await send('run.reject', { runId, code: 'busy' }, frame.seq)
					return
				}
				const refusal = runRequestRefusal(request, input.apiUrl)
				if (refusal) {
					await send('run.reject', { runId, code: refusal }, frame.seq)
					return
				}
				const run: HeldRun = {
					request,
					abort: new AbortController(),
					committed: false,
				}
				runs.set(runId, run)
				// A valid commit can arrive after acceptBy. Only the session
				// knows whether the offer timed out before it committed.
				if (input.activity) input.activity.runs = runs.size
				await send('run.accept', { runId }, frame.seq)
				return
			}
			case 'run.commit':
			case 'run.start': {
				const run = runs.get(runId)
				if (!run || run.committed) return
				// Kody asked to hear this daemon is ready before the run starts.
				// Until `run.start` the run is uncommitted here: a drop discards it.
				if (frame.t === 'run.commit' && body.startAck === true) {
					if (!closing) await send('run.ready', { runId }, frame.seq)
					return
				}
				run.committed = true
				run.committedAt = Date.now()
				input.log(
					`Running ${runId} for ${run.request.requestedBy.handle ?? run.request.requestedBy.userId}.`,
				)
				void startRun(run).catch((error) =>
					input.log(`Run ${runId} could not finish: ${String(error)}`),
				)
				return
			}
			case 'run.abort':
			case 'run.cancel': {
				const run = runs.get(runId) ?? state.executing.get(runId)
				// A late offer release cannot cancel a run that already started.
				if (frame.t === 'run.abort' && run?.committed) return
				run?.abort.abort()
				if (run) releaseSlot(run)
				if (frame.t === 'run.cancel' && !closing)
					await send(
						'run.cancel.ack',
						{
							runId,
							timing:
								state.results.get(runId)?.body.timing ??
								run?.snapshotTiming?.(),
						},
						frame.seq,
					)
				return
			}
			case 'grant.update': {
				applyGrant(body.grant)
				state.grantFs = grantFsOf(body.grant)
				const before = JSON.stringify(capabilities())
				const limitsChanged = applyLimits(body.grant)
				// A queued start still needs this update, even when the socket
				// can no longer carry capabilities, acknowledgements or status.
				if (closing) return applyFs()
				await refreshFs(before)
				await send('grant.ack', { grantVersion: body.grantVersion }, frame.seq)
				if (limitsChanged) await send('status', status())
				return
			}
			case 'state.update':
				input.onPaused?.(pauseOf(body.paused))
				return
			case 'control.request': {
				const id = typeof body.id === 'string' ? body.id : ''
				const op = typeof body.op === 'string' ? body.op : ''
				const args =
					body.args && typeof body.args === 'object'
						? (body.args as Record<string, unknown>)
						: {}
				const control = input.control
				const re = frame.seq
				// Off the inbound queue: an update check can take a while.
				void (async () => {
					try {
						if (!control) {
							throw new DaemonControlError(
								'daemon_outdated',
								'This daemon does not take remote control requests.',
							)
						}
						const data = await control(op, args)
						await send('control.result', { id, ok: true, data }, re)
					} catch (error) {
						await send(
							'control.result',
							{
								id,
								ok: false,
								code:
									error instanceof DaemonControlError
										? error.code
										: 'daemon_control_failed',
								message: error instanceof Error ? error.message : String(error),
							},
							re,
						).catch(() => {})
					}
				})()
				return
			}
			case 'revoke':
				input.log(
					`This context was revoked (${String(body.reason ?? 'revoked')}).`,
				)
				closeSocket(1000, 'revoked')
				return
			case 'error':
				input.log(`Kody: ${String(body.code)} ${String(body.message ?? '')}`)
				return
			default:
				return
		}
	}

	const timeoutMs = input.welcomeTimeoutMs ?? welcomeTimeoutMs
	let welcomeTimer: ReturnType<typeof setTimeout> | undefined
	return await new Promise<{ code: number; reason: string }>((resolve) => {
		let lastInboundAt = Date.now()
		let ping: ReturnType<typeof setInterval> | undefined
		let pongTimer: ReturnType<typeof setTimeout> | undefined
		// Client pings get an auto-response pong. A socket whose TCP path died
		// stays ESTABLISHED and never emits close, so a missing pong is the
		// only signal: close it and let runDaemon reconnect with backoff.
		const armHeartbeat = (pingMs: number, pongTimeoutMs: number) => {
			clearInterval(ping)
			const sendPing = () => {
				if (settled || settleTimer || pongTimer) return
				if (ws.readyState === ws.CONNECTING) return
				if (ws.readyState !== ws.OPEN) {
					// Node can leave a socket CLOSING forever with no close event
					// (Kody's close frame arrived, the TCP teardown never did).
					input.log(
						'The connection to Kody stopped without a close event. Closing and reconnecting.',
					)
					closeAndSettle(heartbeatTimeoutCloseCode, 'socket stalled closing')
					return
				}
				const sentAt = Date.now()
				try {
					ws.send(ecpPingFrame)
				} catch {
					closeAndSettle(heartbeatTimeoutCloseCode, 'heartbeat send failed')
					return
				}
				pongTimer = setTimeout(() => {
					// Timers run before socket reads, so a pong that arrived while
					// the event loop was blocked is read before this check.
					setImmediate(() => {
						pongTimer = undefined
						if (settled || lastInboundAt >= sentAt) return
						const stalledMs = Date.now() - sentAt - pongTimeoutMs
						if (stalledMs > pongTimeoutMs) {
							// The machine slept or this process was frozen, so the
							// missing pong says nothing yet. Ask again now.
							input.log(
								`This machine was asleep or stalled for about ${Math.round(stalledMs / 1000)}s. Pinging Kody again before deciding the connection is dead.`,
							)
							sendPing()
							return
						}
						input.log(
							`Kody did not answer a ping within ${Math.round(pongTimeoutMs / 1000)}s, so the connection is dead. Closing and reconnecting.`,
						)
						closeAndSettle(heartbeatTimeoutCloseCode, 'heartbeat timeout')
					})
				}, pongTimeoutMs)
			}
			ping = setInterval(sendPing, pingMs)
		}
		rearmHeartbeat = armHeartbeat
		armHeartbeat(
			input.pingMs ?? ecpPingIntervalMs,
			input.pongTimeoutMs ?? ecpPongTimeoutMs,
		)
		let settled = false
		let settleTimer: ReturnType<typeof setTimeout> | undefined
		let inbound = Promise.resolve()
		let drainFinalFrames = false
		let revoked = false
		let recordingDrainTimer: ReturnType<typeof setTimeout> | undefined
		let recordingDrainExpired = false
		const finish = (code: number, reason: string) => {
			if (settled) return
			settled = true
			connectionEnded = true
			input.hostCommands?.clearReporter(reporter)
			clearInterval(ping)
			clearTimeout(pongTimer)
			clearTimeout(welcomeTimer)
			clearTimeout(settleTimer)
			clearTimeout(recordingDrainTimer)
			clearInterval(holdTimer)
			unsubscribeFs?.()
			input.signal?.removeEventListener('abort', shutdown)
			input.drainSignal?.removeEventListener('abort', drain)
			if (state.report === reportResult) state.report = null
			if (state.sendBuildLog === sendBuildLog) state.sendBuildLog = null
			// Kody ends uncommitted runs itself. Committed ones keep running for
			// the next connection unless nothing will carry them over.
			for (const run of runs.values()) {
				if (!run.committed || !carried || input.signal?.aborted) {
					run.abort.abort()
				}
				if (!run.committed) releaseSlot(run)
			}
			if (input.activity) input.activity.runs = runs.size
			if (input.connection?.connected) {
				input.connection.connected = false
				input.connection.since = Date.now()
			}
			resolve(revoked ? { code: 1000, reason: 'revoked' } : { code, reason })
		}
		// Freeze the queue before calling close(). Only an accepted offer that
		// can carry over a reconnect needs a chance to receive its final frame.
		const beginClose = (code: number, reason: string) => {
			// A verified revoke can finish behind an earlier transport close.
			if (reason === 'revoked') revoked = true
			if (!settleTimer) {
				drainFinalFrames =
					!!carried && [...runs.values()].some((run) => !run.committed)
				settleTimer = setTimeout(
					() => finish(code, reason),
					input.closeSettleMs ?? closeSettleMs,
				)
			}
			// A 1012 replacement ends the reconnect loop. This daemon aborts
			// its runs on exit and has no next connection to report new work.
			if (
				code === frameRejectedCloseCode ||
				reason === 'shutdown' ||
				reason === 'revoked' ||
				reason === 'replaced'
			) {
				drainFinalFrames = false
			}
		}
		// Some runtimes never emit `close` for a socket closed mid-handshake.
		const closeAndSettle = (code: number, reason: string) => {
			if (settled) return
			beginClose(code, reason)
			try {
				ws.close(code, reason)
			} catch {
				// Already closing.
			}
		}
		closeSocket = closeAndSettle
		welcomeTimer = setTimeout(() => {
			input.log(
				`Kody did not send a welcome frame within ${Math.round(timeoutMs / 1000)}s, so this context cannot come online. Closing and retrying.`,
			)
			closeAndSettle(welcomeTimeoutCloseCode, 'welcome timeout')
		}, timeoutMs)
		const shutdown = () => closeAndSettle(1000, 'shutdown')
		if (input.signal?.aborted) shutdown()
		input.signal?.addEventListener('abort', shutdown, { once: true })
		let holdTimer: ReturnType<typeof setInterval> | undefined
		closeWhenDrained = () => {
			if (settled || outboundFailed || !input.drainSignal?.aborted) return
			if ([...runs.values()].some((run) => run.committed)) return
			// A released run still reports its result before the socket closes.
			if (state.executing.size > 0 || sendingResults > 0) return
			// Results from before a drop go out after the welcome.
			if (!welcomed && pruneResults(state) > 0) return
			if (input.drainHold?.()) {
				holdTimer ??= setInterval(
					() => closeWhenDrained(),
					input.drainHoldPollMs ?? 5_000,
				)
				return
			}
			if (
				!recordingDrainExpired &&
				(uploadingRecordings > 0 ||
					[...state.results.values()].some(
						(result) =>
							result.recording && result.recording.expiresAt > Date.now(),
					))
			) {
				recordingDrainTimer ??= setTimeout(() => {
					recordingDrainExpired = true
					closeWhenDrained()
				}, hopRecordingDrainMs)
				return
			}
			closeAndSettle(1000, 'shutdown')
		}
		const drain = () => {
			input.log(
				runs.size > 0
					? `Stopping after ${runs.size} run(s) in flight finish. New runs go to the next context in the chain.`
					: 'Stopping.',
			)
			if (welcomed) void send('status', status()).catch(() => {})
			closeWhenDrained()
		}
		if (input.drainSignal?.aborted) drain()
		else input.drainSignal?.addEventListener('abort', drain, { once: true })
		const rejectFrame = (code: string) => {
			input.log(
				`Kody sent a frame that failed verification (${code}). Closing and reconnecting.`,
			)
			closeAndSettle(frameRejectedCloseCode, code)
		}
		// Frames are verified against the previous sequence number, so they
		// must be handled one at a time in arrival order.
		ws.addEventListener('message', (event) => {
			if (settled || settleTimer || input.signal?.aborted) return
			lastInboundAt = Date.now()
			if (input.connection) input.connection.lastHeardAt = lastInboundAt
			const text = typeof event.data === 'string' ? event.data : ''
			inbound = inbound
				.then(() => onMessage(text))
				.catch((error) => input.log(`Frame error: ${String(error)}`))
		})
		const ignoreInbound = () =>
			settled ||
			input.signal?.aborted ||
			(settleTimer && (!drainFinalFrames || input.drainSignal?.aborted))
		const onMessage = async (text: string) => {
			if (ignoreInbound()) return
			const classified = classifyFrameText(text)
			if (classified.kind !== 'frame') return
			const key = serverKeys.get(classified.envelope.k)
			if (!key) {
				rejectFrame('unknown_server_key')
				return
			}
			if (!sid) {
				sid = peekSid(classified.envelope.p)
			}
			const verified = await verifyFrame({
				envelope: classified.envelope,
				publicKey: await importEd25519PublicKey(publishedKeyJwk(key)),
				expect: { ec: input.ecid, sid, lastSeq: inSeq },
				now: Date.now(),
			})
			if (ignoreInbound()) return
			if (!verified.ok) {
				rejectFrame(verified.code)
				return
			}
			// A skipped notification still occupies a sequence number. Preserve
			// releases and cancellations in order with the final commit or start.
			inSeq = verified.frame.seq
			if (
				settleTimer &&
				verified.frame.t !== 'run.commit' &&
				verified.frame.t !== 'run.start' &&
				verified.frame.t !== 'run.abort' &&
				verified.frame.t !== 'run.cancel' &&
				verified.frame.t !== 'grant.update' &&
				verified.frame.t !== 'revoke'
			)
				return
			await handle(verified.frame, !!settleTimer)
		}
		ws.addEventListener('close', ({ code, reason }) => {
			if (settled) return
			beginClose(code, reason)
			if (ignoreInbound()) return finish(code, reason)
			// A close event can overtake asynchronous verification. The timer
			// above still releases the offers if the queue stops making progress.
			void inbound.then(() => finish(code, reason))
		})
	})
}

function peekSid(p: string) {
	try {
		const decoded = decodeEnvelopePayload(p) as {
			t?: string
			body?: { sid?: unknown }
		} | null
		return decoded?.t === 'welcome' && typeof decoded.body?.sid === 'string'
			? decoded.body.sid
			: ''
	} catch {
		return ''
	}
}

/**
 * Reconnects with capped exponential backoff and jitter until aborted,
 * drained, or Kody refuses this context for good (revoked or deleted).
 */
export async function runDaemon(input: DaemonInput): Promise<DaemonStop> {
	const state = daemonRunState()
	// Between sockets no connection watches local policy, so a folder removed
	// while offline must still leave the runs that outlive the drop.
	const unsubscribeFs = input.fs?.onChange?.(() => {
		if (state.report || !input.fs) return
		void input.fs.effective(state.grantFs).then(
			(next) => {
				state.hostFs = next
			},
			() => {
				state.hostFs = emptyEffectiveFs
			},
		)
	})
	try {
		return await reconnectLoop(input, state)
	} finally {
		unsubscribeFs?.()
		for (const run of state.runs.values()) run.abort.abort()
	}
}

async function reconnectLoop(
	input: DaemonInput,
	state: DaemonRunState,
): Promise<DaemonStop> {
	let attempt = 0
	let offlineMs = 0
	const maxOfflineMs = input.maxOfflineMs ?? Number.POSITIVE_INFINITY
	// Keep the same update hold between sockets as on a live connection.
	// A background command can outlive its run and the run's result ack.
	const holding = () =>
		state.runs.size > 0 ||
		state.executing.size > 0 ||
		pruneResults(state) > 0 ||
		(input.drainSignal?.aborted && input.drainHold?.())
	const stopping = () =>
		input.signal?.aborted || (input.drainSignal?.aborted && !holding())
	while (!stopping()) {
		const startedAt = Date.now()
		const welcomesBefore = state.welcomes
		try {
			const closed = await runDaemonConnection(input, state)
			if (closed.reason === 'revoked') return 'revoked'
			if (input.drainSignal?.aborted && closed.reason === 'shutdown') {
				return 'shutdown'
			}
			if (stopping()) return 'shutdown'
			// Reconnecting would replace the other daemon, which would replace
			// this one again: stand down once instead of flapping.
			if (closed.code === 1012 && closed.reason === 'replaced') {
				return 'replaced'
			}
			input.log(
				`Disconnected (${closed.code}${closed.reason ? ` ${closed.reason}` : ''}). Reconnecting.`,
			)
			if (state.runs.size > 0) {
				input.log(
					`${state.runs.size} run(s) in flight keep running and report over the next connection.`,
				)
			}
		} catch (error) {
			if (stopping()) return 'shutdown'
			if (isPermanentContextRefusal(error)) {
				input.log(
					`Kody refused this context: ${error instanceof Error ? error.message : String(error)} Stopping for good.`,
				)
				return (error as { reason: string }).reason === 'revoked'
					? 'revoked'
					: 'unknown_context'
			}
			input.log(
				`Connect failed: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		if (Date.now() - startedAt > 60_000) attempt = 0
		attempt += 1
		const delay =
			Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6)) *
			(0.5 + Math.random() / 2)
		offlineMs =
			state.welcomes > welcomesBefore
				? 0
				: offlineMs + Math.min(offlineTurnCapMs, Date.now() - startedAt) + delay
		if (offlineMs >= maxOfflineMs && !holding()) {
			input.log(
				`No working connection to Kody for about ${Math.round(offlineMs / 60_000)} minutes. Exiting so the service manager or container restarts kody.`,
			)
			return 'unreachable'
		}
		await abortableDelay(
			delay,
			input.drainSignal && !holding()
				? AbortSignal.any(
						[input.signal, input.drainSignal].filter(
							(signal): signal is AbortSignal => signal !== undefined,
						),
					)
				: input.signal,
		)
	}
	return 'shutdown'
}

/** Resolves after `ms`, or as soon as `signal` aborts (SIGINT/SIGTERM). */
export function abortableDelay(ms: number, signal?: AbortSignal) {
	return new Promise<void>((resolve) => {
		if (signal?.aborted) return resolve()
		const done = () => {
			clearTimeout(timer)
			signal?.removeEventListener('abort', done)
			resolve()
		}
		const timer = setTimeout(done, ms)
		signal?.addEventListener('abort', done, { once: true })
	})
}
