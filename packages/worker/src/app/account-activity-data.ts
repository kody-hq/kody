import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Result from 'effect/Result'
import * as DateTime from 'effect/DateTime'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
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
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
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

const loadPackageAppPerformance = Effect.fn(
	'account-activity-data.loadPackageAppPerformance',
)(function* (input: {
	env: Env
	userId: OwnerId
	cursor: string | null
}): Effect.fn.Return<PackageAppCpuSummary | null, unknown> {
	if (input.cursor) return null
	return yield* Effect.gen(function* () {
		return yield* legacy('account-activity-data.packageAppCpuSummary', () =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).packageAppCpuSummary(),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('activity-package-app-performance-failed', {
					error: error instanceof Error ? error.message : String(error),
				})
				return null
			}),
		),
	)
})

const toggleChangesLimit = 20

const loadToggleChanges = Effect.fn('account-activity-data.loadToggleChanges')(
	function* (input: {
		env: Env
		user: AuthenticatedUser
		orgId: string
		since: string
		cursor: string | null
	}): Effect.fn.Return<Array<AccountToggleChange> | null, unknown> {
		if (input.cursor) return null
		const role = input.user.request.membership?.role
		if (role !== 'owner' && role !== 'admin') return null
		return yield* Effect.gen(function* () {
			const entries = yield* legacy(
				'account-activity-data.listToggleAudit',
				() =>
					listToggleAudit({
						env: input.env,
						orgId: input.orgId,
						since: input.since,
						limit: toggleChangesLimit,
					}),
			)
			return entries.map(
				({ actorUserId: _actorUserId, credentialKind: _kind, ...entry }) =>
					entry,
			)
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.sync(() => {
					const error = Cause.squash(caughtCause)

					console.warn('activity-toggle-changes-failed', {
						error: error instanceof Error ? error.message : String(error),
					})
					// Hide the panel: an empty list would read as "nothing changed".
					return null
				}),
			),
		)
	},
)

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
			{
				const attempt3 = Result.try({
					try: () => {
						const runId = decodeURIComponent(segment)
						if (runId) return { kind: 'return', value: runId } as const

						return { kind: 'continue' } as const
					},
					catch: (error) => error,
				})
				if (Result.isFailure(attempt3)) {
					if (segment) return segment
				} else {
					if (attempt3.success.kind === 'return') return attempt3.success.value
				}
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

function toListItem(run: RunRecord): AccountActivityRunListItem {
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
		startedBy: run.startedBy,
	}
}

const toDetail = Effect.fn('account-activity-data.toDetail')(function* (
	env: Env,
	run: RunRecord,
	logs: Array<RunRecordLog>,
	serverTiming?: Array<ServerTimingEntry>,
): Effect.fn.Return<AccountActivityRunDetail, unknown> {
	return {
		...toListItem(run),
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
		metadataHighlighted: yield* highlightJsonValue(env, run.metadata, {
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
})

function summarySince(now: Date) {
	return new Date(now.getTime() - accountActivitySummaryWindowMs).toISOString()
}

export const loadAccountActivityData = Effect.fn(
	'account-activity-data.loadAccountActivityData',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	selectedRunId: string | null
	viewFilter: AccountActivityViewFilter
	statusFilter: AccountActivityStatusFilter
	surfaceFilter: AccountActivitySurfaceFilter
	triageFilter: AccountActivityTriageFilter
	cursor: string | null
	now?: Date
	serverTiming?: Array<ServerTimingEntry>
}): Effect.fn.Return<AccountActivityLoaderData, unknown> {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const now = input.now ?? (yield* DateTime.nowAsDate)
	const {
		selectedRunId,
		viewFilter,
		statusFilter,
		surfaceFilter,
		triageFilter,
		cursor,
	} = input
	const since = summarySince(now)

	const [summary, page, selectedRecord, toggleChanges, packageAppPerformance] =
		yield* Effect.all(
			[
				legacy('account-activity-data.summarizeRunRecords', () =>
					summarizeRunRecords({
						env: input.env,
						userId,
						since,
					}),
				),
				legacy('account-activity-data.listRunRecords', () =>
					listRunRecords({
						env: input.env,
						userId,
						filter: {
							status: statusFilterToRunStatus(statusFilter),
							surface: surfaceFilterToRunSurface(surfaceFilter),
							since,
							errorTriage: triageFilter,
						},
						limit: defaultPageSize,
						cursor,
					}),
				),
				selectedRunId
					? legacy('account-activity-data.getRunRecord', () =>
							getRunRecord({
								env: input.env,
								userId,
								runId: selectedRunId,
							}),
						)
					: Effect.succeed(null),
				loadToggleChanges({
					env: input.env,
					user: input.user,
					orgId: userId,
					since,
					cursor,
				}),
				loadPackageAppPerformance({ env: input.env, userId, cursor }),
			],
			{ concurrency: 'unbounded' },
		)

	return {
		ok: true,
		viewFilter,
		statusFilter,
		surfaceFilter,
		triageFilter,
		summary: {
			since: summary.since,
			total: summary.total,
			errors: summary.errors,
			ignored: summary.ignored,
			resolved: summary.resolved,
			running: summary.running,
		},
		runs: page.runs.map(toListItem),
		nextCursor: page.nextCursor,
		selectedRun: selectedRecord
			? yield* toDetail(
					input.env,
					selectedRecord.run,
					selectedRecord.logs,
					input.serverTiming,
				)
			: null,
		selectedRunId,
		retentionDays: runRecordRetentionDays,
		toggleChanges,
		packageAppPerformance,
	}
})
