// effect-edge: retains background run-record writes with waitUntil
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Result from 'effect/Result'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	durableObject,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

import type { SkillReadEvent } from '#universal/skill-metrics.ts'
import {
	buildWorkspaceRunCharts,
	workspaceChartWindow,
} from '#universal/workspace-charts.ts'
import { toJsonSafeValue } from '@kody-internal/shared/json-safe-value.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { packageInvocationStartedLog } from '#worker/caller-disconnect.ts'
import { runLogDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import type { RunLogAdminInsightsSnapshot } from './admin-insights-snapshot.ts'
import type {
	RunLogPackageFailureSummary,
	RunLogPackageFailureSummaryInput,
} from './package-failure-summary.ts'
import type {
	ActivationMilestoneRecord,
	PackageRunSuccessRecord,
} from './package-activation-state.ts'
import type {
	JobRunObservabilityRecord,
	JobRunObservabilityUpsertInput,
} from './job-run-observability.ts'
import type {
	BulkUpdateRunErrorTriageFilter,
	BulkUpdateRunErrorTriageResult,
	PackageInvocationClaimInput,
	PackageInvocationLedgerKey,
	PackageInvocationLedgerRecord,
	RunLogEntryInput,
	RunLogRowInput,
	RunLogRpc,
	RunLogSqlBillingInspection,
	RunLogSqlBillingStats,
} from './run-log-do.ts'
import type {
	WorkflowProjectionProgress,
	WorkflowProjectionRecord,
	WorkflowProjectionReserveResult,
	WorkflowProjectionUpsertInput,
} from './workflow-projection.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	type RunErrorTriage,
	type RunRecord,
	type RunRecordContext,
	type RunRecordFilter,
	type RunRecordHandle,
	type RunLogLevel,
	type RunRecordLog,
	type RunRecordLogInput,
	type RunRecordPage,
	type RunRecordSummary,
	type RunStatus,
	type RunTerminalStatus,
	runLogLevelValues,
	runPersistenceForContext,
	runRecordDefaultPageSize,
	runRecordMaxJsonBytes,
	runRecordMaxLogEntriesPerRun,
	runRecordMaxPageSize,
	runRecordMaxResultSnapshotBytes,
	runRecordMaxTextBytes,
} from './types.ts'
import {
	normalizeRunStartedBy,
	runStartedByFromRequest,
} from './run-started-by.ts'

export type { RunLogSqlBillingInspection, RunLogSqlBillingStats }

const textEncoder = new TextEncoder()

/**
 * RunLog names are the owner id bytes. `begin` / `claim` / `record` already
 * trim before naming the object; an `OwnerId` from `request.org.id` is
 * already trimmed, so this keeps those bytes. A stored id with surrounding
 * spaces keeps the trimmed name these entry points have always used.
 */
function runLogOwnerId(ownerId: OwnerId | null | undefined): OwnerId | null {
	const trimmed = ownerId?.trim() ?? ''
	if (!trimmed) return null
	return trimmed === ownerId ? ownerId : (trimmed as OwnerId)
}

function normalizeOptionalString(value: string | null | undefined) {
	const trimmed = value?.trim()
	return trimmed && trimmed.length > 0 ? trimmed : null
}

/**
 * Lexical `started_at` compares need canonical UTC ISO strings (with
 * milliseconds). Offset forms and second-precision stamps sort wrong against
 * stored `toISOString()` values.
 */
