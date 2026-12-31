import type { BuildRequestV1 } from '../build-contract.ts'
/**
 * ECP v1 frame shapes and the signed frame codec. Every frame except the
 * fixed `{"t":"ping"}` keepalive is a signed envelope whose payload is
 * `{ v, t, ec, sid, seq, ts, re?, body }`. Validators are hand-written so
 * this module stays dependency free for other implementers and the CLI.
 */
import {
	ecpFrameSignaturePrefix,
	ecpPingFrame,
	parseEnvelope,
	signEnvelope,
	verifyEnvelope,
	type EcpEnvelope,
	type EcpCryptoKey,
} from './envelope.ts'
import { checkFrameClock, checkNextSeq } from './replay.ts'

export const ecpProtocolVersion = 1
export const ecpFrameFormatVersion = 1
export const ecpMaxFrameBytes = 6 * 1024 * 1024
export const ecpPingIntervalMs = 30_000
export const ecpPongTimeoutMs = 10_000
/** Dispatch only when the last liveness probe is newer than this. */
export const ecpLivenessFreshMs = 45_000
export const ecpDefaultAcceptWindowMs = 10_000
/** The context discards an uncommitted request this long after `acceptBy`. */
export const ecpCommitGraceMs = 2_000
/** Kody cancels a committed run this long after its deadline (`deadline`). */
export const ecpDeadlineCancelGraceMs = 5_000
export const ecpLostAfterDeadlineMs = 30_000
/**
 * A daemon with {@link ecpRunStartAckFeature} answers `run.commit` with
 * `run.ready` and starts on `run.start`. A committed run with no `run.ready`
 * this long after the commit is lost unstarted.
 */
export const ecpRunReadyWindowMs = 5_000
export const ecpMaxRunLogLines = 200
export const ecpMaxConcurrentRunsCap = 8
export const ecpMaxChainContexts = 8
export const ecpFramesPerSecond = 50

export const ecpServerFrameTypes = [
	'welcome',
	'run.request',
	'run.commit',
	'run.start',
	'run.abort',
	'run.cancel',
	'run.result.ack',
	'grant.update',
	'state.update',
	'control.request',
	'revoke',
	'error',
] as const

export const ecpContextFrameTypes = [
	'hello',
	'status',
	'capabilities.update',
	'run.accept',
	'run.reject',
	'run.ready',
	'run.log',
	'run.result',
	'run.hops',
	'run.cancel.ack',
	'grant.ack',
	'command.finished',
	'control.result',
	'error',
] as const

export type EcpServerFrameType = (typeof ecpServerFrameTypes)[number]
export type EcpContextFrameType = (typeof ecpContextFrameTypes)[number]

export const ecpRunRejectCodes = [
	'busy',
	'grant_mismatch',
	'capability_missing',
	'payload_too_large',
	'deadline_passed',
	'shutting_down',
	'version_unsupported',
] as const
export type EcpRunRejectCode = (typeof ecpRunRejectCodes)[number]

export const ecpCancelReasons = [
	'caller_cancelled',
	'user_cancelled',
	'deadline',
	'revoked',
	'grant_narrowed',
	'access_lost',
] as const
export type EcpCancelReason = (typeof ecpCancelReasons)[number]

export const ecpErrorCodes = [
	'bad_signature',
	'replay',
	'clock_skew',
	'unknown_type',
	'frame_too_large',
	'rate_limited',
	'revoked',
	'protocol_unsupported',
	'internal',
] as const
export type EcpErrorCode = (typeof ecpErrorCodes)[number]

export type EcpFsGrant = { path: string; mode: 'ro' | 'rw' }
export type EcpEgressMode = 'public' | 'public-and-lan' | 'allowlist' | 'none'

/** The local access grant a context exposes to runs (ECP 8.1). */
export type EcpCommandsGrant = {
	enabled: boolean
	/** ISO time the machine turned commands on (null when off). */
	enabledAt?: string | null
}

