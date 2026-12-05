import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { listLiveOrgExecutionContexts } from '#worker/execution-contexts/store.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { runLocationFromMetadata } from '#worker/run-records/run-location.ts'
import type { RunLocation } from '#universal/run-locations.ts'
import {
	executeWorkerIdMetadataKey,
	readExecuteEntry,
	type ExecuteEntry,
} from '#worker/run-records/execute-attribution.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { highlightJsonValue } from '#app/highlight-code.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'
import { listToggleAudit } from '#worker/jobs/toggle-audit.ts'
import type { AccountToggleChange } from '#universal/loader-data.ts'
import type { PackageAppCpuSummary } from '#universal/package-app-cpu-samples.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import {
	getRunRecord,
	listRunRecords,
	runLogRpc,
	summarizeRunRecords,
} from '#worker/run-records/service.ts'
import {
	type RunErrorTriage,
	type RunLogLevel,
	type RunRecord,
	type RunRecordLog,
	type RunStartedBy,
	type RunStatus,
	type RunSurface,
	runRecordRetentionDays,
} from '#worker/run-records/types.ts'
import {
	accountActivitySummaryWindowMs,
	readAccountActivityFilters,
	statusFilterToRunStatus,
	surfaceFilterToRunSurface,
	type AccountActivityStatusFilter,
	type AccountActivitySurfaceFilter,
	type AccountActivityTriageFilter,
	type AccountActivityViewFilter,
} from '#universal/account-activity-filters.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export {
	readAccountActivityFilters,
	statusFilterToRunStatus,
	surfaceFilterToRunSurface,
}

export type {
	AccountActivityStatusFilter,
	AccountActivitySurfaceFilter,
	AccountActivityTriageFilter,
	AccountActivityViewFilter,
}

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export type AccountActivityRunListItem = {
	id: string
	surface: RunSurface
	status: RunStatus
	name: string | null
	startedAt: string
	finishedAt: string | null
	durationMs: number | null
	errorName: string | null
	errorMessage: string | null
	errorTriage: RunErrorTriage | null
	packageId: string | null
	jobId: string | null
	logCount: number
	idempotencyKey: string | null
	entry: ExecuteEntry | null
	workerId: string | null
	ranOn: RunLocation
	startedBy: RunStartedBy | null
}

export type AccountActivityRunLog = {
	sequence: number
	level: RunLogLevel
	message: string
	fields: Record<string, unknown> | null
}

export type AccountActivityRunDetail = AccountActivityRunListItem & {
	kodyId: string | null
	sourceId: string | null
	publishedCommit: string | null
	storageId: string | null
	workflowId: string | null
	invocationId: string | null
	sessionId: string | null
	parentRunId: string | null
	triageNote: string | null
	triagedAt: string | null
	triagedBy: string | null
	metadata: Record<string, unknown>
	metadataHighlighted?: HighlightedCode
	logs: Array<AccountActivityRunLog>
}

export type AccountActivitySummary = {
	since: string
	total: number
	errors: number
	ignored: number
	resolved: number
	running: number
}

export type AccountActivityLoaderData = {
	ok: true
	viewFilter: AccountActivityViewFilter
	statusFilter: AccountActivityStatusFilter
	surfaceFilter: AccountActivitySurfaceFilter
	triageFilter: AccountActivityTriageFilter
	ranOnFilter: string
	/** Registered execution contexts for the Ran on filter. */
	ranOnContexts: Array<{ id: string; name: string }>
	summary: AccountActivitySummary
	runs: Array<AccountActivityRunListItem>
	nextCursor: string | null
	selectedRun: AccountActivityRunDetail | null
	selectedRunId: string | null
	retentionDays: number
	/**
	 * Recent job and enablement on/off changes (newest first). Owners only:
	 * null for everyone else, on later pages, and when the read fails.
	 */
	toggleChanges: Array<AccountToggleChange> | null
	/**
	 * Sampled package-app CPU and wall time (not billed). Same visibility as
	 * the runs above; null on later pages and when the read fails.
	 */
	packageAppPerformance: PackageAppCpuSummary | null
}

export type { AccountToggleChange }