function normalizeOptionalIsoTimestamp(value: string | null | undefined) {
	const trimmed = normalizeOptionalString(value)
	if (!trimmed) return null
	const ms = Date.parse(trimmed)
	if (!Number.isFinite(ms)) {
		throw new Error(`Invalid ISO timestamp filter: "${trimmed}"`)
	}
	return new Date(ms).toISOString()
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

/**
 * Bound a JSON-serializable handler result for `metadata.result`. Oversized
 * values become `{ __truncated__: true, preview }` so `runGet` stays useful
 * without blowing per-user DO storage.
 */
export function snapshotRunRecordResult(
	value: unknown,
	maxBytes = runRecordMaxResultSnapshotBytes,
): unknown {
	const safe = toJsonSafeValue(value)
	const json = JSON.stringify(safe)
	if (textEncoder.encode(json).length <= maxBytes) return safe
	let preview = truncateUtf8(json, Math.max(0, maxBytes - 64))
	let wrapped: { __truncated__: true; preview: string } = {
		__truncated__: true,
		preview,
	}
	while (
		textEncoder.encode(JSON.stringify(wrapped)).length > maxBytes &&
		preview.length > 0
	) {
		preview = preview.slice(0, Math.floor(preview.length * 0.8))
		wrapped = { __truncated__: true, preview }
	}
	return wrapped
}

function getErrorFields(error: unknown) {
	if (!error) return { errorName: null, errorMessage: null }
	if (error instanceof Error) {
		return {
			errorName: error.name,
			errorMessage: truncateUtf8(error.message, runRecordMaxTextBytes),
		}
	}
	if (typeof error === 'object' && error !== null) {
		const record = error as Record<string, unknown>
		const message = record['message']
		if (typeof message === 'string') {
			const name = record['name']
			return {
				errorName: typeof name === 'string' ? name : 'Error',
				errorMessage: truncateUtf8(message, runRecordMaxTextBytes),
			}
		}
	}
	return {
		errorName: 'Unknown',
		errorMessage: truncateUtf8(String(error), runRecordMaxTextBytes),
	}
}

/**
 * The sandbox executor flattens console output to strings and encodes the
 * level as a leading `[warn] ` / `[error] ` marker. Recover the structured
 * level so readers can filter and colour by it instead of pattern-matching
 * message text.
 */
function splitLeveledLogMessage(message: string): {
	level: RunLogLevel
	message: string
} {
	for (const level of runLogLevelValues) {
		const marker = `[${level}] `
		if (message.startsWith(marker)) {
			return { level, message: message.slice(marker.length) }
		}
	}
	return { level: 'log', message }
}

function normalizeLogs(
	logs: Array<RunRecordLogInput> | undefined,
): Array<RunLogEntryInput> {
	return (logs ?? [])
		.slice(-runRecordMaxLogEntriesPerRun)
		.map((entry, index) => {
			if (typeof entry === 'string') {
				const split = splitLeveledLogMessage(String(entry))
				return {
					sequence: index,
					level: split.level,
					message: truncateUtf8(split.message, runRecordMaxTextBytes),
					fieldsJson: null,
				}
			}
			return {
				sequence: index,
				level: entry.level ?? 'log',
				message: truncateUtf8(String(entry.message), runRecordMaxTextBytes),
				fieldsJson: entry.fields == null ? null : serializeJson(entry.fields),
			}
		})
}

/**
 * Stamp started_by onto a run context when the caller passes a request and
 * the context does not already set it. Call sites can also set `startedBy`
 * explicitly (for example after resolving a token name label).
 */
export function withRunStartedBy(
	context: RunRecordContext,
	request?: RequestContext | null,
	label?: string | null,
): RunRecordContext {
	if (context.startedBy) {
		return {
			...context,
			startedBy: normalizeRunStartedBy(context.startedBy),
		}
	}
	const startedBy = runStartedByFromRequest(request, { label })
	if (!startedBy) return context
	return { ...context, startedBy }
}

function buildRunRow(input: {
	handle: RunRecordHandle
	status: RunStatus
	finishedAt: string | null
	durationMs: number | null
	errorName: string | null
	errorMessage: string | null
	updatedAt: string
}): RunLogRowInput {
	const context = input.handle.context
	return {
		id: input.handle.id,
		surface: context.surface,
		status: input.status,
		name: normalizeOptionalString(context.name),
		packageId: normalizeOptionalString(context.packageId),
		kodyId: normalizeOptionalString(context.kodyId),
		sourceId: normalizeOptionalString(context.sourceId),
		publishedCommit: normalizeOptionalString(context.publishedCommit),
		storageId: normalizeOptionalString(context.storageId),
		jobId: normalizeOptionalString(context.jobId),
		workflowId: normalizeOptionalString(context.workflowId),
		invocationId: normalizeOptionalString(context.invocationId),
		sessionId: normalizeOptionalString(context.sessionId),
		idempotencyKey: normalizeOptionalString(context.idempotencyKey),
		parentRunId: normalizeOptionalString(context.parentRunId),
		startedAt: input.handle.startedAt,
		finishedAt: input.finishedAt,
		durationMs: input.durationMs,
		errorName: input.errorName,
		errorMessage: input.errorMessage,
		startedBy: normalizeRunStartedBy(context.startedBy),
		metadataJson: serializeJson(context.metadata ?? {}),
		createdAt: input.handle.startedAt,
		updatedAt: input.updatedAt,
	}
}

function runLogBinding(env: Env) {
	return (env as Partial<Env>).RUN_LOG ?? null
}

export function runLogRpc(input: { env: Env; userId: OwnerId }): RunLogRpc {
	const namespace = runLogBinding(input.env)
	if (!namespace) {
		throw new Error('RUN_LOG Durable Object binding is not configured.')
	}
	return namespace.get(
		namespace.idFromName(runLogDurableObjectName(input.userId)),
	) as unknown as RunLogRpc
}

/**
 * Never throws: a run record is observability, so a broken record must not
 * fail the run it observes. Callers treat a `null` handle as "not recording"
 * and keep going. Same contract as `recordUsage`.
 */
export function beginRunRecord(input: {
	env: Env
	userId?: OwnerId | null
	context?: RunRecordContext | null
	/** Live request used to stamp started_by when context omits it. */
	request?: RequestContext | null
	/** Optional display label (API token name); never a secret. */
	startedByLabel?: string | null
	waitUntil?: (promise: Promise<unknown>) => void
}): RunRecordHandle | null {
	const namespace = runLogBinding(input.env)
	const userId = runLogOwnerId(input.userId)
	const context = input.context
		? withRunStartedBy(input.context, input.request, input.startedByLabel)
		: null
	if (!namespace || !userId || !context) return null

	{
		const attempt1 = Result.try({
			try: () => {
				const id = crypto.randomUUID()
				const startedAt = new Date(
					Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
				).toISOString()
				const persistence = runPersistenceForContext(context)
				const handle: RunRecordHandle = {
					id,
					userId,
					startedAt,
					persistence,
					context,
				}

				if (persistence === 'eager') {
					const run = buildRunRow({
						handle,
						status: 'running',
						finishedAt: null,
						durationMs: null,
						errorName: null,
						errorMessage: null,
						updatedAt: startedAt,
					})
					// A dropped startRun is deliberately harmless: finishRun upserts the
					// complete row. That is why begin can stay off the request critical path.
					// Keyed execute must use {@link claimRunRecord} instead so the running
					// row is visible before work starts (replay / in-progress lookups).
					const startPromise = runLogRpc({ env: input.env, userId })
						.startRun({ run })
						.catch((error: unknown) => {
							console.warn('run-record-start-failed', error)
						})
					if (input.waitUntil) {
						input.waitUntil(startPromise)
					} else {
						void startPromise
					}
				}

				return { kind: 'return' as const, value: handle }
			},
			catch: (error) => error,
		})
		if (Result.isFailure(attempt1)) {
			const error = attempt1.failure

			console.warn('run-record-begin-failed', error)
			return null
		} else {
			return attempt1.success.value
		}
	}
}

/**
 * Await a running-row insert for a handle {@link beginRunRecord} already
 * minted. `startRun` is INSERT OR IGNORE, so a finish that landed first is
 * left alone. Never throws.
 *
 * Hosted execute calls this before handing a run id back at the transport
 * budget. The fire-and-forget begin stays off the fast path; the follow
 * response waits until `runGet` can see the row.
 */
export const ensureRunRecordStarted = Effect.fn(
	'service.ensureRunRecordStarted',
)(function* (input: {
	env: Env
	handle: RunRecordHandle | null
	/**
	 * Hold the running row until this ISO time instead of healing it at the
	 * surface TTL. Set by an owner that ends the run itself by then.
	 */
	staleAfter?: string
}): Effect.fn.Return<boolean, unknown> {
	const handle = input.handle
	if (!handle || handle.persistence !== 'eager') return false
	if (!runLogBinding(input.env)) return false
	{
		const attempt2 = yield* Effect.exit(
			Effect.gen(function* () {
				const run = buildRunRow({
					handle,
					status: 'running',
					finishedAt: null,
					durationMs: null,
					errorName: null,
					errorMessage: null,
					updatedAt: handle.startedAt,
				})
				yield* durableObject('service.ensureRunRecordStarted.startRun', () =>
					runLogRpc({ env: input.env, userId: handle.userId }).startRun({
						run,
						...(input.staleAfter ? { staleAfter: input.staleAfter } : {}),
					}),
				).pipe(Effect.mapError(outboundCause))
				return true
			}),
		)
		if (Exit.isFailure(attempt2)) {
			const error = Cause.squash(attempt2.cause)

			console.warn('run-record-ensure-start-failed', error)
			return false
		}
		return attempt2.value
	}
})

/**
 * Take one of the owner's package event delivery slots. Fails open
 * (`claimed: true`) when the run log is unavailable, so a run-log outage
 * never stalls events.
 */
export const claimPackageEventSlot = Effect.fn('service.claimPackageEventSlot')(
	function* (input: {
		env: Env
		userId: OwnerId
		id: string
		limit: number
		expiresAt: string
	}): Effect.fn.Return<{ claimed: boolean; inFlight: number | null }, unknown> {
		if (!runLogBinding(input.env)) return { claimed: true, inFlight: null }
		{
			const attempt3 = yield* Effect.exit(
				Effect.gen(function* () {
					return yield* durableObject('service.claimPackageEventSlot', () =>
						runLogRpc(input).claimPackageEventSlot({
							id: input.id,
							limit: input.limit,
							expiresAt: input.expiresAt,
						}),
					).pipe(Effect.mapError(outboundCause))
				}),
			)
			if (Exit.isFailure(attempt3)) {
				const error = Cause.squash(attempt3.cause)

				console.warn('run-record-package-event-slot-claim-failed', error)
				return { claimed: true, inFlight: null }
			}
			return attempt3.value
		}
	},
)

/** Never throws: an unreleased slot expires on its own. */
export const releasePackageEventSlot = Effect.fn(
	'service.releasePackageEventSlot',
)(function* (input: { env: Env; userId: OwnerId; id: string }) {
	if (!runLogBinding(input.env)) return
	{
		const attempt4 = yield* Effect.exit(
			Effect.gen(function* () {
				yield* durableObject('service.releasePackageEventSlot', () =>
					runLogRpc(input).releasePackageEventSlot({ id: input.id }),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt4)) {
			const error = Cause.squash(attempt4.cause)

			console.warn('run-record-package-event-slot-release-failed', error)
		}
	}
})

/**
 * Start a webhook delivery attempt unless `limit` of the owner's other
 * deliveries are already started. Fails open (`started: true`) when the run
 * log is unavailable, so a run-log outage never stalls deliveries.
 */
export const startWebhookDeliveryAttemptRecord = Effect.fn(
	'service.startWebhookDeliveryAttemptRecord',
)(function* (input: {
	env: Env
	handle: RunRecordHandle | null
	staleAfter: string
	limit: number
}): Effect.fn.Return<{ started: boolean; inFlight: number | null }, unknown> {
	const handle = input.handle
	if (!handle || handle.persistence !== 'eager' || !runLogBinding(input.env)) {
		return { started: true, inFlight: null }
	}
	{
		const attempt5 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* durableObject(
					'service.startWebhookDeliveryAttemptRecord.startWebhookDeliveryAttempt',
					() =>
						runLogRpc({
							env: input.env,
							userId: handle.userId,
						}).startWebhookDeliveryAttempt({
							run: buildRunRow({
								handle,
								status: 'running',
								finishedAt: null,
								durationMs: null,
								errorName: null,
								errorMessage: null,
								updatedAt: handle.startedAt,
							}),
							staleAfter: input.staleAfter,
							limit: input.limit,
						}),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt5)) {
			const error = Cause.squash(attempt5.cause)

			console.warn('run-record-webhook-attempt-start-failed', error)
			return { started: true, inFlight: null }
		}
		return attempt5.value
	}
})

/**
 * Persist the handle's current metadata onto its still-running row, so keyed
 * retries that land mid-run see it. A finished row is left alone. Never throws.
 */
export const updateRunningRunRecordMetadata = Effect.fn(
	'service.updateRunningRunRecordMetadata',
)(function* (input: {
	env: Env
	handle: RunRecordHandle | null
}): Effect.fn.Return<boolean, unknown> {
	const handle = input.handle
	if (!handle || handle.persistence !== 'eager') return false
	if (!runLogBinding(input.env)) return false
	{
		const attempt6 = yield* Effect.exit(
			Effect.gen(function* () {
				const { updated } = yield* durableObject(
					'service.updateRunningRunRecordMetadata.updateRunningMetadata',
					() =>
						runLogRpc({
							env: input.env,
							userId: handle.userId,
						}).updateRunningMetadata({
							runId: handle.id,
							metadataJson: serializeJson(handle.context.metadata ?? {}),
						}),
				).pipe(Effect.mapError(outboundCause))
				return updated
			}),
		)
		if (Exit.isFailure(attempt6)) {
			const error = Cause.squash(attempt6.cause)

			console.warn('run-record-update-metadata-failed', error)
			return false
		}
		return attempt6.value
	}
})

/**
 * Awaited claim for keyed runs (execute with `idempotencyKey`). Returns the
 * existing owner when the key is already taken so callers can replay or report
 * in-progress without starting a duplicate sandbox.
 *
 * Never throws: same observability contract as {@link beginRunRecord}.
 */
export const claimRunRecord = Effect.fn('service.claimRunRecord')(
	function* (input: {
		env: Env
		userId?: OwnerId | null
		context?: RunRecordContext | null
		request?: RequestContext | null
		startedByLabel?: string | null
	}): Effect.fn.Return<
		| { claimed: true; handle: RunRecordHandle }
		| { claimed: false; run: RunRecord }
		| null,
		unknown
	> {
		const namespace = runLogBinding(input.env)
		const userId = runLogOwnerId(input.userId)
		const stamped = input.context
			? withRunStartedBy(input.context, input.request, input.startedByLabel)
			: null
		if (!namespace || !userId || !stamped) return null
		const idempotencyKey = normalizeOptionalString(stamped.idempotencyKey)
		if (!idempotencyKey) return null

		{
			const attempt7 = yield* Effect.exit(
				Effect.gen(function* () {
					const startedAt = new Date(
						yield* Clock.currentTimeMillis,
					).toISOString()
					const context = {
						...stamped,
						idempotencyKey,
					}
					const handle: RunRecordHandle = {
						id: crypto.randomUUID(),
						userId,
						startedAt,
						persistence: runPersistenceForContext(context),
						context,
					}
					const run = buildRunRow({
						handle,
						status: 'running',
						finishedAt: null,
						durationMs: null,
						errorName: null,
						errorMessage: null,
						updatedAt: startedAt,
					})
					const claimed = yield* durableObject(
						'service.claimRunRecord.claimRun',
						() =>
							runLogRpc({ env: input.env, userId }).claimRun({
								run,
							}),
					).pipe(Effect.mapError(outboundCause))
					if (!claimed.claimed) {
						return { claimed: false as const, run: claimed.run }
					}
					return { claimed: true as const, handle }
				}),
			)
			if (Exit.isFailure(attempt7)) {
				const error = Cause.squash(attempt7.cause)

				console.warn('run-record-claim-failed', error)
				return null
			}
			return attempt7.value
		}
	},
)

/**
 * Never throws: a broken run record must not fail the observed run. Terminal
 * job counters and activation state update inside the DO finish from zero /
 * existing dedicated rows — no D1 seed pass.
 */
export const finishRunRecord = Effect.fn('service.finishRunRecord')(
	function* (input: {
		env: Env
		handle: RunRecordHandle | null
		status: RunTerminalStatus
		logs?: Array<RunRecordLogInput>
		error?: unknown
		/**
		 * Optional JSON-serializable handler result retained under
		 * `metadata.result` (bounded; see {@link snapshotRunRecordResult}).
		 */
		result?: unknown
		waitUntil?: (promise: Promise<unknown>) => void
		/**
		 * Persist an error without fanning it out to `run.error.recorded`
		 * subscribers, e.g. a durable workflow step attempt the engine retries.
		 */
		skipErrorSubscriptions?: boolean
	}): Effect.fn.Return<boolean, unknown> {
		const handle = input.handle
		if (!handle) return false
		if (handle.persistence === 'on-failure' && input.status === 'success') {
			return true
		}

		let persistedRun: RunLogRowInput | null = null
		{
			const attempt8 = yield* Effect.exit(
				Effect.gen(function* () {
					if (runLogBinding(input.env)) {
						const finishedAt = new Date(
							yield* Clock.currentTimeMillis,
						).toISOString()
						const durationMs = Math.max(
							0,
							Date.parse(finishedAt) - Date.parse(handle.startedAt),
						)
						const { errorName, errorMessage } = getErrorFields(input.error)
						const metadata =
							input.result === undefined
								? handle.context.metadata
								: {
										...handle.context.metadata,
										result: snapshotRunRecordResult(input.result),
									}
						const run = buildRunRow({
							handle: {
								...handle,
								context: {
									...handle.context,
									metadata,
								},
							},
							status: input.status,
							finishedAt,
							durationMs,
							errorName,
							errorMessage,
							updatedAt: finishedAt,
						})
						const finishResult = yield* durableObject(
							'service.finishRunRecord.finishRun',
							() =>
								runLogRpc({
									env: input.env,
									userId: handle.userId,
								}).finishRun({
									run,
									logs: normalizeLogs(input.logs),
								}),
						).pipe(Effect.mapError(outboundCause))
						// Scheduled late finishes may be fenced (`wrote: false`); do not
						// treat them as persisted or dispatch run.error for a no-op write.
						if (finishResult.wrote) {
							persistedRun = run
						}
					}
				}),
			)
			if (Exit.isFailure(attempt8)) {
				const error = Cause.squash(attempt8.cause)

				console.warn('run-record-finish-failed', error)
			}
		}

		if (!persistedRun) return false
		if (input.skipErrorSubscriptions === true) return true
		const sideEffects = dispatchTerminalRunRecordSideEffects({
			env: input.env,
			handle,
			persistedRun,
			status: input.status,
			waitUntil: input.waitUntil,
		})
		if (input.waitUntil) {
			input.waitUntil(runEdge(sideEffects))
		} else {
			yield* sideEffects
		}
		return true
	},
)

/**
 * Mint a run handle without writing it. `id` and `startedAt` let a caller that
 * writes the same run from more than one isolate (webhook ack ingress and its
 * queue consumer) address one row. Never throws.
 */
export function createRunRecordHandle(input: {
	env: Env
	userId?: OwnerId | null
	context?: RunRecordContext | null
	request?: RequestContext | null
	startedByLabel?: string | null
	id?: string | null
	startedAt?: string | null
}): RunRecordHandle | null {
	const namespace = runLogBinding(input.env)
	const userId = runLogOwnerId(input.userId)
	const context = input.context
		? withRunStartedBy(input.context, input.request, input.startedByLabel)
		: null
	if (!namespace || !userId || !context) return null
	{
		const attempt9 = Result.try({
			try: () => {
				return {
					kind: 'return' as const,
					value: {
						id: normalizeOptionalString(input.id) ?? crypto.randomUUID(),
						userId,
						startedAt:
							normalizeOptionalString(input.startedAt) ??
							new Date(
								Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
							).toISOString(),
						persistence: runPersistenceForContext(context),
						context,
					},
				}
			},
			catch: (error) => error,
		})
		if (Result.isFailure(attempt9)) {
			const error = attempt9.failure

			console.warn('run-record-begin-failed', error)
			return null
		} else {
			return attempt9.success.value
		}
	}
}

/**
 * One-RPC terminal write for callers that have no work between begin and
 * finish. Equivalent to minting a handle and calling `finishRunRecord` without
 * `beginRunRecord` (finish already upserts a complete row). Prefer this over a
 * no-op begin when the surface is known to be terminal-only. Pass `id` to
 * finish a row an earlier writer already started.
 */
export const recordRunRecord = Effect.fn('service.recordRunRecord')(
	function* (input: {
		env: Env
		userId?: OwnerId | null
		context?: RunRecordContext | null
		request?: RequestContext | null
		startedByLabel?: string | null
		id?: string | null
		status: RunTerminalStatus
		logs?: Array<RunRecordLogInput>
		error?: unknown
		result?: unknown
		startedAt?: string | null
		waitUntil?: (promise: Promise<unknown>) => void
	}): Effect.fn.Return<RunRecordHandle | null, unknown> {
		const handle = createRunRecordHandle(input)
		if (!handle) return null
		const persisted = yield* finishRunRecord({
			env: input.env,
			handle,
			status: input.status,
			logs: input.logs,
			error: input.error,
			result: input.result,
			waitUntil: input.waitUntil,
		})
		return persisted ? handle : null
	},
)

export const listRunRecords = Effect.fn('service.listRunRecords')(
	function* (input: {
		env: Env
		userId: OwnerId
		filter?: RunRecordFilter | null
		limit?: number | null
		cursor?: string | null
	}): Effect.fn.Return<RunRecordPage, unknown> {
		if (!runLogBinding(input.env)) {
			return { runs: [], nextCursor: null }
		}
		const limit = Math.min(
			Math.max(input.limit ?? runRecordDefaultPageSize, 1),
			runRecordMaxPageSize,
		)
		return yield* durableObject('service.listRunRecords.listRuns', () =>
			runLogRpc({ env: input.env, userId: input.userId }).listRuns({
				surface: input.filter?.surface ?? null,
				status: input.filter?.status ?? null,
				packageId: normalizeOptionalString(input.filter?.packageId),
				jobId: normalizeOptionalString(input.filter?.jobId),
				workflowId: normalizeOptionalString(input.filter?.workflowId),
				name: normalizeOptionalString(input.filter?.name),
				since: normalizeOptionalIsoTimestamp(input.filter?.since),
				until: normalizeOptionalIsoTimestamp(input.filter?.until),
				errorTriage: input.filter?.errorTriage ?? null,
				startedByUserId: normalizeOptionalString(input.filter?.startedByUserId),
				executionContextId: normalizeOptionalString(
					input.filter?.executionContextId,
				),
				limit,
				cursor: input.cursor ?? null,
			}),
		).pipe(Effect.mapError(outboundCause))
	},
)

export const workflowAttemptStoppedErrorName = 'workflow_attempt_stopped'

const workflowAttemptStoppedTriageNote =
	'auto-ignored: the durable workflow ran this step again'

/**
 * Close the `running` rows a durable workflow instance left behind when a
 * step attempt's isolate was killed before its finish write (CPU or memory
 * limit, eviction). `outcome` says what happened next: `retried` and
 * `succeeded` close them as ignored history; `failed` (the workflow's final
 * failure) leaves them open and notifies `run.error.recorded` subscribers,
 * since no later attempt reported the failure. Never throws.
 */
export const closeStoppedWorkflowAttemptRuns = Effect.fn(
	'service.closeStoppedWorkflowAttemptRuns',
)(function* (input: {
	env: Env
	userId?: OwnerId | null
	workflowId: string
	outcome: 'retried' | 'succeeded' | 'failed'
	/** Appended to the failed rows' message (what the owner can do next). */
	failureHint?: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<Array<string>, unknown> {
	const userId = runLogOwnerId(input.userId)
	if (!runLogBinding(input.env) || !userId) return []
	const failed = input.outcome === 'failed'
	const attempt10 = yield* Effect.exit(
		durableObject(
			'service.closeStoppedWorkflowAttemptRuns.interruptRunningWorkflowRuns',
			() =>
				runLogRpc({
					env: input.env,
					userId,
				}).interruptRunningWorkflowRuns({
					workflowId: input.workflowId,
					errorName: workflowAttemptStoppedErrorName,
					errorMessage: failed
						? `This workflow step attempt stopped before it recorded a result (for example, it hit the CPU or memory limit), and the workflow failed.${input.failureHint ? ` ${input.failureHint}` : ''}`
						: 'This workflow step attempt stopped before it recorded a result (for example, it hit the CPU or memory limit), and the workflow ran the step again.',
					errorTriage: failed ? null : 'ignored',
					triageNote: failed ? null : workflowAttemptStoppedTriageNote,
					triagedBy: failed ? null : 'system:workflow-retry',
				}),
		).pipe(Effect.mapError(outboundCause)),
	)
	if (Exit.isFailure(attempt10)) {
		const error = Cause.squash(attempt10.cause)

		console.warn('workflow-attempt-runs-close-failed', error)
		return []
	}
	const closed = attempt10.value
	if (failed && closed.length > 0) {
		const { dispatchRunErrorSubscriptionEvents } = yield* outbound(
			'service.closeStoppedWorkflowAttemptRuns.loadModule',
			() => import('./package-subscriptions.ts'),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
		yield* Effect.all(
			closed.map((run) =>
				Effect.matchCause(
					((run) =>
						dispatchRunErrorSubscriptionEvents({
							env: input.env,
							userId,
							run: runLogRowFromRecord(run),
							waitUntil: input.waitUntil,
						}))(run),
					{
						onSuccess: (value) => ({ status: 'fulfilled' as const, value }),
						onFailure: (cause) => ({
							status: 'rejected' as const,
							reason: Cause.squash(cause),
						}),
					},
				),
			),
			{ concurrency: 'unbounded' },
		)
	}
	return closed.map((run) => run.id)
})

function runLogRowFromRecord(run: RunRecord): RunLogRowInput {
	return {
		id: run.id,
		surface: run.surface,
		status: run.status,
		name: run.name,
		packageId: run.packageId,
		kodyId: run.kodyId,
		sourceId: run.sourceId,
		publishedCommit: run.publishedCommit,
		storageId: run.storageId,
		jobId: run.jobId,
		workflowId: run.workflowId,
		invocationId: run.invocationId,
		sessionId: run.sessionId,
		idempotencyKey: run.idempotencyKey,
		parentRunId: run.parentRunId,
		startedAt: run.startedAt,
		finishedAt: run.finishedAt,
		durationMs: run.durationMs,
		errorName: run.errorName,
		errorMessage: run.errorMessage,
		startedBy: run.startedBy,
		metadataJson: serializeJson(run.metadata),
		createdAt: run.startedAt,
		updatedAt: run.finishedAt ?? run.startedAt,
	}
}

export type UpdateRunErrorTriageOutcome =
	| { ok: true; run: RunRecord }
	| { ok: false; reason: 'not_found' }
	| { ok: false; reason: 'not_error'; status: RunStatus; runId: string }
	| { ok: false; reason: 'unavailable' }

/**
 * Soft-triage a retained error run (`ignored` / `resolved`) or clear triage
 * (`errorTriage: null`). Non-destructive: error details stay on the record.
 */
export const updateRunErrorTriage = Effect.fn('service.updateRunErrorTriage')(
	function* (input: {
		env: Env
		userId: OwnerId
		runId: string
		errorTriage: RunErrorTriage | null
		triageNote?: string | null
	}): Effect.fn.Return<UpdateRunErrorTriageOutcome, unknown> {
		if (!runLogBinding(input.env)) return { ok: false, reason: 'unavailable' }
		// Treat omitted / undefined note as preserve. Pass an explicit boolean over
		// DO RPC so we do not depend on `undefined` surviving structured clone.
		const preserveTriageNote = input.triageNote === undefined
		return yield* durableObject('service.updateRunErrorTriage', () =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).updateRunErrorTriage({
				runId: input.runId,
				errorTriage: input.errorTriage,
				preserveTriageNote,
				triageNote: preserveTriageNote ? null : (input.triageNote ?? null),
				triagedBy: input.userId,
			}),
		).pipe(Effect.mapError(outboundCause))
	},
)

export type BulkUpdateRunErrorTriageOutcome =
	| BulkUpdateRunErrorTriageResult
	| { reason: 'unavailable' }

/**
 * Soft-triage a bounded set of retained errors selected by ids or exact-match
 * filters. Execution outcomes and error details are never rewritten.
 */
export const bulkUpdateRunErrorTriage = Effect.fn(
	'service.bulkUpdateRunErrorTriage',
)(function* (input: {
	env: Env
	userId: OwnerId
	runIds?: Array<string> | null
	filter?: BulkUpdateRunErrorTriageFilter | null
	errorTriage: RunErrorTriage | null
	triageNote?: string | null
	limit?: number | null
	dryRun?: boolean
}): Effect.fn.Return<BulkUpdateRunErrorTriageOutcome, unknown> {
	if (!runLogBinding(input.env)) return { reason: 'unavailable' }
	const preserveTriageNote = input.triageNote === undefined
	return yield* durableObject('service.bulkUpdateRunErrorTriage', () =>
		runLogRpc({
			env: input.env,
			userId: input.userId,
		}).bulkUpdateRunErrorTriage({
			runIds: input.runIds ?? null,
			filter: input.filter ?? null,
			errorTriage: input.errorTriage,
			preserveTriageNote,
			triageNote: preserveTriageNote ? null : (input.triageNote ?? null),
			triagedBy: input.userId,
			limit: Math.min(
				Math.max(input.limit ?? runRecordMaxPageSize, 1),
				runRecordMaxPageSize,
			),
			dryRun: input.dryRun ?? false,
		}),
	).pipe(Effect.mapError(outboundCause))
})

export const getRunRecord = Effect.fn('service.getRunRecord')(
	function* (input: {
		env: Env
		userId: OwnerId
		runId: string
	}): Effect.fn.Return<
		{ run: RunRecord; logs: Array<RunRecordLog> } | null,
		unknown
	> {
		if (!runLogBinding(input.env)) return null
		return yield* durableObject('service.getRunRecord.getRun', () =>
			runLogRpc({ env: input.env, userId: input.userId }).getRun({
				runId: input.runId,
			}),
		).pipe(Effect.mapError(outboundCause))
	},
)

export const getRunRecordByIdempotencyKey = Effect.fn(
	'service.getRunRecordByIdempotencyKey',
)(function* (input: {
	env: Env
	userId: OwnerId
	idempotencyKey: string
	surface?: RunRecordContext['surface'] | null
}): Effect.fn.Return<RunRecord | null, unknown> {
	const key = normalizeOptionalString(input.idempotencyKey)
	if (!runLogBinding(input.env) || !key) return null
	return yield* durableObject(
		'service.getRunRecordByIdempotencyKey.getRunByIdempotencyKey',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).getRunByIdempotencyKey({
				idempotencyKey: key,
				surface: input.surface ?? null,
			}),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Release a claimed `running` row after setup failure (before sandbox work).
 * Never throws. Terminal rows are left alone so legitimate finishes stay put.
 */
export const abandonRunRecord = Effect.fn('service.abandonRunRecord')(
	function* (input: {
		env: Env
		handle: RunRecordHandle | null
	}): Effect.fn.Return<void, unknown> {
		const handle = input.handle
		if (!handle || !runLogBinding(input.env)) return
		{
			const attempt11 = yield* Effect.exit(
				Effect.gen(function* () {
					yield* durableObject(
						'service.abandonRunRecord.deleteRunIfRunning',
						() =>
							runLogRpc({
								env: input.env,
								userId: handle.userId,
							}).deleteRunIfRunning({ runId: handle.id }),
					).pipe(Effect.mapError(outboundCause))
				}),
			)
			if (Exit.isFailure(attempt11)) {
				const error = Cause.squash(attempt11.cause)

				console.warn('run-record-abandon-failed', error)
			}
		}
	},
)

/**
 * Claim a keyed package invocation: idempotency-ledger claim plus eager
 * run-record begin in ONE awaited on-path DO RPC. Unlike {@link beginRunRecord}
 * this is correctness, not observability — a failed claim must fail the
 * invocation — so errors propagate to the caller instead of being swallowed.
 */
export const claimPackageInvocationRecord = Effect.fn(
	'service.claimPackageInvocationRecord',
)(function* (input: {
	env: Env
	userId: OwnerId
	/** `null` when the caller owns the run record (workflow-sourced invokes). */
	context: RunRecordContext | null
	request?: RequestContext | null
	startedByLabel?: string | null
	invocation: PackageInvocationClaimInput
	/** ISO cutoff for in-place stale `in_progress` reclaims. */
	staleBefore: string
	/**
	 * ISO cutoff for same-`claimOwner` reclaims of a fresh `in_progress` row.
	 * Omit to disable same-owner reclaim (only the global stale window applies).
	 */
	sameOwnerStaleBefore?: string
}): Effect.fn.Return<
	| {
			outcome: 'claimed'
			invocationId: string
			claimUpdatedAt: string
			reclaimed: boolean
			handle: RunRecordHandle | null
	  }
	| { outcome: 'existing'; record: PackageInvocationLedgerRecord },
	unknown
> {
	let handle: RunRecordHandle | null = null
	let run: RunLogRowInput | null = null
	if (input.context) {
		const context = withRunStartedBy(
			input.context,
			input.request,
			input.startedByLabel,
		)
		const startedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
		handle = {
			id: crypto.randomUUID(),
			userId: input.userId,
			startedAt,
			persistence: runPersistenceForContext(context),
			context,
		}
		run = buildRunRow({
			handle,
			status: 'running',
			finishedAt: null,
			durationMs: null,
			errorName: null,
			errorMessage: null,
			updatedAt: startedAt,
		})
	}
	const claimed = yield* durableObject(
		'service.claimPackageInvocationRecord.claimPackageInvocation',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).claimPackageInvocation({
				invocation: input.invocation,
				staleBefore: input.staleBefore,
				...(input.sameOwnerStaleBefore
					? { sameOwnerStaleBefore: input.sameOwnerStaleBefore }
					: {}),
				run,
				// Same RPC as the running row: an isolate killed before finish still
				// has a diagnostic line for Activity and runGet.
				initialLogs: run
					? [
							{
								sequence: 0,
								level: 'info',
								message: packageInvocationStartedLog(
									input.context?.name ?? input.invocation.exportName,
								),
								fieldsJson: null,
							},
						]
					: undefined,
			}),
	).pipe(Effect.mapError(outboundCause))
	if (claimed.outcome === 'existing') {
		return claimed
	}
	if (handle) {
		// Stale reclaims keep the original ledger row id; the run record must
		// reference the invocation id that actually owns the claim.
		handle.context = { ...handle.context, invocationId: claimed.invocationId }
	}
	return { ...claimed, handle }
})

export const getPackageInvocationRecord = Effect.fn(
	'service.getPackageInvocationRecord',
)(function* (input: {
	env: Env
	userId: OwnerId
	key: PackageInvocationLedgerKey
}): Effect.fn.Return<PackageInvocationLedgerRecord | null, unknown> {
	return yield* durableObject(
		'service.getPackageInvocationRecord.getPackageInvocation',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).getPackageInvocation(input.key),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Terminal ledger response and run-record finish in ONE awaited on-path DO
 * RPC — the counterpart to {@link claimPackageInvocationRecord}. RPC failures
 * propagate (the caller decides whether a lost terminal write may poison the
 * key); run-error subscription side effects shared with
 * {@link finishRunRecord} never throw and are scheduled on `waitUntil` when
 * provided.
 */
export const finishPackageInvocationRecord = Effect.fn(
	'service.finishPackageInvocationRecord',
)(function* (input: {
	env: Env
	userId: OwnerId
	handle: RunRecordHandle | null
	invocationId: string
	claimUpdatedAt: string
	ledgerStatus: 'completed' | 'failed'
	/** Bounded replay cache JSON; `null` drops the replay (oversized). */
	responseJson: string | null
	status: RunTerminalStatus
	logs?: Array<RunRecordLogInput>
	error?: unknown
	result?: unknown
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<
	{
		ledgerUpdated: boolean
		record: PackageInvocationLedgerRecord | null
	},
	unknown
> {
	const handle = input.handle
	let run: RunLogRowInput | null = null
	if (handle) {
		const finishedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
		const durationMs = Math.max(
			0,
			Date.parse(finishedAt) - Date.parse(handle.startedAt),
		)
		const { errorName, errorMessage } = getErrorFields(input.error)
		const metadata =
			input.result === undefined
				? handle.context.metadata
				: {
						...handle.context.metadata,
						result: snapshotRunRecordResult(input.result),
					}
		run = buildRunRow({
			handle: {
				...handle,
				context: {
					...handle.context,
					metadata,
				},
			},
			status: input.status,
			finishedAt,
			durationMs,
			errorName,
			errorMessage,
			updatedAt: finishedAt,
		})
	}
	const finished = yield* durableObject(
		'service.finishPackageInvocationRecord.finishPackageInvocation',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).finishPackageInvocation({
				invocationId: input.invocationId,
				claimUpdatedAt: input.claimUpdatedAt,
				status: input.ledgerStatus,
				responseJson: input.responseJson,
				run,
				logs: run ? normalizeLogs(input.logs) : [],
			}),
	).pipe(Effect.mapError(outboundCause))
	if (handle && run) {
		const sideEffects = dispatchTerminalRunRecordSideEffects({
			env: input.env,
			handle,
			persistedRun: run,
			status: input.status,
			waitUntil: input.waitUntil,
		})
		if (input.waitUntil) {
			input.waitUntil(runEdge(sideEffects))
		} else {
			yield* sideEffects
		}
	}
	return finished
})

/**
 * Release a claim whose execution never started. Deletes the still-`in_progress`
 * ledger row so retries are not poisoned, and finishes the attempt's `running`
 * run as an error with diagnostic logs (so Activity keeps pre-execution
 * evidence instead of a vanished zero-log attempt).
 */
/**
 * Persist a successful execute outcome onto an `in_progress` claim (and its
 * run row) when the atomic terminal finish fails. The staged `response_json`
 * fences reclaim so retries promote the ledger without re-executing.
 */
export const stagePackageInvocationResultRecord = Effect.fn(
	'service.stagePackageInvocationResultRecord',
)(function* (input: {
	env: Env
	userId: OwnerId
	handle: RunRecordHandle | null
	invocationId: string
	claimUpdatedAt: string
	responseJson: string | null
	status: RunTerminalStatus
	logs?: Array<RunRecordLogInput>
	error?: unknown
	result?: unknown
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<
	{
		staged: boolean
		claimUpdatedAt: string | null
		record: PackageInvocationLedgerRecord | null
	},
	unknown
> {
	const handle = input.handle
	let run: RunLogRowInput | null = null
	if (handle) {
		const finishedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
		const durationMs = Math.max(
			0,
			Date.parse(finishedAt) - Date.parse(handle.startedAt),
		)
		const { errorName, errorMessage } = getErrorFields(input.error)
		const metadata =
			input.result === undefined
				? handle.context.metadata
				: {
						...handle.context.metadata,
						result: snapshotRunRecordResult(input.result),
					}
		run = buildRunRow({
			handle: {
				...handle,
				context: {
					...handle.context,
					metadata,
				},
			},
			status: input.status,
			finishedAt,
			durationMs,
			errorName,
			errorMessage,
			updatedAt: finishedAt,
		})
	}
	const staged = yield* durableObject(
		'service.stagePackageInvocationResultRecord.stagePackageInvocationResult',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).stagePackageInvocationResult({
				invocationId: input.invocationId,
				claimUpdatedAt: input.claimUpdatedAt,
				responseJson: input.responseJson,
				run,
				logs: run ? normalizeLogs(input.logs) : [],
			}),
	).pipe(Effect.mapError(outboundCause))
	if (staged.staged && handle && run) {
		const sideEffects = dispatchTerminalRunRecordSideEffects({
			env: input.env,
			handle,
			persistedRun: run,
			status: input.status,
			waitUntil: input.waitUntil,
		})
		if (input.waitUntil) {
			input.waitUntil(runEdge(sideEffects))
		} else {
			yield* sideEffects
		}
	}
	return staged
})

/**
 * Refresh `updated_at` on a live claim after a successful execute whose
 * terminal persist failed when staging is also unavailable, so same-owner
 * reclaim grace does not treat the original claim timestamp as already expired.
 */
export const touchPackageInvocationRecord = Effect.fn(
	'service.touchPackageInvocationRecord',
)(function* (input: {
	env: Env
	userId: OwnerId
	invocationId: string
	claimUpdatedAt: string
}): Effect.fn.Return<
	{
		touched: boolean
		claimUpdatedAt: string | null
		record: PackageInvocationLedgerRecord | null
	},
	unknown
> {
	return yield* durableObject(
		'service.touchPackageInvocationRecord.touchPackageInvocation',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).touchPackageInvocation({
				invocationId: input.invocationId,
				claimUpdatedAt: input.claimUpdatedAt,
			}),
	).pipe(Effect.mapError(outboundCause))
})

export const releasePackageInvocationRecord = Effect.fn(
	'service.releasePackageInvocationRecord',
)(function* (input: {
	env: Env
	userId: OwnerId
	invocationId: string
	claimUpdatedAt: string
	handle: RunRecordHandle | null
	logs?: Array<RunRecordLogInput>
	error?: unknown
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<
	{
		released: boolean
		record: PackageInvocationLedgerRecord | null
	},
	unknown
> {
	const handle = input.handle
	let run: RunLogRowInput | null = null
	if (handle) {
		const finishedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
		const durationMs = Math.max(
			0,
			Date.parse(finishedAt) - Date.parse(handle.startedAt),
		)
		const { errorName, errorMessage } = getErrorFields(input.error)
		run = buildRunRow({
			handle,
			status: 'error',
			finishedAt,
			durationMs,
			errorName,
			errorMessage,
			updatedAt: finishedAt,
		})
	}
	const released = yield* durableObject(
		'service.releasePackageInvocationRecord.releasePackageInvocation',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).releasePackageInvocation({
				invocationId: input.invocationId,
				claimUpdatedAt: input.claimUpdatedAt,
				runId: handle?.id ?? null,
				run,
				logs: run ? normalizeLogs(input.logs) : [],
			}),
	).pipe(Effect.mapError(outboundCause))
	if (handle && run && released.runFinished) {
		const sideEffects = dispatchTerminalRunRecordSideEffects({
			env: input.env,
			handle,
			persistedRun: run,
			status: 'error',
			waitUntil: input.waitUntil,
		})
		if (input.waitUntil) {
			input.waitUntil(runEdge(sideEffects))
		} else {
			yield* sideEffects
		}
	}
	return {
		released: released.released,
		record: released.record,
	}
})

/**
 * Post-terminal-write observers shared by {@link finishRunRecord} and
 * {@link finishPackageInvocationRecord}: best-effort `run.error.recorded`
 * dispatch on error. Never throws.
 */
const dispatchTerminalRunRecordSideEffects = Effect.fn(
	'service.dispatchTerminalRunRecordSideEffects',
)(function* (input: {
	env: Env
	handle: RunRecordHandle
	persistedRun: RunLogRowInput
	status: RunTerminalStatus
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<void, unknown> {
	if (input.status !== 'error') return
	if (input.handle.context.surface === 'subscription') return
	{
		const attempt12 = yield* Effect.exit(
			Effect.gen(function* () {
				// Dynamic import: a static edge to package-subscriptions pulls
				// package-invocations and deepens the account-export cycle (see the
				// matching note in finishRunRecord).
				const { dispatchRunErrorSubscriptionEvents } = yield* outbound(
					'service.dispatchTerminalRunRecordSideEffects.loadModule',
					() => import('./package-subscriptions.ts'),
					{ timeout: outboundTimeoutMs.http },
				).pipe(Effect.mapError(outboundCause))
				yield* dispatchRunErrorSubscriptionEvents({
					env: input.env,
					userId: input.handle.userId,
					run: input.persistedRun,
					waitUntil: input.waitUntil,
				})
			}),
		)
		if (Exit.isFailure(attempt12)) {
			const error = Cause.squash(attempt12.cause)

			console.warn('run-error-subscription-dispatch-failed', error)
		}
	}
})

export const summarizeRunRecords = Effect.fn('service.summarizeRunRecords')(
	function* (input: {
		env: Env
		userId: OwnerId
		since?: string | null
	}): Effect.fn.Return<RunRecordSummary, unknown> {
		const since =
			normalizeOptionalString(input.since) ?? new Date(0).toISOString()
		if (!runLogBinding(input.env)) {
			return {
				since,
				total: 0,
				errors: 0,
				ignored: 0,
				resolved: 0,
				running: 0,
				bySurface: [],
			}
		}
		return yield* durableObject('service.summarizeRunRecords.summarize', () =>
			runLogRpc({ env: input.env, userId: input.userId }).summarize({
				since,
			}),
		).pipe(Effect.mapError(outboundCause))
	},
)

export const listRunRecordStorageIds = Effect.fn(
	'service.listRunRecordStorageIds',
)(function* (input: {
	env: Env
	userId: OwnerId
}): Effect.fn.Return<Array<string>, unknown> {
	if (!runLogBinding(input.env)) return []
	return yield* durableObject(
		'service.listRunRecordStorageIds.listStorageIds',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).listStorageIds(),
	).pipe(Effect.mapError(outboundCause))
})

export const exportRunRecords = Effect.fn('service.exportRunRecords')(
	function* (input: {
		env: Env
		userId: OwnerId
		pageSize?: number
		startAfter?: string | null
	}): Effect.fn.Return<
		{
			runs: Array<RunRecord>
			logs: Array<RunRecordLog>
			packageInvocations: Array<PackageInvocationLedgerRecord>
			workflowProjections: Array<WorkflowProjectionRecord>
			jobRunObservability: Array<JobRunObservabilityRecord>
			packageRunSuccesses: Array<PackageRunSuccessRecord>
			activationMilestones: Array<ActivationMilestoneRecord>
			skillReads: Array<SkillReadEvent>
			nextStartAfter: string | null
			truncated: boolean
		},
		unknown
	> {
		if (!runLogBinding(input.env)) {
			return {
				runs: [],
				logs: [],
				packageInvocations: [],
				workflowProjections: [],
				jobRunObservability: [],
				packageRunSuccesses: [],
				activationMilestones: [],
				skillReads: [],
				nextStartAfter: null,
				truncated: false,
			}
		}
		const page = yield* durableObject(
			'service.exportRunRecords.exportRuns',
			() =>
				runLogRpc({
					env: input.env,
					userId: input.userId,
				}).exportRuns({
					pageSize: input.pageSize ?? runRecordDefaultPageSize,
					startAfter: input.startAfter ?? null,
				}),
		).pipe(Effect.mapError(outboundCause))
		return {
			...page,
			packageInvocations: page.packageInvocations ?? [],
			workflowProjections: page.workflowProjections ?? [],
			jobRunObservability: page.jobRunObservability ?? [],
			packageRunSuccesses: page.packageRunSuccesses ?? [],
			activationMilestones: page.activationMilestones ?? [],
			skillReads: page.skillReads ?? [],
		}
	},
)

export const clearRunRecords = Effect.fn('service.clearRunRecords')(
	function* (input: {
		env: Env
		userId: OwnerId
	}): Effect.fn.Return<void, unknown> {
		if (!runLogBinding(input.env)) return
		yield* durableObject('service.clearRunRecords.clearAll', () =>
			runLogRpc({ env: input.env, userId: input.userId }).clearAll(),
		).pipe(Effect.mapError(outboundCause))
	},
)

/**
 * Workflow projection writes/reads are correctness (idempotency + concurrent
 * workflow entitlements). Errors propagate to the caller.
 */
export const upsertWorkflowProjection = Effect.fn(
	'service.upsertWorkflowProjection',
)(function* (input: {
	env: Env
	userId: OwnerId
	projection: WorkflowProjectionUpsertInput
}): Effect.fn.Return<{ ok: true }, unknown> {
	return yield* durableObject('service.upsertWorkflowProjection', () =>
		runLogRpc({
			env: input.env,
			userId: input.userId,
		}).upsertWorkflowProjection(input.projection),
	).pipe(Effect.mapError(outboundCause))
})

export const setWorkflowProjectionProgress = Effect.fn(
	'service.setWorkflowProjectionProgress',
)(function* (input: {
	env: Env
	userId: OwnerId
	id: string
	progress: WorkflowProjectionProgress
}): Effect.fn.Return<{ ok: true }, unknown> {
	return yield* durableObject('service.setWorkflowProjectionProgress', () =>
		runLogRpc({
			env: input.env,
			userId: input.userId,
		}).setWorkflowProjectionProgress({
			id: input.id,
			progress: input.progress,
		}),
	).pipe(Effect.mapError(outboundCause))
})

export const getWorkflowProjection = Effect.fn('service.getWorkflowProjection')(
	function* (input: {
		env: Env
		userId: OwnerId
		id: string
	}): Effect.fn.Return<WorkflowProjectionRecord | null, unknown> {
		return yield* durableObject('service.getWorkflowProjection', () =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).getWorkflowProjection({ id: input.id }),
		).pipe(Effect.mapError(outboundCause))
	},
)

export const findWorkflowProjectionByIdempotencyKey = Effect.fn(
	'service.findWorkflowProjectionByIdempotencyKey',
)(function* (input: {
	env: Env
	userId: OwnerId
	idempotencyKey: string
	bindingName?: string | null
}): Effect.fn.Return<WorkflowProjectionRecord | null, unknown> {
	return yield* durableObject(
		'service.findWorkflowProjectionByIdempotencyKey',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).findWorkflowProjectionByIdempotencyKey({
				idempotencyKey: input.idempotencyKey,
				bindingName: input.bindingName ?? null,
			}),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Exact binding + idempotency lookup that includes `creating` rows. Use this
 * instead of listing/scanning creating projections.
 */
export const findWorkflowProjectionByBindingIdempotencyKey = Effect.fn(
	'service.findWorkflowProjectionByBindingIdempotencyKey',
)(function* (input: {
	env: Env
	userId: OwnerId
	bindingName: string
	idempotencyKey: string
}): Effect.fn.Return<WorkflowProjectionRecord | null, unknown> {
	return yield* durableObject(
		'service.findWorkflowProjectionByBindingIdempotencyKey',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).findWorkflowProjectionByBindingIdempotencyKey({
				bindingName: input.bindingName,
				idempotencyKey: input.idempotencyKey,
			}),
	).pipe(Effect.mapError(outboundCause))
})

export const listWorkflowProjections = Effect.fn(
	'service.listWorkflowProjections',
)(function* (input: {
	env: Env
	userId: OwnerId
	limit?: number | null
	cursor?: string | null
	status?: string | null
	statuses?: ReadonlyArray<string> | null
	bindingName?: string | null
	id?: string | null
	packageId?: string | null
	since?: string | null
}): Effect.fn.Return<
	{
		projections: Array<WorkflowProjectionRecord>
		nextCursor: string | null
	},
	unknown
> {
	const limit = Math.min(
		Math.max(input.limit ?? runRecordDefaultPageSize, 1),
		runRecordMaxPageSize,
	)
	const statuses =
		input.statuses
			?.map((value) => normalizeOptionalString(value))
			.filter((value): value is string => value != null) ?? null
	return yield* durableObject('service.listWorkflowProjections', () =>
		runLogRpc({
			env: input.env,
			userId: input.userId,
		}).listWorkflowProjections({
			limit,
			cursor: input.cursor ?? null,
			status: input.status ?? null,
			statuses,
			bindingName: input.bindingName ?? null,
			id: normalizeOptionalString(input.id),
			packageId: normalizeOptionalString(input.packageId),
			since: normalizeOptionalIsoTimestamp(input.since),
		}),
	).pipe(Effect.mapError(outboundCause))
})

export const countActiveWorkflowProjections = Effect.fn(
	'service.countActiveWorkflowProjections',
)(function* (input: {
	env: Env
	userId: OwnerId
}): Effect.fn.Return<number, unknown> {
	const result = yield* durableObject(
		'service.countActiveWorkflowProjections',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).countActiveWorkflowProjections(),
	).pipe(Effect.mapError(outboundCause))
	return result.count
})

export const reserveWorkflowProjectionSlot = Effect.fn(
	'service.reserveWorkflowProjectionSlot',
)(function* (input: {
	env: Env
	userId: OwnerId
	projection: WorkflowProjectionUpsertInput
}): Effect.fn.Return<WorkflowProjectionReserveResult, unknown> {
	return yield* durableObject('service.reserveWorkflowProjectionSlot', () =>
		runLogRpc({
			env: input.env,
			userId: input.userId,
		}).reserveWorkflowProjectionSlot(input.projection),
	).pipe(Effect.mapError(outboundCause))
})

export const deleteWorkflowProjectionIfCreating = Effect.fn(
	'service.deleteWorkflowProjectionIfCreating',
)(function* (input: {
	env: Env
	userId: OwnerId
	id: string
}): Effect.fn.Return<{ deleted: boolean }, unknown> {
	return yield* durableObject(
		'service.deleteWorkflowProjectionIfCreating',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).deleteWorkflowProjectionIfCreating({ id: input.id }),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Job-run observability is best-effort instrumentation. Never throws.
 */
export const upsertJobRunObservability = Effect.fn(
	'service.upsertJobRunObservability',
)(function* (input: {
	env: Env
	userId: OwnerId
	outcome: JobRunObservabilityUpsertInput
}): Effect.fn.Return<JobRunObservabilityRecord | null, unknown> {
	if (!runLogBinding(input.env)) return null
	{
		const attempt13 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* durableObject('service.upsertJobRunObservability', () =>
					runLogRpc({
						env: input.env,
						userId: input.userId,
					}).upsertJobRunObservability(input.outcome),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt13)) {
			const error = Cause.squash(attempt13.cause)

			console.warn('job-run-observability-upsert-failed', error)
			return null
		}
		return attempt13.value
	}
})

export const getJobRunObservability = Effect.fn(
	'service.getJobRunObservability',
)(function* (input: {
	env: Env
	userId: OwnerId
	jobId: string
}): Effect.fn.Return<JobRunObservabilityRecord | null, unknown> {
	if (!runLogBinding(input.env)) return null
	{
		const attempt14 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* durableObject('service.getJobRunObservability', () =>
					runLogRpc({
						env: input.env,
						userId: input.userId,
					}).getJobRunObservability({ jobId: input.jobId }),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt14)) {
			const error = Cause.squash(attempt14.cause)

			console.warn('job-run-observability-get-failed', error)
			return null
		}
		return attempt14.value
	}
})

/**
 * Content-free per-user RunLog snapshot for post-D1 admin insights readers.
 * Propagates binding/RPC errors. Never returns user-authored content.
 */
export const getAdminInsightsSnapshot = Effect.fn(
	'service.getAdminInsightsSnapshot',
)(function* (input: {
	env: Env
	userId: OwnerId
}): Effect.fn.Return<RunLogAdminInsightsSnapshot, unknown> {
	if (!runLogBinding(input.env)) {
		return yield* Effect.fail(
			new Error('RUN_LOG Durable Object binding is not configured.'),
		)
	}
	return yield* durableObject('service.getAdminInsightsSnapshot', () =>
		runLogRpc({
			env: input.env,
			userId: input.userId,
		}).getAdminInsightsSnapshot(),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Content-free per-owner failed-run counts for one window. Propagates
 * binding/RPC errors. Never returns error messages or other user content.
 */
export const summarizePackageFailures = Effect.fn(
	'service.summarizePackageFailures',
)(function* (input: {
	env: Env
	userId: OwnerId
	window: RunLogPackageFailureSummaryInput
}): Effect.fn.Return<RunLogPackageFailureSummary, unknown> {
	if (!runLogBinding(input.env)) {
		return yield* Effect.fail(
			new Error('RUN_LOG Durable Object binding is not configured.'),
		)
	}
	return yield* durableObject('service.summarizePackageFailures', () =>
		runLogRpc({
			env: input.env,
			userId: input.userId,
		}).summarizePackageFailures(input.window),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Per-statement RunLog SQLite rowsRead/rowsWritten since stats were
 * initialized or last reset (including `clearAll()`), highest rows read first.
 * In-isolate only; `run_log_sql_rows` is partial history (top ten statements
 * per flushed window; the final window may remain unflushed). Propagates
 * binding/RPC errors. Never returns user content.
 */
export const getSqlBillingStats = Effect.fn('service.getSqlBillingStats')(
	function* (input: {
		env: Env
		userId: OwnerId
	}): Effect.fn.Return<RunLogSqlBillingStats, unknown> {
		if (!runLogBinding(input.env)) {
			return yield* Effect.fail(
				new Error('RUN_LOG Durable Object binding is not configured.'),
			)
		}
		return yield* durableObject('service.getSqlBillingStats', () =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).getSqlBillingStats(),
		).pipe(Effect.mapError(outboundCause))
	},
)

/**
 * Content-free RunLog schema + SQL-plan snapshot for cost diagnosis
 * (`inspectSqlBilling` on the DO). Schema and plan probes skip the wrapped
 * statement counters. Propagates binding/RPC errors. Never returns user
 * content.
 */
export const inspectRunLogSqlBilling = Effect.fn(
	'service.inspectRunLogSqlBilling',
)(function* (input: {
	env: Env
	userId: OwnerId
}): Effect.fn.Return<RunLogSqlBillingInspection, unknown> {
	if (!runLogBinding(input.env)) {
		return yield* Effect.fail(
			new Error('RUN_LOG Durable Object binding is not configured.'),
		)
	}
	return yield* durableObject(
		'service.inspectRunLogSqlBilling.inspectSqlBilling',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).inspectSqlBilling(),
	).pipe(Effect.mapError(outboundCause))
})

export const getJobRunObservabilityBatch = Effect.fn(
	'service.getJobRunObservabilityBatch',
)(function* (input: {
	env: Env
	userId: OwnerId
	jobIds: Array<string>
}): Effect.fn.Return<Array<JobRunObservabilityRecord>, unknown> {
	if (!runLogBinding(input.env)) return []
	{
		const attempt15 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* durableObject('service.getJobRunObservabilityBatch', () =>
					runLogRpc({
						env: input.env,
						userId: input.userId,
					}).getJobRunObservabilityBatch({ jobIds: input.jobIds }),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt15)) {
			const error = Cause.squash(attempt15.cause)

			console.warn('job-run-observability-batch-failed', error)
			return []
		}
		return attempt15.value
	}
})

/**
 * Activation reads are observability. Never throws. Writes happen atomically
 * inside terminal `finishRun` / `finishPackageInvocation`.
 */
export const listPackageRunSuccesses = Effect.fn(
	'service.listPackageRunSuccesses',
)(function* (input: {
	env: Env
	userId: OwnerId
}): Effect.fn.Return<Array<PackageRunSuccessRecord>, unknown> {
	if (!runLogBinding(input.env)) return []
	{
		const attempt16 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* durableObject('service.listPackageRunSuccesses', () =>
					runLogRpc({
						env: input.env,
						userId: input.userId,
					}).listPackageRunSuccesses(),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt16)) {
			const error = Cause.squash(attempt16.cause)

			console.warn('package-run-successes-list-failed', error)
			return []
		}
		return attempt16.value
	}
})

export const listActivationMilestones = Effect.fn(
	'service.listActivationMilestones',
)(function* (input: {
	env: Env
	userId: OwnerId
}): Effect.fn.Return<Array<ActivationMilestoneRecord>, unknown> {
	if (!runLogBinding(input.env)) return []
	{
		const attempt17 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* durableObject('service.listActivationMilestones', () =>
					runLogRpc({
						env: input.env,
						userId: input.userId,
					}).listActivationMilestones(),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		if (Exit.isFailure(attempt17)) {
			const error = Cause.squash(attempt17.cause)

			console.warn('activation-milestones-list-failed', error)
			return []
		}
		return attempt17.value
	}
})

export type { RunLogRpc }
export type {
	PackageInvocationClaimInput,
	PackageInvocationLedgerKey,
	PackageInvocationLedgerRecord,
	PackageInvocationLedgerStatus,
} from './run-log-do.ts'
export type {
	RunLogAdminInsightsActivationMilestone,
	RunLogAdminInsightsSnapshot,
	RunLogAdminInsightsWorkflowStatusCount,
} from './admin-insights-snapshot.ts'
export type {
	ActivationMilestone,
	ActivationMilestoneRecord,
	PackageRunSuccessRecord,
} from './package-activation-state.ts'
export type {
	JobRunObservabilityRecord,
	JobRunObservabilityStatus,
	JobRunObservabilityUpsertInput,
} from './job-run-observability.ts'
export type {
	WorkflowBindingName,
	WorkflowProjectionRecord,
	WorkflowProjectionReserveResult,
	WorkflowProjectionSourceType,
	WorkflowProjectionUpsertInput,
} from './workflow-projection.ts'
export {
	creatingWorkflowProjectionStatus,
	isWorkflowBindingName,
	workflowBindingNames,
	workflowProjectionActiveStatuses,
	workflowProjectionCreatingTtlMs,
	workflowProjectionReservationStatuses,
} from './workflow-projection.ts'

export const loadWorkspaceRunCharts = Effect.fn(
	'service.loadWorkspaceRunCharts',
)(function* (input: { env: Env; userId: OwnerId; now?: Date }) {
	const window = workspaceChartWindow(input.now)
	if (!runLogBinding(input.env)) {
		return buildWorkspaceRunCharts(window, [], null)
	}
	const { buckets, countsSince } = yield* durableObject(
		'service.loadWorkspaceRunCharts.dashboardBuckets',
		() =>
			runLogRpc({
				env: input.env,
				userId: input.userId,
			}).dashboardBuckets(window),
	).pipe(Effect.mapError(outboundCause))
	return buildWorkspaceRunCharts(window, buckets, countsSince)
})