export type EcpGrant = {
	fs: Array<EcpFsGrant>
	egress: {
		mode: EcpEgressMode
		hosts?: Array<string>
		ports?: Array<number>
	}
	runtime: { mode: 'all' } | { mode: 'allowlist'; paths: Array<string> }
	/**
	 * Host commands (`kody.command.*`). Only a signed request from the
	 * machine itself turns this on; anyone who can change the context can
	 * turn it off. The daemon also requires its local policy to allow it.
	 */
	commands?: EcpCommandsGrant
	limits: {
		timeoutMs: number
		timeoutMsExplicit?: boolean
		memoryMb: number
		maxConcurrent: number
	}
	payload: {
		maxRequestBytes: number
		maxResultBytes: number
		resultContentTypes: Array<string>
	}
}

export const ecpDefaultGrant: EcpGrant = {
	fs: [],
	egress: { mode: 'public' },
	runtime: { mode: 'all' },
	limits: { timeoutMs: 90_000, memoryMb: 512, maxConcurrent: 2 },
	payload: {
		maxRequestBytes: 5 * 1024 * 1024,
		maxResultBytes: 100 * 1024,
		resultContentTypes: ['application/json', 'text/plain'],
	},
	commands: { enabled: false },
}

export const ecpGrantMaximums = {
	timeoutMs: 15 * 60_000,
	memoryMb: 8192,
	maxConcurrent: ecpMaxConcurrentRunsCap,
	maxRequestBytes: 5 * 1024 * 1024,
	maxResultBytes: 1024 * 1024,
} as const

export type EcpCapabilities = {
	assetBuildPackageId?: string
	runtime?: string
	node?: string
	os?: string
	features?: Array<string>
	maxConcurrent?: number
	cpuCount?: number
	memoryMb?: number
	enforcement?: { memory?: string; cpu?: string }
	/** Set when the daemon runs as a background service. */
	service?: 'systemd' | 'launchd' | 'taskscheduler'
	/** Daemon auto-update on this machine (`kody daemon auto-update`). */
	autoUpdate?: 'on' | 'off'
}

/**
 * What a context runs. `code` is a user module run through
 * `kody execute --local`. `publish-build` is not user code: the daemon's own
 * builder clones one commit with the read-only token and builds it with the
 * worker's bundler, then uploads with the per-build ticket (publish offload).
 */
export type EcpRunSource =
	| { kind: 'code'; code: string; sha256: string }
	| EcpPublishBuildSource

/** Version of the publish plan and sealed build document, separate from ECP. */
export const publishBuilderVersion = 3

export type PublishBuildArtifactTarget = {
	kind: 'app' | 'app-client' | 'importable-module' | 'job' | 'module'
	artifactName?: string | null
	entryPoint: string
	bundleKind: 'app' | 'app-client' | 'module' | 'importable-module'
}

export type PublishBuildTypecheckTarget = {
	path: string
	kind: 'callable' | 'module'
	emittedEventTopics: Array<string>
}

export type PublishBuildPlan = {
	assetDirectory?: string
	manifestSha256: string
	rootManifest: Record<string, unknown>
	artifactTargets: Array<PublishBuildArtifactTarget>
	typecheckTargets: Array<PublishBuildTypecheckTarget>
}

// A context can replay the bounded transcript after a socket reconnect.
// Only complete lines travel in run.log, never artifact files or credentials.
export const ecpBuildLogMaxLines = 1024
export const ecpBuildLogMaxChars = 256 * 1024
export const ecpBuildLogLineLimit = 16 * 1024
export type BuildUploadProgress = {
	done: number
	total: number
	/** Absent for bundle chunks. Generated assets transfer separately. */
	unit?: 'asset'
}

export type EcpPublishBuildSource = {
	streamOutput?: true
	buildRequest?: BuildRequestV1
	kind: 'publish-build'
	buildId: string
	packageId: string
	packageName: string
	commit: string
	builderVersion: number
	builderDigest?: string
	plan: PublishBuildPlan
	/** Entity source root and manifest path; default `/` and `package.json`. */
	sourceRoot?: string
	manifestPath?: string
	/** Read-only, single-repo Artifacts remote; the token expires in ~5 minutes. */
	clone: { remote: string; token: string; expiresAt: string }
	/** Per-build upload ticket and base URL (`/v1/publish-builds/{id}`). */
	upload: { path: string; ticket: string }
}