async function loadPackageAppPerformance(input: {
	env: Env
	userId: OwnerId
	cursor: string | null
}): Promise<PackageAppCpuSummary | null> {
	if (input.cursor) return null
	try {
		return await withDeadline(
			{
				label: 'run_log.package_app_cpu_summary',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				runLogRpc({
					env: input.env,
					userId: input.userId,
				}).packageAppCpuSummary(),
		)
	} catch (error) {
		console.warn('activity-package-app-performance-failed', {
			error: error instanceof Error ? error.message : String(error),
		})
		return null
	}
}

const toggleChangesLimit = 20

async function loadToggleChanges(input: {
	env: Env
	user: AuthenticatedUser
	orgId: string
	since: string
	cursor: string | null
}): Promise<Array<AccountToggleChange> | null> {
	if (input.cursor) return null
	const role = input.user.request.membership?.role
	if (role !== 'owner' && role !== 'admin') return null
	try {
		const entries = await listToggleAudit({
			env: input.env,
			orgId: input.orgId,
			since: input.since,
			limit: toggleChangesLimit,
		})
		return entries.map(
			({ actorUserId: _actorUserId, credentialKind: _kind, ...entry }) => entry,
		)
	} catch (error) {
		console.warn('activity-toggle-changes-failed', {
			error: error instanceof Error ? error.message : String(error),
		})
		// Hide the panel: an empty list would read as "nothing changed".
		return null
	}
}

const accountActivityBasePath = '/account/activity'
const defaultPageSize = 25

export function readAccountActivitySelectedRunId(
	requestUrl: string,
	pathRunId?: string,
) {
	if (pathRunId?.trim()) return pathRunId.trim()
	const url = new URL(requestUrl, 'http://localhost')
	const detailPrefix = `${accountActivityBasePath}/`
	if (url.pathname.startsWith(detailPrefix)) {
		const segment = url.pathname.slice(detailPrefix.length)
		if (segment && !segment.includes('/')) {
			try {
				const runId = decodeURIComponent(segment)
				if (runId) return runId
			} catch {
				if (segment) return segment
			}
		}
	}
	const selected = url.searchParams.get('selected')?.trim()
	return selected ? selected : null
}

function readMetadataString(
	metadata: Record<string, unknown>,
	key: string,
): string | null {
	const value = metadata[key]
	return typeof value === 'string' && value.trim() ? value : null
}

export function toActivityRunListItem(
	run: RunRecord,
): AccountActivityRunListItem {
	return {
		id: run.id,
		surface: run.surface,
		status: run.status,
		name: run.name,
		startedAt: run.startedAt,
		finishedAt: run.finishedAt,
		durationMs: run.durationMs,
		errorName: run.errorName,
		errorMessage: run.errorMessage,
		errorTriage: run.errorTriage,
		packageId: run.packageId,
		jobId: run.jobId,
		logCount: run.logCount,
		idempotencyKey: run.idempotencyKey,
		entry: readExecuteEntry(run.metadata),
		workerId: readMetadataString(run.metadata, executeWorkerIdMetadataKey),
		ranOn: runLocationFromMetadata(run.metadata).location,
		startedBy: run.startedBy,
	}
}

async function toDetail(
	env: Env,
	run: RunRecord,
	logs: Array<RunRecordLog>,
	serverTiming?: Array<ServerTimingEntry>,
): Promise<AccountActivityRunDetail> {
	return {
		...toActivityRunListItem(run),
		kodyId: run.kodyId,
		sourceId: run.sourceId,
		publishedCommit: run.publishedCommit,
		storageId: run.storageId,
		workflowId: run.workflowId,
		invocationId: run.invocationId,
		sessionId: run.sessionId,
		parentRunId: run.parentRunId,
		triageNote: run.triageNote,
		triagedAt: run.triagedAt,
		triagedBy: run.triagedBy,
		metadata: run.metadata,
		metadataHighlighted: await highlightJsonValue(env, run.metadata, {
			serverTiming,
		}),
		logs: logs
			.slice()
			.sort((a, b) => a.sequence - b.sequence)
			.map((entry) => ({
				sequence: entry.sequence,
				level: entry.level,
				message: entry.message,
				fields: entry.fields,
			})),
	}
}

export function activitySummarySince(now: Date) {
	return new Date(now.getTime() - accountActivitySummaryWindowMs).toISOString()
}

export async function loadAccountActivitySupplement(input: {
	env: Env
	user: AuthenticatedUser
	now?: Date
	cursor?: string | null
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const cursor = input.cursor ?? null
	const [toggleChanges, packageAppPerformance] = await Promise.all([
		loadToggleChanges({
			env: input.env,
			user: input.user,
			orgId: userId,
			since: activitySummarySince(input.now ?? new Date()),
			cursor,
		}),
		loadPackageAppPerformance({ env: input.env, userId, cursor }),
	])
	return { toggleChanges, packageAppPerformance }
}

export async function loadActivityExecutionContexts(input: {
	env: Env
	user: AuthenticatedUser
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const rows = await listLiveOrgExecutionContexts(input.env.APP_DB, userId)
	return rows.map(({ id, name }) => ({ id, name }))
}

export async function loadAccountActivityRun(input: {
	env: Env
	user: AuthenticatedUser
	runId: string
	excludeTargetless?: boolean
	serverTiming?: Array<ServerTimingEntry>
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const record = await withDeadline(
		{ label: 'run_log.get_run', timeoutMs: outboundTimeoutMs.durableObject },
		() => getRunRecord({ env: input.env, userId, runId: input.runId }),
	)
	return record &&
		(!input.excludeTargetless || record.run.jobId || record.run.packageId)
		? toDetail(input.env, record.run, record.logs, input.serverTiming)
		: null
}

export async function loadAccountActivityRows(input: {
	env: Env
	user: AuthenticatedUser
	excludeTargetless?: boolean
	statusFilter: AccountActivityStatusFilter
	surfaceFilter: AccountActivitySurfaceFilter
	triageFilter: AccountActivityTriageFilter
	ranOnFilter?: string
	cursor: string | null
	now?: Date
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const { statusFilter, surfaceFilter, triageFilter, cursor } = input
	const ranOnFilter = input.ranOnFilter ?? 'all'
	const page = await listRunRecords({
		env: input.env,
		userId,
		filter: {
			excludeTargetless: input.excludeTargetless,
			status: statusFilterToRunStatus(statusFilter),
			surface: surfaceFilterToRunSurface(surfaceFilter),
			since: activitySummarySince(input.now ?? new Date()),
			errorTriage: triageFilter,
			...(ranOnFilter === 'all' ? {} : { ranOn: ranOnFilter }),
		},
		limit: defaultPageSize,
		cursor,
	})
	return {
		runs: page.runs.map(toActivityRunListItem),
		nextCursor: page.nextCursor,
	}
}

export async function loadAccountActivitySummary(input: {
	env: Env
	user: AuthenticatedUser
	excludeTargetless?: boolean
	now?: Date
}): Promise<AccountActivitySummary> {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const { since, total, errors, ignored, resolved, running } =
		await summarizeRunRecords({
			env: input.env,
			userId,
			excludeTargetless: input.excludeTargetless,
			since: activitySummarySince(input.now ?? new Date()),
		})
	return { since, total, errors, ignored, resolved, running }
}

async function activityFilterContexts(
	input: { env: Env; user: AuthenticatedUser; ranOnFilter?: string },
	includeChoices = false,
) {
	if (
		!includeChoices &&
		['all', 'cloud', 'local'].includes(input.ranOnFilter ?? 'all')
	)
		return []
	return loadActivityExecutionContexts(input).catch((error: unknown) => {
		reportHandledError('activity-ran-on-contexts', error)
		return []
	})
}

export async function loadAccountActivityListPage(
	input: Parameters<typeof loadAccountActivityRows>[0],
) {
	const [rows, ranOnContexts] = await Promise.all([
		loadAccountActivityRows(input),
		activityFilterContexts(input),
	])
	return { ...rows, ranOnContexts, retentionDays: runRecordRetentionDays }
}

export async function loadAccountActivityData(input: {
	env: Env
	user: AuthenticatedUser
	selectedRunId: string | null
	viewFilter: AccountActivityViewFilter
	statusFilter: AccountActivityStatusFilter
	surfaceFilter: AccountActivitySurfaceFilter
	triageFilter: AccountActivityTriageFilter
	includeSupplement?: boolean
	includeRanOnChoices?: boolean
	/** `all`, `cloud`, `local`, or an execution context id. */
	ranOnFilter?: string
	cursor: string | null
	now?: Date
	serverTiming?: Array<ServerTimingEntry>
}): Promise<AccountActivityLoaderData> {
	const now = input.now ?? new Date()
	const {
		selectedRunId,
		viewFilter,
		statusFilter,
		surfaceFilter,
		triageFilter,
	} = input
	const ranOnFilter = input.ranOnFilter ?? 'all'

	const [summary, page, selectedRun, supplement, ranOnContexts] =
		await Promise.all([
			loadAccountActivitySummary({ ...input, now }),
			loadAccountActivityRows({ ...input, now }),
			selectedRunId
				? loadAccountActivityRun({ ...input, runId: selectedRunId })
				: null,
			input.includeSupplement === false
				? { toggleChanges: null, packageAppPerformance: null }
				: loadAccountActivitySupplement({ ...input, now }),
			activityFilterContexts(input, input.includeRanOnChoices !== false),
		])

	return {
		ok: true,
		viewFilter,
		statusFilter,
		surfaceFilter,
		triageFilter,
		ranOnFilter,
		ranOnContexts,
		summary,
		...page,
		selectedRun,
		selectedRunId,
		retentionDays: runRecordRetentionDays,
		...supplement,
	}
}
