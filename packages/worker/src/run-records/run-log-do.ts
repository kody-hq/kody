import {
	initializeBuildHistory,
	recordBuildUpload,
	relatedBuild,
	resolvePendingUploads,
	type BuildUploadChange,
} from './build-uploads.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { runLogDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { isUploadBuild } from '#universal/builds.ts'
import {
	buildOutputBatchSize,
	buildOutputBudget,
	buildOutputCutoff,
	buildOutputRetentionMs,
	decodeBuildEvent,
	maskConsoleEntry,
	redactBuildText,
	type BuildEvent,
	type BuildOutputBatch,
	type StoredBuildOutput,
	type StoredBuildEvent,
} from './build-output.ts'
import {
	buildAttempts,
	buildWorkflowPredicate,
	previousSuccessfulBuild,
	queryBuilds,
	type BuildListInput,
} from './build-history.ts'
import {
	meterNamedWrites,
	withWriteAttribution,
} from '#worker/usage/write-scope.ts'
import {
	IllegalStateTransitionError,
	isState,
	nextState,
} from '@kody-internal/shared/state-machine.ts'
import {
	packageInvocationLedgerTerminalStatuses,
	packageInvocationState,
	type PackageInvocationLedgerStatus,
} from './package-invocation-state.ts'
import type {
	SkillReadEvent,
	SkillReadSummary,
} from '#universal/skill-metrics.ts'
import {
	initializeSkillReads,
	insertSkillRead,
	summarizeSkillReads,
	exportSkillReads,
} from './skill-reads.ts'
import {
	backfillExecutionCounts,
	initializeExecutionCountTables,
	migrateRunsCountedExecutionForV28,
	queryExecutionCounts,
	readExecutionCountsForPlatformSnapshot,
	syncExecutionCount,
	type ExecutionCountsQuery,
	type ExecutionCountsResult,
	type PlatformOrgExecutionCountsSlice,
} from './execution-counts.ts'
import {
	initializePackageAppCpuSamples,
	insertPackageAppCpuSample,
	summarizePackageAppCpuSampleRows,
} from './package-app-cpu-samples.ts'
import type {
	PackageAppCpuSample,
	PackageAppCpuSummary,
} from '#universal/package-app-cpu-samples.ts'
import type { WorkspaceRunBucket } from '#universal/workspace-charts.ts'
import {
	redactGuestClaimLinks,
	redactGuestClaimLinksInPayload,
} from '#universal/guest-claim-link.ts'
import * as Sentry from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import { toJsonSafeValue } from '@kody-internal/shared/json-safe-value.ts'
import {
	type DurableObjectPitrRpc,
	getRecoveryBookmark,
	restoreToBookmark,
} from '#worker/dr/do-pitr.ts'
import {
	deadTerminalWorkflowStatusValues,
	terminalWorkflowStatusValues,
} from '#worker/package-runtime/workflow-statuses.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import {
	countHopRecordingFailure,
	deleteHopRecordingArtifacts,
	isHopRecordingKey,
} from '#worker/execution-contexts/hop-recording.ts'
import type { RunLogAdminInsightsSnapshot } from './admin-insights-snapshot.ts'
import {
	emptyRunLogFailureCounts,
	headerOnlyPlacementRefusalMarkers,
	type RunLogFailureCounts,
	type RunLogPackageFailureSummary,
	type RunLogPackageFailureSummaryInput,
	type RunLogPackageFailureSummaryRow,
} from './package-failure-summary.ts'
import {
	type ActivationMilestone,
	type ActivationMilestoneRecord,
	type PackageRunSuccessRecord,
	countsTowardPackageActivation,
} from './package-activation-state.ts'
import type {
	JobRunObservabilityRecord,
	JobRunObservabilityStatus,
	JobRunObservabilityUpsertInput,
} from './job-run-observability.ts'
import {
	type PackagePublishProjectionScope,
	type PackagePublishCompetitionScope,
	type WorkflowProjectionProgress,
	type WorkflowProjectionRecord,
	type WorkflowProjectionReserveResult,
	type WorkflowProjectionSourceType,
	type WorkflowProjectionUpsertInput,
	creatingWorkflowProjectionStatus,
	matchesPackagePublishProjection,
	parseWorkflowProjectionProgress,
	parseWorkflowProjectionSourceRevision,
	publishProvenanceFromIdempotencyKey,
	workflowProjectionActiveStatuses,
	workflowProjectionCreatingTtlMs,
	workflowProjectionReservationStatuses,
} from './workflow-projection.ts'
import {
	type RunErrorTriage,
	type RunErrorTriageFilter,
	type RunLogLevel,
	type RunRecord,
	type RunRecordLog,
	type RunRecordPage,
	type RunRecordSummary,
	type RunStatus,
	type RunSurface,
	packageInvocationLedgerRetentionDays,
	runErrorTriageMaxNoteLength,
	runErrorTriageValues,
	runErrorTriageForPlatformInterrupt,
	runRecordMaxJsonBytes,
	runRecordMaxLogEntriesPerRun,
	runRecordMaxRunsPerUser,
	runRecordMaxTextBytes,
	runRecordDefaultPageSize,
	runRecordMaxPageSize,
	runRecordPlatformInterruptedErrorMessage,
	runRecordPlatformInterruptedErrorName,
	runRecordRetentionAlarmMs,
	runRecordRetentionDays,
	runRecordRetentionEmptyBackoffMaxMs,
	runRecordRetentionEmptyBackoffMinMs,
	runRecordRetentionMinPassIntervalMs,
	runRecordRetentionEveryNFinishes,
	runRecordStaleRunningTtlMsBackground,
	runRecordStaleRunningTtlMsForSurface,
	runRecordStaleRunningTtlMsScheduledJob,
	runRecordStaleRunningTtlMsShortLived,
	isScheduledJobIdempotencyKey,
	runSurfaceValues,
	workflowProjectionRetentionDays,
} from './types.ts'
import { normalizeRunStartedBy, type RunStartedBy } from './run-started-by.ts'
import { runState } from './run-state.ts'
import {
	externalWriteCount,
	type RunExternalWrite,
	withExternalWrite,
	withPreservedExternalWrites,
} from './external-writes.ts'
import { runLocationFromMetadata, runLocationKey } from './run-location.ts'
import { recordDurableObjectPlatformRowsRead } from '#worker/usage/durable-object-rows.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import {
	RunLogSqlStats,
	type RunLogSqlStatsSnapshot,
} from './run-log-sql-stats.ts'

const textEncoder = new TextEncoder()
const interruptGuard = runState.sql(['running'])
const maxAgeDeletesPerFinish = 100
const maxExcessDeletesPerFinish = 100
const maxStaleRunningReconcilesPerPass = 100
const shortLivedRunSurfaces = runSurfaceValues.filter(
	(surface) =>
		runRecordStaleRunningTtlMsForSurface(surface) ===
		runRecordStaleRunningTtlMsShortLived,
)
const backgroundRunSurfaces = runSurfaceValues.filter(
	(surface) =>
		runRecordStaleRunningTtlMsForSurface(surface) ===
		runRecordStaleRunningTtlMsBackground,
)
const maxLedgerAgeDeletesPerPass = 100
const maxWorkflowProjectionAgeDeletesPerPass = 100
const maxStaleCreatingDeletesPerPass = 100

const metaRunCountKey = 'run_count'
const metaFinishesSinceRetentionKey = 'finishes_since_retention'
const metaRetentionEmptyBackoffKey = 'retention_empty_backoff_ms'
const metaSchemaVersionKey = 'schema_version'
/** YYYYMMDD coverage floor for warm v12→v13 (no backfill). Fresh DOs omit this. */
const metaRunDayCountsSinceKey = 'run_day_counts_since'
/** YYYYMMDD coverage floor for warm v27→v28 durable execution counts. Fresh DOs omit this. */
const metaExecutionCountsSinceKey = 'execution_counts_since'
/** Bump when initializeSchema's DDL set changes; warm objects skip DDL. */
export const runLogSchemaVersion = 37

function utcDayToMetaInt(day: string): number {
	return Number(day.replaceAll('-', ''))
}