/**
 * Advertised by daemons that give host folders and host commands only to the
 * operator's own runs. Kody skips shared runs on a context with host folders
 * when its daemon does not advertise it (older daemons mount them for all).
 */
export const ecpHostOperatorOnlyFeature = 'host-operator-only'
export const ecpSandboxFeature = 'sandbox-host-commands'
/**
 * The daemon starts a committed run only after Kody confirms it heard the
 * daemon was ready (`run.commit` with `startAck`, then `run.ready`, then
 * `run.start`). A run lost before `run.ready` never started, so Kody can
 * send it to the next target. Daemons from CLI releases before this feature
 * start on `run.commit`; Kody keeps serving them, as it does for every
 * feature here, and treats their lost runs as possibly started.
 */
export const ecpRunStartAckFeature = 'run-start-ack'
export const ecpCancelTimingFeature = 'cancel-timing'
/**
 * The daemon transpiles execute code as TypeScript, like Kody cloud. Older
 * daemons run it as plain JavaScript, so TypeScript skips them.
 */
export const ecpTypeScriptSourceFeature = 'typescript-source'
/**
 * The daemon has git and can build from Kody's manifest plan.
 */
export const ecpPublishBuildFeature = 'publish-build-server-plan'
export const ecpAssetBuildFeature = 'publish-build-assets-v1'
/**
 * The daemon's run store carries the package-bound runtime services a hosted
 * run store carries (`packageStorage`, `readOnlyPackageStorage`,
 * `packageSecrets`, `credential`). Older daemons lack them, so Kody skips them
 * for code that loads saved packages.
 */
export const ecpPackageRuntimeStoreFeature = 'package-runtime-store'

export type EcpRunRequestBody = {
	hopRecordingExpiresAt?: number
	runId: string
	deadline: number
	acceptBy: number
	requestedBy: {
		userId: string
		handle: string | null
		orgId: string
		orgSlug: string | null
	}
	source: EcpRunSource
	params?: unknown
	conversationId?: string
	/** Soft cap on the serialized result value, matching cloud `execute`. */
	responseLimit?: number
	credentialPicks: Record<string, Array<string>>
	limits: { timeoutMs: number; maxResultBytes: number; memoryMb: number }
	grantVersion: number
	apiUrl: string
	/**
	 * True for runs whose requester is not the operator. The daemon gives
	 * these runs no host folders and no shell, only the named commands and
	 * local network destinations Kody says they were granted.
	 */
	sharedRun?: boolean
	/** Server opt-in for a non-personal run on a sandbox-aware daemon. */
	sandboxHostCommands?: boolean
}

export type EcpRunResultBody = {
	runId: string
	content?: Array<unknown>
	structuredContent?: Record<string, unknown>
	isError: boolean
	startedAt: number
	endedAt: number
	resultBytes: number
	sha256?: string
	enforced?: { memory?: 'cgroup' | 'advisory'; cpu?: string }
	timing?: EcpRunTiming
}

export const packageGraphCacheMissReasons = [
	'no_entry',
	'revision_changed',
	'no_revision',
	'no_cache',
] as const

export type PackageGraphCacheMiss =
	(typeof packageGraphCacheMissReasons)[number]

export type EcpHopOperation = {
	op: string
	count: number
	totalMs: number
	p50Ms: number
	p95Ms: number
	maxMs: number
	serverMs: number
	accountStateMs: number
	writeLeaseMs: number
	dispatchMs: number
	failed: number
}

export type EcpSlowHop = {
	op: string
	ms: number
	atMs: number
	serverMs?: number
	accountStateMs?: number
	writeLeaseMs?: number
	dispatchMs?: number
	leaseMs?: number
	newConnection?: boolean
	failed: boolean
}

export const ecpHopAttributionMaxBytes = 8 * 1024
export const ecpHopRecordingChunkSize = 256

export const ecpHopSampleTimingFields = [
	'atMs',
	'ms',
	'connectMs',
	// Sum of the exclusive top-level Server-Timing phases.
	'serverMs',
	'leaseMs',
	'leaseSessionMs',
	'leaseOutsideSessionMs',
	'accessMs',
	'accountStateMs',
	'writeLeaseMs',
	'operationMs',
	'dispatchMs',
	'storageAuthorityMs',
	'storageLimitMs',
	'storageUsageMs',
	'storageUsageMeterMs',
	'storageUsageInventoryMs',
	'storageInventorySqlMs',
	'storageInventoryRowsRead',
	'storageInventoryRetryCount',
	'storageInventoryD1RetryCount',
	'storageInventoryBackoffMs',
	'storageUsageProbeMs',
	'storageSetRpcMs',
	'storageSetSetupMs',
	'storageSetToDoEntryMs',
	'storageSetSqliteMs',
	'storageSetPostWriteMs',
] as const

export const ecpStorageInventoryRegionPattern = /^[A-Za-z0-9_-]{1,32}$/

export type EcpHopSample = {
	op: string
	atMs: number
	ms: number
	storageInventoryRegion?: string
	storageInventoryPrimary?: boolean
} & Partial<Record<(typeof ecpHopSampleTimingFields)[number], number>>
export const ecpHopOpMaxLength = 80
export const ecpHopOperationLimit = 20
export const ecpSlowHopLimit = 10

export function boundHopAttribution(
	hopOps: Array<EcpHopOperation>,
	hopSlowest: Array<EcpSlowHop>,
) {
	const attribution = { hopOps, hopSlowest }
	const encoder = new TextEncoder()
	while (
		encoder.encode(JSON.stringify(attribution)).byteLength >
		ecpHopAttributionMaxBytes
	) {
		if (hopSlowest.length > 0) hopSlowest.pop()
		else hopOps.pop()
	}
	return attribution
}

/** Where a run's time went on the daemon, in ms on the daemon's clock. */
export type EcpRunTiming = {
	/** run.commit received until the run started. */
	queueMs: number
	/** Start until the module was ready (package graph + workerd start). */
	setupMs: number
	packageGraphMs?: number
	packageGraphCached?: boolean
	packageGraphCacheMiss?: PackageGraphCacheMiss
	executeMs: number
	/** Number of CapabilityProxy HTTP hops made during the run. */
	hopCount?: number
	/** Total wall-clock ms spent waiting on CapabilityProxy HTTP hops. */
	hopMs?: number
	/** Median and slowest single hop, client wall time. */
	hopP50Ms?: number
	hopP95Ms?: number
	hopMaxMs?: number
	/** Hops that opened a new connection, and their total DNS / TCP / TLS ms. */
	hopNewConnections?: number
	hopConnectMs?: number
	/** Median of Kody's Server-Timing total, and of client time minus it (network). */
	hopServerP50Ms?: number
	hopWireP50Ms?: number
	/** Median Server-Timing phases: lease check (and its time inside the session), run access, account state, dispatch. */
	hopLeaseP50Ms?: number
	hopLeaseSessionP50Ms?: number
	hopAccessP50Ms?: number
	hopAccountP50Ms?: number
	hopAccountStateP50Ms?: number
	hopWriteLeaseP50Ms?: number
	hopOperationP50Ms?: number
	hopDispatchP50Ms?: number
	hopServerMs?: number
	hopWireMs?: number
	hopAccountStateMs?: number
	hopWriteLeaseMs?: number
	hopOperationMs?: number
	hopDispatchMs?: number
	hopLeaseMs?: number
	hopReadCount?: number
	hopWriteCount?: number
	hopFailedCount?: number
	hopSamplesDropped?: number
	hopOps?: Array<EcpHopOperation>
	hopSlowest?: Array<EcpSlowHop>
	/** run.commit received until the result was sent. */
	daemonMs: number
}