function metaIntToUtcDay(value: number): string {
	const digits = String(value).padStart(8, '0')
	return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`
}

export type RunLogSqlBillingStats = RunLogSqlStatsSnapshot & {
	databaseSize: number
}

type RunLogSqlIndexInfo = {
	seq: number
	name: string
	unique: boolean
	origin: string
	partial: boolean
}

type RunLogSqlColumnInfo = {
	cid: number
	name: string
	type: string
	notnull: boolean
	dfltValue: string | null
	pk: number
}

type RunLogSqlExplainStep = {
	id: number
	parent: number
	detail: string
}

type RunLogSqlTableCounts = {
	runs: number
	runLogs: number
	packageInvocationLedger: number
	workflowProjections: number
	runDayCounts: number
}

export type RunLogSqlBillingInspection = {
	schemaVersion: number | null
	billing: RunLogSqlBillingStats
	runLogsIndexes: Array<RunLogSqlIndexInfo>
	runLogsColumns: Array<RunLogSqlColumnInfo>
	tableCounts: RunLogSqlTableCounts
	runCount: {
		meta: number | null
		actual: number
		matches: boolean
	}
	explainRunLogsDeleteByRunId: Array<RunLogSqlExplainStep>
	explainRunLogsSelectByRunId: Array<RunLogSqlExplainStep>
}

/** Placeholder bind for EXPLAIN QUERY PLAN — not a real run id. */
const sqlBillingExplainProbeRunId = '__admin_sql_probe__'

const sqlBillingCountableTables = {
	runs: 'runs',
	run_logs: 'run_logs',
	package_invocation_ledger: 'package_invocation_ledger',
	workflow_projections: 'workflow_projections',
	run_day_counts: 'run_day_counts',
	run_location_day_counts: 'run_location_day_counts',
	execution_counts_lifetime: 'execution_counts_lifetime',
	execution_day_counts: 'execution_day_counts',
} as const

/**
 * Cursor namespaces for `exportRuns` phases after the raw run-id phase.
 * Run-phase cursors stay raw run ids for backward compatibility with cursors
 * minted before later phases existed.
 * Permanent: stored data or clients from before this change still exist.
 */
const exportLedgerCursorPrefix = 'invocation-ledger:'
const exportWorkflowProjectionsCursorPrefix = 'workflow-projections:'
const exportJobRunObservabilityCursorPrefix = 'job-run-observability:'
const exportPackageRunSuccessesCursorPrefix = 'package-run-successes:'
const exportActivationMilestonesCursorPrefix = 'activation-milestones:'
const exportSkillReadsCursorPrefix = 'skill-reads:'
const exportBuildEventsCursorPrefix = 'build-events:'

const platformInterruptTriageNote =
	'auto-ignored: idempotent scheduler or delivery queue will retry'
const platformInterruptTriagedBy = 'system:platform-interrupt'

const retentionMs = runRecordRetentionDays * 24 * 60 * 60 * 1000
const ledgerRetentionMs =
	packageInvocationLedgerRetentionDays * 24 * 60 * 60 * 1000
const workflowProjectionRetentionMs =
	workflowProjectionRetentionDays * 24 * 60 * 60 * 1000

const workflowProjectionTerminalStatuses: ReadonlyArray<string> =
	terminalWorkflowStatusValues

export type RunLogRowInput = {
	id: string
	surface: RunSurface
	status: RunStatus
	name: string | null
	packageId: string | null
	kodyId: string | null
	sourceId: string | null
	publishedCommit: string | null
	storageId: string | null
	jobId: string | null
	workflowId: string | null
	invocationId: string | null
	sessionId: string | null
	idempotencyKey: string | null
	parentRunId: string | null
	startedAt: string
	finishedAt: string | null
	durationMs: number | null
	errorName: string | null
	errorMessage: string | null
	startedBy: RunStartedBy | null
	metadataJson: string
	createdAt: string
	updatedAt: string
}

export type RunLogEntryInput = {
	sequence: number
	level: RunLogLevel
	message: string
	fieldsJson: string | null
}

/**
 * One keyed package-invocation idempotency row. Same shape as the legacy D1
 * `package_invocations` table minus `user_id` — the DO identity is the user.
 * Permanent: rows written before this field existed keep null; there is no backfill.
 */
export type PackageInvocationLedgerRecord = {
	id: string
	tokenId: string
	packageId: string
	packageKodyId: string
	exportName: string
	idempotencyKey: string
	requestHash: string
	source: string | null
	topic: string | null
	/**
	 * Stable id for the delivery/attempt lineage that holds this claim (for
	 * example a webhook ack `deliveryId`). Same-owner retries may reclaim a
	 * fresh `in_progress` row; other callers still wait for stale expiry or a
	 * terminal response so genuine sender duplicates keep deduping.
	 */
	claimOwner: string | null
	status: PackageInvocationLedgerStatus
	/** Bounded replay cache; `null` when the terminal response was oversized. */
	responseJson: string | null
	createdAt: string
	updatedAt: string
}

export type PackageInvocationLedgerKey = {
	tokenId: string
	packageId: string
	exportName: string
	idempotencyKey: string
}

export type PackageInvocationClaimInput = PackageInvocationLedgerKey & {
	id: string
	packageKodyId: string
	requestHash: string
	source: string | null
	topic: string | null
	/** See {@link PackageInvocationLedgerRecord.claimOwner}. */
	claimOwner?: string | null
}

export type PackageInvocationClaimResult =
	| {
			outcome: 'claimed'
			invocationId: string
			claimUpdatedAt: string
			/** True when a stale `in_progress` row was taken over in place. */
			reclaimed: boolean
	  }
	| { outcome: 'existing'; record: PackageInvocationLedgerRecord }

type ListRunsInput = {
	includeChildRuns?: boolean
	surface?: RunSurface | null
	status?: RunStatus | null
	packageId?: string | null
	jobId?: string | null
	workflowId?: string | null
	name?: string | null
	since?: string | null
	until?: string | null
	errorTriage?: RunErrorTriageFilter | null
	startedByUserId?: string | null
	executionContextId?: string | null
	/** `cloud`, `local`, or an execution context id (where the run finished). */
	ranOn?: string | null
	limit: number
	cursor?: string | null
}

export type UpdateRunErrorTriageInput = {
	runId: string
	/** `null` clears triage (reopen). */
	errorTriage: RunErrorTriage | null
	/**
	 * When true, keep the existing note (used when the caller omitted `note`
	 * so RPC cannot rely on `undefined` surviving structured clone).
	 */
	preserveTriageNote?: boolean
	/**
	 * `null` or empty clears the note. Ignored when `preserveTriageNote` is
	 * true, and cleared automatically when reopening (`errorTriage: null`).
	 */
	triageNote?: string | null
	triagedBy: string
}

export type UpdateRunErrorTriageResult =
	| { ok: true; run: RunRecord }
	| { ok: false; reason: 'not_found' }
	| { ok: false; reason: 'not_error'; status: RunStatus; runId: string }

export type BulkUpdateRunErrorTriageFilter = {
	surface?: RunSurface | null
	packageId?: string | null
	jobId?: string | null
	name?: string | null
	errorName?: string | null
	errorMessage?: string | null
	errorTriage?: RunErrorTriageFilter | null
}

export type BulkUpdateRunErrorTriageInput = {
	runIds?: Array<string> | null
	filter?: BulkUpdateRunErrorTriageFilter | null
	errorTriage: RunErrorTriage | null
	preserveTriageNote?: boolean
	triageNote?: string | null
	triagedBy: string
	limit: number
	dryRun?: boolean
}

export type BulkUpdateRunErrorTriageResult = {
	matchedRunIds: Array<string>
	updatedCount: number
	hasMore: boolean
}

type ExportRunsInput = {
	pageSize: number
	startAfter?: string | null
}

type BuildEventRecord = BuildEvent & {
	workflowId: string | null
	uploadId?: string | null
	upload?: {
		origin: string
		repo: string
		packageId: string
		sourceId: string
		commit: string
		progress: WorkflowProjectionProgress
		publishId: string | null
		expiresAt: string
		status: string
	}
}

export type ExportRunsResult = {
	runs: Array<RunRecord>
	logs: Array<RunRecordLog>
	packageInvocations: Array<PackageInvocationLedgerRecord>
	workflowProjections: Array<WorkflowProjectionRecord>
	jobRunObservability: Array<JobRunObservabilityRecord>
	packageRunSuccesses: Array<PackageRunSuccessRecord>
	activationMilestones: Array<ActivationMilestoneRecord>
	skillReads: Array<SkillReadEvent>
	buildEvents: Array<BuildEventRecord>
	nextStartAfter: string | null
	truncated: boolean
}

type CursorPayload = {
	startedAt: string
	id: string
}

type WorkflowProjectionListInput = {
	limit: number
	cursor?: string | null
	status?: string | null
	/** When set, matches `status IN (...)`. Ignored when `status` is set. */
	statuses?: ReadonlyArray<string> | null
	bindingName?: string | null
	/** Exact workflow projection id (dynwf-… / pkgwf-…). */
	id?: string | null
	packageId?: string | null
	/** Inclusive lower bound on created_at (canonical ISO). */
	since?: string | null
}

function truncateUtf8(value: string, maxBytes: number) {
	if (textEncoder.encode(value).length <= maxBytes) return value
	const suffix = '... [truncated]'
	let low = 0
	let high = value.length
	let best = ''
	while (low <= high) {
		const midpoint = Math.floor((low + high) / 2)
		const candidate = `${value.slice(0, midpoint)}${suffix}`
		if (textEncoder.encode(candidate).length <= maxBytes) {
			best = candidate
			low = midpoint + 1
		} else {
			high = midpoint - 1
		}
	}
	return best
}

function serializeJson(value: unknown, maxBytes = runRecordMaxJsonBytes) {
	const json = JSON.stringify(toJsonSafeValue(value))
	if (textEncoder.encode(json).length <= maxBytes) return json
	let preview = truncateUtf8(json, Math.max(0, maxBytes - 128))
	let wrapped = JSON.stringify({
		__truncated__: true,
		preview,
	})
	while (textEncoder.encode(wrapped).length > maxBytes && preview.length > 0) {
		preview = preview.slice(0, Math.floor(preview.length * 0.8))
		wrapped = JSON.stringify({
			__truncated__: true,
			preview,
		})
	}
	return wrapped
}

/** One summed row of `run_location_day_counts` over a day window. */
export type RunLocationDayCount = {
	ranOn: string
	status: 'success' | 'error'
	fallbackFrom: string
	fallbackReason: string
	name: string
	count: number
}

type RunLocationCountKey = {
	day: string
	ranOn: string
	status: string
	fallbackFrom: string
	fallbackReason: string
	name: string
}

/** `runs.counted_location`: the aggregate row one run currently counts on. */
function encodeRunLocationCountKey(key: RunLocationCountKey): string {
	return JSON.stringify([
		key.day,
		key.ranOn,
		key.status,
		key.fallbackFrom,
		key.fallbackReason,
		key.name,
	])
}

function decodeRunLocationCountKey(value: string): RunLocationCountKey | null {
	try {
		const parsed: unknown = JSON.parse(value)
		if (
			!Array.isArray(parsed) ||
			parsed.length !== 6 ||
			!parsed.every((part) => typeof part === 'string')
		)
			return null
		const [day, ranOn, status, fallbackFrom, fallbackReason, name] = parsed as [
			string,
			string,
			string,
			string,
			string,
			string,
		]
		return { day, ranOn, status, fallbackFrom, fallbackReason, name }
	} catch {
		return null
	}
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
	if (typeof value !== 'string' || value.length === 0) return {}
	try {
		const parsed = JSON.parse(value) as unknown
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {}
		}
		return parsed as Record<string, unknown>
	} catch {
		return {}
	}
}

function isRunSurface(value: string): value is RunSurface {
	return (runSurfaceValues as ReadonlyArray<string>).includes(value)
}

function encodeCursor(payload: CursorPayload) {
	return btoa(JSON.stringify(payload))
}

function decodeCursor(cursor: string): CursorPayload | null {
	try {
		const parsed = JSON.parse(atob(cursor)) as unknown
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return null
		}
		const record = parsed as Record<string, unknown>
		const startedAt = record['startedAt']
		const id = record['id']
		if (typeof startedAt !== 'string' || typeof id !== 'string') return null
		return { startedAt, id }
	} catch {
		return null
	}
}

function normalizePageSize(pageSize: number | undefined, fallback: number) {
	const requested =
		typeof pageSize === 'number' && Number.isFinite(pageSize)
			? Math.trunc(pageSize)
			: fallback
	return Math.min(Math.max(requested, 1), runRecordMaxPageSize)
}

function sqlNumber(value: SqlStorageValue | undefined): number {
	if (typeof value === 'number' && Number.isFinite(value)) return value
	if (typeof value === 'bigint') return Number(value)
	if (typeof value === 'string' && value.trim() !== '') {
		const parsed = Number(value)
		return Number.isFinite(parsed) ? parsed : 0
	}
	return 0
}

function sqlString(value: SqlStorageValue | undefined): string {
	if (value == null) return ''
	return String(value)
}

function sqlFlag(value: SqlStorageValue | undefined): boolean {
	return sqlNumber(value) !== 0
}

function mapSqlIndexInfo(
	row: Record<string, SqlStorageValue>,
): RunLogSqlIndexInfo {
	return {
		seq: sqlNumber(row['seq']),
		name: sqlString(row['name']),
		unique: sqlFlag(row['unique']),
		origin: sqlString(row['origin']),
		partial: sqlFlag(row['partial']),
	}
}

function mapSqlColumnInfo(
	row: Record<string, SqlStorageValue>,
): RunLogSqlColumnInfo {
	return {
		cid: sqlNumber(row['cid']),
		name: sqlString(row['name']),
		type: sqlString(row['type']),
		notnull: sqlFlag(row['notnull']),
		dfltValue: row['dflt_value'] == null ? null : sqlString(row['dflt_value']),
		pk: sqlNumber(row['pk']),
	}
}

function mapSqlExplainStep(
	row: Record<string, SqlStorageValue>,
): RunLogSqlExplainStep {
	return {
		// EXPLAIN QUERY PLAN columns are selectid/from/detail; bytecode EXPLAIN uses id/parent.
		id: sqlNumber(row['selectid'] ?? row['id']),
		parent: sqlNumber(row['from'] ?? row['parent']),
		detail: sqlString(row['detail']),
	}
}

function isRunErrorTriage(value: string): value is RunErrorTriage {
	return (runErrorTriageValues as ReadonlyArray<string>).includes(value)
}

function mapRunRow(
	row: Record<string, SqlStorageValue>,
	logCount: number,
): RunRecord {
	const surface = String(row['surface'] ?? '')
	const status = String(row['status'] ?? '')
	const rawTriage =
		row['error_triage'] == null ? null : String(row['error_triage'])
	return {
		id: String(row['id']),
		surface: (isRunSurface(surface) ? surface : 'execute') as RunSurface,
		status: status as RunStatus,
		name: row['name'] == null ? null : String(row['name']),
		packageId: row['package_id'] == null ? null : String(row['package_id']),
		kodyId:
			row['package_kody_id'] == null ? null : String(row['package_kody_id']),
		sourceId: row['source_id'] == null ? null : String(row['source_id']),
		publishedCommit:
			row['published_commit'] == null ? null : String(row['published_commit']),
		storageId: row['storage_id'] == null ? null : String(row['storage_id']),
		jobId: row['job_id'] == null ? null : String(row['job_id']),
		workflowId: row['workflow_id'] == null ? null : String(row['workflow_id']),
		invocationId:
			row['invocation_id'] == null ? null : String(row['invocation_id']),
		sessionId: row['session_id'] == null ? null : String(row['session_id']),
		idempotencyKey:
			row['idempotency_key'] == null ? null : String(row['idempotency_key']),
		parentRunId:
			row['parent_run_id'] == null ? null : String(row['parent_run_id']),
		startedAt: String(row['started_at']),
		finishedAt: row['finished_at'] == null ? null : String(row['finished_at']),
		durationMs:
			row['duration_ms'] == null ? null : Number(row['duration_ms']) || 0,
		errorName:
			row['error_name'] == null
				? null
				: redactGuestClaimLinks(String(row['error_name'])),
		errorMessage:
			row['error_message'] == null
				? null
				: redactGuestClaimLinks(String(row['error_message'])),
		errorTriage: rawTriage && isRunErrorTriage(rawTriage) ? rawTriage : null,
		triageNote: row['triage_note'] == null ? null : String(row['triage_note']),
		triagedAt: row['triaged_at'] == null ? null : String(row['triaged_at']),
		triagedBy: row['triaged_by'] == null ? null : String(row['triaged_by']),
		startedBy: mapStartedByColumns(row),
		metadata:
			redactGuestClaimLinksInPayload(parseJsonRecord(row['metadata_json'])) ??
			{},
		logCount,
	}
}

function mapStartedByColumns(
	row: Record<string, SqlStorageValue>,
): RunStartedBy | null {
	const clientRaw =
		row['started_by_client'] == null ? null : String(row['started_by_client'])
	if (!clientRaw) return null
	return normalizeRunStartedBy({
		userId:
			row['started_by_user_id'] == null
				? null
				: String(row['started_by_user_id']),
		username:
			row['started_by_username'] == null
				? null
				: String(row['started_by_username']),
		client: clientRaw as RunStartedBy['client'],
		label:
			row['started_by_label'] == null ? null : String(row['started_by_label']),
		profileId:
			row['started_by_profile_id'] == null
				? null
				: String(row['started_by_profile_id']),
		profileChain: parseProfileChainColumn(row['started_by_profile_chain']),
	})
}

function parseProfileChainColumn(value: SqlStorageValue | undefined) {
	if (typeof value !== 'string' || !value) return null
	try {
		const parsed: unknown = JSON.parse(value)
		return Array.isArray(parsed) &&
			parsed.every((entry) => typeof entry === 'string')
			? (parsed as Array<string>)
			: null
	} catch {
		return null
	}
}

function mapLogRow(row: Record<string, SqlStorageValue>): RunRecordLog {
	return {
		runId: String(row['run_id']),
		sequence: Number(row['sequence']) || 0,
		level: String(row['level']) as RunLogLevel,
		message: redactGuestClaimLinks(String(row['message'])),
		fields:
			row['fields_json'] == null
				? null
				: redactGuestClaimLinksInPayload(parseJsonRecord(row['fields_json'])),
	}
}

function normalizeClaimOwner(value: string | null | undefined): string | null {
	if (typeof value !== 'string') return null
	const trimmed = value.trim()
	return trimmed.length > 0 ? trimmed : null
}

function mapInvocationLedgerRow(
	row: Record<string, SqlStorageValue>,
): PackageInvocationLedgerRecord {
	const status = String(row['status'] ?? '')
	return {
		id: String(row['id']),
		tokenId: String(row['token_id']),
		packageId: String(row['package_id']),
		packageKodyId: String(row['package_kody_id']),
		exportName: String(row['export_name']),
		idempotencyKey: String(row['idempotency_key']),
		requestHash: String(row['request_hash']),
		source: row['source'] == null ? null : String(row['source']),
		topic: row['topic'] == null ? null : String(row['topic']),
		claimOwner: row['claim_owner'] == null ? null : String(row['claim_owner']),
		status: isState(packageInvocationState, status) ? status : 'in_progress',
		responseJson:
			row['response_json'] == null ? null : String(row['response_json']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

function mapWorkflowProjectionRow(
	row: Record<string, SqlStorageValue>,
): WorkflowProjectionRecord {
	const rawSourceType = String(row['source_type'] ?? '')
	const sourceType: WorkflowProjectionSourceType =
		rawSourceType === 'inline' ? 'inline' : 'package'
	return {
		id: String(row['id']),
		bindingName: String(row['binding_name']),
		sourceType,
		packageId: row['package_id'] == null ? null : String(row['package_id']),
		kodyId: row['kody_id'] == null ? null : String(row['kody_id']),
		sourceId: row['source_id'] == null ? null : String(row['source_id']),
		workflowName: String(row['workflow_name']),
		exportName: row['export_name'] == null ? null : String(row['export_name']),
		idempotencyKey: String(row['idempotency_key']),
		runAt: String(row['run_at']),
		planDate: row['plan_date'] == null ? null : String(row['plan_date']),
		status: row['status'] == null ? null : String(row['status']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
		completedAt:
			row['completed_at'] == null ? null : String(row['completed_at']),
		lastError: row['last_error'] == null ? null : String(row['last_error']),
		retryHint: row['retry_hint'] == null ? null : String(row['retry_hint']),
		enqueuedCommit:
			row['enqueued_commit'] == null ? null : String(row['enqueued_commit']),
		sourceRevision: parseWorkflowProjectionSourceRevision(
			row['source_revision'],
		),
		progress: parseWorkflowProjectionProgress(row['progress_json']),
		...(row['is_package_build'] != null
			? { isPackageBuild: row['is_package_build'] === 1 }
			: {}),
	}
}

function mapJobRunObservabilityRow(
	row: Record<string, SqlStorageValue>,
): JobRunObservabilityRecord {
	const rawStatus = row['last_run_status']
	const lastRunStatus: JobRunObservabilityStatus | null =
		rawStatus === 'success' || rawStatus === 'error' ? rawStatus : null
	return {
		jobId: String(row['job_id']),
		lastRunAt: row['last_run_at'] == null ? null : String(row['last_run_at']),
		lastRunStatus,
		lastRunError:
			row['last_run_error'] == null ? null : String(row['last_run_error']),
		lastDurationMs:
			row['last_duration_ms'] == null
				? null
				: Number(row['last_duration_ms']) || 0,
		runCount: Number(row['run_count'] ?? 0) || 0,
		successCount: Number(row['success_count'] ?? 0) || 0,
		errorCount: Number(row['error_count'] ?? 0) || 0,
		updatedAt: String(row['updated_at']),
	}
}

function mapPackageRunSuccessRow(
	row: Record<string, SqlStorageValue>,
): PackageRunSuccessRecord {
	return {
		packageId: String(row['package_id']),
		successCount: Number(row['success_count'] ?? 0) || 0,
		updatedAt: String(row['updated_at']),
	}
}

function mapActivationMilestoneRow(
	row: Record<string, SqlStorageValue>,
): ActivationMilestoneRecord {
	return {
		milestone: String(row['milestone']) as ActivationMilestone,
		reachedAt: String(row['reached_at']),
		packageId: row['package_id'] == null ? null : String(row['package_id']),
	}
}

/** Bounds the walk from an execution-context run up to its workflow step run. */
const maxExternalWriteRunDepth = 8

/**
 * Metadata over the size cap is truncated whole, which would drop the write
 * count, so give up the listed writes (and then the rest) before the count.
 */
function externalWriteMetadataJson(metadata: Record<string, unknown>) {
	const fits = (value: Record<string, unknown>) => {
		const json = JSON.stringify(toJsonSafeValue(value))
		return textEncoder.encode(json).length <= runRecordMaxJsonBytes
			? json
			: null
	}
	return (
		fits(metadata) ??
		fits({ ...metadata, side_effect_writes: [] }) ??
		serializeJson({
			__truncated__: true,
			side_effect_count: metadata.side_effect_count,
			side_effect_writes: [],
		})
	)
}

function clampMetadataJson(metadataJson: string) {
	if (textEncoder.encode(metadataJson).length <= runRecordMaxJsonBytes) {
		return metadataJson
	}
	return serializeJson(parseJsonRecord(metadataJson))
}

class RunLogBase extends DurableObject<Env> {
	private readonly buildListeners = new Map<string | null, Set<() => void>>()
	// An isolate restart invalidates old cursors and triggers a fresh list.
	private buildRevision = crypto.randomUUID()

	/**
	 * In-isolate cache: once we know an alarm is scheduled, hot finishes skip
	 * getAlarm/setAlarm. Cleared when a pass self-terminates with no rows left
	 * to prune, or when a new `running` insert may need an earlier wake.
	 */
	private retentionAlarmArmed = false
	/**
	 * In-isolate: the DO is empty of future retention work. Cleared on every
	 * startRun/finishRun write so ensureRetentionAlarm re-arms for the new
	 * row's due-time instead of trusting a stale idle conclusion.
	 */
	private retentionIdleConfirmed = false
	/** In-isolate start of the last alarm retention pass (debounce floor). */
	private lastRetentionPassAtMs = 0
	/**
	 * In-isolate memo for `run_log_meta` counters. Durable Object handlers are
	 * single-threaded and these keys are only written through setMeta helpers
	 * below, so repeated getRunCount / getFinishesSinceRetention in one jsrpc
	 * (finish → retention → alarm arming) can reuse the loaded value instead of
	 * re-issuing identical SELECTs (Sentry "Inefficient Database Queries").
	 * Cleared on schema init / clearAll so SQL rebuild paths reload fresh.
	 */
	private runCountCache: number | null = null
	private finishesSinceRetentionCache: number | null = null
	/** Per-statement rows read/written; every statement goes through `sql`. */
	private readonly sqlStats: RunLogSqlStats
	private readonly sql: SqlStorage
	/** Same-isolate summarize reuse; cleared on any run-row mutation. */
	private summarizeMemo: {
		cacheKey: string
		summary: RunRecordSummary
	} | null = null

	constructor(original: DurableObjectState, env: Env) {
		super(original, env)
		const ctx = meterNamedWrites(this.ctx, env, 'RunLog')
		this.ctx = ctx
		this.sqlStats = new RunLogSqlStats({
			onRowsRead: (rowsRead) => {
				const userId = this.ctx.id.name
				if (!userId) return
				recordDurableObjectPlatformRowsRead({
					env: this.env,
					userId,
					doClass: 'RunLog',
					rowsRead,
				})
			},
			onWindow: (window) => {
				console.info(
					JSON.stringify({
						event: 'run_log_sql_rows',
						objectId: this.ctx.id.toString(),
						...window,
					}),
				)
			},
			onLargeScan: (scan) => {
				console.warn(
					JSON.stringify({
						event: 'run_log_sql_large_scan',
						objectId: this.ctx.id.toString(),
						...scan,
					}),
				)
			},
		})
		this.sql = this.sqlStats.wrap(ctx.storage.sql)
		this.ctx.blockConcurrencyWhile(async () => {
			this.initializeSchema()
			this.ensureRunCountMeta()
			// Observe existing alarm only — never arm in the constructor.
			// An unvisited DO never runs (platform constraint); the first write
			// re-converges via ensureRetentionAlarm after clearing idle.
			this.retentionAlarmArmed = (await this.ctx.storage.getAlarm()) != null
		})
	}

	async recordSkillRead(event: SkillReadEvent): Promise<void> {
		insertSkillRead(this.sql, event)
	}
	async skillReadSummary(input: {
		since: string
		packageIds: Array<string>
	}): Promise<SkillReadSummary> {
		return summarizeSkillReads(this.sql, input)
	}
	async recordPackageAppCpuSample(sample: PackageAppCpuSample): Promise<void> {
		insertPackageAppCpuSample(this.sql, sample)
	}
	async packageAppCpuSummary(): Promise<PackageAppCpuSummary> {
		return summarizePackageAppCpuSampleRows(this.sql)
	}

	private initializeSchema() {
		// Schema rebuild (clearAll / DR restore / warm-migration tests) may
		// rewrite storage under us; drop counter memos so the next read reloads.
		this.runCountCache = null
		this.finishesSinceRetentionCache = null
		this.summarizeMemo = null
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS run_log_meta (
				key TEXT PRIMARY KEY NOT NULL,
				value INTEGER NOT NULL
			)
		`)
		const installedVersion = this.getMeta(metaSchemaVersionKey)
		if (installedVersion === runLogSchemaVersion) return

		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS runs (
				id TEXT PRIMARY KEY NOT NULL,
				surface TEXT NOT NULL,
				status TEXT NOT NULL,
				name TEXT,
				package_id TEXT,
				package_kody_id TEXT,
				source_id TEXT,
				published_commit TEXT,
				storage_id TEXT,
				job_id TEXT,
				workflow_id TEXT,
				invocation_id TEXT,
				session_id TEXT,
				idempotency_key TEXT,
				parent_run_id TEXT,
				started_at TEXT NOT NULL,
				finished_at TEXT,
				duration_ms INTEGER,
				error_name TEXT,
				error_message TEXT,
				metadata_json TEXT NOT NULL DEFAULT '{}',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				error_triage TEXT,
				triage_note TEXT,
				triaged_at TEXT,
				triaged_by TEXT,
				started_by_user_id TEXT,
				started_by_username TEXT,
				started_by_client TEXT,
				started_by_label TEXT,
				started_by_profile_id TEXT,
				started_by_profile_chain TEXT,
				log_count INTEGER NOT NULL DEFAULT 0,
				stale_after TEXT,
				counted_location TEXT,
				counted_execution TEXT,
				live_dashboard INTEGER NOT NULL DEFAULT 0
			)
		`)
		if (installedVersion != null && installedVersion < 10) {
			this.migrateRunsErrorTriageForV10()
		}
		if (installedVersion != null && installedVersion < 15) {
			this.migrateRunsStartedByForV15()
		}
		if (installedVersion != null && installedVersion < 18) {
			this.migrateRunsStartedByProfileForV18()
		}
		if (installedVersion != null && installedVersion < 21) {
			this.migrateRunsStaleAfterForV21()
		}
		if (installedVersion != null && installedVersion < 25) {
			this.migrateRunsCountedLocationForV25()
		}
		if (installedVersion != null && installedVersion < 28) {
			migrateRunsCountedExecutionForV28(this.sql)
		}
		if (
			!this.sql
				.exec(`PRAGMA table_info(runs)`)
				.toArray()
				.some((row) => row.name === 'live_dashboard')
		) {
			this.sql.exec(
				`ALTER TABLE runs ADD COLUMN live_dashboard INTEGER NOT NULL DEFAULT 0`,
			)
		}
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at DESC, id DESC)`,
		)
		// Replace pre-id composites so keyset list filters can use covering indexes.
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_surface_started`)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_surface_started_id ON runs(surface, started_at DESC, id DESC)`,
		)
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_status_started`)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_status_started_id ON runs(status, started_at DESC, id DESC)`,
		)
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_job_started`)
		// Equality filters imply IS NOT NULL. Do not index missing dimensions
		// on every start, finish and eviction. Replace the dense v28 indexes.
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_job_started_id`)
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_package_started_id`)
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_name_started_id`)
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_started_by_user_started_id`)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_with_job ON runs(job_id, started_at DESC, id DESC) WHERE job_id IS NOT NULL`,
		)
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_package_started`)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_with_package ON runs(package_id, started_at DESC, id DESC) WHERE package_id IS NOT NULL`,
		)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_with_name ON runs(name, started_at DESC, id DESC) WHERE name IS NOT NULL`,
		)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_with_user ON runs(started_by_user_id, started_at DESC, id DESC) WHERE started_by_user_id IS NOT NULL`,
		)
		// Non-unique: package invocations / workflows may reuse the same
		// idempotency key across history. Keyed execute claim/replay stays
		// race-free because claimRun select-then-insert runs in one DO RPC.
		// Drop any unique index from schema v3 so warm objects can migrate.
		this.sql.exec(`DROP INDEX IF EXISTS idx_runs_idempotency_key`)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_runs_idempotency_key
			ON runs(idempotency_key) WHERE idempotency_key IS NOT NULL`,
		)
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS run_logs (
				run_id TEXT NOT NULL,
				sequence INTEGER NOT NULL,
				level TEXT NOT NULL,
				message TEXT NOT NULL,
				fields_json TEXT,
				PRIMARY KEY (run_id, sequence)
			)
		`)
		// After run_logs exists: warm objects need the column + one-time backfill.
		if (installedVersion != null && installedVersion < 11) {
			this.migrateRunsLogCountForV11()
		}
		// Keyed package-invocation idempotency ledger (migrated from the D1
		// package_invocations table). No user_id column: the DO identity is the
		// user. The unique index is the exactly-once claim scope; unlike D1's
		// INSERT OR IGNORE it never races because DO execution is serialized.
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS package_invocation_ledger (
				id TEXT PRIMARY KEY NOT NULL,
				token_id TEXT NOT NULL,
				package_id TEXT NOT NULL,
				package_kody_id TEXT NOT NULL,
				export_name TEXT NOT NULL,
				idempotency_key TEXT NOT NULL,
				request_hash TEXT NOT NULL,
				source TEXT,
				topic TEXT,
				claim_owner TEXT,
				status TEXT NOT NULL,
				response_json TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`)
		if (installedVersion != null && installedVersion < 12) {
			this.migrateInvocationLedgerClaimOwnerForV12()
		}
		this.sql.exec(
			`CREATE UNIQUE INDEX IF NOT EXISTS idx_invocation_ledger_key
			ON package_invocation_ledger(token_id, package_id, export_name, idempotency_key)`,
		)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_invocation_ledger_status_created
			ON package_invocation_ledger(status, created_at ASC)`,
		)
		// Dedicated unpruned workflow projections (binding_name scopes concurrent
		// occupancy per Cloudflare Workflow binding). Correctness state for
		// idempotency and concurrent_workflows — never derived from pruned runs.
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS workflow_projections (
				id TEXT PRIMARY KEY NOT NULL,
				binding_name TEXT NOT NULL,
				source_type TEXT NOT NULL CHECK (source_type IN ('package', 'inline')),
				package_id TEXT,
				kody_id TEXT,
				source_id TEXT,
				workflow_name TEXT NOT NULL,
				export_name TEXT,
				idempotency_key TEXT NOT NULL,
				run_at TEXT NOT NULL,
				plan_date TEXT,
				status TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				completed_at TEXT,
				last_error TEXT,
				enqueued_commit TEXT,
				source_revision TEXT,
				progress_json TEXT,
				retry_hint TEXT,
				is_package_build INTEGER
			)
		`)
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS mcp_task_workflow_slots (
				id TEXT PRIMARY KEY NOT NULL,
				expires_at INTEGER NOT NULL
			)
		`)
		if (installedVersion != null && installedVersion < 14) {
			this.migrateWorkflowProjectionSourceRevisionForV14()
		}
		if (installedVersion != null && installedVersion < 19) {
			this.backfillPublishWorkflowProvenanceForV19()
		}
		if (installedVersion != null && installedVersion < 24) {
			this.migrateWorkflowProjectionProgressForV24()
		}
		if (installedVersion != null && installedVersion < 26) {
			this.migrateWorkflowProjectionRetryHintForV26()
		}
		if (
			installedVersion != null &&
			installedVersion < 32 &&
			!this.sql
				.exec('PRAGMA table_info(workflow_projections)')
				.toArray()
				.some((row) => row['name'] === 'is_package_build')
		) {
			this.sql.exec(
				'ALTER TABLE workflow_projections ADD COLUMN is_package_build INTEGER',
			)
		}
		initializeBuildHistory(this.sql, installedVersion)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_builds_created ON workflow_projections(created_at DESC, id DESC) WHERE ${buildWorkflowPredicate}`,
		)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_build_attempts ON runs(workflow_id, started_at DESC, id DESC) WHERE surface = 'workflow' AND workflow_id IS NOT NULL`,
		)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_workflow_projections_created
			ON workflow_projections(created_at DESC, id DESC)`,
		)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_workflow_projections_status
			ON workflow_projections(status)`,
		)
		// Terminal-row retention seeks by status in due order.
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_workflow_projections_status_due
			ON workflow_projections(status, COALESCE(completed_at, updated_at))`,
		)
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_workflow_projections_idempotency
			ON workflow_projections(idempotency_key, created_at ASC)`,
		)
		// Dedicated unpruned per-job last-run outcome + counters. Not runs.
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS job_run_observability (
				job_id TEXT PRIMARY KEY NOT NULL,
				last_run_at TEXT,
				last_run_status TEXT,
				last_run_error TEXT,
				last_duration_ms INTEGER,
				run_count INTEGER NOT NULL DEFAULT 0,
				success_count INTEGER NOT NULL DEFAULT 0,
				error_count INTEGER NOT NULL DEFAULT 0,
				updated_at TEXT NOT NULL
			)
		`)
		if (installedVersion != null && installedVersion < 9) {
			this.rebuildJobRunObservabilityForV9()
		}
		this.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_workflow_projections_binding_idempotency
			ON workflow_projections(binding_name, idempotency_key, created_at ASC)`,
		)
		// Dedicated unpruned package activation counters + milestones.
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS package_run_successes (
				package_id TEXT PRIMARY KEY NOT NULL,
				success_count INTEGER NOT NULL CHECK (success_count >= 0),
				updated_at TEXT NOT NULL
			)
		`)
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS activation_milestones (
				milestone TEXT PRIMARY KEY NOT NULL CHECK (
					milestone IN ('package_run_succeeded', 'package_activated')
				),
				reached_at TEXT NOT NULL,
				package_id TEXT
			)
		`)
		// Durable per-UTC-day Overview aggregates. Survives the 2,000-run cap so
		// busy workspaces keep a complete 7-day chart. Top-level non-export only;
		// no backfill (pre-deploy history cannot be recovered).
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS run_day_counts (
				day TEXT NOT NULL,
				surface TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('running', 'success', 'error')),
				count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
				PRIMARY KEY (day, surface, status)
			)
		`)
		// Both aggregate primary keys already start with day.
		this.sql.exec(`DROP INDEX IF EXISTS idx_run_day_counts_day`)
		// Durable per-UTC-day "Where runs happened" aggregate: finished top-level
		// non-export runs by the place they finished (`cloud`, `local`, or
		// `context:<id>`). `fallback_from` names the context a cloud run passed
		// over (empty otherwise). Each run's contribution lives in
		// `runs.counted_location` so later transitions move it exactly once.
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS run_location_day_counts (
				day TEXT NOT NULL,
				ran_on TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('success', 'error')),
				fallback_from TEXT NOT NULL DEFAULT '',
				fallback_reason TEXT NOT NULL DEFAULT '',
				name TEXT NOT NULL DEFAULT '',
				count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
				PRIMARY KEY (day, ran_on, status, fallback_from, fallback_reason)
			)
		`)
		this.sql.exec(`DROP INDEX IF EXISTS idx_run_location_day_counts_day`)
		// One row per package event delivery in progress for this owner.
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS package_event_slots (
				id TEXT PRIMARY KEY NOT NULL,
				expires_at TEXT NOT NULL
			)
		`)
		if (installedVersion != null && installedVersion < 16) {
			this.migrateRetrieverRunsForV16()
		}
		// Warm objects only: record the migration UTC day as the coverage floor.
		// Fresh objects keep a null boundary (no partial-history note).
		if (installedVersion != null && installedVersion < 13) {
			if (this.getMeta(metaRunDayCountsSinceKey) == null) {
				this.setMeta(
					metaRunDayCountsSinceKey,
					utcDayToMetaInt(new Date().toISOString().slice(0, 10)),
				)
			}
		}
		// Per-op SQL counters moved in-isolate (RunLogSqlStats).
		if (installedVersion != null && installedVersion < 23) {
			this.sql.exec(
				`DELETE FROM run_log_meta WHERE key LIKE 'sql\\_%' ESCAPE '\\'`,
			)
		}
		initializeExecutionCountTables(this.sql)
		if (installedVersion != null && installedVersion < 25) {
			this.backfillRunLocationCounts()
		}
		if (installedVersion != null && installedVersion < 28) {
			const earliestDay = backfillExecutionCounts(this.sql)
			if (this.getMeta(metaExecutionCountsSinceKey) == null) {
				this.setMeta(
					metaExecutionCountsSinceKey,
					utcDayToMetaInt(earliestDay ?? new Date().toISOString().slice(0, 10)),
				)
			}
		}
		initializeSkillReads(this.sql)
		initializePackageAppCpuSamples(this.sql)
		this.setMeta(metaSchemaVersionKey, runLogSchemaVersion)
	}

	private rebuildJobRunObservabilityForV9() {
		this.ctx.storage.transactionSync(() => {
			this.sql.exec(
				`CREATE TABLE job_run_observability_v9 (
					job_id TEXT PRIMARY KEY NOT NULL,
					last_run_at TEXT,
					last_run_status TEXT,
					last_run_error TEXT,
					last_duration_ms INTEGER,
					run_count INTEGER NOT NULL DEFAULT 0,
					success_count INTEGER NOT NULL DEFAULT 0,
					error_count INTEGER NOT NULL DEFAULT 0,
					updated_at TEXT NOT NULL
				)`,
			)
			this.sql.exec(
				`INSERT INTO job_run_observability_v9 (
					job_id, last_run_at, last_run_status, last_run_error,
					last_duration_ms, run_count, success_count, error_count, updated_at
				)
				SELECT
					job_id, last_run_at, last_run_status, last_run_error,
					last_duration_ms, run_count, success_count, error_count, updated_at
				FROM job_run_observability`,
			)
			this.sql.exec(`DROP TABLE job_run_observability`)
			this.sql.exec(
				`ALTER TABLE job_run_observability_v9 RENAME TO job_run_observability`,
			)
		})
	}

	/**
	 * Soft error-triage columns for Activity noise control. Warm objects may
	 * already have these columns when CREATE TABLE IF NOT EXISTS ran against
	 * the current DDL before the version gate called this helper — ignore
	 * duplicate-column errors so re-entry stays idempotent.
	 */
	private migrateRunsErrorTriageForV10() {
		for (const column of [
			'error_triage',
			'triage_note',
			'triaged_at',
			'triaged_by',
		] as const) {
			try {
				this.sql.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`)
			} catch {
				// Column already present on a partially migrated object.
			}
		}
	}

	/**
	 * Who started the run (person + client). No historical backfill — legacy
	 * rows keep NULL and Activity shows unknown.
	 * Permanent: stored data or clients from before this change still exist.
	 */
	/**
	 * The profile (ADR 0092) a run acted as, and its chain frozen at start
	 * (ids, root first), so attribution survives a later purge.
	 */
	private migrateRunsStartedByProfileForV18() {
		for (const column of [
			'started_by_profile_id',
			'started_by_profile_chain',
		] as const) {
			try {
				this.sql.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`)
			} catch {
				// Column already present on a partially migrated object.
			}
		}
	}

	/**
	 * `stale_after`: the time until which the row's owner holds a `running`
	 * row, past the surface TTL (an execution context holds its runs until
	 * their deadline). Existing rows keep NULL.
	 */
	private migrateRunsCountedLocationForV25() {
		try {
			this.sql.exec(`ALTER TABLE runs ADD COLUMN counted_location TEXT`)
		} catch {
			// Column already present on a partially migrated object.
		}
	}

	/**
	 * One-time v25 backfill: every retained run row (cap and retention
	 * bounded) seeds the location aggregate. Runs already evicted before this
	 * shipped cannot be recovered.
	 */
	private backfillRunLocationCounts() {
		const ids = this.sql
			.exec<{ id: string }>(
				`SELECT id FROM runs
				WHERE counted_location IS NULL AND status IN ('success', 'error')`,
			)
			.toArray()
		for (const { id } of ids) this.syncRunLocationCount(String(id))
	}

	/**
	 * Moves one run's contribution in `run_location_day_counts` to match its
	 * stored row: finished top-level non-export runs count once, at the place
	 * they finished, on their started UTC day.
	 */
	private syncRunLocationCount(runId: string) {
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT surface, parent_run_id, status, started_at, metadata_json,
					counted_location
				FROM runs WHERE id = ? LIMIT 1`,
				runId,
			)
			.toArray()[0]
		if (!row) return
		const previous =
			row.counted_location == null ? null : String(row.counted_location)
		const status = String(row.status)
		const eligible =
			(status === 'success' || status === 'error') &&
			this.countsTowardDashboard({
				surface: String(row.surface),
				parentRunId:
					row.parent_run_id == null ? null : String(row.parent_run_id),
			})
		let next: RunLocationCountKey | null = null
		if (eligible) {
			const { location, fallback } = runLocationFromMetadata(
				parseJsonRecord(row.metadata_json),
			)
			next = {
				day: this.utcDayFromIso(String(row.started_at)),
				ranOn: runLocationKey(location),
				status,
				fallbackFrom: fallback?.from ?? '',
				fallbackReason: fallback?.reason ?? '',
				name: location.kind === 'context' ? location.name : '',
			}
		}
		const nextEncoded = next ? encodeRunLocationCountKey(next) : null
		if (previous === nextEncoded) return
		const previousKey = previous ? decodeRunLocationCountKey(previous) : null
		if (previousKey) this.adjustRunLocationCount(previousKey, -1)
		if (next) this.adjustRunLocationCount(next, 1)
		this.sql.exec(
			`UPDATE runs SET counted_location = ? WHERE id = ?`,
			nextEncoded,
			runId,
		)
	}

	private adjustRunLocationCount(key: RunLocationCountKey, delta: 1 | -1) {
		if (delta > 0) {
			this.sql.exec(
				`INSERT INTO run_location_day_counts
					(day, ran_on, status, fallback_from, fallback_reason, name, count)
				VALUES (?, ?, ?, ?, ?, ?, 1)
				ON CONFLICT(day, ran_on, status, fallback_from, fallback_reason)
				DO UPDATE SET count = count + 1,
					name = CASE WHEN excluded.name = '' THEN name ELSE excluded.name END`,
				key.day,
				key.ranOn,
				key.status,
				key.fallbackFrom,
				key.fallbackReason,
				key.name,
			)
			return
		}
		this.sql.exec(
			`UPDATE run_location_day_counts SET count = MAX(0, count - 1)
			WHERE day = ? AND ran_on = ? AND status = ? AND fallback_from = ?
				AND fallback_reason = ?`,
			key.day,
			key.ranOn,
			key.status,
			key.fallbackFrom,
			key.fallbackReason,
		)
		this.sql.exec(
			`DELETE FROM run_location_day_counts
			WHERE day = ? AND ran_on = ? AND status = ? AND fallback_from = ?
				AND fallback_reason = ? AND count = 0`,
			key.day,
			key.ranOn,
			key.status,
			key.fallbackFrom,
			key.fallbackReason,
		)
	}

	private migrateRunsStaleAfterForV21() {
		try {
			this.sql.exec(`ALTER TABLE runs ADD COLUMN stale_after TEXT`)
		} catch {
			// Column already present on a partially migrated object.
		}
	}

	private migrateRunsStartedByForV15() {
		for (const column of [
			'started_by_user_id',
			'started_by_username',
			'started_by_client',
			'started_by_label',
		] as const) {
			try {
				this.sql.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`)
			} catch {
				// Column already present on a partially migrated object.
			}
		}
	}

	/**
	 * Denormalized `runs.log_count` so list/get/export stop paying a correlated
	 * `COUNT(*)` over `run_logs` per row (production rows-read hotspot).
	 * One-time backfill may scan `run_logs`; afterward reads use the column.
	 */
	private migrateRunsLogCountForV11() {
		try {
			this.sql.exec(
				`ALTER TABLE runs ADD COLUMN log_count INTEGER NOT NULL DEFAULT 0`,
			)
		} catch {
			// Column already present on a partially migrated object.
		}
		this.sql.exec(
			`UPDATE runs
			SET log_count = (
				SELECT COUNT(*) FROM run_logs l WHERE l.run_id = runs.id
			)`,
		)
	}

	/**
	 * Claim-owner column so queue retries of the same delivery can take over a
	 * fresh `in_progress` claim without waiting the full stale window (which is
	 * longer than the webhook ack retry budget).
	 */
	private migrateInvocationLedgerClaimOwnerForV12() {
		try {
			this.sql.exec(
				`ALTER TABLE package_invocation_ledger ADD COLUMN claim_owner TEXT`,
			)
		} catch {
			// Column already present on a partially migrated object.
		}
	}

	/**
	 * Package workflow source provenance: the published commit resolved when
	 * the workflow was queued and the revision policy it was created with.
	 * Rows queued before this column stay NULL (they were never pinned).
	 */
	private migrateWorkflowProjectionProgressForV24() {
		try {
			this.sql.exec(
				`ALTER TABLE workflow_projections ADD COLUMN progress_json TEXT`,
			)
		} catch {
			// Column already present on a partially migrated object.
		}
	}

	private migrateWorkflowProjectionRetryHintForV26() {
		try {
			this.sql.exec(
				`ALTER TABLE workflow_projections ADD COLUMN retry_hint TEXT`,
			)
		} catch {
			// Column already present on a partially migrated object.
		}
	}

	private migrateWorkflowProjectionSourceRevisionForV14() {
		for (const column of ['enqueued_commit', 'source_revision']) {
			try {
				this.sql.exec(
					`ALTER TABLE workflow_projections ADD COLUMN ${column} TEXT`,
				)
			} catch {
				// Column already present on a partially migrated object.
			}
		}
	}

	/**
	 * Additive: durable publish rows queued before package_id/enqueued_commit
	 * were recorded get them from their unreleased idempotency key. Only null
	 * columns are filled; keys and timestamps are untouched.
	 */
	private backfillPublishWorkflowProvenanceForV19() {
		const rows = this.sql
			.exec<{ id: string; idempotency_key: string }>(
				`SELECT id, idempotency_key FROM workflow_projections
				WHERE workflow_name = 'packagePublishExternalPush'
					AND package_id IS NULL
					AND idempotency_key NOT LIKE 'released:%'`,
			)
			.toArray()
		for (const row of rows) {
			const provenance = publishProvenanceFromIdempotencyKey(
				String(row.idempotency_key),
			)
			if (!provenance) continue
			this.sql.exec(
				`UPDATE workflow_projections
				SET package_id = ?, enqueued_commit = COALESCE(enqueued_commit, ?)
				WHERE id = ? AND package_id IS NULL`,
				provenance.packageId,
				provenance.commit,
				String(row.id),
			)
		}
	}

	private migrateRetrieverRunsForV16() {
		this.transactionSyncWithMetaCache(() => {
			const runCount = this.getMeta(metaRunCountKey)
			this.sql.exec(`
				DELETE FROM run_logs
				WHERE run_id IN (SELECT id FROM runs WHERE surface = 'retriever')
			`)
			this.sql.exec(`DELETE FROM runs WHERE surface = 'retriever'`)
			this.sql.exec(`DELETE FROM run_day_counts WHERE surface = 'retriever'`)
			if (runCount != null) {
				const countRow = this.sql
					.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM runs`)
					.one()
				this.setMeta(metaRunCountKey, Number(countRow.n ?? 0) || 0)
			}
		})
	}

	private getMeta(key: string): number | null {
		const row = this.sql
			.exec<{ value: number }>(
				`SELECT value FROM run_log_meta WHERE key = ? LIMIT 1`,
				key,
			)
			.toArray()[0]
		return row == null ? null : Number(row.value) || 0
	}

	private setMeta(key: string, value: number) {
		this.sql.exec(
			`INSERT INTO run_log_meta (key, value) VALUES (?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
			key,
			value,
		)
		if (key === metaRunCountKey) this.runCountCache = value
		if (key === metaFinishesSinceRetentionKey) {
			this.finishesSinceRetentionCache = value
		}
	}

	/**
	 * `setMeta` updates counter memos eagerly so hot paths skip re-SELECTs.
	 * When those writes run inside `transactionSync`, a later failure rolls
	 * SQL back but would leave the memos ahead of storage — drop them before
	 * rethrowing so the next read reloads.
	 */
	private transactionSyncWithMetaCache<T>(fn: () => T): T {
		try {
			return this.ctx.storage.transactionSync(fn)
		} catch (error) {
			this.runCountCache = null
			this.finishesSinceRetentionCache = null
			throw error
		}
	}

	private ensureRunCountMeta() {
		const existing = this.getMeta(metaRunCountKey)
		if (existing != null) {
			this.runCountCache = existing
			return
		}
		const countRow = this.sql
			.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM runs`)
			.one()
		const count = Number(countRow.n ?? 0) || 0
		this.setMeta(metaRunCountKey, count)
		this.setMeta(metaFinishesSinceRetentionKey, 0)
	}

	private getRunCount() {
		if (this.runCountCache == null) {
			this.runCountCache = this.getMeta(metaRunCountKey) ?? 0
		}
		return this.runCountCache
	}

	private adjustRunCount(delta: number) {
		if (delta === 0) return
		this.setMeta(metaRunCountKey, Math.max(0, this.getRunCount() + delta))
	}

	private getFinishesSinceRetention() {
		if (this.finishesSinceRetentionCache == null) {
			this.finishesSinceRetentionCache =
				this.getMeta(metaFinishesSinceRetentionKey) ?? 0
		}
		return this.finishesSinceRetentionCache
	}

	private setFinishesSinceRetention(value: number) {
		this.setMeta(metaFinishesSinceRetentionKey, value)
	}

	private invalidateReadMemos() {
		this.summarizeMemo = null
	}

	private resetRetentionEmptyBackoff() {
		this.setMeta(metaRetentionEmptyBackoffKey, 0)
	}

	private nextRetentionEmptyBackoffMs(): number {
		const previous = this.getMeta(metaRetentionEmptyBackoffKey) ?? 0
		const next =
			previous <= 0
				? runRecordRetentionEmptyBackoffMinMs
				: Math.min(previous * 2, runRecordRetentionEmptyBackoffMaxMs)
		this.setMeta(metaRetentionEmptyBackoffKey, next)
		return next
	}

	private summarizeCacheKey(since: string): string {
		const sinceMs = Date.parse(since)
		if (!Number.isFinite(sinceMs) || sinceMs <= 0) return 'all'
		return `since:${String(Math.floor(sinceMs / 60_000))}`
	}

	private runMatchesListFilters(
		run: RunRecord,
		input: Pick<ListRunsInput, 'status' | 'errorTriage'>,
	): boolean {
		if (input.status && run.status !== input.status) return false
		const errorTriage = input.errorTriage ?? null
		if (errorTriage === 'open') return run.errorTriage == null
		if (errorTriage === 'ignored') return run.errorTriage === 'ignored'
		if (errorTriage === 'resolved') return run.errorTriage === 'resolved'
		if (errorTriage === 'all' || errorTriage == null) return true
		const exhaustive: never = errorTriage
		throw new Error(`Unhandled error triage filter: ${String(exhaustive)}`)
	}

	private hasCapEvictableRun(): boolean {
		return (
			this.sql
				.exec<{ ok: number }>(
					`SELECT 1 AS ok FROM runs WHERE status != 'running' LIMIT 1`,
				)
				.toArray()[0] != null
		)
	}

	private runExists(runId: string) {
		const row = this.sql
			.exec<{ ok: number }>(
				`SELECT 1 AS ok FROM runs WHERE id = ? LIMIT 1`,
				runId,
			)
			.toArray()[0]
		return row != null
	}

	private findRunByIdempotencyKey(input: {
		idempotencyKey: string
		surface?: RunSurface | null
	}): RunRecord | null {
		// Prefer an in-flight row, then the newest terminal row, so execute
		// replay sees the attempt that still owns the key. Scope by surface
		// when provided so execute keys cannot collide with package/workflow
		// history that reused the same string.
		const clauses = ['r.idempotency_key = ?']
		const params: Array<SqlStorageValue> = [input.idempotencyKey]
		if (input.surface) {
			clauses.push('r.surface = ?')
			params.push(input.surface)
		}
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT r.*
			FROM runs r
			WHERE ${clauses.join(' AND ')}
			ORDER BY (r.status = 'running') DESC, r.started_at DESC, r.id DESC
			LIMIT 1`,
				...params,
			)
			.toArray()[0]
		if (!row) return null
		return mapRunRow(row, Number(row['log_count'] ?? 0) || 0)
	}

	/**
	 * Overview charts count top-level non-export runs only (same filter as the
	 * former dashboardBuckets scan). Child runs and package exports are omitted
	 * so totals are not double-counted.
	 */
	private countsTowardDashboard(run: {
		surface: string
		parentRunId?: string | null
	}): boolean {
		return run.surface !== 'export' && !run.parentRunId
	}

	private utcDayFromIso(iso: string): string {
		return iso.slice(0, 10)
	}

	private adjustRunDayCount(input: {
		day: string
		surface: string
		status: RunStatus
		delta: number
	}) {
		if (input.delta === 0) return
		if (input.delta > 0) {
			this.sql.exec(
				`INSERT INTO run_day_counts (day, surface, status, count)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(day, surface, status) DO UPDATE SET
					count = count + excluded.count`,
				input.day,
				input.surface,
				input.status,
				input.delta,
			)
			return
		}
		const remove = -input.delta
		this.sql.exec(
			`UPDATE run_day_counts
			SET count = count - ?
			WHERE day = ? AND surface = ? AND status = ? AND count >= ?`,
			remove,
			input.day,
			input.surface,
			input.status,
			remove,
		)
		// Zero buckets are filtered on read and pruned with the day.
	}

	/**
	 * Move durable day counts when a dashboard-eligible run starts, finishes,
	 * or is marked stale. Cap eviction must not call this: history stays in
	 * run_day_counts after the runs row is gone.
	 */
	private runDayCountsCoverageSince(): string | null {
		const meta = this.getMeta(metaRunDayCountsSinceKey)
		return meta == null ? null : metaIntToUtcDay(meta)
	}

	/** Clamp startedAt to the warm coverage floor when counting day aggregates. */
	private runDayCountDayFromStartedAt(startedAt: string): string {
		let day = this.utcDayFromIso(startedAt)
		const coverageSince = this.runDayCountsCoverageSince()
		if (coverageSince != null && day < coverageSince) day = coverageSince
		return day
	}

	private applyRunDayCountTransition(input: {
		previousStatus: RunStatus | null
		/** Stored startedAt when a finish rewrites it (ack webhook consumers). */
		previousStartedAt?: string | null
		run: Pick<
			RunLogRowInput,
			'id' | 'surface' | 'parentRunId' | 'startedAt' | 'status'
		>
	}) {
		this.syncRunLocationCount(input.run.id)
		syncExecutionCount(this.sql, input.run.id)
		this.applyRunDayCountChange(input)
	}

	private applyRunDayCountChange(input: {
		previousStatus: RunStatus | null
		previousStartedAt?: string | null
		run: Pick<
			RunLogRowInput,
			'id' | 'surface' | 'parentRunId' | 'startedAt' | 'status'
		>
	}) {
		if (input.previousStatus != null)
			runState.parse(
				runState.is(input.previousStatus)
					? input.run.status
					: input.previousStatus,
			)
		if (!this.countsTowardDashboard(input.run)) return
		// A running row cannot be evicted. New starts supply their own live
		// count; legacy runs still retire their original durable bucket.
		// Permanent: restored snapshots can contain pre-v30 running rows.
		const next = input.run.status
		const live =
			(next === 'running' || input.previousStatus === 'running') &&
			this.sql
				.exec<{ live_dashboard: number }>(
					`SELECT live_dashboard FROM runs WHERE id = ?`,
					input.run.id,
				)
				.toArray()[0]?.live_dashboard === 1
		if (
			live &&
			next === 'running' &&
			(input.previousStatus == null || input.previousStatus === 'running')
		)
			return
		// Clamp pre-migration startedAt days up to the warm coverage floor so
		// MIN(day) cannot drift before the no-backfill boundary.
		const day = this.runDayCountDayFromStartedAt(input.run.startedAt)
		const surface = input.run.surface
		if (input.previousStatus == null) {
			this.adjustRunDayCount({ day, surface, status: next, delta: 1 })
			return
		}
		const previousDay = input.previousStartedAt
			? this.runDayCountDayFromStartedAt(input.previousStartedAt)
			: day
		if (input.previousStatus === next && previousDay === day) return
		if (!live || input.previousStatus !== 'running')
			this.adjustRunDayCount({
				day: previousDay,
				surface,
				status: input.previousStatus,
				delta: -1,
			})
		if (!live || next !== 'running')
			this.adjustRunDayCount({ day, surface, status: next, delta: 1 })
	}

	// Count a committed insert, including terminal-only deliveries. Retried
	// claims, lease renewals and finishes of existing runs do not create runs.
	private recordRunCreated(run: RunLogRowInput) {
		const userId = this.ctx.id.name
		if (!this.env.USAGE_EVENTS || !userId || run.surface === 'app_fetch') return
		this.ctx.waitUntil(
			recordUsage(this.env, {
				userId,
				eventType: 'run_created',
				entityId: run.id,
				actorUserId: run.startedBy?.userId,
				outcome: 'success',
			}),
		)
	}

	private insertRunningRun(run: RunLogRowInput, staleAfter?: string | null) {
		if (this.runExists(run.id)) {
			if (staleAfter != null) this.holdRunningUntil(run.id, staleAfter)
			return
		}
		const inserted = this.upsertRun(
			run,
			'ignore',
			run.status === 'running' ? staleAfter : null,
		)
		if (!inserted) return
		this.adjustRunCount(1)
		this.recordRunCreated(run)
		this.applyRunDayCountTransition({ previousStatus: null, run })
		// A new row may need an earlier wake.
		this.retentionIdleConfirmed = false
		this.retentionAlarmArmed = false
		this.invalidateReadMemos()
		this.resetRetentionEmptyBackoff()
	}

	private upsertRun(
		run: RunLogRowInput,
		mode: 'ignore' | 'replace',
		staleAfter: string | null = null,
	) {
		const metadataJson = clampMetadataJson(run.metadataJson || '{}')
		const startedBy = normalizeRunStartedBy(run.startedBy)
		// New rows start with open triage (NULL). On conflict, preserve soft
		// triage for error finishes; clear it when the terminal status is not
		// error so success/running rows never stay hidden behind stale triage.
		// started_by is set at begin; COALESCE keeps a begin stamp if finish
		// somehow omits it.
		const statement =
			mode === 'ignore'
				? `INSERT OR IGNORE INTO runs (
					live_dashboard, stale_after, id, surface, status, name, package_id, package_kody_id, source_id,
					published_commit, storage_id, job_id, workflow_id, invocation_id,
					session_id, idempotency_key, parent_run_id, started_at, finished_at,
					duration_ms, error_name, error_message, metadata_json, created_at,
					updated_at, error_triage, triage_note, triaged_at, triaged_by,
					started_by_user_id, started_by_username, started_by_client, started_by_label,
					started_by_profile_id, started_by_profile_chain
				) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)`
				: `INSERT INTO runs (
					id, surface, status, name, package_id, package_kody_id, source_id,
					published_commit, storage_id, job_id, workflow_id, invocation_id,
					session_id, idempotency_key, parent_run_id, started_at, finished_at,
					duration_ms, error_name, error_message, metadata_json, created_at,
					updated_at, error_triage, triage_note, triaged_at, triaged_by,
					started_by_user_id, started_by_username, started_by_client, started_by_label,
					started_by_profile_id, started_by_profile_chain
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					surface = excluded.surface,
					status = excluded.status,
					name = excluded.name,
					package_id = excluded.package_id,
					package_kody_id = excluded.package_kody_id,
					source_id = excluded.source_id,
					published_commit = excluded.published_commit,
					storage_id = excluded.storage_id,
					job_id = excluded.job_id,
					workflow_id = excluded.workflow_id,
					invocation_id = excluded.invocation_id,
					session_id = excluded.session_id,
					idempotency_key = excluded.idempotency_key,
					parent_run_id = excluded.parent_run_id,
					started_at = excluded.started_at,
					finished_at = excluded.finished_at,
					duration_ms = excluded.duration_ms,
					error_name = excluded.error_name,
					error_message = excluded.error_message,
					metadata_json = excluded.metadata_json,
					updated_at = excluded.updated_at,
					error_triage = CASE
						WHEN excluded.status = 'error' THEN runs.error_triage
						ELSE NULL
					END,
					triage_note = CASE
						WHEN excluded.status = 'error' THEN runs.triage_note
						ELSE NULL
					END,
					triaged_at = CASE
						WHEN excluded.status = 'error' THEN runs.triaged_at
						ELSE NULL
					END,
					triaged_by = CASE
						WHEN excluded.status = 'error' THEN runs.triaged_by
						ELSE NULL
					END,
					started_by_user_id = COALESCE(excluded.started_by_user_id, runs.started_by_user_id),
					started_by_username = COALESCE(excluded.started_by_username, runs.started_by_username),
					started_by_client = COALESCE(excluded.started_by_client, runs.started_by_client),
					started_by_label = COALESCE(excluded.started_by_label, runs.started_by_label),
					started_by_profile_id = COALESCE(excluded.started_by_profile_id, runs.started_by_profile_id),
					started_by_profile_chain = COALESCE(excluded.started_by_profile_chain, runs.started_by_profile_chain)`
		return (
			this.sql.exec(
				statement,
				...(mode === 'ignore' ? [staleAfter] : []),
				run.id,
				run.surface,
				run.status,
				run.name,
				run.packageId,
				run.kodyId,
				run.sourceId,
				run.publishedCommit,
				run.storageId,
				run.jobId,
				run.workflowId,
				run.invocationId,
				run.sessionId,
				run.idempotencyKey,
				run.parentRunId,
				run.startedAt,
				run.finishedAt,
				run.durationMs,
				run.errorName,
				run.errorMessage,
				metadataJson,
				run.createdAt,
				run.updatedAt,
				startedBy?.userId ?? null,
				startedBy?.username ?? null,
				startedBy?.client ?? null,
				startedBy?.label ?? null,
				startedBy?.profileId ?? null,
				startedBy?.profileChain?.length
					? JSON.stringify(startedBy.profileChain)
					: null,
			).rowsWritten > 0
		)
	}

	private clearSystemPlatformInterruptTriageBeforeErrorFinish(
		run: Pick<RunLogRowInput, 'id' | 'status'>,
	) {
		if (run.status !== 'error') return
		this.sql.exec(
			`UPDATE runs
			SET error_triage = NULL,
				triage_note = NULL,
				triaged_at = NULL,
				triaged_by = NULL
			WHERE id = ?
				AND error_name = ?
				AND triaged_by = ?`,
			run.id,
			runRecordPlatformInterruptedErrorName,
			platformInterruptTriagedBy,
		)
	}

	private replaceLogs(runId: string, logs: Array<RunLogEntryInput>) {
		this.sql.exec(`DELETE FROM run_logs WHERE run_id = ?`, runId)
		this.insertLogRows(runId, logs)
	}

	/**
	 * Insert log rows for a run that has none yet (claim-time phase line).
	 * Finish still replaces the set, so a completed attempt keeps sandbox logs.
	 */
	private insertInitialLogs(runId: string, logs: Array<RunLogEntryInput>) {
		if (logs.length === 0) return
		this.insertLogRows(runId, logs)
	}

	private insertLogRows(runId: string, logs: Array<RunLogEntryInput>) {
		const kept = logs.slice(-runRecordMaxLogEntriesPerRun)
		for (const [index, log] of kept.entries()) {
			const message = truncateUtf8(String(log.message), runRecordMaxTextBytes)
			const fieldsJson =
				log.fieldsJson == null
					? null
					: clampMetadataJson(String(log.fieldsJson))
			this.sql.exec(
				`INSERT INTO run_logs (run_id, sequence, level, message, fields_json)
				VALUES (?, ?, ?, ?, ?)`,
				runId,
				index,
				log.level,
				message,
				fieldsJson,
			)
		}
		this.sql
			.exec(`UPDATE runs SET log_count = ? WHERE id = ?`, kept.length, runId)
			.toArray()
	}

	private deleteRunsByIds(ids: Array<string>) {
		// Cap/age eviction deletes runs rows only. Durable run_day_counts keep
		// Overview history for the retention window.
		const keys: Array<string> = []
		for (const id of ids) {
			this.sql.exec(`DELETE FROM run_logs WHERE run_id = ?`, id)
			const deleted = this.sql
				.exec<{ key: string | null }>(
					`DELETE FROM runs WHERE id = ?
				 RETURNING json_extract(metadata_json, '$.executionContext.hopRecording.key') AS key`,
					id,
				)
				.toArray()[0]
			if (isHopRecordingKey(deleted?.key)) keys.push(deleted.key)
		}
		this.scheduleHopRecordingDeletes(keys)
		this.adjustRunCount(-ids.length)
		if (ids.length > 0) this.invalidateReadMemos()
	}

	private scheduleHopRecordingDeletes(keys: Array<string>) {
		if (!keys.length) return
		this.ctx.waitUntil(
			deleteHopRecordingArtifacts(this.env.REPO_SESSION_BLOBS, keys).catch(() =>
				countHopRecordingFailure('run_delete'),
			),
		)
	}

	/**
	 * When a `running` row counts as stranded: its surface TTL after start, or
	 * its `stale_after` when the row's owner holds it longer.
	 */
	private staleRunningDueAtMs(input: {
		surface: string
		startedAt: string
		idempotencyKey?: string | null
		staleAfter: string | null
	}): number | null {
		const surface = isRunSurface(input.surface) ? input.surface : 'execute'
		const startedMs = Date.parse(input.startedAt)
		if (!Number.isFinite(startedMs)) return null
		const ttlMs =
			surface === 'job' && isScheduledJobIdempotencyKey(input.idempotencyKey)
				? runRecordStaleRunningTtlMsScheduledJob
				: runRecordStaleRunningTtlMsForSurface(surface)
		const heldUntilMs = input.staleAfter
			? Date.parse(input.staleAfter)
			: Number.NaN
		return Number.isFinite(heldUntilMs)
			? Math.max(startedMs + ttlMs, heldUntilMs)
			: startedMs + ttlMs
	}

	/**
	 * `staleAfter` omitted: read it for this row, only once the surface TTL
	 * has passed (the common fresh row costs no read).
	 */
	private isStaleRunning(input: {
		id: string
		surface: string
		startedAt: string
		nowMs?: number
		idempotencyKey?: string | null
		staleAfter?: string | null
	}): boolean {
		const nowMs = input.nowMs ?? Date.now()
		const ttlDueAtMs = this.staleRunningDueAtMs({ ...input, staleAfter: null })
		if (ttlDueAtMs == null || nowMs < ttlDueAtMs) return false
		const staleAfter =
			input.staleAfter !== undefined
				? input.staleAfter
				: (this.sql
						.exec<{
							stale_after: string | null
						}>(`SELECT stale_after FROM runs WHERE id = ?`, input.id)
						.toArray()[0]?.stale_after ?? null)
		const dueAtMs = this.staleRunningDueAtMs({ ...input, staleAfter })
		return dueAtMs != null && nowMs >= dueAtMs
	}

	/** Hold a still-`running` row until `staleAfter`; a finished row is left alone. */
	private holdRunningUntil(runId: string, staleAfter: string): boolean {
		const held =
			this.sql.exec(
				`UPDATE runs SET stale_after = ? WHERE id = ? AND status = 'running' AND stale_after IS NOT ?`,
				staleAfter,
				runId,
				staleAfter,
			).rowsWritten > 0 ||
			this.sql
				.exec(
					`SELECT 1 FROM runs WHERE id = ? AND status = 'running' AND stale_after = ?`,
					runId,
					staleAfter,
				)
				.toArray().length > 0
		if (held) {
			// Preserve the alarm recheck even on an identical renewal.
			this.retentionIdleConfirmed = false
			this.retentionAlarmArmed = false
		}
		return held
	}

	private markRunningInterrupted(input: {
		id: string
		surface: RunSurface
		idempotencyKey: string | null
		startedAt: string
		parentRunId?: string | null
		finishedAt?: string
		/** Overrides for callers that know why the row stopped. */
		reason?: {
			errorName: string
			errorMessage: string
			errorTriage: RunErrorTriage | null
			triageNote: string | null
			triagedBy: string | null
		}
	}) {
		const existing = this.sql
			.exec<{
				status: string
				surface: string
				started_at: string
				parent_run_id: string | null
				job_id: string | null
			}>(
				`SELECT status, surface, started_at, parent_run_id, job_id
				FROM runs WHERE id = ? LIMIT 1`,
				input.id,
			)
			.toArray()[0]
		if (!existing || existing.status !== 'running') return

		const finishedAt = input.finishedAt ?? new Date().toISOString()
		const startedMs = Date.parse(input.startedAt)
		const finishedMs = Date.parse(finishedAt)
		const durationMs =
			Number.isFinite(startedMs) && Number.isFinite(finishedMs)
				? Math.max(0, finishedMs - startedMs)
				: null
		const errorTriage =
			input.reason !== undefined
				? input.reason.errorTriage
				: runErrorTriageForPlatformInterrupt({
						surface: input.surface,
						idempotencyKey: input.idempotencyKey,
					})
		const triageNote = errorTriage
			? (input.reason?.triageNote ?? platformInterruptTriageNote)
			: null
		const triagedBy = errorTriage
			? (input.reason?.triagedBy ?? platformInterruptTriagedBy)
			: null
		// Scheduled ticks must be able to claim the occurrence again after a
		// stranded `running` row is interrupted. Clearing the key keeps the
		// interrupted attempt as visible history without consuming the slot.
		const releaseScheduledJobKey = isScheduledJobIdempotencyKey(
			input.idempotencyKey,
		)
		this.sql.exec(
			`UPDATE runs
			SET status = 'error',
				finished_at = ?,
				duration_ms = ?,
				error_name = ?,
				error_message = ?,
				error_triage = ?,
				triage_note = ?,
				triaged_at = ?,
				triaged_by = ?,
				updated_at = ?,
				idempotency_key = CASE WHEN ? THEN NULL ELSE idempotency_key END
			WHERE id = ? AND status IN ${interruptGuard}`,
			finishedAt,
			durationMs,
			input.reason?.errorName ?? runRecordPlatformInterruptedErrorName,
			input.reason?.errorMessage ?? runRecordPlatformInterruptedErrorMessage,
			errorTriage,
			triageNote,
			errorTriage ? finishedAt : null,
			triagedBy,
			finishedAt,
			releaseScheduledJobKey ? 1 : 0,
			input.id,
		)
		this.applyRunDayCountTransition({
			previousStatus: 'running',
			run: {
				id: input.id,
				surface: isRunSurface(existing.surface)
					? existing.surface
					: input.surface,
				parentRunId:
					existing.parent_run_id == null
						? null
						: String(existing.parent_run_id),
				startedAt: String(existing.started_at),
				status: 'error',
			},
		})
		const jobId = existing.job_id?.trim() || null
		if (releaseScheduledJobKey && jobId) {
			// Surface the missed/interrupted occurrence on jobGet / Activity
			// counters even when the next claim has not run yet.
			this.writeJobRunObservabilityOutcome({
				jobId,
				status: 'error',
				ranAt: finishedAt,
				error: runRecordPlatformInterruptedErrorMessage,
				durationMs,
			})
		}
		// Row became terminal: age-prune now applies, so any prior idle
		// conclusion is stale (covers reconcile + heal-on-read callers).
		this.retentionIdleConfirmed = false
		this.invalidateReadMemos()
	}

	/**
	 * Prefer marking stranded `running` rows terminal over deleting them: an
	 * interrupted attempt is useful history. `error` +
	 * `platform_interrupted` is used because the public status union has no
	 * dedicated unknown-outcome value; live "is it running?" state must not be
	 * read from these rows anyway. Idempotent queue/subscription deliveries stay
	 * auto-ignored; scheduled-job keys clear their idempotency so the tick can
	 * still run and the interrupt stays owner-visible.
	 *
	 * TTL is surface-aware: sandbox-backed surfaces (execute/export/…) heal in
	 * minutes; scheduled job ticks heal after the execution lease; workflow rows
	 * keep the day-scale TTL.
	 */
	private reconcileStaleRunning() {
		const nowMs = Date.now()
		const finishedAt = new Date(nowMs).toISOString()
		// Per-surface cutoffs keep long-lived job/workflow rows from filling the
		// batch and starving short-lived execute/export rows.
		const shortLivedCutoff = new Date(
			nowMs - runRecordStaleRunningTtlMsShortLived,
		).toISOString()
		const backgroundCutoff = new Date(
			nowMs - runRecordStaleRunningTtlMsBackground,
		).toISOString()
		// Apply each job-key class cutoff in SQL before LIMIT so mid-age
		// non-scheduled job rows cannot fill the page ahead of lease-stale
		// `scheduled-job:…` rows. {@link isStaleRunning} remains the source of
		// truth inside the loop.
		const scheduledJobCutoff = new Date(
			nowMs - runRecordStaleRunningTtlMsScheduledJob,
		).toISOString()
		const jobCutoff = new Date(
			nowMs - runRecordStaleRunningTtlMsForSurface('job'),
		).toISOString()
		const longLivedCutoff = new Date(
			nowMs - runRecordStaleRunningTtlMsForSurface('workflow'),
		).toISOString()
		const candidates = this.sql
			.exec<{
				id: string
				started_at: string
				surface: RunSurface
				idempotency_key: string | null
				stale_after: string | null
			}>(
				`SELECT id, started_at, surface, idempotency_key, stale_after FROM runs
			WHERE status = 'running' AND (
				(surface IN (${shortLivedRunSurfaces.map(() => '?').join(', ')})
					AND started_at < ?)
				OR (surface IN (${backgroundRunSurfaces.map(() => '?').join(', ')}) AND started_at < ?)
				OR (
					surface = 'job' AND (
						(idempotency_key LIKE 'scheduled-job:%' AND started_at < ?)
						OR (
							(idempotency_key IS NULL OR idempotency_key NOT LIKE 'scheduled-job:%')
							AND started_at < ?
						)
					)
				)
				OR (surface = 'workflow' AND started_at < ?)
			)
			AND (stale_after IS NULL OR stale_after <= ?)
			ORDER BY started_at ASC
			LIMIT ?`,
				...shortLivedRunSurfaces,
				shortLivedCutoff,
				...backgroundRunSurfaces,
				backgroundCutoff,
				scheduledJobCutoff,
				jobCutoff,
				longLivedCutoff,
				finishedAt,
				maxStaleRunningReconcilesPerPass,
			)
			.toArray()
		let reconciled = 0
		for (const row of candidates) {
			if (
				!this.isStaleRunning({
					id: row.id,
					surface: row.surface,
					startedAt: row.started_at,
					nowMs,
					idempotencyKey: row.idempotency_key,
					staleAfter: row.stale_after,
				})
			) {
				continue
			}
			this.markRunningInterrupted({
				id: row.id,
				surface: row.surface,
				idempotencyKey: row.idempotency_key,
				startedAt: row.started_at,
				finishedAt,
			})
			reconciled += 1
		}
		return reconciled
	}

	/**
	 * Heal one still-`running` row when a reader observes it past its surface
	 * TTL. Keeps Activity / keyed-execute recovery honest even when the DO
	 * alarm has not fired yet (unvisited objects, sticky armed alarms).
	 */
	private healStaleRunningRecord(run: RunRecord): RunRecord {
		if (run.status !== 'running') return run
		if (
			!this.isStaleRunning({
				id: run.id,
				surface: run.surface,
				startedAt: run.startedAt,
				idempotencyKey: run.idempotencyKey,
			})
		) {
			return run
		}
		this.markRunningInterrupted({
			id: run.id,
			surface: run.surface,
			idempotencyKey: run.idempotencyKey,
			startedAt: run.startedAt,
		})
		const healed = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT r.*
			FROM runs r
			WHERE r.id = ?
			LIMIT 1`,
				run.id,
			)
			.toArray()[0]
		if (!healed) return run
		return mapRunRow(healed, Number(healed['log_count'] ?? 0) || 0)
	}

	private deleteOldestMatching(
		status: RunStatus,
		triage: 'triaged' | 'open' | null,
		limit: number,
	) {
		if (limit <= 0) return [] as Array<string>
		const triageClause =
			triage === 'triaged'
				? 'AND error_triage IS NOT NULL'
				: triage === 'open'
					? 'AND error_triage IS NULL'
					: ''
		return this.sql
			.exec<{ id: string }>(
				`SELECT id FROM runs
				WHERE status = ? ${triageClause}
				ORDER BY started_at ASC
				LIMIT ?`,
				status,
				limit,
			)
			.toArray()
			.map((row) => row.id)
	}

	/**
	 * Arming rule (keep this comment accurate — reviewers rely on it):
	 *
	 * - Schedule at most one alarm for the soonest retention due-time:
	 *   over-cap with evictable terminal rows → now; over-cap with only
	 *   in-flight rows → oldest running + stale TTL; oldest finished →
	 *   started_at + retention. Empty DOs stay disarmed.
	 * - `retentionAlarmArmed` skips getAlarm/setAlarm on hot finishes once
	 *   scheduled (over-cap still forces a near-term resync).
	 * - `retentionIdleConfirmed` skips re-evaluation only while no new row
	 *   has been written; every startRun/finishRun write clears it so the
	 *   next ensure re-arms for that row's future due-time.
	 * - alarm() self-terminates only when nothing remains to ever prune;
	 *   otherwise it reschedules for the next due-time (not hourly forever).
	 * - An empty pass that is still over-cap or due immediately backs off
	 *   from 15s (doubling to 15 minutes) instead of waking every 1s.
	 * - An unvisited DO never runs (platform constraint). Cold start observes
	 *   any existing alarm; the first write re-converges via ensure.
	 */
	private nextRetentionDueAtMs(): number | null {
		if (
			this.getRunCount() > runRecordMaxRunsPerUser &&
			this.hasCapEvictableRun()
		) {
			return Date.now()
		}

		let next: number | null = null
		const consider = (at: number) => {
			if (!Number.isFinite(at)) return
			if (next == null || at < next) next = at
		}

		const oldestFinished = this.sql
			.exec<{ started_at: string }>(
				`SELECT started_at FROM runs
				WHERE status != 'running'
				ORDER BY started_at ASC
				LIMIT 1`,
			)
			.toArray()[0]
		if (oldestFinished) {
			consider(Date.parse(oldestFinished.started_at) + retentionMs)
		}

		// Imported runs write location counts without day counts, so both
		// tables set a deadline.
		for (const table of ['run_day_counts', 'run_location_day_counts']) {
			const oldestDayCount = this.sql
				.exec<{ day: string }>(`SELECT MIN(day) AS day FROM ${table}`)
				.toArray()[0]
			if (oldestDayCount?.day) {
				// Prune deletes day < (now - retention).day, so day D first becomes
				// eligible at the start of D+1 plus retention (not D midnight).
				consider(
					Date.parse(`${oldestDayCount.day}T00:00:00.000Z`) +
						24 * 60 * 60 * 1000 +
						retentionMs,
				)
			}
		}

		// One index seek per terminal status. `status != ?` or `status IN (...)`
		// with ORDER BY cannot use the index order and reads every row.
		for (const status of packageInvocationLedgerTerminalStatuses) {
			const row = this.sql
				.exec<{ created_at: string }>(
					`SELECT created_at FROM package_invocation_ledger
					WHERE status = ?
					ORDER BY created_at ASC
					LIMIT 1`,
					status,
				)
				.toArray()[0]
			if (row) consider(Date.parse(row.created_at) + ledgerRetentionMs)
		}

		for (const status of workflowProjectionTerminalStatuses) {
			const row = this.sql
				.exec<{ due_at: string }>(
					`SELECT COALESCE(completed_at, updated_at) AS due_at
					FROM workflow_projections
					WHERE status = ?
					ORDER BY COALESCE(completed_at, updated_at) ASC
					LIMIT 1`,
					status,
				)
				.toArray()[0]
			if (row) {
				consider(Date.parse(row.due_at) + workflowProjectionRetentionMs)
			}
		}

		const uploadExpiry = this.sql
			.exec<{ expires_at: string }>(
				'SELECT expires_at FROM build_uploads WHERE completed_at IS NULL ORDER BY expires_at LIMIT 1',
			)
			.toArray()[0]
		if (uploadExpiry) consider(Date.parse(uploadExpiry.expires_at))
		const uploadDone = this.sql
			.exec<{ completed_at: string }>(
				'SELECT completed_at FROM build_uploads WHERE completed_at IS NOT NULL ORDER BY completed_at LIMIT 1',
			)
			.toArray()[0]
		if (uploadDone)
			consider(
				Date.parse(uploadDone.completed_at) + workflowProjectionRetentionMs,
			)
		const oldestOutput = this.sql
			.exec<{ at: string }>(
				'SELECT at FROM build_events WHERE output_json IS NOT NULL ORDER BY at LIMIT 1',
			)
			.toArray()[0]
		if (oldestOutput)
			consider(Date.parse(oldestOutput.at) + buildOutputRetentionMs)

		const oldestStaleCreatingProjection = this.sql
			.exec<{ updated_at: string }>(
				`SELECT updated_at FROM workflow_projections
				WHERE status = ?
				ORDER BY updated_at ASC
				LIMIT 1`,
				creatingWorkflowProjectionStatus,
			)
			.toArray()[0]
		if (oldestStaleCreatingProjection) {
			consider(
				Date.parse(oldestStaleCreatingProjection.updated_at) +
					workflowProjectionCreatingTtlMs,
			)
		}

		// Soonest stale due-time can belong to a newer short-lived surface
		// (execute) even when an older long-lived workflow/job row exists.
		// Only the earliest row per surface can produce that due-time.
		const oldestRunningPerSurface = this.sql
			.exec<{ surface: string; started_at: string }>(
				`SELECT surface, MIN(started_at) AS started_at FROM runs
				WHERE status = 'running' AND stale_after IS NULL
				GROUP BY surface`,
			)
			.toArray()
		for (const row of oldestRunningPerSurface) {
			const surface = isRunSurface(row.surface) ? row.surface : 'execute'
			consider(
				Date.parse(row.started_at) +
					runRecordStaleRunningTtlMsForSurface(surface),
			)
		}

		// Scheduled ticks heal on the execution-lease TTL, not the job-surface
		// TTL. Arm the RunLog alarm at that deadline so a hung tick is
		// interrupted and re-claimable without waiting six hours.
		const oldestScheduledJobRunning = this.sql
			.exec<{ started_at: string }>(
				`SELECT MIN(started_at) AS started_at FROM runs
				WHERE status = 'running'
					AND stale_after IS NULL
					AND surface = 'job'
					AND idempotency_key LIKE 'scheduled-job:%'`,
			)
			.toArray()[0]
		if (oldestScheduledJobRunning?.started_at) {
			consider(
				Date.parse(oldestScheduledJobRunning.started_at) +
					runRecordStaleRunningTtlMsScheduledJob,
			)
		}

		// Held rows (execution-context runs) are few: one per live run.
		const heldRunning = this.sql
			.exec<{
				surface: string
				started_at: string
				idempotency_key: string | null
				stale_after: string
			}>(
				`SELECT surface, started_at, idempotency_key, stale_after FROM runs
				WHERE status = 'running' AND stale_after IS NOT NULL`,
			)
			.toArray()
		for (const row of heldRunning) {
			const dueAtMs = this.staleRunningDueAtMs({
				surface: row.surface,
				startedAt: row.started_at,
				idempotencyKey: row.idempotency_key,
				staleAfter: row.stale_after,
			})
			if (dueAtMs != null) consider(dueAtMs)
		}

		return next
	}

	private enforceRetention(): { runDeletes: number } {
		// Reconcile first so stranded `running` rows become terminal `error`
		// before the count cap runs — that is how a cap full of in-flight rows
		// still converges once they pass the stale TTL.
		this.reconcileStaleRunning()

		const cutoff = new Date(Date.now() - retentionMs).toISOString()
		const expired = this.sql
			.exec<{ id: string }>(
				`SELECT id FROM runs
			WHERE started_at < ? AND status != 'running'
			ORDER BY started_at ASC
			LIMIT ?`,
				cutoff,
				maxAgeDeletesPerFinish,
			)
			.toArray()
			.map((row) => row.id)
		this.deleteRunsByIds(expired)

		const total = this.getRunCount()
		const excess = total - runRecordMaxRunsPerUser
		let excessIds: Array<string> = []
		if (excess > 0) {
			const deleteCount = Math.min(excess, maxExcessDeletesPerFinish)
			// In-flight rows are never cap-evicted (same as age prune). Handled
			// errors go first, then successes, with open errors retained last.
			// This makes soft triage relieve saturation without sacrificing
			// useful successful history. Stale `running` becomes evictable only
			// after reconcile demotes it to an open `error` above.
			// Genuinely in-flight rows can therefore push the stored count
			// briefly above runRecordMaxRunsPerUser until they finish or go
			// stale — that is intentional, not a broken cap.
			excessIds.push(
				...this.deleteOldestMatching('error', 'triaged', deleteCount),
			)
			if (excessIds.length < deleteCount) {
				excessIds.push(
					...this.deleteOldestMatching(
						'success',
						null,
						deleteCount - excessIds.length,
					),
				)
			}
			if (excessIds.length < deleteCount) {
				excessIds.push(
					...this.deleteOldestMatching(
						'error',
						'open',
						deleteCount - excessIds.length,
					),
				)
			}
			this.deleteRunsByIds(excessIds)
		}

		this.pruneInvocationLedgerForRetention()
		this.pruneWorkflowProjectionsForRetention()
		// Keep the cursor and line count so old links never point at a different line.
		this.sql.exec(
			`UPDATE build_events SET output_json = NULL WHERE seq IN (
				SELECT seq FROM build_events WHERE output_json IS NOT NULL AND at <= ? ORDER BY at LIMIT 256
			)`,
			buildOutputCutoff(),
		)
		this.pruneRunDayCountsForRetention()
		this.setFinishesSinceRetention(0)
		return { runDeletes: expired.length + excessIds.length }
	}

	/**
	 * Age-prune durable Overview day counts after the same horizon as runs.
	 * Cap eviction never touches this table.
	 */
	private pruneRunDayCountsForRetention() {
		const cutoffDay = new Date(Date.now() - retentionMs)
			.toISOString()
			.slice(0, 10)
		this.sql.exec(`DELETE FROM run_day_counts WHERE day < ?`, cutoffDay)
		this.sql.exec(
			`DELETE FROM run_location_day_counts WHERE day < ?`,
			cutoffDay,
		)
	}

	/**
	 * DO-local replacement for the D1 `package_invocations` retention sweep:
	 * terminal ledger rows keep their replay responses for 90 days;
	 * `in_progress` rows are never pruned so duplicate requests cannot bypass
	 * the in-flight guard. Batched so one retention pass stays bounded.
	 */
	private pruneInvocationLedgerForRetention() {
		const cutoff = new Date(Date.now() - ledgerRetentionMs).toISOString()
		for (const status of packageInvocationLedgerTerminalStatuses) {
			this.sql.exec(
				`DELETE FROM package_invocation_ledger
				WHERE id IN (
					SELECT id FROM package_invocation_ledger
					WHERE status = ? AND created_at < ?
					ORDER BY created_at ASC
					LIMIT ?
				)`,
				status,
				cutoff,
				maxLedgerAgeDeletesPerPass,
			)
		}
	}

	/**
	 * Age-prune terminal workflow projections after 90 days and drop stale
	 * `creating` reservations past their short TTL. Active/running rows are
	 * never removed. Success counts, milestones, and job observability are
	 * intentionally absent from this lane.
	 */
	private pruneWorkflowProjectionsForRetention() {
		this.pruneStaleCreatingWorkflowProjections()
		const cutoff = new Date(
			Date.now() - workflowProjectionRetentionMs,
		).toISOString()
		this.sql.exec(
			`DELETE FROM build_uploads WHERE id IN (
			SELECT id FROM build_uploads WHERE completed_at < ? ORDER BY completed_at LIMIT ?)`,
			cutoff,
			maxWorkflowProjectionAgeDeletesPerPass,
		)
		for (const status of workflowProjectionTerminalStatuses) {
			this.sql.exec(
				`DELETE FROM workflow_projections
				WHERE id IN (
					SELECT id FROM workflow_projections
					WHERE status = ?
						AND COALESCE(completed_at, updated_at) < ?
					ORDER BY COALESCE(completed_at, updated_at) ASC
					LIMIT ?
				)`,
				status,
				cutoff,
				maxWorkflowProjectionAgeDeletesPerPass,
			)
		}
	}

	/** Drop `creating` rows whose `updated_at` is older than the creating TTL. */
	private pruneStaleCreatingWorkflowProjections() {
		const cutoff = new Date(
			Date.now() - workflowProjectionCreatingTtlMs,
		).toISOString()
		this.sql.exec(
			`DELETE FROM workflow_projections
			WHERE id IN (
				SELECT id FROM workflow_projections
				WHERE status = ?
					AND updated_at < ?
				ORDER BY updated_at ASC
				LIMIT ?
			)`,
			creatingWorkflowProjectionStatus,
			cutoff,
			maxStaleCreatingDeletesPerPass,
		)
		return cutoff
	}

	private maybeEnforceRetention() {
		const finishes = this.getFinishesSinceRetention() + 1
		this.setFinishesSinceRetention(finishes)
		if (finishes >= runRecordRetentionEveryNFinishes) {
			this.enforceRetention()
		}
	}

	private async ensureRetentionAlarm() {
		const overCap = this.getRunCount() > runRecordMaxRunsPerUser
		if (this.retentionAlarmArmed && !overCap) return
		if (!this.retentionAlarmArmed && this.retentionIdleConfirmed && !overCap) {
			return
		}

		const next = this.nextRetentionDueAtMs()
		if (next == null) {
			this.retentionIdleConfirmed = true
			this.retentionAlarmArmed = false
			return
		}

		this.retentionIdleConfirmed = false
		const alarmAt = this.retentionAlarmAt(next)
		const existing = await this.ctx.storage.getAlarm()
		// Keep a soon-enough existing wake only when it is not later than the
		// new due-time. A leftover empty-pass backoff (15s–15min) must not
		// delay over-cap eviction after a finish creates an evictable row.
		if (
			existing != null &&
			existing <= alarmAt + 1_000 &&
			Math.abs(existing - alarmAt) < runRecordRetentionAlarmMs
		) {
			this.retentionAlarmArmed = true
			return
		}
		await this.ctx.storage.setAlarm(alarmAt)
		this.retentionAlarmArmed = true
	}

	/** Soonest allowed wake for a due-time: not in the past, not before the pass floor. */
	private retentionAlarmAt(dueAtMs: number): number {
		return Math.max(
			dueAtMs,
			Date.now() + 1_000,
			this.lastRetentionPassAtMs + runRecordRetentionMinPassIntervalMs,
		)
	}

	async alarm(): Promise<void> {
		this.lastRetentionPassAtMs = Date.now()
		await this.reconcileBuildUploads()
		const { runDeletes } = this.enforceRetention()
		const overCap = this.getRunCount() > runRecordMaxRunsPerUser
		const next = this.nextRetentionDueAtMs()
		if (next == null) {
			this.retentionAlarmArmed = false
			this.retentionIdleConfirmed = true
			this.resetRetentionEmptyBackoff()
			return
		}
		const dueImmediately = next <= Date.now() + 1_000
		if (runDeletes === 0 && (overCap || dueImmediately)) {
			const backoffMs = this.nextRetentionEmptyBackoffMs()
			await this.ctx.storage.setAlarm(Date.now() + backoffMs)
			this.retentionAlarmArmed = true
			this.retentionIdleConfirmed = false
			return
		}
		this.resetRetentionEmptyBackoff()
		await this.ctx.storage.setAlarm(this.retentionAlarmAt(next))
		this.retentionAlarmArmed = true
		this.retentionIdleConfirmed = false
	}

	async getRecoveryBookmark(input: {
		timestampMs: number
	}): Promise<{ bookmark: string }> {
		return await getRecoveryBookmark(this.ctx, input, {
			environment: this.env,
		})
	}

	async restoreToBookmark(input: {
		bookmark: string
	}): Promise<{ undoBookmark: string }> {
		return await restoreToBookmark(this.ctx, input, {
			objectKind: 'run-log',
			environment: this.env,
		})
	}

	/**
	 * `staleAfter` holds the running row past its surface TTL until then (an
	 * execution context ends its runs by their deadline).
	 */
	async startRun(input: {
		run: RunLogRowInput
		staleAfter?: string | null
	}): Promise<{ ok: true }> {
		await withWriteAttribution(
			{ actorUserId: input.run.startedBy?.userId },
			() => {
				this.insertRunningRun(input.run, input.staleAfter || null)
				return this.ensureRetentionAlarm()
			},
		)
		return { ok: true }
	}

	/**
	 * Extend a still-`running` row's `stale_after` lease so a live long run
	 * does not reconcile as `platform_interrupted` while it is still active.
	 */
	async holdRunRunningUntil(input: {
		runId: string
		staleAfter: string
	}): Promise<{ held: boolean }> {
		const held = this.holdRunningUntil(input.runId, input.staleAfter)
		if (held) await this.ensureRetentionAlarm()
		return { held }
	}

	/**
	 * Take one of this owner's package event delivery slots unless `limit`
	 * other deliveries hold one. A slot expires on its own, so a consumer that
	 * was killed frees it without a release call. DO RPCs are serialized, so
	 * count-then-insert is race-free.
	 */
	async claimPackageEventSlot(input: {
		id: string
		limit: number
		expiresAt: string
	}): Promise<{ claimed: boolean; inFlight: number }> {
		const sql = this.sql
		sql.exec(
			`DELETE FROM package_event_slots WHERE expires_at <= ?`,
			new Date().toISOString(),
		)
		const inFlight =
			Number(
				sql
					.exec<{ count: number }>(
						`SELECT COUNT(*) AS count FROM package_event_slots WHERE id != ?`,
						input.id,
					)
					.one().count,
			) || 0
		if (inFlight >= input.limit) return { claimed: false, inFlight }
		sql.exec(
			`INSERT INTO package_event_slots (id, expires_at) VALUES (?, ?)
			ON CONFLICT(id) DO UPDATE SET expires_at = excluded.expires_at`,
			input.id,
			input.expiresAt,
		)
		return { claimed: true, inFlight }
	}

	async releasePackageEventSlot(input: { id: string }): Promise<void> {
		this.sql.exec(`DELETE FROM package_event_slots WHERE id = ?`, input.id)
	}

	/**
	 * Start a webhook delivery attempt only while fewer than `limit` of this
	 * owner's other deliveries are started. A started delivery is a `running`
	 * webhook row whose metadata state is `started` and whose hold has not
	 * lapsed, so a finished, requeued, or killed attempt frees its slot without
	 * a release call. DO RPCs are serialized, so count-then-start is race-free.
	 *
	 * A delivery whose accepted or queued hold lapsed while it waited was
	 * healed to interrupted; its attempt is real, so the row goes back to
	 * `running` and takes a slot (the finish replaces it as usual). A row that
	 * finished with a real outcome is left alone, so a redelivery after the
	 * finish still finds that outcome.
	 */
	async startWebhookDeliveryAttempt(input: {
		run: RunLogRowInput
		staleAfter: string
		limit: number
	}): Promise<{ started: boolean; inFlight: number }> {
		return withWriteAttribution(
			{ actorUserId: input.run.startedBy?.userId },
			() => this.#startWebhookDeliveryAttempt(input),
		)
	}

	async #startWebhookDeliveryAttempt(
		input: Parameters<RunLogBase['startWebhookDeliveryAttempt']>[0],
	): ReturnType<RunLogBase['startWebhookDeliveryAttempt']> {
		const inFlight =
			Number(
				this.sql
					.exec<{ count: number }>(
						`SELECT COUNT(*) AS count FROM runs
						WHERE status = 'running' AND surface = 'webhook' AND id != ?
							AND stale_after > ?
							AND json_extract(metadata_json, '$.state') = 'started'`,
						input.run.id,
						new Date().toISOString(),
					)
					.one().count,
			) || 0
		if (inFlight >= input.limit) return { started: false, inFlight }
		const previous = this.getRunStatusAndStartedAt(input.run.id)
		const healed =
			previous?.status === 'error' &&
			this.sql
				.exec<{ error_name: string | null }>(
					`SELECT error_name FROM runs WHERE id = ? LIMIT 1`,
					input.run.id,
				)
				.toArray()[0]?.error_name === runRecordPlatformInterruptedErrorName
		if (previous && healed) {
			this.transactionSyncWithMetaCache(() => {
				this.upsertRun(input.run, 'replace')
				this.applyRunDayCountTransition({
					previousStatus: previous.status,
					previousStartedAt: previous.startedAt,
					run: input.run,
				})
			})
			this.retentionIdleConfirmed = false
			this.retentionAlarmArmed = false
			this.invalidateReadMemos()
			this.resetRetentionEmptyBackoff()
			this.holdRunningUntil(input.run.id, input.staleAfter)
		} else {
			this.insertRunningRun(input.run, input.staleAfter)
		}
		await this.updateRunningMetadata({
			runId: input.run.id,
			metadataJson: input.run.metadataJson,
		})
		await this.ensureRetentionAlarm()
		return { started: true, inFlight }
	}

	/**
	 * Atomically claim an idempotency key (or return the existing owner). DO
	 * RPCs are serialized, so select-then-insert here is race-free without a
	 * separate lock. Callers that need keyed execute replay use this instead of
	 * fire-and-forget `startRun`.
	 */
	async claimRun(input: { run: RunLogRowInput }): Promise<{
		claimed: boolean
		run: RunRecord
	}> {
		return withWriteAttribution(
			{ actorUserId: input.run.startedBy?.userId },
			() => this.#claimRun(input),
		)
	}

	async #claimRun(input: { run: RunLogRowInput }) {
		const key = input.run.idempotencyKey?.trim() || null
		if (key) {
			const existing = this.findRunByIdempotencyKey({
				idempotencyKey: key,
				surface: input.run.surface,
			})
			if (existing) {
				if (
					existing.status === 'running' &&
					isScheduledJobIdempotencyKey(existing.idempotencyKey) &&
					this.isStaleRunning({
						id: existing.id,
						surface: existing.surface,
						startedAt: existing.startedAt,
						idempotencyKey: existing.idempotencyKey,
					})
				) {
					// Release the stranded scheduled-tick key (interrupt + clear
					// idempotency) so this claim can still execute the occurrence
					// instead of soft-retrying or replaying a terminal interrupt.
					this.markRunningInterrupted({
						id: existing.id,
						surface: existing.surface,
						idempotencyKey: existing.idempotencyKey,
						startedAt: existing.startedAt,
					})
				} else {
					// Heal stranded `running` owners before refusing the claim so a
					// keyed retry after an isolate death is not stuck on inProgress
					// forever. Terminal rows (including reconciled platform
					// interrupts) still own the key for replay.
					return {
						claimed: false,
						run: this.healStaleRunningRecord(existing),
					}
				}
			}
		}
		this.insertRunningRun(input.run)
		await this.ensureRetentionAlarm()
		const inserted =
			(await this.getRun({ runId: input.run.id }))?.run ??
			mapRunRow(
				{
					id: input.run.id,
					surface: input.run.surface,
					status: input.run.status,
					name: input.run.name,
					package_id: input.run.packageId,
					package_kody_id: input.run.kodyId,
					source_id: input.run.sourceId,
					published_commit: input.run.publishedCommit,
					storage_id: input.run.storageId,
					job_id: input.run.jobId,
					workflow_id: input.run.workflowId,
					invocation_id: input.run.invocationId,
					session_id: input.run.sessionId,
					idempotency_key: input.run.idempotencyKey,
					parent_run_id: input.run.parentRunId,
					started_at: input.run.startedAt,
					finished_at: input.run.finishedAt,
					duration_ms: input.run.durationMs,
					error_name: input.run.errorName,
					error_message: input.run.errorMessage,
					metadata_json: input.run.metadataJson,
				},
				0,
			)
		return { claimed: true, run: inserted }
	}

	/**
	 * Replace a still-`running` row's metadata so keyed retries see details
	 * learned after the claim (for example the execute routing outcome),
	 * carrying over any external writes already recorded mid-run.
	 */
	async updateRunningMetadata(input: {
		runId: string
		metadataJson: string
	}): Promise<{ updated: boolean }> {
		const row = this.sql
			.exec<{ metadata_json: string | null }>(
				`SELECT metadata_json FROM runs WHERE id = ? AND status = 'running'`,
				input.runId,
			)
			.toArray()[0]
		if (!row) return { updated: false }
		const previous = parseJsonRecord(row.metadata_json)
		const nextMetadataJson =
			externalWriteCount(previous) > 0
				? externalWriteMetadataJson(
						withPreservedExternalWrites(
							parseJsonRecord(input.metadataJson || '{}'),
							previous,
						),
					)
				: clampMetadataJson(input.metadataJson || '{}')
		const cursor = this.sql.exec(
			`UPDATE runs SET metadata_json = ?, updated_at = ?
			WHERE id = ? AND status = 'running'`,
			nextMetadataJson,
			new Date().toISOString(),
			input.runId,
		)
		const updated = cursor.rowsWritten > 0
		if (updated) this.invalidateReadMemos()
		return { updated }
	}

	async linkHopRecording(input: {
		runId: string
		contextId: string
		key: string
		expiresAt: number
	}) {
		if (!isHopRecordingKey(input.key)) return { linked: false }
		const patch = `json_set(metadata_json, '$.executionContext.id', ?, '$.executionContext.hopRecording', json(?))`
		const pointer = JSON.stringify({
			key: input.key,
			expiresAt: input.expiresAt,
		})
		const linked =
			this.sql.exec(
				`UPDATE runs SET metadata_json = ${patch}
			 WHERE id = ? AND status != 'running'
			 AND (json_type(metadata_json, '$.executionContext') IS NULL OR json_type(metadata_json, '$.executionContext') = 'object')
			 AND COALESCE(json_extract(metadata_json, '$.executionContext.id'), ?) = ?
			 AND length(CAST(${patch} AS BLOB)) <= ?`,
				input.contextId,
				pointer,
				input.runId,
				input.contextId,
				input.contextId,
				input.contextId,
				pointer,
				runRecordMaxJsonBytes,
			).rowsWritten > 0
		if (linked) this.invalidateReadMemos()
		return { linked }
	}

	/**
	 * Record a workflow write on the run and its running ancestors.
	 * Stop at a missing row or the traversal limit; skip non-running rows.
	 */
	async recordExternalWrite(input: {
		runId: string
		write: RunExternalWrite
	}): Promise<{ recorded: number }> {
		const updatedAt = new Date().toISOString()
		let runId: string | null = input.runId
		let recorded = 0
		for (let depth = 0; runId && depth < maxExternalWriteRunDepth; depth += 1) {
			const row:
				| {
						status: string
						metadata_json: string | null
						parent_run_id: string | null
				  }
				| undefined = this.sql
				.exec<{
					status: string
					metadata_json: string | null
					parent_run_id: string | null
				}>(
					`SELECT status, metadata_json, parent_run_id FROM runs WHERE id = ?`,
					runId,
				)
				.toArray()[0]
			if (!row) break
			if (row.status === 'running') {
				this.sql.exec(
					`UPDATE runs SET metadata_json = ?, updated_at = ? WHERE id = ?`,
					externalWriteMetadataJson(
						withExternalWrite(parseJsonRecord(row.metadata_json), input.write),
					),
					updatedAt,
					runId,
				)
				recorded += 1
			}
			runId = row.parent_run_id
		}
		if (recorded > 0) this.invalidateReadMemos()
		return { recorded }
	}

	/** A finish replaces metadata, so carry over writes recorded mid-run. */
	private withRecordedExternalWrites(run: RunLogRowInput): RunLogRowInput {
		const row = this.sql
			.exec<{ metadata_json: string | null }>(
				`SELECT metadata_json FROM runs WHERE id = ?`,
				run.id,
			)
			.toArray()[0]
		const previous = parseJsonRecord(row?.metadata_json)
		if (externalWriteCount(previous) === 0) return run
		return {
			...run,
			metadataJson: serializeJson(
				withPreservedExternalWrites(
					parseJsonRecord(run.metadataJson),
					previous,
				),
			),
		}
	}

	async getRunByIdempotencyKey(input: {
		idempotencyKey: string
		surface?: RunSurface | null
	}): Promise<RunRecord | null> {
		const key = input.idempotencyKey.trim()
		if (!key) return null
		const existing = this.findRunByIdempotencyKey({
			idempotencyKey: key,
			surface: input.surface ?? null,
		})
		if (!existing) return null
		return this.healStaleRunningRecord(existing)
	}

	/**
	 * Delete a still-`running` row (and its logs) so a failed setup path can
	 * release an idempotency key without poisoning later retries.
	 */
	async deleteRunIfRunning(input: {
		runId: string
	}): Promise<{ deleted: boolean }> {
		const row = this.sql
			.exec<{
				live_dashboard: number
				status: string
				surface: string
				started_at: string
				parent_run_id: string | null
			}>(
				`SELECT status, surface, started_at, parent_run_id, live_dashboard
				FROM runs WHERE id = ? LIMIT 1`,
				input.runId,
			)
			.toArray()[0]
		if (!row || row.status !== 'running') {
			return { deleted: false }
		}
		const surface = isRunSurface(row.surface) ? row.surface : 'execute'
		const parentRunId =
			row.parent_run_id == null ? null : String(row.parent_run_id)
		if (
			!row.live_dashboard &&
			this.countsTowardDashboard({ surface, parentRunId })
		) {
			// Same clamp as applyRunDayCountTransition: abandon must decrement
			// the floor day when start was clamped up from a pre-migration day.
			this.adjustRunDayCount({
				day: this.runDayCountDayFromStartedAt(String(row.started_at)),
				surface,
				status: 'running',
				delta: -1,
			})
		}
		this.deleteRunsByIds([input.runId])
		this.retentionIdleConfirmed = false
		await this.ensureRetentionAlarm()
		return { deleted: true }
	}

	private getRunStatusAndStartedAt(
		runId: string,
	): { status: RunStatus; startedAt: string } | null {
		const row = this.sql
			.exec<{ status: string; started_at: string }>(
				`SELECT status, started_at FROM runs WHERE id = ? LIMIT 1`,
				runId,
			)
			.toArray()[0]
		if (!row) return null
		const status = String(row.status)
		return runState.is(status)
			? { status, startedAt: String(row.started_at) }
			: null
	}

	private getRunStatus(runId: string): RunStatus | null {
		const row = this.sql
			.exec<{ status: string }>(
				`SELECT status FROM runs WHERE id = ? LIMIT 1`,
				runId,
			)
			.toArray()[0]
		if (!row) return null
		const status = String(row.status)
		return runState.is(status) ? status : null
	}

	private hasActivationMilestone(milestone: ActivationMilestone): boolean {
		const row = this.sql
			.exec<{ ok: number }>(
				`SELECT 1 AS ok FROM activation_milestones WHERE milestone = ? LIMIT 1`,
				milestone,
			)
			.toArray()[0]
		return row != null
	}

	/**
	 * Increment package success counts and write first-success / activated
	 * milestones. Transaction-neutral so callers can wrap it with run upsert +
	 * log replacement in one `transactionSync` (nested transactions are not
	 * supported).
	 *
	 * Legacy contract: once the global `package_activated` milestone exists,
	 * counters and milestones stop changing for every package (short-circuit
	 * before any write). This matches pre-cutover D1 activation semantics.
	 * Permanent: stored data or clients from before this change still exist.
	 */
	private applySuccessfulPackageActivationIncrement(input: {
		packageId: string
		reachedAt: string
	}) {
		const packageId = input.packageId
		const updatedAt = input.reachedAt
		// Global activation latch: further package successes must not mutate
		// success_count rows or milestones after the user is already activated.
		if (this.hasActivationMilestone('package_activated')) return

		this.sql.exec(
			`INSERT INTO package_run_successes (package_id, success_count, updated_at)
			VALUES (?, 1, ?)
			ON CONFLICT(package_id) DO UPDATE SET
				success_count = success_count + 1,
				updated_at = excluded.updated_at`,
			packageId,
			updatedAt,
		)
		this.sql.exec(
			`INSERT OR IGNORE INTO activation_milestones (milestone, reached_at, package_id)
			VALUES ('package_run_succeeded', ?, ?)`,
			updatedAt,
			packageId,
		)
		const countRow = this.sql
			.exec<{ success_count: number }>(
				`SELECT success_count FROM package_run_successes
				WHERE package_id = ? LIMIT 1`,
				packageId,
			)
			.toArray()[0]
		const successCount = Number(countRow?.success_count ?? 0) || 0
		if (successCount < 2) return
		this.sql.exec(
			`INSERT OR IGNORE INTO activation_milestones (milestone, reached_at, package_id)
			VALUES ('package_activated', ?, ?)`,
			updatedAt,
			packageId,
		)
	}

	/**
	 * Increment package success counts / milestones for a genuine new terminal
	 * success. Throws on SQL failure so the finish transaction can roll back.
	 */
	private recordSuccessfulPackageActivation(input: {
		packageId: string | null
		surface: string
		reachedAt: string
	}) {
		const packageId = input.packageId?.trim() || null
		if (!packageId) return
		if (!countsTowardPackageActivation(input.surface)) return
		this.applySuccessfulPackageActivationIncrement({
			packageId,
			reachedAt: input.reachedAt,
		})
	}

	private maybeRecordActivationForTerminalRun(input: {
		previousStatus: RunStatus | null
		run: RunLogRowInput
	}) {
		if (input.run.status !== 'success') return
		// Replacement/replay of an already-terminal success must not re-count.
		if (input.previousStatus === 'success') return
		this.recordSuccessfulPackageActivation({
			packageId: input.run.packageId,
			surface: input.run.surface,
			reachedAt:
				input.run.finishedAt ?? input.run.updatedAt ?? new Date().toISOString(),
		})
	}

	/**
	 * Apply one terminal job outcome to `job_run_observability`. Shared by the
	 * public upsert RPC and the finish-path side effect.
	 */
	private writeJobRunObservabilityOutcome(
		input: JobRunObservabilityUpsertInput,
		source: 'run' | 'slot' = 'run',
	): JobRunObservabilityRecord {
		const jobId = input.jobId.trim()
		const ranAt = input.ranAt
		const updatedAt = ranAt
		const durationMs =
			typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
				? Math.max(0, Math.trunc(input.durationMs))
				: null
		const error = input.status === 'error' ? input.error?.trim() || null : null
		const successDelta = input.status === 'success' ? 1 : 0
		const errorDelta = input.status === 'error' ? 1 : 0
		// Recovered runs can arrive out of order. Count every new completion,
		// but keep the first outcome at the latest timestamp, matching deferred
		// job status. Synthetic writes publish a specific slot for retry checks.
		const replaceLast =
			source === 'slot'
				? '1'
				: 'last_run_at IS NULL OR excluded.last_run_at > last_run_at'
		this.sql.exec(
			`INSERT INTO job_run_observability (
				job_id, last_run_at, last_run_status, last_run_error, last_duration_ms,
				run_count, success_count, error_count, updated_at
			) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
			ON CONFLICT(job_id) DO UPDATE SET
				last_run_at = CASE WHEN ${replaceLast} THEN excluded.last_run_at ELSE last_run_at END,
				last_run_status = CASE WHEN ${replaceLast} THEN excluded.last_run_status ELSE last_run_status END,
				last_run_error = CASE WHEN ${replaceLast} THEN excluded.last_run_error ELSE last_run_error END,
				last_duration_ms = CASE WHEN ${replaceLast} THEN excluded.last_duration_ms ELSE last_duration_ms END,
				run_count = run_count + 1,
				success_count = success_count + excluded.success_count,
				error_count = error_count + excluded.error_count,
				updated_at = CASE WHEN ${replaceLast} THEN excluded.updated_at ELSE updated_at END`,
			jobId,
			ranAt,
			input.status,
			error,
			durationMs,
			successDelta,
			errorDelta,
			updatedAt,
		)
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM job_run_observability WHERE job_id = ? LIMIT 1`,
				jobId,
			)
			.toArray()[0]
		if (!row) {
			throw new Error(
				`job_run_observability row missing after upsert: ${jobId}`,
			)
		}
		return mapJobRunObservabilityRow(row)
	}

	/**
	 * Upsert job last-run counters for a genuine new terminal finish with a
	 * `jobId`. Replay/replacement of an already-terminal run must not
	 * double-count. Throws on SQL failure so the finish transaction can roll
	 * back.
	 */
	private maybeRecordJobRunObservabilityForTerminalRun(input: {
		previousStatus: RunStatus | null
		run: RunLogRowInput
	}) {
		if (input.run.status !== 'success' && input.run.status !== 'error') {
			return
		}
		// Already-terminal → terminal replacement/replay: counters stay put.
		if (
			input.previousStatus === 'success' ||
			input.previousStatus === 'error'
		) {
			return
		}
		const jobId = input.run.jobId?.trim() || null
		if (!jobId) return
		const ranAt =
			input.run.finishedAt ?? input.run.updatedAt ?? new Date().toISOString()
		const error =
			input.run.status === 'error'
				? input.run.errorMessage?.trim() || input.run.errorName?.trim() || null
				: null
		this.writeJobRunObservabilityOutcome({
			jobId,
			status: input.run.status,
			ranAt,
			error,
			durationMs: input.run.durationMs,
		})
	}

	private recordTerminalRunSideEffects(input: {
		previousStatus: RunStatus | null
		run: RunLogRowInput
	}) {
		this.maybeRecordActivationForTerminalRun(input)
		this.maybeRecordJobRunObservabilityForTerminalRun(input)
		this.maybeAutoResolvePriorJobErrors(input)
	}

	/**
	 * A later successful attempt is strong evidence that earlier open failures
	 * of the same scheduled job are no longer active. Soft-resolve those rows
	 * without changing their execution status or error details. User-ignored
	 * and already-resolved rows are deliberately left untouched.
	 *
	 * Only job_id is used: other surfaces do not all have an equally strong,
	 * immutable identity, so name-based auto-triage would risk hiding unrelated
	 * failures. The per-user count cap bounds these UPDATEs to 2,000 rows.
	 */
	private maybeAutoResolvePriorJobErrors(input: {
		previousStatus: RunStatus | null
		run: RunLogRowInput
	}) {
		if (
			input.run.status !== 'success' ||
			input.previousStatus === 'success' ||
			input.run.surface !== 'job'
		) {
			return
		}
		const jobId = input.run.jobId?.trim()
		if (!jobId) return
		const triagedAt =
			input.run.finishedAt ?? input.run.updatedAt ?? new Date().toISOString()
		const resolve = `UPDATE runs
			SET error_triage = 'resolved',
				triage_note = 'auto-resolved: later success of the same job',
				triaged_at = ?,
				triaged_by = 'system:auto-resolve',
				updated_at = ?
			WHERE status = 'error'
				AND error_triage IS NULL`
		const resolved = this.sql
			.exec<{ id: string }>(
				`${resolve}
				AND surface = 'job'
				AND job_id = ?
				AND id != ?
				AND COALESCE(finished_at, updated_at) < ?
			RETURNING id`,
				triagedAt,
				input.run.updatedAt,
				jobId,
				input.run.id,
				triagedAt,
			)
			.toArray()
		// Context child records carry no job_id. Left open, they would outlast
		// their handled parent under the retention cap.
		for (const chunk of chunkArray(resolved, maxD1BoundParameters - 2)) {
			this.sql.exec(
				`${resolve}
				AND parent_run_id IN (${chunk.map(() => '?').join(', ')})`,
				triagedAt,
				input.run.updatedAt,
				...chunk.map((row) => row.id),
			)
		}
	}

	async finishRun(input: {
		run: RunLogRowInput
		logs: Array<RunLogEntryInput>
		onlyIfRunning?: boolean
		skipIfTerminal?: boolean
	}): Promise<{ ok: true; wrote: boolean }> {
		return withWriteAttribution(
			{ actorUserId: input.run.startedBy?.userId },
			() => this.#finishRun(input),
		)
	}

	async #finishRun(
		input: Parameters<RunLogBase['finishRun']>[0],
	): Promise<{ ok: true; wrote: boolean }> {
		const previous = this.getRunStatusAndStartedAt(input.run.id)
		if (input.onlyIfRunning && previous?.status !== 'running') {
			return { ok: true, wrote: false }
		}
		const previousStatus = previous?.status ?? null
		const existed = previousStatus != null
		// Scheduled ticks release their idempotency key on platform interrupt so
		// the occurrence can be claimed again. A late finish from the stranded
		// attempt must not restore that key or flip the visible interrupt to
		// success. Other callers opt into that protection for replayable writes.
		if (
			previousStatus != null &&
			previousStatus !== 'running' &&
			(input.skipIfTerminal ||
				isScheduledJobIdempotencyKey(input.run.idempotencyKey))
		) {
			return { ok: true, wrote: false }
		}
		const run = previous
			? this.withRecordedExternalWrites(input.run)
			: input.run
		// One transaction for run upsert + logs + job observability + activation
		// so a mid-unit SQL failure cannot leave a terminal run that suppresses
		// missing derived side effects. Alarm / async retention stay outside.
		this.transactionSyncWithMetaCache(() => {
			this.clearSystemPlatformInterruptTriageBeforeErrorFinish(run)
			this.upsertRun(run, 'replace')
			this.replaceLogs(run.id, input.logs)
			if (!existed) {
				this.adjustRunCount(1)
			}
			this.applyRunDayCountTransition({
				previousStatus,
				previousStartedAt: previous?.startedAt,
				run: run,
			})
			this.recordTerminalRunSideEffects({
				previousStatus,
				run: run,
			})
		})
		if (!existed) this.recordRunCreated(run)
		// Any write invalidates idle. Keep `retentionAlarmArmed` so repeated
		// finishes inside an already-scheduled window stay off alarm storage;
		// terminal rows only push age deadlines later.
		this.retentionIdleConfirmed = false
		this.invalidateReadMemos()
		this.resetRetentionEmptyBackoff()
		this.maybeEnforceRetention()
		await this.ensureRetentionAlarm()
		return { ok: true, wrote: true }
	}

	private findInvocationLedgerRow(
		key: PackageInvocationLedgerKey,
	): PackageInvocationLedgerRecord | null {
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM package_invocation_ledger
				WHERE token_id = ?
					AND package_id = ?
					AND export_name = ?
					AND idempotency_key = ?
				LIMIT 1`,
				key.tokenId,
				key.packageId,
				key.exportName,
				key.idempotencyKey,
			)
			.toArray()[0]
		return row ? mapInvocationLedgerRow(row) : null
	}

	private getInvocationLedgerRowById(
		id: string,
	): PackageInvocationLedgerRecord | null {
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM package_invocation_ledger WHERE id = ? LIMIT 1`,
				id,
			)
			.toArray()[0]
		return row ? mapInvocationLedgerRow(row) : null
	}

	/**
	 * Claim a keyed package invocation and begin its run record in one on-path
	 * DO call. DO execution is serialized, so lookup-then-insert here is
	 * atomic — strictly better claim semantics than the racy D1
	 * `INSERT OR IGNORE` this replaces. A matching `in_progress` row is
	 * reclaimed in place when it is stale (`updated_at <= staleBefore`) or
	 * when the caller presents the same non-null `claimOwner` (same delivery
	 * lineage taking over a dead attempt). Everything else the key already
	 * owns is returned for replay / mismatch / in-progress resolution.
	 */
	async claimPackageInvocation(input: {
		invocation: PackageInvocationClaimInput
		/** ISO cutoff: matching `in_progress` rows at or before it are reclaimable. */
		staleBefore: string
		/**
		 * ISO cutoff for same-`claimOwner` reclaim of a fresh `in_progress` row.
		 * Owner equality alone is not enough — the claim must also be at least
		 * this old so a failed terminal persist is not immediately re-executed.
		 */
		sameOwnerStaleBefore?: string
		/** Eager `running` run row for this attempt; `null` when the caller owns the run record (workflow-sourced invokes). */
		run: RunLogRowInput | null
		/**
		 * Phase lines written with the running row. They survive an isolate
		 * kill that never reaches finish; finish replaces them with the
		 * attempt's terminal logs.
		 */
		initialLogs?: Array<RunLogEntryInput>
	}): Promise<PackageInvocationClaimResult> {
		return withWriteAttribution(
			{ actorUserId: input.run?.startedBy?.userId },
			() => this.#claimPackageInvocation(input),
		)
	}

	async #claimPackageInvocation(
		input: Parameters<RunLogBase['claimPackageInvocation']>[0],
	): ReturnType<RunLogBase['claimPackageInvocation']> {
		const now = new Date().toISOString()
		const claimOwner = normalizeClaimOwner(input.invocation.claimOwner)
		const existing = this.findInvocationLedgerRow(input.invocation)
		if (existing) {
			const sameOwnerReclaim =
				claimOwner != null &&
				existing.claimOwner != null &&
				existing.claimOwner === claimOwner &&
				input.sameOwnerStaleBefore != null &&
				existing.updatedAt <= input.sameOwnerStaleBefore
			// A non-null `response_json` on an `in_progress` row means execute
			// already produced a durable outcome that is waiting on terminal
			// ledger promotion — never reclaim/re-run that work.
			const reclaimable =
				existing.status === 'in_progress' &&
				existing.responseJson == null &&
				existing.requestHash === input.invocation.requestHash &&
				(existing.updatedAt <= input.staleBefore || sameOwnerReclaim)
			if (!reclaimable) {
				return { outcome: 'existing', record: existing }
			}
			nextState(packageInvocationState, existing.status, { type: 'CLAIM' })
			this.sql.exec(
				`UPDATE package_invocation_ledger
				SET updated_at = ?, claim_owner = ?
				WHERE id = ?`,
				now,
				claimOwner,
				existing.id,
			)
			if (input.run) {
				this.insertRunningRun({ ...input.run, invocationId: existing.id })
				this.insertInitialLogs(input.run.id, input.initialLogs ?? [])
				await this.ensureRetentionAlarm()
			}
			return {
				outcome: 'claimed',
				invocationId: existing.id,
				claimUpdatedAt: now,
				reclaimed: true,
			}
		}
		this.sql.exec(
			`INSERT INTO package_invocation_ledger (
				id, token_id, package_id, package_kody_id, export_name,
				idempotency_key, request_hash, source, topic, claim_owner, status,
				response_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', NULL, ?, ?)`,
			input.invocation.id,
			input.invocation.tokenId,
			input.invocation.packageId,
			input.invocation.packageKodyId,
			input.invocation.exportName,
			input.invocation.idempotencyKey,
			input.invocation.requestHash,
			input.invocation.source,
			input.invocation.topic,
			claimOwner,
			now,
			now,
		)
		if (input.run) {
			this.insertRunningRun({
				...input.run,
				invocationId: input.invocation.id,
			})
			this.insertInitialLogs(input.run.id, input.initialLogs ?? [])
			await this.ensureRetentionAlarm()
		}
		return {
			outcome: 'claimed',
			invocationId: input.invocation.id,
			claimUpdatedAt: now,
			reclaimed: false,
		}
	}

	async getPackageInvocation(
		input: PackageInvocationLedgerKey,
	): Promise<PackageInvocationLedgerRecord | null> {
		return this.findInvocationLedgerRow(input)
	}

	/**
	 * Store the terminal response and finish the attempt's run record in one
	 * on-path DO call. The ledger update is fenced on `claimUpdatedAt` so a
	 * competing stale reclaim cannot be overwritten; the run row is this
	 * attempt's alone, so it is finished even when the fence fails (the
	 * attempt still happened and must not stay `running` forever).
	 */
	async finishPackageInvocation(input: {
		invocationId: string
		claimUpdatedAt: string
		status: 'completed' | 'failed'
		responseJson: string | null
		run: RunLogRowInput | null
		logs: Array<RunLogEntryInput>
	}): Promise<{
		ledgerUpdated: boolean
		/** Current row when the fence failed, so the caller can resolve it. */
		record: PackageInvocationLedgerRecord | null
	}> {
		return withWriteAttribution(
			{ actorUserId: input.run?.startedBy?.userId },
			() => this.#finishPackageInvocation(input),
		)
	}

	async #finishPackageInvocation(
		input: Parameters<RunLogBase['finishPackageInvocation']>[0],
	): ReturnType<RunLogBase['finishPackageInvocation']> {
		const now = new Date().toISOString()
		// Fence + run/log/derived side effects share one transaction so a SQL
		// failure cannot leave a terminal run without its ledger/side effects.
		// Alarm scheduling stays outside.
		let ledgerUpdated = false
		let current: PackageInvocationLedgerRecord | null = null
		const created = this.transactionSyncWithMetaCache(() => {
			current = this.getInvocationLedgerRowById(input.invocationId)
			ledgerUpdated =
				current != null &&
				(current.status as string) === 'in_progress' &&
				(current.updatedAt as string) === input.claimUpdatedAt
			if (ledgerUpdated) {
				nextState(packageInvocationState, 'in_progress', {
					type: (() => {
						switch (input.status as string) {
							case 'in_progress':
								return 'CLAIM' as const
							case 'completed':
								return 'COMPLETE' as const
							case 'failed':
								return 'FAIL' as const
							default:
								throw new IllegalStateTransitionError(
									packageInvocationState.id,
									'in_progress',
									{ type: String(input.status) },
								)
						}
					})(),
				})
				this.sql.exec(
					`UPDATE package_invocation_ledger
					SET status = ?, response_json = ?, updated_at = ?
					WHERE id = ?`,
					input.status,
					input.responseJson,
					now,
					input.invocationId,
				)
			}
			if (input.run) {
				const previousStatus = this.getRunStatus(input.run.id)
				const existed = previousStatus != null
				this.clearSystemPlatformInterruptTriageBeforeErrorFinish(input.run)
				this.upsertRun(input.run, 'replace')
				this.replaceLogs(input.run.id, input.logs)
				if (!existed) {
					this.adjustRunCount(1)
				}
				this.applyRunDayCountTransition({
					previousStatus,
					run: input.run,
				})
				// Activation + job observability follow the run transition, not
				// the ledger fence: the attempt still happened and must count
				// once even when a competing reclaim owns the ledger row.
				this.recordTerminalRunSideEffects({
					previousStatus,
					run: input.run,
				})
				return !existed
			}
			return false
		})
		if (created && input.run) this.recordRunCreated(input.run)
		// A terminal ledger row creates future age-prune work even when no run
		// row was written, so a stale idle conclusion must be cleared.
		this.retentionIdleConfirmed = false
		if (input.run) {
			this.invalidateReadMemos()
			this.resetRetentionEmptyBackoff()
		}
		this.maybeEnforceRetention()
		await this.ensureRetentionAlarm()
		if (ledgerUpdated) {
			return { ledgerUpdated: true, record: null }
		}
		return { ledgerUpdated: false, record: current }
	}

	/**
	 * Persist a successful execute outcome onto an `in_progress` claim without
	 * promoting the ledger to `completed` yet. Used when the atomic terminal
	 * finish fails: the staged `response_json` is an execution fence so
	 * same-owner (and stale) reclaim cannot re-run side effects, while retries
	 * can promote the row to `completed` from the staged payload.
	 */
	async stagePackageInvocationResult(input: {
		invocationId: string
		claimUpdatedAt: string
		responseJson: string | null
		run: RunLogRowInput | null
		logs: Array<RunLogEntryInput>
	}): Promise<{
		staged: boolean
		claimUpdatedAt: string | null
		record: PackageInvocationLedgerRecord | null
	}> {
		return withWriteAttribution(
			{ actorUserId: input.run?.startedBy?.userId },
			() => this.#stagePackageInvocationResult(input),
		)
	}

	async #stagePackageInvocationResult(
		input: Parameters<RunLogBase['stagePackageInvocationResult']>[0],
	): ReturnType<RunLogBase['stagePackageInvocationResult']> {
		const now = new Date().toISOString()
		const current = this.getInvocationLedgerRowById(input.invocationId)
		if (
			!current ||
			current.status !== 'in_progress' ||
			current.updatedAt !== input.claimUpdatedAt
		) {
			return {
				staged: false,
				claimUpdatedAt: null,
				record: current,
			}
		}
		const created = this.transactionSyncWithMetaCache(() => {
			this.sql.exec(
				`UPDATE package_invocation_ledger
				SET response_json = ?, updated_at = ?
				WHERE id = ?`,
				input.responseJson,
				now,
				input.invocationId,
			)
			if (input.run) {
				const previousStatus = this.getRunStatus(input.run.id)
				const existed = previousStatus != null
				this.clearSystemPlatformInterruptTriageBeforeErrorFinish(input.run)
				this.upsertRun(input.run, 'replace')
				this.replaceLogs(input.run.id, input.logs)
				if (!existed) {
					this.adjustRunCount(1)
				}
				this.applyRunDayCountTransition({
					previousStatus,
					run: input.run,
				})
				this.recordTerminalRunSideEffects({
					previousStatus,
					run: input.run,
				})
				return !existed
			}
			return false
		})
		if (input.run) {
			if (created) this.recordRunCreated(input.run)
			this.retentionIdleConfirmed = false
			this.invalidateReadMemos()
			this.resetRetentionEmptyBackoff()
			this.maybeEnforceRetention()
			await this.ensureRetentionAlarm()
		} else {
			this.retentionIdleConfirmed = false
		}
		return {
			staged: true,
			claimUpdatedAt: now,
			record: null,
		}
	}

	/**
	 * Bump `updated_at` on a live `in_progress` claim (fenced on
	 * `claimUpdatedAt`). Used after a successful execute whose terminal
	 * persist failed when staging the result is also unavailable, so
	 * same-owner reclaim grace restarts from now instead of from the
	 * original claim time.
	 */
	async touchPackageInvocation(input: {
		invocationId: string
		claimUpdatedAt: string
	}): Promise<{
		touched: boolean
		claimUpdatedAt: string | null
		record: PackageInvocationLedgerRecord | null
	}> {
		const now = new Date().toISOString()
		const current = this.getInvocationLedgerRowById(input.invocationId)
		if (
			!current ||
			current.status !== 'in_progress' ||
			current.updatedAt !== input.claimUpdatedAt
		) {
			return {
				touched: false,
				claimUpdatedAt: null,
				record: current,
			}
		}
		this.sql.exec(
			`UPDATE package_invocation_ledger SET updated_at = ? WHERE id = ?`,
			now,
			input.invocationId,
		)
		return {
			touched: true,
			claimUpdatedAt: now,
			record: null,
		}
	}

	/**
	 * Release a claim whose execution never started so retries are not
	 * poisoned. Deletes the still-`in_progress` ledger row (fenced on
	 * `claimUpdatedAt`). The attempt's still-`running` run row is finished as
	 * an error with diagnostic logs (not deleted) so Activity keeps evidence
	 * of pre-execution failures.
	 */
	/**
	 * Admin repair: ledger rows under one token and package whose key equals a
	 * given prefix or starts with `<prefix>:`. With `apply`, deletes the
	 * `failed` rows so the same key runs again; other rows are only reported.
	 */
	async resetFailedPackageInvocations(input: {
		tokenId: string
		packageId: string
		idempotencyKeyPrefixes: Array<string>
		apply: boolean
	}): Promise<{
		records: Array<PackageInvocationLedgerRecord>
		deletedIds: Array<string>
	}> {
		const records = input.idempotencyKeyPrefixes.flatMap((prefix) =>
			this.sql
				.exec<Record<string, SqlStorageValue>>(
					`SELECT * FROM package_invocation_ledger
					WHERE token_id = ? AND package_id = ?
						AND (idempotency_key = ? OR substr(idempotency_key, 1, ?) = ?)
					ORDER BY created_at ASC`,
					input.tokenId,
					input.packageId,
					prefix,
					prefix.length + 1,
					`${prefix}:`,
				)
				.toArray()
				.map(mapInvocationLedgerRow),
		)
		const deletedIds = input.apply
			? records.filter((record) => record.status === 'failed').map((r) => r.id)
			: []
		for (const id of deletedIds) {
			this.sql.exec(
				`DELETE FROM package_invocation_ledger WHERE id = ? AND status = 'failed'`,
				id,
			)
		}
		return { records, deletedIds }
	}

	async releasePackageInvocation(input: {
		invocationId: string
		claimUpdatedAt: string
		runId: string | null
		run: RunLogRowInput | null
		logs: Array<RunLogEntryInput>
	}): Promise<{
		released: boolean
		/** Current row when the fence failed, so the caller can resolve it. */
		record: PackageInvocationLedgerRecord | null
		/** True when this RPC finished the attempt's run as an error. */
		runFinished: boolean
	}> {
		return withWriteAttribution(
			{ actorUserId: input.run?.startedBy?.userId },
			() => this.#releasePackageInvocation(input),
		)
	}

	async #releasePackageInvocation(
		input: Parameters<RunLogBase['releasePackageInvocation']>[0],
	): ReturnType<RunLogBase['releasePackageInvocation']> {
		// Same explicit read-then-write fence as finishPackageInvocation: DO
		// execution is serialized, so this is atomic within the RPC.
		const current = this.getInvocationLedgerRowById(input.invocationId)
		const released =
			current != null &&
			current.status === 'in_progress' &&
			current.updatedAt === input.claimUpdatedAt
		if (released) {
			this.sql.exec(
				`DELETE FROM package_invocation_ledger WHERE id = ?`,
				input.invocationId,
			)
		}
		// Finish this attempt's run even when the ledger fence failed — the
		// attempt still happened and must not stay `running` or vanish.
		let runFinished = false
		const releasedRun = input.run
		if (releasedRun) {
			const previousStatus = this.getRunStatus(releasedRun.id)
			if (previousStatus === 'running' || previousStatus == null) {
				const existed = previousStatus != null
				this.transactionSyncWithMetaCache(() => {
					this.clearSystemPlatformInterruptTriageBeforeErrorFinish(releasedRun)
					this.upsertRun(releasedRun, 'replace')
					this.replaceLogs(releasedRun.id, input.logs)
					if (!existed) {
						this.adjustRunCount(1)
					}
					this.applyRunDayCountTransition({
						previousStatus,
						run: releasedRun,
					})
					this.recordTerminalRunSideEffects({
						previousStatus,
						run: releasedRun,
					})
				})
				if (!existed) this.recordRunCreated(releasedRun)
				runFinished = true
				this.retentionIdleConfirmed = false
				this.invalidateReadMemos()
				this.resetRetentionEmptyBackoff()
				this.maybeEnforceRetention()
				await this.ensureRetentionAlarm()
			}
		} else if (input.runId) {
			// Callers without a built terminal row still must not leave a
			// running attempt (legacy / fence-only release).
			// Permanent: stored data or clients from before this change still exist.
			await this.deleteRunIfRunning({ runId: input.runId })
		}
		if (released) {
			return { released: true, record: null, runFinished }
		}
		return { released: false, record: current, runFinished }
	}

	/**
	 * Authoritative workflow projection write: monotonic by `updated_at`, plus
	 * terminal-stickiness (terminal statuses are not overwritten by stale
	 * active/running updates). A requested cancellation also yields to a
	 * terminal outcome committed after the caller's last read. Engine and
	 * workflow outcomes can still supersede a cancellation.
	 */
	private writeWorkflowProjectionRow(input: WorkflowProjectionUpsertInput) {
		const now = new Date().toISOString()
		const createdAt = input.createdAt?.trim() || now
		const updatedAt = input.updatedAt?.trim() || now
		const terminalPlaceholders = workflowProjectionTerminalStatuses
			.map(() => '?')
			.join(', ')
		// The first recorded failure of a dead run is its reason: a later engine
		// read (a cancel racing the failure) must not replace it.
		const firstFailureKept = `workflow_projections.last_error IS NOT NULL AND COALESCE(workflow_projections.status, '') IN (${deadTerminalWorkflowStatusValues
			.map((status) => `'${status}'`)
			.join(', ')})`
		this.sql.exec(
			`INSERT INTO workflow_projections (
				id, binding_name, source_type, package_id, kody_id, source_id,
				workflow_name, export_name, idempotency_key, run_at, plan_date,
				status, created_at, updated_at, completed_at, last_error,
				retry_hint, enqueued_commit, source_revision, is_package_build
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				status = excluded.status,
				updated_at = excluded.updated_at,
				completed_at = COALESCE(excluded.completed_at, workflow_projections.completed_at),
				retry_hint = CASE
					WHEN ${firstFailureKept} THEN workflow_projections.retry_hint
					WHEN excluded.last_error IS NULL THEN workflow_projections.retry_hint
					ELSE excluded.retry_hint
				END,
				last_error = CASE
					WHEN ${firstFailureKept} THEN workflow_projections.last_error
					ELSE COALESCE(excluded.last_error, workflow_projections.last_error)
				END
			WHERE excluded.updated_at >= workflow_projections.updated_at
				AND (
					COALESCE(workflow_projections.status, '') NOT IN (${terminalPlaceholders})
					OR (
						COALESCE(excluded.status, '') IN (${terminalPlaceholders})
						AND (excluded.status != 'cancelled' OR workflow_projections.status = 'cancelled')
					)
				)`,
			input.id,
			input.bindingName,
			input.sourceType,
			input.packageId ?? null,
			input.kodyId ?? null,
			input.sourceId ?? null,
			input.workflowName,
			input.exportName ?? null,
			input.idempotencyKey,
			input.runAt,
			input.planDate ?? null,
			input.status ?? null,
			createdAt,
			updatedAt,
			input.completedAt ?? null,
			input.lastError ?? null,
			input.lastError == null ? null : (input.retryHint ?? null),
			input.enqueuedCommit ?? null,
			input.sourceRevision ?? null,
			input.isPackageBuild == null ? null : Number(input.isPackageBuild),
			...workflowProjectionTerminalStatuses,
			...workflowProjectionTerminalStatuses,
		)
	}

	async upsertWorkflowProjection(
		input: WorkflowProjectionUpsertInput,
	): Promise<{ ok: true }> {
		this.writeWorkflowProjectionRow(input)
		this.notifyBuildListeners(input.id, input.isPackageBuild === true)
		// Terminal projections create future age-prune work.
		this.retentionIdleConfirmed = false
		await this.ensureRetentionAlarm()
		return { ok: true }
	}

	/**
	 * Live progress of a running workflow (phase and chunk counts). Not a
	 * status write: `updated_at` and terminal stickiness are untouched.
	 */
	async setWorkflowProjectionProgress(input: {
		id: string
		progress: WorkflowProjectionProgress
	}): Promise<{ ok: true }> {
		const active = `completed_at IS NULL AND COALESCE(status, '') NOT IN (${workflowProjectionTerminalStatuses.map(() => '?').join(', ')})`
		this.sql.exec(
			`UPDATE workflow_projections SET progress_json = ? WHERE id = ? AND ${active}`,
			JSON.stringify(input.progress),
			input.id,
			...workflowProjectionTerminalStatuses,
		)
		const event = this.sql.exec(
			`INSERT INTO build_events(workflow_id, at, phase, message)
			SELECT id, ?, ?, ? FROM workflow_projections WHERE id = ? AND ${active} AND is_package_build IS NOT 0 AND ${buildWorkflowPredicate}`,
			new Date().toISOString(),
			input.progress.phase,
			truncateUtf8(input.progress.message, 4096),
			input.id,
			...workflowProjectionTerminalStatuses,
		)
		this.notifyBuildListeners(input.id, event.rowsWritten > 0)
		return { ok: true }
	}

	private async reconcileBuildUploads(publishingId?: string) {
		const changes = await resolvePendingUploads(
			this.sql,
			this.env.APP_DB,
			(owner) =>
				this.ctx.id.equals(
					this.env.RUN_LOG.idFromName(
						runLogDurableObjectName(ownerIdFromStored(owner)),
					),
				),
			publishingId,
		)
		for (const change of changes) {
			// A concurrent seal or failure can finish the record during the read.
			if (
				this.ctx.storage.transactionSync(() =>
					recordBuildUpload(this.sql, change),
				)
			)
				this.notifyBuildListeners(change.id, true)
		}
	}

	async updateBuildUpload(input: BuildUploadChange) {
		if (input.type === 'published') await this.reconcileBuildUploads(input.id)
		if (
			!this.ctx.storage.transactionSync(() =>
				recordBuildUpload(this.sql, input),
			)
		) {
			// A timed-out failure marker may already have committed. A retry
			// acknowledges that terminal state without appending another event.
			return (
				input.type === 'failed' &&
				this.sql
					.exec(
						"SELECT 1 FROM build_uploads WHERE id = ? AND status = 'errored'",
						input.id,
					)
					.toArray().length > 0
			)
		}
		this.notifyBuildListeners(
			input.id,
			input.type !== 'provider' && input.type !== 'provider_done',
		)
		if (input.type === 'published') this.notifyBuildListeners(input.workflowId)
		if (input.type === 'start') {
			this.retentionIdleConfirmed = false
			this.retentionAlarmArmed = false
			await this.ensureRetentionAlarm()
		}
		return true
	}

	async waitForProviderUpload(input: { id: string }) {
		if (
			!this.sql
				.exec('SELECT 1 FROM build_provider_routes WHERE id = ?', input.id)
				.toArray().length
		)
			return false
		await this.waitForBuildChange(input.id, 5000)
		return true
	}

	/** Revoke previously printed values before a capability saves them as
	 * secrets. IDs are random per line. Neither the RPC nor the mask table
	 * contains the value. Keep seq, output_lines and output_cost unchanged. */
	async redactBuildOutput(input: { id: string; keys: Array<string> }) {
		if (!input.keys.length) return
		const { id, keys } = input
		const revoked = new Set(keys)
		this.ctx.storage.transactionSync(() => {
			const inserted = this.sql.exec(
				`INSERT OR IGNORE INTO build_output_masks(workflow_id, console_key)
				 SELECT ?, value FROM json_each(?)`,
				id,
				JSON.stringify(keys),
			)
			if (!inserted.rowsWritten) return
			const rows = this.sql
				.exec<{ seq: number; output_json: string }>(
					'SELECT seq, output_json FROM build_events WHERE workflow_id = ? AND output_json IS NOT NULL',
					id,
				)
				.toArray()
			for (const row of rows) {
				const entries = JSON.parse(row.output_json) as Array<StoredBuildOutput>
				let changed = false
				for (const [index, entry] of entries.entries()) {
					if (!entry.consoleKey || !revoked.has(entry.consoleKey)) continue
					entries[index] = maskConsoleEntry(entry)
					changed = true
				}
				if (changed)
					this.sql.exec(
						'UPDATE build_events SET output_json = ? WHERE seq = ?',
						JSON.stringify(entries),
						row.seq,
					)
			}
		})
		this.notifyBuildListeners(id)
	}

	/** Console output shares the progress cursor, never the public progress JSON. */
	async appendBuildOutput(input: BuildOutputBatch) {
		if (!input.entries.length || input.entries.length > buildOutputBatchSize)
			return false
		// Keep the journal and the replay cursor in one transaction. A failed
		// response after commit can then be retried without duplicating output.
		const result = this.ctx.storage.transactionSync(() =>
			this.storeBuildOutput(input),
		)
		if (typeof result === 'boolean') return result
		this.notifyBuildListeners(result.id, !!input.upload)
		if (result.first) {
			this.retentionIdleConfirmed = false
			this.retentionAlarmArmed = false
			await this.ensureRetentionAlarm()
		}
		return true
	}

	private storeBuildOutput(input: BuildOutputBatch) {
		// A ticket can select only its own pre-publish record or the publish
		// that created it. The HTTP body never identifies a workflow.
		const route =
			!input.contextRunId && input.offset != null && input.id.startsWith('pb_')
				? this.sql
						.exec<{ workflow_id: string; output_offset: number }>(
							'SELECT workflow_id, output_offset FROM build_provider_routes WHERE id = ?',
							input.id,
						)
						.toArray()[0]
				: undefined
		const id = route?.workflow_id ?? input.id
		const upload = id.startsWith('pb_')
		const column = upload ? 'upload_id' : 'workflow_id'
		const costQuery = `SELECT (SELECT output_cost FROM build_events WHERE ${column} = ?
				AND output_cost IS NOT NULL ORDER BY seq DESC LIMIT 1) AS cost`
		const row = upload
			? this.sql
					.exec<{ cost: number | null; output_offset: number }>(
						`${costQuery}, output_offset FROM build_uploads WHERE id = ? AND completed_at IS NULL
					AND expires_at > ? AND (? IS NULL OR origin = ?)`,
						id,
						id,
						new Date().toISOString(),
						input.offset ?? null,
						input.contextRunId ? 'context' : 'cli',
					)
					.toArray()[0]
			: this.sql
					.exec<{ cost: number | null }>(
						`${costQuery} FROM workflow_projections WHERE id = ? AND is_package_build = 1
					AND ${buildWorkflowPredicate} AND completed_at IS NULL
					AND COALESCE(status, '') NOT IN (${workflowProjectionTerminalStatuses.map(() => '?').join(', ')})`,
						id,
						id,
						...workflowProjectionTerminalStatuses,
					)
					.toArray()[0]
		// A final upload can race an outstanding batch. An already sealed
		// upload has nothing left to retry and must not accept more lines.
		if (!row)
			return (
				upload &&
				!input.contextRunId &&
				this.sql
					.exec(
						"SELECT 1 FROM build_uploads WHERE id = ? AND origin = 'cli' AND status = 'complete'",
						id,
					)
					.toArray().length > 0
			)
		const { offset, contextRunId } = input
		let fresh = input.entries
		if (contextRunId && offset == null) return false
		if (offset != null) {
			const next = offset + fresh.length
			const context = contextRunId
				? this.sql
						.exec<{ destination: string | null; output_offset: number }>(
							`SELECT ${column} AS destination, output_offset FROM build_context_cursors WHERE run_id = ?`,
							contextRunId,
						)
						.toArray()[0]
				: undefined
			if (context && context.destination !== id) return false
			const cursor = contextRunId
				? (context?.output_offset ?? 0)
				: (route?.output_offset ??
					('output_offset' in row ? row.output_offset : null))
			if (typeof cursor !== 'number' || offset > cursor) return false
			if (next <= cursor) return true
			fresh = fresh.slice(cursor - offset)
			if (contextRunId) {
				this.sql.exec(
					`INSERT INTO build_context_cursors(run_id, ${column}, output_offset)
					 VALUES(?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET output_offset = excluded.output_offset`,
					contextRunId,
					id,
					next,
				)
			} else {
				const table = route ? 'build_provider_routes' : 'build_uploads'
				this.sql.exec(
					`UPDATE ${table} SET output_offset = ? WHERE id = ?`,
					next,
					input.id,
				)
			}
		}
		let cost = row.cost ?? 0
		let lines = 0
		const keys = fresh.flatMap((entry) =>
			entry.consoleKey ? [entry.consoleKey] : [],
		)
		const revoked = keys.length
			? new Set(
					this.sql
						.exec<{ console_key: string }>(
							'SELECT console_key FROM build_output_masks WHERE workflow_id = ? AND console_key IN (SELECT value FROM json_each(?))',
							id,
							JSON.stringify(keys),
						)
						.toArray()
						.map((row) => row.console_key),
				)
			: undefined
		const entries: Array<StoredBuildOutput> = []
		for (const { checkDeliveryId, ...raw } of fresh) {
			if (cost >= buildOutputBudget) break
			if (
				checkDeliveryId &&
				raw.check &&
				!upload &&
				!this.sql.exec(
					'INSERT OR IGNORE INTO build_check_deliveries(workflow_id, delivery_id) VALUES (?, ?)',
					id,
					checkDeliveryId,
				).rowsWritten
			)
				continue
			const entry =
				raw.consoleKey && revoked?.has(raw.consoleKey)
					? maskConsoleEntry(raw)
					: raw
			const message = truncateUtf8(
				redactBuildText(entry.message),
				runRecordMaxTextBytes,
			)
			const output = { ...entry, message }
			const count = message.split('\n').length
			// Charge for tiny lines too. A process printing blank lines must
			// not grow an unbounded replay or bypass the browser's row limit.
			cost += Math.max(
				textEncoder.encode(JSON.stringify(output)).length + 1,
				count * 256,
			)
			if (cost >= buildOutputBudget) {
				entries.push({
					source: 'executor',
					level: 'warn',
					message:
						'Live output limit reached. Kody stopped recording new lines.',
				})
				lines++
				break
			}
			entries.push(output)
			lines += count
		}
		// Keep the transport cursor moving even after the private log is
		// full. A later, validated upload count still belongs on the timeline.
		const progress = input.upload
		if (!entries.length && !progress) return true
		const asset = progress?.unit === 'asset'
		const phase = progress
			? asset
				? 'asset_upload'
				: 'builder_upload'
			: 'output'
		const unit = asset ? 'asset' : 'chunk'
		const message = progress
			? progress.total === 0
				? 'Reusing all uploaded ' + unit + 's.'
				: progress.done +
					' of ' +
					progress.total +
					' ' +
					unit +
					(progress.total === 1 ? ' uploaded.' : 's uploaded.')
			: ''
		if (progress) {
			const table = upload ? 'build_uploads' : 'workflow_projections'
			this.sql.exec(
				`UPDATE ${table} SET progress_json = json_set(COALESCE(progress_json,'{}'),
				'$.phase', ?, '$.message', ?, '$.done', ?, '$.total', ?) WHERE id = ?`,
				phase,
				message,
				progress.done,
				progress.total,
				id,
			)
		}
		this.sql.exec(
			`INSERT INTO build_events(${column}, at, phase, message, output_json, output_lines, output_cost)
			 VALUES(?, ?, ?, ?, ?, ?, ?)`,
			id,
			new Date().toISOString(),
			phase,
			message,
			entries.length ? JSON.stringify(entries) : null,
			lines || null,
			cost,
		)
		return { id, first: row.cost == null }
	}

	private notifyBuildListeners(id: string, listChanged = false) {
		for (const wake of this.buildListeners.get(id) ?? []) wake()
		if (listChanged) {
			this.buildRevision = crypto.randomUUID()
			for (const wake of this.buildListeners.get(null) ?? []) wake()
		}
	}

	private async waitForBuildChange(id: string | null, timeoutMs = 8000) {
		await new Promise<void>((resolve) => {
			const listeners = this.buildListeners.get(id) ?? new Set<() => void>()
			const wake = () => {
				clearTimeout(timer)
				listeners.delete(wake)
				if (!listeners.size) this.buildListeners.delete(id)
				resolve()
			}
			const timer = setTimeout(wake, timeoutMs)
			listeners.add(wake)
			this.buildListeners.set(id, listeners)
		})
	}

	async listBuilds(input: BuildListInput) {
		await this.reconcileBuildUploads()
		if (input.afterRevision === this.buildRevision)
			await this.waitForBuildChange(null)
		return {
			...queryBuilds(this.sql, {
				...input,
				limit: normalizePageSize(input.limit, runRecordDefaultPageSize),
			}),
			revision: this.buildRevision,
		}
	}

	// A synchronous snapshot keeps the last progress line and the terminal
	// status together, even when the workflow finishes during a long poll.
	private buildSnapshot(input: {
		owner: string
		id: string
		after?: number
		includeAttempts?: boolean
	}) {
		const { id, owner } = input
		const record = queryBuilds(this.sql, { id, owner, limit: 1 }).records[0]
		if (!record) return null
		const upload = isUploadBuild(record.run.kind)
		const outputRevision =
			input.includeAttempts && !upload
				? this.sql
						.exec<{ revision: number }>(
							'SELECT COUNT(*) AS revision FROM build_output_masks WHERE workflow_id = ?',
							id,
						)
						.one().revision
				: 0
		const events = this.sql
			.exec<StoredBuildEvent>(
				`SELECT seq, at, phase, message, output_lines,
					CASE WHEN ? AND at > ? THEN output_json END AS output_json
					FROM build_events WHERE ${upload ? 'upload_id' : 'workflow_id'} = ? AND seq > ? ORDER BY seq LIMIT 257`,
				input.includeAttempts ? 1 : 0,
				buildOutputCutoff(),
				id,
				input.after ?? 0,
			)
			.toArray()
			.map((row) => decodeBuildEvent(row))
		const more = events.length > 256
		if (more) events.pop()
		const finished = !more && !record.run.active
		const related =
			upload || record.run.kind === 'Publish'
				? relatedBuild(this.sql, id)
				: undefined
		// The CLI dispatches publish immediately after seal. Keep an open
		// build watching briefly so the handoff appears without a reload.
		const awaitingPublish =
			upload &&
			!related &&
			record.run.state === 'passed' &&
			!!record.run.ended &&
			Date.now() - Date.parse(record.run.ended) < 30_000
		return {
			...record,
			outputRevision,
			events,
			more,
			related,
			awaitingPublish,
			previous: finished
				? previousSuccessfulBuild(this.sql, owner, record)
				: null,
			attempts:
				!more &&
				input.includeAttempts &&
				!upload &&
				(finished || record.run.kind === 'Publish')
					? buildAttempts(this.sql, id)
					: [],
		}
	}

	// No await between reading and subscribing. A write wakes every open
	// viewer, and a bounded timeout lets a disconnected viewer resubscribe.
	async readBuildSnapshot(input: {
		owner: string
		id: string
		after?: number
		wait?: boolean
		includeAttempts?: boolean
		outputRevision?: number
	}) {
		const { id } = input
		if (id.startsWith('pb_')) await this.reconcileBuildUploads()
		const first = this.buildSnapshot(input)
		if (
			!first ||
			!(first.run.active || first.awaitingPublish) ||
			first.outputRevision !== (input.outputRevision ?? 0) ||
			first.events.length ||
			!input.wait
		)
			return first
		await this.waitForBuildChange(id)
		if (id.startsWith('pb_')) await this.reconcileBuildUploads()
		return this.buildSnapshot(input)
	}

	async getWorkflowProjection(input: {
		id: string
	}): Promise<WorkflowProjectionRecord | null> {
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM workflow_projections WHERE id = ? LIMIT 1`,
				input.id,
			)
			.toArray()[0]
		return row ? mapWorkflowProjectionRow(row) : null
	}

	async findWorkflowProjectionByIdempotencyKey(input: {
		idempotencyKey: string
		bindingName?: string | null
	}): Promise<WorkflowProjectionRecord | null> {
		const trimmedKey = input.idempotencyKey.trim()
		if (!trimmedKey) return null
		const bindingName = input.bindingName?.trim() || null
		const row = bindingName
			? this.sql
					.exec<Record<string, SqlStorageValue>>(
						`SELECT *
						FROM workflow_projections
						WHERE idempotency_key = ?
							AND binding_name = ?
							AND COALESCE(status, '') != ?
						ORDER BY created_at DESC
						LIMIT 1`,
						trimmedKey,
						bindingName,
						creatingWorkflowProjectionStatus,
					)
					.toArray()[0]
			: this.sql
					.exec<Record<string, SqlStorageValue>>(
						`SELECT *
						FROM workflow_projections
						WHERE idempotency_key = ?
							AND COALESCE(status, '') != ?
						ORDER BY created_at DESC
						LIMIT 1`,
						trimmedKey,
						creatingWorkflowProjectionStatus,
					)
					.toArray()[0]
		return row ? mapWorkflowProjectionRow(row) : null
	}

	/**
	 * Exact binding + idempotency lookup that includes `creating` rows. Prefer
	 * this over listing/scanning creating projections.
	 */
	async findWorkflowProjectionByBindingIdempotencyKey(input: {
		bindingName: string
		idempotencyKey: string
	}): Promise<WorkflowProjectionRecord | null> {
		const bindingName = input.bindingName.trim()
		const trimmedKey = input.idempotencyKey.trim()
		if (!bindingName || !trimmedKey) return null
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT *
				FROM workflow_projections
				WHERE binding_name = ?
					AND idempotency_key = ?
				ORDER BY created_at DESC
				LIMIT 1`,
				bindingName,
				trimmedKey,
			)
			.toArray()[0]
		return row ? mapWorkflowProjectionRow(row) : null
	}

	async listWorkflowProjections(input: WorkflowProjectionListInput): Promise<{
		projections: Array<WorkflowProjectionRecord>
		nextCursor: string | null
	}> {
		const limit = normalizePageSize(input.limit, runRecordDefaultPageSize)
		const clauses: Array<string> = ['1 = 1']
		const params: Array<SqlStorageValue> = []
		const id = input.id?.trim() || null
		if (id) {
			clauses.push('id = ?')
			params.push(id)
		}
		if (input.status) {
			clauses.push('status = ?')
			params.push(input.status)
		} else {
			const statuses = (input.statuses ?? [])
				.map((value) => value.trim())
				.filter(Boolean)
			if (statuses.length > 0) {
				clauses.push(`status IN (${statuses.map(() => '?').join(', ')})`)
				params.push(...statuses)
			}
		}
		const bindingName = input.bindingName?.trim() || null
		if (bindingName) {
			clauses.push('binding_name = ?')
			params.push(bindingName)
		}
		const packageId = input.packageId?.trim() || null
		if (packageId) {
			clauses.push('package_id = ?')
			params.push(packageId)
		}
		const since = input.since?.trim() || null
		if (since) {
			clauses.push('created_at >= ?')
			params.push(since)
		}
		if (input.cursor) {
			const cursor = decodeCursor(input.cursor)
			if (cursor) {
				clauses.push('(created_at, id) < (?, ?)')
				params.push(cursor.startedAt, cursor.id)
			}
		}
		params.push(limit + 1)
		const rows = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM workflow_projections
				WHERE ${clauses.join(' AND ')}
				ORDER BY created_at DESC, id DESC
				LIMIT ?`,
				...params,
			)
			.toArray()
		const hasMore = rows.length > limit
		const pageRows = hasMore ? rows.slice(0, limit) : rows
		const projections = pageRows.map(mapWorkflowProjectionRow)
		const last = pageRows[pageRows.length - 1]
		const nextCursor =
			hasMore && last
				? encodeCursor({
						startedAt: String(last['created_at']),
						id: String(last['id']),
					})
				: null
		return { projections, nextCursor }
	}

	async countActiveWorkflowProjections(): Promise<{ count: number }> {
		const placeholders = workflowProjectionActiveStatuses
			.map(() => '?')
			.join(', ')
		const row = this.sql
			.exec<{ count: number }>(
				`SELECT COUNT(*) AS count FROM workflow_projections
				WHERE status IN (${placeholders})`,
				...workflowProjectionActiveStatuses,
			)
			.one()
		return {
			count:
				Number(row.count ?? 0) + this.countMcpTaskWorkflowSlots(Date.now()),
		}
	}

	private countMcpTaskWorkflowSlots(now: number, exceptId = '') {
		this.sql.exec(
			'DELETE FROM mcp_task_workflow_slots WHERE expires_at <= ?',
			now,
		)
		return this.sql
			.exec<{ count: number }>(
				'SELECT COUNT(*) AS count FROM mcp_task_workflow_slots WHERE id != ?',
				exceptId,
			)
			.one().count
	}

	async reserveMcpTaskWorkflowSlot(input: { id: string; expiresAt: number }) {
		const now = Date.now()
		this.pruneStaleCreatingWorkflowProjections()
		const taskCount = this.countMcpTaskWorkflowSlots(now, input.id)
		const placeholders = workflowProjectionReservationStatuses
			.map(() => '?')
			.join(', ')
		const workflowCount = this.sql
			.exec<{ count: number }>(
				`SELECT COUNT(*) AS count FROM workflow_projections WHERE status IN (${placeholders})`,
				...workflowProjectionReservationStatuses,
			)
			.one().count
		const inserted =
			input.expiresAt > now &&
			this.sql.exec(
				'INSERT INTO mcp_task_workflow_slots (id, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING',
				input.id,
				input.expiresAt,
			).rowsWritten > 0
		return { countBeforeReservation: taskCount + workflowCount, inserted }
	}

	async releaseMcpTaskWorkflowSlot(input: { id: string }) {
		this.sql.exec('DELETE FROM mcp_task_workflow_slots WHERE id = ?', input.id)
	}

	private packagePublishProjections(
		scope: PackagePublishProjectionScope,
		statuses: ReadonlyArray<string>,
	): Array<WorkflowProjectionRecord> {
		return this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM workflow_projections
				WHERE binding_name = ? AND source_type = 'inline' AND enqueued_commit = ?
					AND ((package_id = ? AND source_id = ?) OR (package_id IS NULL AND source_id IS NULL))
					AND status IN (${statuses.map(() => '?').join(', ')})
				ORDER BY created_at DESC, id DESC`,
				scope.bindingName,
				scope.commit,
				scope.packageId,
				scope.sourceId,
				...statuses,
			)
			.toArray()
			.map(mapWorkflowProjectionRow)
			.filter((row) => matchesPackagePublishProjection(row, scope))
	}

	async findCompetingPackagePublishes(
		input: PackagePublishCompetitionScope,
	): Promise<Array<WorkflowProjectionRecord>> {
		this.pruneStaleCreatingWorkflowProjections()
		const current = await this.getWorkflowProjection({ id: input.runId })
		return this.packagePublishProjections(
			input,
			input.completedOnly
				? ['complete']
				: [...workflowProjectionActiveStatuses, 'complete'],
		).filter(
			(row) =>
				row.id !== input.runId &&
				(row.status !== 'complete' ||
					(current && row.completedAt && row.completedAt >= current.createdAt)),
		)
	}

	/**
	 * Atomically prune stale creating rows, count entitlement-occupying
	 * projections (active + creating, excluding this id), and insert-only
	 * claim a `creating` reservation. Never overwrites queued/running/terminal
	 * state. Returns the count *before* this reservation for
	 * assertWithinEntitlement getCurrent.
	 */
	async reserveWorkflowProjectionSlot(
		input: WorkflowProjectionUpsertInput,
		skipActivePackagePublish?: boolean,
	): Promise<WorkflowProjectionReserveResult> {
		const now = new Date().toISOString()
		const creatingCutoff = this.pruneStaleCreatingWorkflowProjections()

		const existing = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM workflow_projections WHERE id = ? LIMIT 1`,
				input.id,
			)
			.toArray()[0]
		const existingStatus =
			existing && typeof existing['status'] === 'string'
				? String(existing['status'])
				: null

		const reservationPlaceholders = workflowProjectionReservationStatuses
			.map(() => '?')
			.join(', ')
		const countRow = this.sql
			.exec<{ count: number }>(
				`SELECT COUNT(*) AS count FROM workflow_projections
				WHERE status IN (${reservationPlaceholders})
					AND (status != ? OR updated_at >= ?)
					AND id != ?`,
				...workflowProjectionReservationStatuses,
				creatingWorkflowProjectionStatus,
				creatingCutoff,
				input.id,
			)
			.one()
		const countBeforeReservation =
			(Number(countRow.count ?? 0) || 0) +
			this.countMcpTaskWorkflowSlots(Date.now())
		if (
			skipActivePackagePublish &&
			input.packageId &&
			input.sourceId &&
			input.enqueuedCommit
		) {
			const activePublish = this.packagePublishProjections(
				{
					bindingName: input.bindingName,
					packageId: input.packageId,
					sourceId: input.sourceId,
					commit: input.enqueuedCommit,
				},
				workflowProjectionReservationStatuses,
			).find(
				(row) =>
					row.status !== creatingWorkflowProjectionStatus ||
					row.updatedAt >= creatingCutoff,
			)
			if (activePublish) {
				return {
					countBeforeReservation,
					reserved: false,
					inserted: false,
					projection: activePublish,
					skippedActivePublish: true,
				}
			}
		}

		// Insert-only / creating-refresh: never clobber queued/running/terminal.
		if (
			existing != null &&
			existingStatus != null &&
			existingStatus !== creatingWorkflowProjectionStatus
		) {
			return {
				countBeforeReservation,
				reserved: false,
				inserted: false,
				projection: mapWorkflowProjectionRow(existing),
			}
		}

		const createdAt =
			input.createdAt?.trim() ||
			(existing ? String(existing['created_at']) : now)
		const updatedAt = input.updatedAt?.trim() || now
		const inserted = existing == null
		this.sql.exec(
			`INSERT INTO workflow_projections (
				id, binding_name, source_type, package_id, kody_id, source_id,
				workflow_name, export_name, idempotency_key, run_at, plan_date,
				status, created_at, updated_at, completed_at, last_error,
				enqueued_commit, source_revision,is_package_build
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				updated_at = excluded.updated_at
			WHERE COALESCE(workflow_projections.status, '') = ?`,
			input.id,
			input.bindingName,
			input.sourceType,
			input.packageId ?? null,
			input.kodyId ?? null,
			input.sourceId ?? null,
			input.workflowName,
			input.exportName ?? null,
			input.idempotencyKey,
			input.runAt,
			input.planDate ?? null,
			creatingWorkflowProjectionStatus,
			createdAt,
			updatedAt,
			input.enqueuedCommit ?? null,
			input.sourceRevision ?? null,
			input.isPackageBuild == null ? null : Number(input.isPackageBuild),
			creatingWorkflowProjectionStatus,
		)
		if (input.isPackageBuild) this.notifyBuildListeners(input.id, true)
		// Re-read: ON CONFLICT may no-op when status is not `creating` (e.g.
		// null), and for existing creating rows only `updated_at` changes —
		// so the persisted row is the source of truth, not `input`.
		const projection = await this.getWorkflowProjection({ id: input.id })
		if (!projection) {
			throw new Error(
				`Workflow projection "${input.id}" disappeared after reservation.`,
			)
		}
		this.retentionIdleConfirmed = false
		await this.ensureRetentionAlarm()
		return {
			countBeforeReservation,
			reserved: projection.status === creatingWorkflowProjectionStatus,
			inserted,
			projection,
		}
	}

	async deleteWorkflowProjectionIfCreating(input: {
		id: string
	}): Promise<{ deleted: boolean }> {
		const deleted = this.sql.exec(
			`DELETE FROM workflow_projections
			WHERE id = ? AND COALESCE(status, '') = ?`,
			input.id,
			creatingWorkflowProjectionStatus,
		).rowsWritten
		if (deleted > 0) this.notifyBuildListeners(input.id, true)
		return { deleted: deleted > 0 }
	}

	async upsertJobRunObservability(
		input: JobRunObservabilityUpsertInput,
	): Promise<JobRunObservabilityRecord> {
		return this.writeJobRunObservabilityOutcome(input, 'slot')
	}

	async deleteJobRunObservability(input: {
		jobId: string
		expectedUpdatedAt?: string
		expectedRunCount?: number
	}): Promise<{ deleted: boolean }> {
		const jobId = input.jobId.trim()
		if (!jobId) return { deleted: false }
		const conditions = ['job_id = ?']
		const params: Array<string | number> = [jobId]
		if (input.expectedUpdatedAt !== undefined) {
			conditions.push('updated_at = ?')
			params.push(input.expectedUpdatedAt)
		}
		if (input.expectedRunCount !== undefined) {
			conditions.push('run_count = ?')
			params.push(input.expectedRunCount)
		}
		const deleted = this.sql.exec(
			`DELETE FROM job_run_observability WHERE ${conditions.join(' AND ')}`,
			...params,
		).rowsWritten
		return { deleted: deleted > 0 }
	}

	/**
	 * Content-free admin-insights point-read. Workflow statuses, job outcome
	 * counts, and activation milestone timestamps/ids needed for aggregate
	 * reporting — never names, errors, logs, or user content.
	 */
	async getAdminInsightsSnapshot(): Promise<RunLogAdminInsightsSnapshot> {
		const workflowRows = this.sql
			.exec<{ status: string; n: number }>(
				`SELECT COALESCE(NULLIF(TRIM(status), ''), 'unknown') AS status,
					COUNT(*) AS n
				FROM workflow_projections
				GROUP BY COALESCE(NULLIF(TRIM(status), ''), 'unknown')
				ORDER BY n DESC, status ASC`,
			)
			.toArray()
		const milestones = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM activation_milestones ORDER BY milestone ASC`,
			)
			.toArray()
			.map(mapActivationMilestoneRow)
		const jobRunCounts = this.sql
			.exec<{ error: number; success: number }>(
				`SELECT
					COALESCE(SUM(success_count), 0) AS success,
					COALESCE(SUM(error_count), 0) AS error
				FROM job_run_observability`,
			)
			.one()
		return {
			workflowStatusCounts: workflowRows.map((row) => ({
				status: String(row.status),
				count: Number(row.n) || 0,
			})),
			activationMilestones: milestones.map((row) => ({
				milestone: row.milestone,
				reachedAt: row.reachedAt,
				packageId: row.packageId,
			})),
			jobRunCounts: {
				success: Number(jobRunCounts.success) || 0,
				error: Number(jobRunCounts.error) || 0,
			},
		}
	}

	/**
	 * Content-free failed-run counts per package in `[since, until)`:
	 * header-only placement refusals for every package, and all failed runs
	 * for `packageIds`. Classifies `error_message` here so no message leaves.
	 */
	async summarizePackageFailures(
		input: RunLogPackageFailureSummaryInput,
	): Promise<RunLogPackageFailureSummary> {
		type CountRow = {
			package_id: string | null
			n: number
			first_at: string | null
			last_at: string | null
		}
		const toCounts = (row: CountRow): RunLogFailureCounts => ({
			count: Number(row.n) || 0,
			firstAt: row.first_at,
			lastAt: row.last_at,
		})
		const refusalMatch = headerOnlyPlacementRefusalMarkers
			.map(() => 'instr(error_message, ?) > 0')
			.join(' OR ')
		const refusalRows = this.sql
			.exec<CountRow>(
				`SELECT package_id, COUNT(*) AS n,
					MIN(started_at) AS first_at, MAX(started_at) AS last_at
				FROM runs
				WHERE status = 'error'
					AND started_at >= ? AND started_at < ?
					AND error_message IS NOT NULL
					AND (${refusalMatch})
				GROUP BY package_id`,
				input.since,
				input.until,
				...headerOnlyPlacementRefusalMarkers,
			)
			.toArray()
		const packageIds = [...new Set(input.packageIds)]
		const failedRows =
			packageIds.length === 0
				? []
				: this.sql
						.exec<CountRow>(
							`SELECT package_id, COUNT(*) AS n,
								MIN(started_at) AS first_at, MAX(started_at) AS last_at
							FROM runs
							WHERE status = 'error'
								AND started_at >= ? AND started_at < ?
								AND package_id IN (${packageIds.map(() => '?').join(', ')})
							GROUP BY package_id`,
							input.since,
							input.until,
							...packageIds,
						)
						.toArray()
		const rows = new Map<string | null, RunLogPackageFailureSummaryRow>()
		const rowFor = (packageId: string | null) => {
			const existing = rows.get(packageId)
			if (existing) return existing
			const created: RunLogPackageFailureSummaryRow = {
				packageId,
				placementRefusals: { ...emptyRunLogFailureCounts },
				failedRuns:
					packageId != null && packageIds.includes(packageId)
						? { ...emptyRunLogFailureCounts }
						: null,
			}
			rows.set(packageId, created)
			return created
		}
		for (const row of refusalRows) {
			rowFor(row.package_id).placementRefusals = toCounts(row)
		}
		for (const row of failedRows) {
			rowFor(row.package_id).failedRuns = toCounts(row)
		}
		return { packages: [...rows.values()] }
	}

	/**
	 * Per-statement SqlStorageCursor.rowsRead / rowsWritten since stats were
	 * initialized or last reset (including `clearAll()`), highest rows read
	 * first. In-isolate only; `run_log_sql_rows` is partial history (top ten
	 * statements per flushed window; the final window may remain unflushed).
	 */
	async getSqlBillingStats(): Promise<RunLogSqlBillingStats> {
		return {
			databaseSize: this.ctx.storage.sql.databaseSize,
			...this.sqlStats.snapshot(),
		}
	}

	/**
	 * Content-free schema + SQL-plan snapshot for cost diagnosis. Counts and
	 * planner text only — never run rows, logs, or other user-authored values.
	 * Uses raw `ctx.storage.sql.exec` so these one-off scans skip the wrapped
	 * `sql` and do not increment per-statement counters or platform rows-read.
	 * First RPC on a never-used account initializes the same empty schema as
	 * any other RunLog read.
	 */
	async inspectSqlBilling(): Promise<RunLogSqlBillingInspection> {
		const billing = await this.getSqlBillingStats()
		const runLogsIndexes = this.ctx.storage.sql
			.exec<Record<string, SqlStorageValue>>(`PRAGMA index_list('run_logs')`)
			.toArray()
			.map(mapSqlIndexInfo)
		const runLogsColumns = this.ctx.storage.sql
			.exec<Record<string, SqlStorageValue>>(`PRAGMA table_info('run_logs')`)
			.toArray()
			.map(mapSqlColumnInfo)
		const tableCounts = {
			runs: this.countTableRows('runs'),
			runLogs: this.countTableRows('run_logs'),
			packageInvocationLedger: this.countTableRows('package_invocation_ledger'),
			workflowProjections: this.countTableRows('workflow_projections'),
			runDayCounts: this.countTableRows('run_day_counts'),
		}
		const runCountMeta = this.getMeta(metaRunCountKey)
		const runCountActual = tableCounts.runs
		return {
			schemaVersion: this.getMeta(metaSchemaVersionKey),
			billing,
			runLogsIndexes,
			runLogsColumns,
			tableCounts,
			runCount: {
				meta: runCountMeta,
				actual: runCountActual,
				matches: runCountMeta != null && runCountMeta === runCountActual,
			},
			explainRunLogsDeleteByRunId: this.explainQueryPlan(
				`DELETE FROM run_logs WHERE run_id = ?`,
				sqlBillingExplainProbeRunId,
			),
			explainRunLogsSelectByRunId: this.explainQueryPlan(
				`SELECT * FROM run_logs WHERE run_id = ? ORDER BY sequence ASC`,
				sqlBillingExplainProbeRunId,
			),
		}
	}

	private countTableRows(
		table: keyof typeof sqlBillingCountableTables,
	): number {
		const name = sqlBillingCountableTables[table]
		const row = this.ctx.storage.sql
			.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${name}`)
			.one()
		return Number(row.n ?? 0) || 0
	}

	private explainQueryPlan(
		query: string,
		...bindings: Array<SqlStorageValue>
	): Array<RunLogSqlExplainStep> {
		return this.ctx.storage.sql
			.exec<Record<string, SqlStorageValue>>(
				`EXPLAIN QUERY PLAN ${query}`,
				...bindings,
			)
			.toArray()
			.map(mapSqlExplainStep)
	}

	private getJobRunObservabilitySync(
		jobId: string,
	): JobRunObservabilityRecord | null {
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM job_run_observability WHERE job_id = ? LIMIT 1`,
				jobId,
			)
			.toArray()[0]
		return row ? mapJobRunObservabilityRow(row) : null
	}

	async getJobRunObservability(input: {
		jobId: string
	}): Promise<JobRunObservabilityRecord | null> {
		return this.getJobRunObservabilitySync(input.jobId)
	}

	async getJobRunObservabilityBatch(input: {
		jobIds: Array<string>
	}): Promise<Array<JobRunObservabilityRecord>> {
		const ids = [
			...new Set(
				input.jobIds.map((id) => id.trim()).filter((id) => id.length > 0),
			),
		]
		if (ids.length === 0) return []
		const placeholders = ids.map(() => '?').join(', ')
		return this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM job_run_observability
				WHERE job_id IN (${placeholders})
				ORDER BY job_id ASC`,
				...ids,
			)
			.toArray()
			.map(mapJobRunObservabilityRow)
	}

	async listPackageRunSuccesses(): Promise<Array<PackageRunSuccessRecord>> {
		return this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM package_run_successes ORDER BY package_id ASC`,
			)
			.toArray()
			.map(mapPackageRunSuccessRow)
	}

	async listActivationMilestones(): Promise<Array<ActivationMilestoneRecord>> {
		return this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM activation_milestones ORDER BY milestone ASC`,
			)
			.toArray()
			.map(mapActivationMilestoneRow)
	}

	/** Guest merge: page every run (with its log lines) out of this owner. */
	async countRunHistory(): Promise<number> {
		const row = this.sql
			.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM runs`)
			.one()
		return Number(row.n ?? 0) || 0
	}

	async exportRunHistoryPage(input: {
		afterId: string | null
		limit: number
	}): Promise<RunHistoryTransferPage> {
		const limit = Math.max(1, Math.min(Math.floor(input.limit), 50))
		const runs = this.sql
			.exec(
				`SELECT * FROM runs WHERE id > ? ORDER BY id LIMIT ?`,
				input.afterId ?? '',
				limit,
			)
			.toArray() as Array<RunHistoryTransferRow>
		const ids = runs.map((row) => String(row.id))
		const logs =
			ids.length > 0
				? (this.sql
						.exec(
							`SELECT * FROM run_logs WHERE run_id IN (${ids.map(() => '?').join(', ')})`,
							...ids,
						)
						.toArray() as Array<RunHistoryTransferRow>)
				: []
		return {
			runs,
			logs,
			nextAfterId: runs.length === limit ? (ids.at(-1) ?? null) : null,
		}
	}

	/** Guest merge: copy runs exported from another owner; existing ids win. */
	async importRunHistory(input: {
		runs: Array<RunHistoryTransferRow>
		logs: Array<RunHistoryTransferRow>
	}): Promise<{ imported: number }> {
		let imported = 0
		for (const [table, rows] of [
			['runs', input.runs],
			['run_logs', input.logs],
		] as const) {
			const known = new Set(
				this.sql
					.exec(`PRAGMA table_info(${table})`)
					.toArray()
					.map((column) => String(column.name)),
			)
			for (const row of rows) {
				const columns = Object.keys(row).filter((key) => known.has(key))
				if (columns.length === 0) continue
				const cursor = this.sql.exec(
					`INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
					...columns.map((key) => row[key] ?? null),
				)
				if (table !== 'runs' || cursor.rowsWritten === 0) continue
				imported += 1
				// The exported marker belongs to the source owner's aggregate.
				const runId = String(row['id'])
				this.sql.exec(
					`UPDATE runs SET counted_location = NULL, counted_execution = NULL, live_dashboard = 0 WHERE id = ?`,
					runId,
				)
				this.syncRunLocationCount(runId)
				syncExecutionCount(this.sql, runId)
			}
		}
		if (imported > 0) {
			// Imported rows can be older than the armed deadline.
			this.retentionAlarmArmed = false
			this.retentionIdleConfirmed = false
			await this.ensureRetentionAlarm()
		}
		return { imported }
	}

	async countRetainedPackageVersionRuns(input: {
		sourceId: string
		commit: string
		since: string
		until: string
	}): Promise<{ jobRuns: number; appRequests: number }> {
		const [row] = this.ctx.storage.sql
			.exec<{ job_runs: number; app_requests: number }>(
				`SELECT COUNT(CASE WHEN surface = 'job' THEN 1 END) AS job_runs,
				COUNT(CASE WHEN surface = 'app_fetch' THEN 1 END) AS app_requests
			FROM runs
			WHERE started_at >= ? AND started_at < ?
				AND source_id = ? AND published_commit = ?
				AND surface IN ('job', 'app_fetch')`,
				input.since,
				input.until,
				input.sourceId,
				input.commit,
			)
			.toArray()
		return { jobRuns: row?.job_runs ?? 0, appRequests: row?.app_requests ?? 0 }
	}

	async listRuns(input: ListRunsInput): Promise<RunRecordPage> {
		const limit = normalizePageSize(input.limit, runRecordDefaultPageSize)
		const clauses: Array<string> = ['1 = 1']
		const params: Array<SqlStorageValue> = []
		if (!input.includeChildRuns) clauses.push('r.parent_run_id IS NULL')
		if (input.surface) {
			clauses.push('r.surface = ?')
			params.push(input.surface)
		}
		if (input.status) {
			clauses.push('r.status = ?')
			params.push(input.status)
		}
		if (input.packageId) {
			clauses.push('r.package_id = ?')
			params.push(input.packageId)
		}
		if (input.jobId) {
			clauses.push('r.job_id = ?')
			params.push(input.jobId)
		}
		if (input.workflowId) {
			clauses.push('r.workflow_id = ?')
			params.push(input.workflowId)
		}
		if (input.name) {
			clauses.push('r.name = ?')
			params.push(input.name)
		}
		if (input.startedByUserId) {
			clauses.push('r.started_by_user_id = ?')
			params.push(input.startedByUserId)
		}
		if (input.executionContextId) {
			clauses.push("json_extract(r.metadata_json, '$.executionContext.id') = ?")
			params.push(input.executionContextId)
		}
		if (input.ranOn) {
			// Mirrors runLocationFromMetadata: local stamp, then a context that
			// ran it, else Kody cloud (including fallbacks).
			const notLocal =
				"COALESCE(json_extract(r.metadata_json, '$.ranOn.kind'), '') != 'local'"
			const contextId = "json_extract(r.metadata_json, '$.executionContext.id')"
			const ranOnContext = `(${contextId} IS NOT NULL AND ${contextId} != 'cloud'
				AND COALESCE(json_extract(r.metadata_json, '$.executionContext.fellBackToCloud'), 0) != 1)`
			if (input.ranOn === 'local') {
				clauses.push(`NOT (${notLocal})`)
			} else if (input.ranOn === 'cloud') {
				clauses.push(`${notLocal} AND NOT ${ranOnContext}`)
			} else {
				clauses.push(`${notLocal} AND ${ranOnContext} AND ${contextId} = ?`)
				params.push(input.ranOn)
			}
		}
		if (input.since) {
			clauses.push('r.started_at >= ?')
			params.push(input.since)
		}
		if (input.until) {
			clauses.push('r.started_at < ?')
			params.push(input.until)
		}
		const errorTriage = input.errorTriage ?? null
		if (errorTriage === 'open') {
			// Hide ignored/resolved noise; successes and running rows have NULL
			// triage and remain visible.
			clauses.push('r.error_triage IS NULL')
		} else if (errorTriage === 'ignored') {
			clauses.push(`r.error_triage = 'ignored'`)
		} else if (errorTriage === 'resolved') {
			clauses.push(`r.error_triage = 'resolved'`)
		} else if (errorTriage === 'all' || errorTriage == null) {
			// No triage filter.
		} else {
			const exhaustive: never = errorTriage
			throw new Error(`Unhandled error triage filter: ${String(exhaustive)}`)
		}
		if (input.cursor) {
			const cursor = decodeCursor(input.cursor)
			if (cursor) {
				clauses.push('(r.started_at, r.id) < (?, ?)')
				params.push(cursor.startedAt, cursor.id)
			}
		}
		params.push(limit + 1)
		const rows = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT r.*
			FROM runs r
			WHERE ${clauses.join(' AND ')}
			ORDER BY r.started_at DESC, r.id DESC
			LIMIT ?`,
				...params,
			)
			.toArray()
		const hasMore = rows.length > limit
		const pageRows = hasMore ? rows.slice(0, limit) : rows
		const runs = pageRows
			.map((row) =>
				this.healStaleRunningRecord(
					mapRunRow(row, Number(row['log_count'] ?? 0) || 0),
				),
			)
			.filter((run) => this.runMatchesListFilters(run, input))
		const last = pageRows[pageRows.length - 1]
		const nextCursor =
			hasMore && last
				? encodeCursor({
						startedAt: String(last['started_at']),
						id: String(last['id']),
					})
				: null
		return { runs, nextCursor }
	}

	async getRun(input: {
		runId: string
	}): Promise<{ run: RunRecord; logs: Array<RunRecordLog> } | null> {
		const row = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT r.*
			FROM runs r
			WHERE r.id = ?
			LIMIT 1`,
				input.runId,
			)
			.toArray()[0]
		if (!row) return null
		const run = this.healStaleRunningRecord(
			mapRunRow(row, Number(row['log_count'] ?? 0) || 0),
		)
		const logs = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT * FROM run_logs WHERE run_id = ? ORDER BY sequence ASC`,
				input.runId,
			)
			.toArray()
			.map(mapLogRow)
		return {
			run,
			logs,
		}
	}

	/**
	 * Make every still-`running` row of one durable workflow instance terminal.
	 * A step attempt whose isolate was killed (CPU or memory limit, eviction)
	 * never reaches its finish write, so the next attempt, or the workflow's
	 * own terminal transition, closes those rows here with the given reason.
	 */
	async interruptRunningWorkflowRuns(input: {
		workflowId: string
		excludeRunId?: string | null
		errorName: string
		errorMessage: string
		errorTriage: RunErrorTriage | null
		triageNote: string | null
		triagedBy: string | null
	}): Promise<Array<RunRecord>> {
		const workflowId = input.workflowId.trim()
		if (!workflowId) return []
		const rows = this.sql
			.exec<{
				id: string
				started_at: string
				idempotency_key: string | null
			}>(
				`SELECT id, started_at, idempotency_key FROM runs
			WHERE workflow_id = ? AND surface = 'workflow' AND status = 'running'
			LIMIT ?`,
				workflowId,
				maxStaleRunningReconcilesPerPass,
			)
			.toArray()
		const finishedAt = new Date().toISOString()
		const ids: Array<string> = []
		for (const row of rows) {
			if (input.excludeRunId && row.id === input.excludeRunId) continue
			this.markRunningInterrupted({
				id: row.id,
				surface: 'workflow',
				idempotencyKey: row.idempotency_key,
				startedAt: row.started_at,
				finishedAt,
				reason: {
					errorName: input.errorName,
					errorMessage: input.errorMessage,
					errorTriage: input.errorTriage,
					triageNote: input.triageNote,
					triagedBy: input.triagedBy,
				},
			})
			ids.push(row.id)
		}
		if (ids.length === 0) return []
		await this.ensureRetentionAlarm()
		const placeholders = ids.map(() => '?').join(', ')
		return this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT r.* FROM runs r WHERE r.id IN (${placeholders})`,
				...ids,
			)
			.toArray()
			.map((row) => mapRunRow(row, Number(row['log_count'] ?? 0) || 0))
	}

	/** Durable lifetime and time-bucketed execution totals (survives run retention). */
	async executionCounts(
		input: ExecutionCountsQuery = {},
	): Promise<ExecutionCountsResult> {
		const metaSince = this.getMeta(metaExecutionCountsSinceKey)
		const countsSince = metaSince != null ? metaIntToUtcDay(metaSince) : null
		return queryExecutionCounts(this.sql, input, countsSince)
	}

	/** Content-free execution counts slice for the platform-wide admin snapshot. */
	async platformExecutionCountsSlice(input: {
		sinceDay: string
		sinceMonthDay: string
	}): Promise<PlatformOrgExecutionCountsSlice> {
		return readExecutionCountsForPlatformSnapshot(this.sql, input)
	}

	/** Rows of the "Where runs happened" aggregate for a UTC day window. */
	async locationDayCounts(input: {
		since: string
		until: string
	}): Promise<Array<RunLocationDayCount>> {
		return this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT ran_on, status, fallback_from, fallback_reason,
					MAX(name) AS name, SUM(count) AS count
				FROM run_location_day_counts
				WHERE day >= ? AND day <= ?
				GROUP BY ran_on, status, fallback_from, fallback_reason
				ORDER BY ran_on, status, fallback_from, fallback_reason`,
				input.since.slice(0, 10),
				input.until.slice(0, 10),
			)
			.toArray()
			.map((row) => ({
				ranOn: String(row.ran_on),
				status: row.status === 'success' ? 'success' : 'error',
				fallbackFrom: String(row.fallback_from ?? ''),
				fallbackReason: String(row.fallback_reason ?? ''),
				name: String(row.name ?? ''),
				count: Number(row.count ?? 0) || 0,
			}))
	}

	async dashboardBuckets(input: { since: string; until: string }): Promise<{
		buckets: Array<WorkspaceRunBucket>
		countsSince: string | null
	}> {
		const sinceDay = input.since.slice(0, 10)
		const untilDay = input.until.slice(0, 10)
		// Warm migration floor only (null for fresh DOs). Not MIN(day): a legacy
		// running finish must not pull the displayed boundary before no-backfill.
		// Permanent: stored data or clients from before this change still exist.
		const countsSince = this.runDayCountsCoverageSince()
		const lowerDay =
			countsSince != null && countsSince > sinceDay ? countsSince : sinceDay
		const buckets = this.sql
			.exec<WorkspaceRunBucket>(
				`WITH buckets AS (
				SELECT day, surface, status, count FROM run_day_counts
				WHERE day BETWEEN ?1 AND ?2 AND count > 0
				UNION ALL
				SELECT MAX(substr(started_at, 1, 10), ?3), surface, status, 1
				FROM runs WHERE status = 'running' AND live_dashboard = 1
					AND surface != 'export' AND COALESCE(parent_run_id, '') = ''
			)
			SELECT day, surface, status, SUM(count) AS count FROM buckets
			WHERE day BETWEEN ?1 AND ?2
			GROUP BY day, surface, status
			ORDER BY day, surface, status`,
				lowerDay,
				untilDay,
				countsSince ?? '',
			)
			.toArray()
			.map((row) => ({
				day: String(row.day),
				surface: (isRunSurface(String(row.surface))
					? String(row.surface)
					: 'execute') as WorkspaceRunBucket['surface'],
				status: (runState.is(row.status)
					? row.status
					: 'error') as WorkspaceRunBucket['status'],
				count: Number(row.count ?? 0) || 0,
			}))
		return { buckets, countsSince }
	}

	async summarize(input: {
		since: string
		includeChildRuns?: boolean
	}): Promise<RunRecordSummary> {
		const since = input.since
		const cacheKey = `${this.summarizeCacheKey(since)}:${input.includeChildRuns === true}`
		if (this.summarizeMemo?.cacheKey === cacheKey) {
			return { ...this.summarizeMemo.summary, since }
		}
		const bySurfaceRows = this.sql
			.exec<{
				surface: string
				total: number
				errors: number
				ignored: number
				resolved: number
				running: number
			}>(
				`SELECT
				surface,
				COUNT(*) AS total,
				SUM(CASE
					WHEN status = 'error' AND error_triage IS NULL THEN 1
					ELSE 0
				END) AS errors,
				SUM(CASE WHEN error_triage = 'ignored' THEN 1 ELSE 0 END) AS ignored,
				SUM(CASE WHEN error_triage = 'resolved' THEN 1 ELSE 0 END) AS resolved,
				SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running
			FROM runs
			WHERE started_at >= ?
				${input.includeChildRuns ? '' : 'AND parent_run_id IS NULL'}
			GROUP BY surface
			ORDER BY surface ASC`,
				since,
			)
			.toArray()
		let total = 0
		let errors = 0
		let ignored = 0
		let resolved = 0
		let running = 0
		const bySurface = bySurfaceRows.map((row) => {
			const surfaceTotal = Number(row.total ?? 0) || 0
			const surfaceErrors = Number(row.errors ?? 0) || 0
			total += surfaceTotal
			errors += surfaceErrors
			ignored += Number(row.ignored ?? 0) || 0
			resolved += Number(row.resolved ?? 0) || 0
			running += Number(row.running ?? 0) || 0
			return {
				surface: (isRunSurface(row.surface)
					? row.surface
					: 'execute') as RunSurface,
				total: surfaceTotal,
				errors: surfaceErrors,
			}
		})
		const summary: RunRecordSummary = {
			since,
			total,
			errors,
			ignored,
			resolved,
			running,
			bySurface,
		}
		this.summarizeMemo = { cacheKey, summary }
		return summary
	}

	/**
	 * Soft-triage a retained error run. Does not delete or rewrite error
	 * details. Only `status = 'error'` rows accept ignored/resolved; reopen
	 * (`errorTriage: null`) clears triage on any retained row that has it.
	 * Returns a result object instead of throwing so RPC callers can map
	 * caller errors without uncaught DO promise rejections.
	 */
	async updateRunErrorTriage(
		input: UpdateRunErrorTriageInput,
	): Promise<UpdateRunErrorTriageResult> {
		const existing = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT r.*
			FROM runs r
			WHERE r.id = ?
			LIMIT 1`,
				input.runId,
			)
			.toArray()[0]
		if (!existing) return { ok: false, reason: 'not_found' }

		const current = mapRunRow(existing, Number(existing['log_count'] ?? 0) || 0)
		const nextTriage = input.errorTriage
		if (nextTriage != null && current.status !== 'error') {
			return {
				ok: false,
				reason: 'not_error',
				status: current.status,
				runId: input.runId,
			}
		}

		const now = new Date().toISOString()
		let triageNote: string | null
		let triagedAt: string | null
		let triagedBy: string | null
		if (nextTriage == null) {
			triageNote = null
			triagedAt = null
			triagedBy = null
		} else {
			if (input.preserveTriageNote) {
				triageNote = current.triageNote
			} else if (input.triageNote == null) {
				triageNote = null
			} else {
				const trimmed = input.triageNote.trim()
				triageNote =
					trimmed.length === 0
						? null
						: trimmed.slice(0, runErrorTriageMaxNoteLength)
			}
			triagedAt = now
			triagedBy = input.triagedBy.trim() || null
		}

		this.sql.exec(
			`UPDATE runs
			SET error_triage = ?,
				triage_note = ?,
				triaged_at = ?,
				triaged_by = ?,
				updated_at = ?
			WHERE id = ?`,
			nextTriage,
			triageNote,
			triagedAt,
			triagedBy,
			now,
			input.runId,
		)
		this.invalidateReadMemos()

		const updated = this.sql
			.exec<Record<string, SqlStorageValue>>(
				`SELECT r.*
			FROM runs r
			WHERE r.id = ?
			LIMIT 1`,
				input.runId,
			)
			.toArray()[0]
		if (!updated) return { ok: false, reason: 'not_found' }
		return {
			ok: true,
			run: mapRunRow(updated, Number(updated['log_count'] ?? 0) || 0),
		}
	}

	/**
	 * Bounded soft triage for explicit run ids or an exact-match filter. The
	 * caller validates that one selector is present; this layer still forces
	 * status=error so successes can never be triaged accidentally.
	 */
	async bulkUpdateRunErrorTriage(
		input: BulkUpdateRunErrorTriageInput,
	): Promise<BulkUpdateRunErrorTriageResult> {
		const limit = normalizePageSize(input.limit, runRecordMaxPageSize)
		const clauses = [`status = 'error'`]
		const params: Array<SqlStorageValue> = []
		const redactedFilters: Array<{
			column: 'error_name' | 'error_message'
			value: string
		}> = []
		function addErrorFilter(
			column: 'error_name' | 'error_message',
			filter: string | null | undefined,
		) {
			if (!filter) return
			const value = redactGuestClaimLinks(filter)
			if (/\/claim\/\[REDACTED\]/i.test(value)) {
				redactedFilters.push({ column, value })
				clauses.push(`instr(lower(${column}), '/claim/') > 0`)
			} else {
				clauses.push(`${column} = ?`)
				params.push(value)
			}
		}
		// Reopening already-open rows is a no-op and must not inflate matched or
		// updated counts, regardless of selector type.
		if (input.errorTriage == null) {
			clauses.push('error_triage IS NOT NULL')
		}
		const runIds = (input.runIds ?? [])
			.map((id) => id.trim())
			.filter(Boolean)
			.slice(0, runRecordMaxPageSize)
		if (runIds.length > 0) {
			clauses.push(`id IN (${runIds.map(() => '?').join(', ')})`)
			params.push(...runIds)
		} else {
			const filter = input.filter
			if (!filter) {
				return { matchedRunIds: [], updatedCount: 0, hasMore: false }
			}
			if (filter.surface) {
				clauses.push('surface = ?')
				params.push(filter.surface)
			}
			if (filter.packageId) {
				clauses.push('package_id = ?')
				params.push(filter.packageId)
			}
			if (filter.jobId) {
				clauses.push('job_id = ?')
				params.push(filter.jobId)
			}
			if (filter.name) {
				clauses.push('name = ?')
				params.push(filter.name)
			}
			addErrorFilter('error_name', filter.errorName)
			addErrorFilter('error_message', filter.errorMessage)
			const filterTriage =
				filter.errorTriage ??
				(input.errorTriage == null ? null : ('open' as const))
			if (filterTriage === 'open') {
				clauses.push('error_triage IS NULL')
			} else if (filterTriage === 'ignored') {
				clauses.push(`error_triage = 'ignored'`)
			} else if (filterTriage === 'resolved') {
				clauses.push(`error_triage = 'resolved'`)
			} else if (filterTriage === 'all' || filterTriage == null) {
				// No triage filter.
			} else {
				const exhaustive: never = filterTriage
				throw new Error(
					`Unhandled bulk error triage filter: ${String(exhaustive)}`,
				)
			}
		}

		const rows = this.sql.exec<{
			id: string
			error_name: string | null
			error_message: string | null
		}>(
			`SELECT id, error_name, error_message FROM runs
				WHERE ${clauses.join(' AND ')}
				ORDER BY started_at DESC, id DESC
				${redactedFilters.length === 0 ? `LIMIT ${limit + 1}` : ''}`,
			...params,
		)
		const matchedRunIds: Array<string> = []
		for (const row of rows) {
			if (
				redactedFilters.some(({ column, value }) => {
					const stored = row[column]
					return stored == null || redactGuestClaimLinks(stored) !== value
				})
			)
				continue
			matchedRunIds.push(row.id)
			if (matchedRunIds.length > limit) break
		}
		const hasMore = matchedRunIds.length > limit
		if (hasMore) matchedRunIds.pop()
		if (input.dryRun || matchedRunIds.length === 0) {
			return { matchedRunIds, updatedCount: 0, hasMore }
		}

		const now = new Date().toISOString()
		this.ctx.storage.transactionSync(() => {
			if (input.errorTriage == null) {
				for (const runIdChunk of chunkArray(
					matchedRunIds,
					maxD1BoundParameters - 1,
				)) {
					const placeholders = runIdChunk.map(() => '?').join(', ')
					this.sql.exec(
						`UPDATE runs
						SET error_triage = NULL,
							triage_note = NULL,
							triaged_at = NULL,
							triaged_by = NULL,
							updated_at = ?
						WHERE id IN (${placeholders}) AND status = 'error'`,
						now,
						...runIdChunk,
					)
				}
			} else {
				const triageNote =
					input.triageNote == null
						? null
						: input.triageNote.trim().slice(0, runErrorTriageMaxNoteLength) ||
							null
				for (const runIdChunk of chunkArray(
					matchedRunIds,
					maxD1BoundParameters - 6,
				)) {
					const placeholders = runIdChunk.map(() => '?').join(', ')
					this.sql.exec(
						`UPDATE runs
						SET error_triage = ?,
							triage_note = CASE WHEN ? = 1 THEN triage_note ELSE ? END,
							triaged_at = ?,
							triaged_by = ?,
							updated_at = ?
						WHERE id IN (${placeholders}) AND status = 'error'`,
						input.errorTriage,
						input.preserveTriageNote ? 1 : 0,
						triageNote,
						now,
						input.triagedBy.trim() || null,
						now,
						...runIdChunk,
					)
				}
			}
		})
		this.invalidateReadMemos()
		return {
			matchedRunIds,
			updatedCount: matchedRunIds.length,
			hasMore,
		}
	}

	async listStorageIds(): Promise<Array<string>> {
		return this.sql
			.exec<{ storage_id: string }>(
				`SELECT DISTINCT storage_id AS storage_id
				FROM runs
				WHERE storage_id IS NOT NULL
				ORDER BY storage_id ASC`,
			)
			.toArray()
			.map((row) => row.storage_id)
	}

	/**
	 * Paged export across dedicated DO state in fixed phases:
	 * 1. runs (raw run-id cursors — compatible with pre-ledger exports)
	 * 2. invocation-ledger (`invocation-ledger:`)
	 * 3. workflow-projections (`workflow-projections:`)
	 * 4. job-run-observability (`job-run-observability:`)
	 * 5. package-run-successes (`package-run-successes:`)
	 * 6. activation-milestones (`activation-milestones:`)
	 * 7. skill-reads (`skill-reads:`)
	 * 8. build-events (`build-events:`)
	 *
	 * Each phase fills the remainder of the page into the next so exports stay
	 * one-cursor. Old run-id and ledger cursors remain valid.
	 */
	async exportRuns(input: ExportRunsInput): Promise<ExportRunsResult> {
		const pageSize = normalizePageSize(input.pageSize, runRecordDefaultPageSize)
		const startAfterRaw = input.startAfter?.trim() || null
		const empty: ExportRunsResult = {
			runs: [],
			logs: [],
			packageInvocations: [],
			workflowProjections: [],
			jobRunObservability: [],
			packageRunSuccesses: [],
			activationMilestones: [],
			skillReads: [],
			buildEvents: [],
			nextStartAfter: null,
			truncated: false,
		}

		type ExportPhase =
			| 'runs'
			| 'invocation-ledger'
			| 'workflow-projections'
			| 'job-run-observability'
			| 'package-run-successes'
			| 'activation-milestones'
			| 'skill-reads'
			| 'build-events'

		const phaseOrder: Array<ExportPhase> = [
			'runs',
			'invocation-ledger',
			'workflow-projections',
			'job-run-observability',
			'package-run-successes',
			'activation-milestones',
			'skill-reads',
			'build-events',
		]

		const parsePhase = (
			cursor: string | null,
		): { phase: ExportPhase; startAfterId: string } => {
			if (!cursor) return { phase: 'runs', startAfterId: '' }
			if (cursor.startsWith(exportBuildEventsCursorPrefix))
				return {
					phase: 'build-events',
					startAfterId: cursor.slice(exportBuildEventsCursorPrefix.length),
				}
			if (cursor.startsWith(exportSkillReadsCursorPrefix))
				return {
					phase: 'skill-reads',
					startAfterId: cursor.slice(exportSkillReadsCursorPrefix.length),
				}
			if (cursor.startsWith(exportLedgerCursorPrefix)) {
				return {
					phase: 'invocation-ledger',
					startAfterId: cursor.slice(exportLedgerCursorPrefix.length),
				}
			}
			if (cursor.startsWith(exportWorkflowProjectionsCursorPrefix)) {
				return {
					phase: 'workflow-projections',
					startAfterId: cursor.slice(
						exportWorkflowProjectionsCursorPrefix.length,
					),
				}
			}
			if (cursor.startsWith(exportJobRunObservabilityCursorPrefix)) {
				return {
					phase: 'job-run-observability',
					startAfterId: cursor.slice(
						exportJobRunObservabilityCursorPrefix.length,
					),
				}
			}
			if (cursor.startsWith(exportPackageRunSuccessesCursorPrefix)) {
				return {
					phase: 'package-run-successes',
					startAfterId: cursor.slice(
						exportPackageRunSuccessesCursorPrefix.length,
					),
				}
			}
			if (cursor.startsWith(exportActivationMilestonesCursorPrefix)) {
				return {
					phase: 'activation-milestones',
					startAfterId: cursor.slice(
						exportActivationMilestonesCursorPrefix.length,
					),
				}
			}
			return { phase: 'runs', startAfterId: cursor }
		}

		const cursorPrefixForPhase = (phase: ExportPhase): string | null => {
			switch (phase) {
				case 'runs':
					return null
				case 'invocation-ledger':
					return exportLedgerCursorPrefix
				case 'workflow-projections':
					return exportWorkflowProjectionsCursorPrefix
				case 'job-run-observability':
					return exportJobRunObservabilityCursorPrefix
				case 'package-run-successes':
					return exportPackageRunSuccessesCursorPrefix
				case 'skill-reads':
					return exportSkillReadsCursorPrefix
				case 'build-events':
					return exportBuildEventsCursorPrefix
				case 'activation-milestones':
					return exportActivationMilestonesCursorPrefix
				default: {
					const exhaustive: never = phase
					throw new Error(`Unhandled export phase: ${String(exhaustive)}`)
				}
			}
		}

		const result: ExportRunsResult = { ...empty }
		let { phase, startAfterId } = parsePhase(startAfterRaw)
		let remaining = pageSize
		let phaseIndex = phaseOrder.indexOf(phase)
		// Hard cap: each iteration either emits rows, advances phase, or
		// returns. Bound by phase count so a stuck cursor cannot spin.
		const maxIterations = phaseOrder.length + 1
		let iterations = 0

		while (phaseIndex < phaseOrder.length) {
			iterations += 1
			if (iterations > maxIterations) {
				throw new Error('exportRuns exceeded phase iteration budget')
			}
			// Never query a phase with a zero limit — that used to return
			// truncated:true with the same cursor and could infinite-loop
			// clients that retry while truncated.
			if (remaining <= 0) {
				const nextPhase = phaseOrder[phaseIndex]!
				const prefix = cursorPrefixForPhase(nextPhase)
				const handoff = prefix ? `${prefix}` : null
				if (handoff != null && handoff === startAfterRaw) {
					phaseIndex += 1
					startAfterId = ''
					continue
				}
				result.nextStartAfter = handoff
				result.truncated = handoff != null
				return result
			}

			const currentPhase = phaseOrder[phaseIndex]!
			const page = this.exportPhasePage({
				phase: currentPhase,
				startAfterId,
				limit: remaining,
			})
			switch (currentPhase) {
				case 'runs': {
					result.runs.push(...page.runs)
					result.logs.push(...page.logs)
					break
				}
				case 'invocation-ledger': {
					result.packageInvocations.push(...page.packageInvocations)
					break
				}
				case 'workflow-projections': {
					result.workflowProjections.push(...page.workflowProjections)
					break
				}
				case 'job-run-observability': {
					result.jobRunObservability.push(...page.jobRunObservability)
					break
				}
				case 'package-run-successes': {
					result.packageRunSuccesses.push(...page.packageRunSuccesses)
					break
				}
				case 'skill-reads': {
					result.skillReads.push(...page.skillReads)
					break
				}
				case 'build-events': {
					result.buildEvents.push(...page.buildEvents)
					break
				}
				case 'activation-milestones': {
					result.activationMilestones.push(...page.activationMilestones)
					break
				}
				default: {
					const exhaustive: never = currentPhase
					throw new Error(`Unhandled export phase: ${String(exhaustive)}`)
				}
			}
			remaining -= page.taken

			if (page.truncated) {
				// Zero-row "truncation" cannot make progress; treat as exhausted.
				if (page.taken <= 0) {
					phaseIndex += 1
					startAfterId = ''
					continue
				}
				const prefix = cursorPrefixForPhase(currentPhase)
				const nextStartAfter = prefix ? `${prefix}${page.nextId}` : page.nextId
				// Refuse to emit the inbound cursor again (would spin clients).
				if (nextStartAfter === startAfterRaw) {
					phaseIndex += 1
					startAfterId = ''
					continue
				}
				result.nextStartAfter = nextStartAfter
				result.truncated = true
				return result
			}

			// Phase exhausted. If the page budget is spent, hand off to the
			// next phase prefix so the following call starts there (legacy
			// ledger handoff contract).
			// Permanent: stored data or clients from before this change still exist.
			phaseIndex += 1
			startAfterId = ''
			if (remaining <= 0 && phaseIndex < phaseOrder.length) {
				const nextPhase = phaseOrder[phaseIndex]!
				const prefix = cursorPrefixForPhase(nextPhase)
				const handoff = prefix ? `${prefix}` : null
				if (handoff != null && handoff === startAfterRaw) {
					continue
				}
				result.nextStartAfter = handoff
				result.truncated = handoff != null
				return result
			}
		}
		return result
	}

	private exportPhasePage(input: {
		phase:
			| 'runs'
			| 'invocation-ledger'
			| 'workflow-projections'
			| 'job-run-observability'
			| 'package-run-successes'
			| 'activation-milestones'
			| 'skill-reads'
			| 'build-events'
		startAfterId: string
		limit: number
	}): {
		runs: Array<RunRecord>
		logs: Array<RunRecordLog>
		packageInvocations: Array<PackageInvocationLedgerRecord>
		workflowProjections: Array<WorkflowProjectionRecord>
		jobRunObservability: Array<JobRunObservabilityRecord>
		packageRunSuccesses: Array<PackageRunSuccessRecord>
		activationMilestones: Array<ActivationMilestoneRecord>
		skillReads: Array<SkillReadEvent>
		buildEvents: Array<BuildEventRecord>
		taken: number
		truncated: boolean
		nextId: string
	} {
		const empty = {
			runs: [] as Array<RunRecord>,
			logs: [] as Array<RunRecordLog>,
			packageInvocations: [] as Array<PackageInvocationLedgerRecord>,
			workflowProjections: [] as Array<WorkflowProjectionRecord>,
			jobRunObservability: [] as Array<JobRunObservabilityRecord>,
			packageRunSuccesses: [] as Array<PackageRunSuccessRecord>,
			activationMilestones: [] as Array<ActivationMilestoneRecord>,
			skillReads: [] as Array<SkillReadEvent>,
			buildEvents: [] as Array<BuildEventRecord>,
			taken: 0,
			truncated: false,
			nextId: input.startAfterId,
		}
		// Callers must not request a zero-limit page; treat as exhausted so
		// the export loop advances instead of re-emitting the same cursor.
		if (input.limit <= 0) {
			return empty
		}
		const limit = Math.trunc(input.limit)

		switch (input.phase) {
			case 'runs': {
				const rows = (
					input.startAfterId
						? this.sql.exec<Record<string, SqlStorageValue>>(
								`SELECT r.*
								FROM runs r
								WHERE r.id > ?
								ORDER BY r.id ASC
								LIMIT ?`,
								input.startAfterId,
								limit + 1,
							)
						: this.sql.exec<Record<string, SqlStorageValue>>(
								`SELECT r.*
								FROM runs r
								ORDER BY r.id ASC
								LIMIT ?`,
								limit + 1,
							)
				).toArray()
				const truncated = rows.length > limit
				const pageRows = truncated ? rows.slice(0, limit) : rows
				const runs = pageRows.map((row) =>
					mapRunRow(row, Number(row['log_count'] ?? 0) || 0),
				)
				const logs: Array<RunRecordLog> = []
				for (const run of runs) {
					const runLogs = this.sql
						.exec<Record<string, SqlStorageValue>>(
							`SELECT * FROM run_logs WHERE run_id = ? ORDER BY sequence ASC`,
							run.id,
						)
						.toArray()
						.map(mapLogRow)
					logs.push(...runLogs)
				}
				const last = pageRows[pageRows.length - 1]
				return {
					...empty,
					runs,
					logs,
					taken: runs.length,
					truncated,
					nextId: last ? String(last['id']) : input.startAfterId,
				}
			}
			case 'invocation-ledger': {
				const rows = this.sql
					.exec<Record<string, SqlStorageValue>>(
						`SELECT * FROM package_invocation_ledger
						WHERE id > ?
						ORDER BY id ASC
						LIMIT ?`,
						input.startAfterId,
						limit + 1,
					)
					.toArray()
				const truncated = rows.length > limit
				const pageRows = truncated ? rows.slice(0, limit) : rows
				const last = pageRows[pageRows.length - 1]
				return {
					...empty,
					packageInvocations: pageRows.map(mapInvocationLedgerRow),
					taken: pageRows.length,
					truncated,
					nextId: last ? String(last['id']) : input.startAfterId,
				}
			}
			case 'build-events': {
				// Page independently so a large build can't bypass the export
				// row limit by attaching its entire log to one projection.
				const events = this.sql
					.exec<
						StoredBuildEvent & {
							workflowId: string | null
							uploadId: string | null
							metadata: string | null
						}
					>(
						`SELECT workflow_id AS workflowId, upload_id AS uploadId, seq, at, phase, message, output_lines,
						CASE WHEN at > ? THEN output_json END AS output_json,
						CASE WHEN u.id IS NOT NULL THEN json_object(
							'origin', u.origin, 'repo', u.kody_id, 'packageId', u.package_id, 'sourceId', u.source_id,
							'commit', u.enqueued_commit, 'progress', json(u.progress_json), 'publishId', u.publish_id,
							'expiresAt', u.expires_at, 'status', u.status) END AS metadata
					FROM build_events e LEFT JOIN build_uploads u ON u.id = e.upload_id
						AND e.phase IN ('local_build','context_build')
					WHERE seq > ? ORDER BY seq LIMIT ?`,
						buildOutputCutoff(),
						input.startAfterId || '0',
						limit + 1,
					)
					.toArray()
					.map(({ metadata, ...row }) => ({
						...decodeBuildEvent(row),
						...(metadata
							? {
									upload: JSON.parse(metadata) as NonNullable<
										BuildEventRecord['upload']
									>,
								}
							: {}),
					}))
				const truncated = events.length > limit
				if (truncated) events.pop()
				return {
					...empty,
					buildEvents: events,
					taken: events.length,
					truncated,
					nextId: String(events.at(-1)?.seq ?? input.startAfterId),
				}
			}
			case 'workflow-projections': {
				const rows = this.sql
					.exec<Record<string, SqlStorageValue>>(
						`SELECT * FROM workflow_projections
						WHERE id > ?
						ORDER BY id ASC
						LIMIT ?`,
						input.startAfterId,
						limit + 1,
					)
					.toArray()
				const truncated = rows.length > limit
				const pageRows = truncated ? rows.slice(0, limit) : rows
				const last = pageRows[pageRows.length - 1]
				return {
					...empty,
					workflowProjections: pageRows.map(mapWorkflowProjectionRow),
					taken: pageRows.length,
					truncated,
					nextId: last ? String(last['id']) : input.startAfterId,
				}
			}
			case 'job-run-observability': {
				const rows = this.sql
					.exec<Record<string, SqlStorageValue>>(
						`SELECT * FROM job_run_observability
						WHERE job_id > ?
						ORDER BY job_id ASC
						LIMIT ?`,
						input.startAfterId,
						limit + 1,
					)
					.toArray()
				const truncated = rows.length > limit
				const pageRows = truncated ? rows.slice(0, limit) : rows
				const last = pageRows[pageRows.length - 1]
				return {
					...empty,
					jobRunObservability: pageRows.map(mapJobRunObservabilityRow),
					taken: pageRows.length,
					truncated,
					nextId: last ? String(last['job_id']) : input.startAfterId,
				}
			}
			case 'package-run-successes': {
				const rows = this.sql
					.exec<Record<string, SqlStorageValue>>(
						`SELECT * FROM package_run_successes
						WHERE package_id > ?
						ORDER BY package_id ASC
						LIMIT ?`,
						input.startAfterId,
						limit + 1,
					)
					.toArray()
				const truncated = rows.length > limit
				const pageRows = truncated ? rows.slice(0, limit) : rows
				const last = pageRows[pageRows.length - 1]
				return {
					...empty,
					packageRunSuccesses: pageRows.map(mapPackageRunSuccessRow),
					taken: pageRows.length,
					truncated,
					nextId: last ? String(last['package_id']) : input.startAfterId,
				}
			}
			case 'skill-reads': {
				const page = exportSkillReads(this.sql, input.startAfterId, limit)
				return {
					...empty,
					skillReads: page.events,
					taken: page.events.length,
					truncated: page.truncated,
					nextId: page.nextId,
				}
			}
			case 'activation-milestones': {
				const rows = this.sql
					.exec<Record<string, SqlStorageValue>>(
						`SELECT * FROM activation_milestones
						WHERE milestone > ?
						ORDER BY milestone ASC
						LIMIT ?`,
						input.startAfterId,
						limit + 1,
					)
					.toArray()
				const truncated = rows.length > limit
				const pageRows = truncated ? rows.slice(0, limit) : rows
				const last = pageRows[pageRows.length - 1]
				return {
					...empty,
					activationMilestones: pageRows.map(mapActivationMilestoneRow),
					taken: pageRows.length,
					truncated,
					nextId: last ? String(last['milestone']) : input.startAfterId,
				}
			}
			default: {
				const exhaustive: never = input.phase
				throw new Error(`Unhandled export phase: ${String(exhaustive)}`)
			}
		}
	}

	async clearAll(): Promise<{ ok: true }> {
		const keys = this.sql
			.exec<{ key: string }>(
				`SELECT json_extract(metadata_json, '$.executionContext.hopRecording.key') AS key
			 FROM runs WHERE json_type(metadata_json, '$.executionContext.hopRecording.key') = 'text'`,
			)
			.toArray()
			.map((row) => row.key)
		await this.ctx.storage.deleteAlarm().catch(() => {
			// Best effort: deleteAll below still clears persisted alarm state.
		})
		await this.ctx.storage.deleteAll()
		this.scheduleHopRecordingDeletes(keys)
		this.retentionAlarmArmed = false
		this.retentionIdleConfirmed = true
		this.runCountCache = null
		this.finishesSinceRetentionCache = null
		this.summarizeMemo = null
		this.sqlStats.reset()
		this.initializeSchema()
		this.setMeta(metaRunCountKey, 0)
		this.setMeta(metaFinishesSinceRetentionKey, 0)
		return { ok: true }
	}
}

export const RunLog = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	RunLogBase,
)
export type RunLog = InstanceType<typeof RunLog>

export type RunHistoryTransferRow = Record<string, SqlStorageValue>

export type RunHistoryTransferPage = {
	runs: Array<RunHistoryTransferRow>
	logs: Array<RunHistoryTransferRow>
	nextAfterId: string | null
}

export type RunLogRpc = DurableObjectPitrRpc & {
	countRunHistory: () => Promise<number>
	exportRunHistoryPage: (input: {
		afterId: string | null
		limit: number
	}) => Promise<RunHistoryTransferPage>
	importRunHistory: (input: {
		runs: Array<RunHistoryTransferRow>
		logs: Array<RunHistoryTransferRow>
	}) => Promise<{ imported: number }>
	recordSkillRead: (event: SkillReadEvent) => Promise<void>
	skillReadSummary: (input: {
		since: string
		packageIds: Array<string>
	}) => Promise<SkillReadSummary>
	recordPackageAppCpuSample: (sample: PackageAppCpuSample) => Promise<void>
	packageAppCpuSummary: () => Promise<PackageAppCpuSummary>
	startRun: (input: {
		run: RunLogRowInput
		staleAfter?: string | null
	}) => Promise<{ ok: true }>
	holdRunRunningUntil: (input: {
		runId: string
		staleAfter: string
	}) => Promise<{ held: boolean }>
	claimRun: (input: { run: RunLogRowInput }) => Promise<{
		claimed: boolean
		run: RunRecord
	}>
	finishRun: (input: {
		run: RunLogRowInput
		logs: Array<RunLogEntryInput>
		onlyIfRunning?: boolean
		skipIfTerminal?: boolean
	}) => Promise<{ ok: true; wrote: boolean }>
	listRuns: (input: ListRunsInput) => Promise<RunRecordPage>
	countRetainedPackageVersionRuns: (input: {
		sourceId: string
		commit: string
		since: string
		until: string
	}) => Promise<{ jobRuns: number; appRequests: number }>
	updateRunErrorTriage: (
		input: UpdateRunErrorTriageInput,
	) => Promise<UpdateRunErrorTriageResult>
	bulkUpdateRunErrorTriage: (
		input: BulkUpdateRunErrorTriageInput,
	) => Promise<BulkUpdateRunErrorTriageResult>
	getRun: (input: {
		runId: string
	}) => Promise<{ run: RunRecord; logs: Array<RunRecordLog> } | null>
	interruptRunningWorkflowRuns: (input: {
		workflowId: string
		excludeRunId?: string | null
		errorName: string
		errorMessage: string
		errorTriage: RunErrorTriage | null
		triageNote: string | null
		triagedBy: string | null
	}) => Promise<Array<RunRecord>>
	getRunByIdempotencyKey: (input: {
		idempotencyKey: string
		surface?: RunSurface | null
	}) => Promise<RunRecord | null>
	deleteRunIfRunning: (input: {
		runId: string
	}) => Promise<{ deleted: boolean }>
	startWebhookDeliveryAttempt: (input: {
		run: RunLogRowInput
		staleAfter: string
		limit: number
	}) => Promise<{ started: boolean; inFlight: number }>
	claimPackageEventSlot: (input: {
		id: string
		limit: number
		expiresAt: string
	}) => Promise<{ claimed: boolean; inFlight: number }>
	releasePackageEventSlot: (input: { id: string }) => Promise<void>
	updateRunningMetadata: (input: {
		runId: string
		metadataJson: string
	}) => Promise<{ updated: boolean }>
	linkHopRecording: (input: {
		runId: string
		contextId: string
		key: string
		expiresAt: number
	}) => Promise<{ linked: boolean }>
	recordExternalWrite: (input: {
		runId: string
		write: RunExternalWrite
	}) => Promise<{ recorded: number }>
	claimPackageInvocation: (input: {
		invocation: PackageInvocationClaimInput
		staleBefore: string
		sameOwnerStaleBefore?: string
		run: RunLogRowInput | null
		initialLogs?: Array<RunLogEntryInput>
	}) => Promise<PackageInvocationClaimResult>
	getPackageInvocation: (
		input: PackageInvocationLedgerKey,
	) => Promise<PackageInvocationLedgerRecord | null>
	finishPackageInvocation: (input: {
		invocationId: string
		claimUpdatedAt: string
		status: 'completed' | 'failed'
		responseJson: string | null
		run: RunLogRowInput | null
		logs: Array<RunLogEntryInput>
	}) => Promise<{
		ledgerUpdated: boolean
		record: PackageInvocationLedgerRecord | null
	}>
	stagePackageInvocationResult: (input: {
		invocationId: string
		claimUpdatedAt: string
		responseJson: string | null
		run: RunLogRowInput | null
		logs: Array<RunLogEntryInput>
	}) => Promise<{
		staged: boolean
		claimUpdatedAt: string | null
		record: PackageInvocationLedgerRecord | null
	}>
	touchPackageInvocation: (input: {
		invocationId: string
		claimUpdatedAt: string
	}) => Promise<{
		touched: boolean
		claimUpdatedAt: string | null
		record: PackageInvocationLedgerRecord | null
	}>
	releasePackageInvocation: (input: {
		invocationId: string
		claimUpdatedAt: string
		runId: string | null
		run: RunLogRowInput | null
		logs: Array<RunLogEntryInput>
	}) => Promise<{
		released: boolean
		record: PackageInvocationLedgerRecord | null
		runFinished: boolean
	}>
	resetFailedPackageInvocations: (input: {
		tokenId: string
		packageId: string
		idempotencyKeyPrefixes: Array<string>
		apply: boolean
	}) => Promise<{
		records: Array<PackageInvocationLedgerRecord>
		deletedIds: Array<string>
	}>
	upsertWorkflowProjection: (
		input: WorkflowProjectionUpsertInput,
	) => Promise<{ ok: true }>
	setWorkflowProjectionProgress: (input: {
		id: string
		progress: WorkflowProjectionProgress
	}) => Promise<{ ok: true }>
	updateBuildUpload: RunLogBase['updateBuildUpload']
	waitForProviderUpload: RunLogBase['waitForProviderUpload']
	appendBuildOutput: RunLogBase['appendBuildOutput']
	redactBuildOutput: RunLogBase['redactBuildOutput']
	readBuildSnapshot: RunLogBase['readBuildSnapshot']
	listBuilds: RunLogBase['listBuilds']
	getWorkflowProjection: (input: {
		id: string
	}) => Promise<WorkflowProjectionRecord | null>
	findWorkflowProjectionByIdempotencyKey: (input: {
		idempotencyKey: string
		bindingName?: string | null
	}) => Promise<WorkflowProjectionRecord | null>
	findWorkflowProjectionByBindingIdempotencyKey: (input: {
		bindingName: string
		idempotencyKey: string
	}) => Promise<WorkflowProjectionRecord | null>
	listWorkflowProjections: (input: WorkflowProjectionListInput) => Promise<{
		projections: Array<WorkflowProjectionRecord>
		nextCursor: string | null
	}>
	countActiveWorkflowProjections: () => Promise<{ count: number }>
	reserveMcpTaskWorkflowSlot: (input: {
		id: string
		expiresAt: number
	}) => Promise<{
		countBeforeReservation: number
		inserted: boolean
	}>
	releaseMcpTaskWorkflowSlot: (input: { id: string }) => Promise<void>
	reserveWorkflowProjectionSlot: (
		input: WorkflowProjectionUpsertInput,
		skipActivePackagePublish?: boolean,
	) => Promise<WorkflowProjectionReserveResult>
	findCompetingPackagePublishes: (
		input: PackagePublishCompetitionScope,
	) => Promise<Array<WorkflowProjectionRecord>>
	deleteWorkflowProjectionIfCreating: (input: {
		id: string
	}) => Promise<{ deleted: boolean }>
	upsertJobRunObservability: (
		input: JobRunObservabilityUpsertInput,
	) => Promise<JobRunObservabilityRecord>
	deleteJobRunObservability: (input: {
		jobId: string
		expectedUpdatedAt?: string
		expectedRunCount?: number
	}) => Promise<{ deleted: boolean }>
	getJobRunObservability: (input: {
		jobId: string
	}) => Promise<JobRunObservabilityRecord | null>
	getJobRunObservabilityBatch: (input: {
		jobIds: Array<string>
	}) => Promise<Array<JobRunObservabilityRecord>>
	getAdminInsightsSnapshot: () => Promise<RunLogAdminInsightsSnapshot>
	summarizePackageFailures: (
		input: RunLogPackageFailureSummaryInput,
	) => Promise<RunLogPackageFailureSummary>
	getSqlBillingStats: () => Promise<RunLogSqlBillingStats>
	inspectSqlBilling: () => Promise<RunLogSqlBillingInspection>
	listPackageRunSuccesses: () => Promise<Array<PackageRunSuccessRecord>>
	listActivationMilestones: () => Promise<Array<ActivationMilestoneRecord>>
	executionCounts: (
		input?: ExecutionCountsQuery,
	) => Promise<ExecutionCountsResult>
	platformExecutionCountsSlice: (input: {
		sinceDay: string
		sinceMonthDay: string
	}) => Promise<PlatformOrgExecutionCountsSlice>
	locationDayCounts: (input: {
		since: string
		until: string
	}) => Promise<Array<RunLocationDayCount>>
	dashboardBuckets: (input: { since: string; until: string }) => Promise<{
		buckets: Array<WorkspaceRunBucket>
		countsSince: string | null
	}>
	summarize: (input: {
		since: string
		includeChildRuns?: boolean
	}) => Promise<RunRecordSummary>
	listStorageIds: () => Promise<Array<string>>
	exportRuns: (input: ExportRunsInput) => Promise<ExportRunsResult>
	clearAll: () => Promise<{ ok: true }>
}