export type EcpFramePayload = {
	v: number
	t: string
	ec: string
	sid: string
	seq: number
	ts: number
	re?: number
	body: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseFramePayload(value: unknown): EcpFramePayload | null {
	if (!isRecord(value)) return null
	const { v, t, ec, sid, seq, ts, re, body } = value
	if (typeof v !== 'number' || typeof t !== 'string' || !t) return null
	if (typeof ec !== 'string' || typeof sid !== 'string') return null
	if (typeof seq !== 'number' || !Number.isSafeInteger(seq)) return null
	if (typeof ts !== 'number' || !Number.isFinite(ts)) return null
	if (re !== undefined && (typeof re !== 'number' || !Number.isSafeInteger(re)))
		return null
	if (!isRecord(body)) return null
	return {
		v,
		t,
		ec,
		sid,
		seq,
		ts,
		...(re === undefined ? {} : { re }),
		body,
	}
}

export type FrameDecodeResult =
	| { kind: 'ping' }
	| { kind: 'frame'; envelope: EcpEnvelope }
	| { kind: 'invalid'; code: 'bad_signature' | 'frame_too_large' }

/**
 * Classify one inbound text message. The fixed ping is the only unsigned
 * frame; an unsigned ping with any payload, or any other unsigned frame, is
 * rejected (decision 2).
 */
export function classifyFrameText(text: string): FrameDecodeResult {
	if (text.length > ecpMaxFrameBytes) {
		return { kind: 'invalid', code: 'frame_too_large' }
	}
	if (text === ecpPingFrame) return { kind: 'ping' }
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		return { kind: 'invalid', code: 'bad_signature' }
	}
	const envelope = parseEnvelope(parsed)
	if (!envelope) return { kind: 'invalid', code: 'bad_signature' }
	return { kind: 'frame', envelope }
}

export async function signFrame(input: {
	privateKey: EcpCryptoKey
	kid: string
	payload: EcpFramePayload
}) {
	const envelope = await signEnvelope({
		prefix: ecpFrameSignaturePrefix,
		payload: input.payload,
		privateKey: input.privateKey,
		kid: input.kid,
	})
	return JSON.stringify(envelope)
}

export type FrameVerifyResult =
	| { ok: true; frame: EcpFramePayload }
	| { ok: false; code: 'bad_signature' | 'replay' | 'clock_skew' }

/**
 * Verify signature, then context id, session, sequence and clock. `lastSeq`
 * is the last accepted seq in this direction (0 before the first frame).
 */
export async function verifyFrame(input: {
	envelope: EcpEnvelope
	publicKey: EcpCryptoKey
	expect: { ec: string; sid: string; lastSeq: number; kid?: string }
	now: number
}): Promise<FrameVerifyResult> {
	if (input.expect.kid !== undefined && input.envelope.k !== input.expect.kid) {
		return { ok: false, code: 'bad_signature' }
	}
	const decoded = await verifyEnvelope({
		prefix: ecpFrameSignaturePrefix,
		envelope: input.envelope,
		publicKey: input.publicKey,
	})
	const frame = parseFramePayload(decoded)
	if (!frame || frame.v !== ecpFrameFormatVersion) {
		return { ok: false, code: 'bad_signature' }
	}
	if (frame.ec !== input.expect.ec || frame.sid !== input.expect.sid) {
		return { ok: false, code: 'bad_signature' }
	}
	if (checkNextSeq(input.expect.lastSeq, frame.seq) !== 'ok') {
		return { ok: false, code: 'replay' }
	}
	if (checkFrameClock(frame.ts, input.now) !== 'ok') {
		return { ok: false, code: 'clock_skew' }
	}
	return { ok: true, frame }
}

/** Highest common protocol major, or null. */
export function negotiateProtocol(
	offered: unknown,
	supported: ReadonlyArray<number> = [ecpProtocolVersion],
): number | null {
	if (!isRecord(offered)) return null
	const { min, max } = offered
	if (typeof min !== 'number' || typeof max !== 'number') return null
	const common = supported.filter((major) => major >= min && major <= max)
	return common.length ? Math.max(...common) : null
}

/** Unknown types prefixed `x-` are ignored; others get `unknown_type`. */
export function unknownFrameTypeDisposition(type: string) {
	return type.startsWith('x-') ? 'ignore' : 'unknown_type'
}
