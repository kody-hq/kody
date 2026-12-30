import { recordOutputUse } from '#worker/jobs/output-use.ts'
import type { WriteAttribution } from '#worker/usage/write-scope.ts'
import type { OrgHostClient } from './org-host/loader.ts'
import { getSecretAuthorityScope } from '#worker/secrets/secret-authority.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	assertWithinStorageBytesEntitlement,
	estimateEntitlementStorageEntryByteDelta,
	estimateEntitlementStorageSqlWriteBytes,
	readStorageBytesEntitlementLimit,
	readStorageBytesFromUserMeter,
} from '#worker/entitlements/service.ts'
import { EntitlementLimitError } from '#worker/entitlements/errors.ts'
import {
	formatStorageBucketKindSummary,
	listUserStorageBucketEstimates,
	listUserStorageBucketUsage,
	maybeRefreshStorageBucketEstimate,
	recordStorageBucketEstimate,
	repoSessionIdFromStorageBucketId,
	registerStorageBucket,
	type StorageBucketKind,
	type StorageBucketUsage,
	storageBucketKindFromStorageId,
} from '#worker/storage-buckets/service.ts'
import {
	createStorageEstimateReadError,
	isStorageEstimateReadError,
} from '#worker/storage-estimate-error.ts'
import { reportInfraHiccup } from '#worker/infra-hiccup-sentry.ts'
import type {
	StorageSqlCursor,
	StorageSqlRowsPage,
	StorageSqlSchemaObject,
	StorageSqlStagedTable,
	StorageSqlValue as DumpSqlValue,
} from '#worker/storage-runner-sql-dump.ts'
import {
	buildPackageStorageId,
	packageIdFromStorageId,
} from '#worker/storage-ids.ts'
import { storageRunnerDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import { previewStoragePrefix } from '#worker/package-previews/runtime-identity.ts'
import {
	settleStorageSqlRead,
	type StorageSqlReadCollection,
	type StorageSqlReadResult,
} from '@kody-internal/shared/storage-sql-read-policy.ts'
import {
	maxStorageSqlBatchStatements,
	normalizeStorageSqlBatch,
	storageSqlBatchStatementMessage,
} from '@kody-internal/shared/storage-sql-batch.ts'
import {
	isReadOnlyStorageSqlQuery,
	normalizeSqlParams,
} from '@kody-internal/shared/storage-sql-statement.ts'
import { recordDurableObjectRowsRead } from '#worker/usage/durable-object-rows.ts'
import { createMeteredDurableObjectStub } from '#worker/usage/durable-object-usage.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { kodyCallDispatcherName } from '#worker/kody-evaluate-bindings.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	type StorageWriteWithinLimitResult,
	type StorageSqlBatchPayload,
	type LimitedSetPayload,
	type LimitedSetOutcome,
	type StorageSqlQueryOutcome,
	type StorageSqlQueryWithinLimitOutcome,
	type StorageSqlBatchOutcome,
	type StorageExportResult,
	type StorageListResult,
	type StorageSetResult,
	type StorageDeleteResult,
	type StorageClearResult,
	type StorageEstimateResult,
	type StorageRunner,
	assertCloneableStorageValue,
	storageSqlNeedsWriteEntitlement,
	assertStorageSqlAllowed,
} from './storage-runner-object.ts'
export {
	type StorageWriteWithinLimitResult,
	type StorageClearResult,
	type StorageEstimateResult,
	applyImportStoragePage,
	storageValueNotCloneableMessage,
	assertCloneableStorageValue,
	isIdempotentStorageSqlDdl,
	storageSqlNeedsWriteEntitlement,
	readOnlyStorageSqlDeniedMessage,
	isReadOnlyStorageSqlQuery,
	StorageRunner,
} from './storage-runner-object.ts'

const maxConcurrentStorageEstimateReads = 16
/**
 * Backoff pauses between estimate read attempts (attempts = length + 1).
 * Entitlement baselines only probe the write-target bucket plus any bucket
 * that has never been measured, so the probe set is small enough to afford
 * several attempts: production showed a single 150ms retry was not enough to
 * ride out transient per-bucket DO estimate-read *rejections*.
 *
 * Timed-out attempts keep waiting on the in-flight promise (the stub call is
 * not cancelled), and the first retry after a timeout also sends one hedged
 * RPC on a fresh stub; whichever settles first wins. That keeps a lost RPC
 * from failing every attempt while capping calls per bucket at two, so a slow
 * wake never turns into four stacked queued calls. Fast rejects still open a
 * new RPC after backoff.
 */
export const storageEstimateReadRetryDelaysMs = [150, 600, 2400] as const
/**
 * Bound each StorageRunner `getEstimatedBytes` wait so one hung DO cannot own
 * the whole sandbox deadline (~90s). Fail closed after this budget per
 * attempt; retries of a timed-out storageId reuse the same RPC plus one hedge.
 */
export const storageEstimateReadTimeoutMs = 2_000
/**
 * `ctx.storage.sql.databaseSize` for a never-written StorageRunner DO (one
 * SQLite page). Audit/entitlement callers that need a "has user data" signal
 * must compare against this floor rather than treating any positive size as
 * non-empty.
 */
export const emptyStorageRunnerEstimatedBytes = 4096

/**
 * Per-run memo for storage-byte entitlement totals. The first mutating write
 * in a sandbox pays the baseline read (D1 sums plus a live probe of the
 * target bucket and any buckets without a stored estimate); later writes
 * reuse that baseline and accumulate `reservedBytes` so the run still
 * accounts for its own earlier accepted writes without re-reading.
 */
export type StorageBytesEntitlementRunCache = {
	baseline: Promise<{
		bytes: number
		storageIds: ReadonlySet<string>
	}> | null
	reservedBytes: number
	/** Usage outside storage buckets plus each bucket's stored estimate. */
	usage: Promise<StorageEntitlementUsageSnapshot> | null
	/** Bucket sizes measured by this run (in-write results or live probes). */
	bucketBytes: Map<string, number>
}

type StorageEntitlementUsageSnapshot = {
	meterBytes: number
	buckets: ReadonlyMap<string, StorageBucketUsage>
}

export function createStorageBytesEntitlementRunCache(): StorageBytesEntitlementRunCache {
	return {
		baseline: null,
		reservedBytes: 0,
		usage: null,
		bucketBytes: new Map(),
	}
}

export function createExecuteStorageId() {
	return `exec:${crypto.randomUUID()}`
}

export function createJobStorageId(jobId: string) {
	return `job:${jobId}`
}

/**
 * Resolves with whichever read fulfills first; rejects with the later
 * failure only when both reject.
 */
function firstFulfilled<T>(first: Promise<T>, second: Promise<T>) {
	const rejections: Array<unknown> = []
	const tracked = (read: Promise<T>) =>
		read.catch((error: unknown) => {
			rejections.push(error)
			throw error
		})
	return Promise.any([tracked(first), tracked(second)]).catch(() => {
		throw rejections.at(-1)
	})
}

async function withStorageEstimateReadTimeout<T>(
	read: () => Promise<T>,
	storageId: string,
): Promise<T> {
	let timeoutId: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			read(),
			new Promise<never>((_resolve, reject) => {
				timeoutId = setTimeout(() => {
					reject(
						createStorageEstimateReadError({
							storageId,
							attempts: 1,
							cause: new Error(
								`Storage estimate read timed out after ${storageEstimateReadTimeoutMs}ms.`,
							),
						}),
					)
				}, storageEstimateReadTimeoutMs)
			}),
		])
	} finally {
		if (timeoutId !== undefined) {
			clearTimeout(timeoutId)
		}
	}
}

export type StorageRunnerTransferStub = Pick<
	StorageRunner,
	| 'holdForOrgTransfer'
	| 'verifyOrgTransferHold'
	| 'inspectOrgTransferStorage'
	| 'readOrgTransferPage'
	| 'hashOrgTransferPage'
	| 'writeOrgTransferPage'
	| 'finishOrgTransferHold'
> & {
	purgePreviewStorage: () => Promise<{ purged: boolean }>
	isEmptyForTransfer: () => Promise<boolean>
	countKvEntriesForTransfer: () => Promise<number>
	exportStorage: (payload: {
		pageSize?: number
		startAfter?: string | null
		maxBytes?: number
	}) => Promise<StorageExportResult>
	importStorageValues: (payload: {
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; value: unknown }>
	}) => Promise<{ ok: true; written: number; cleared: boolean }>
	clearStorage: () => Promise<StorageClearResult>
	exportSqlSchema: () => Promise<Array<StorageSqlSchemaObject>>
	exportSqlRows: (payload: {
		table: string
		cursor: StorageSqlCursor
		pageSize?: number
	}) => Promise<StorageSqlRowsPage>
	stageSqlRows: (
		payload: StorageSqlStagedTable & {
			rows: Array<Array<DumpSqlValue>>
			rowids?: Array<number> | null
		},
	) => Promise<{ ok: true; rowidsStaged?: number }>
	finishSqlImport: (payload: {
		objects: Array<StorageSqlSchemaObject>
		tables: Array<StorageSqlStagedTable>
	}) => Promise<{ ok: true; sequencesWritten?: number }>
	countSqlRows: () => Promise<Record<string, number>>
	freezeForTransfer: (payload: { ttlMs: number }) => Promise<{ ok: true }>
	unfreezeForTransfer: () => Promise<{ ok: true }>
	clearStorageForTransfer: () => Promise<StorageClearResult>
}

/**
 * Unmetered StorageRunner stub for operator copies between owners. It skips
 * bucket registration on purpose: an org resource transfer re-points the
 * `user_storage_buckets` row in its own D1 batch, and a registration upsert
 * for the target owner would collide with that row.
 */
export function storageRunnerTransferStub(input: {
	env: Pick<Env, 'STORAGE_RUNNER'>
	userId: OwnerId
	storageId: string
}): StorageRunnerTransferStub {
	return input.env.STORAGE_RUNNER.get(
		input.env.STORAGE_RUNNER.idFromName(
			storageRunnerDurableObjectName(input.userId, input.storageId),
		),
	) as unknown as StorageRunnerTransferStub
}

export function storageRunnerRpc(input: {
	env: Env
	userId: OwnerId
	storageId: string
	packageAppVisitorUserId?: string
	/** The agent profile behind the visit, when one acted for the visitor. */
	packageAppVisitorProfileId?: string
	/**
	 * Org billed for this bucket's metered work when it is not the bucket
	 * owner (a visit from another org to an internal app, ADR 0095). The
	 * bucket itself always stays the owner's.
	 */
	meterUserId?: OwnerId
}) {
	const meterUserId = input.meterUserId ?? input.userId
	const writeAttribution: WriteAttribution = {
		meterUserId,
		actorUserId: input.packageAppVisitorUserId,
	}
	const packageAppOwnerOrgId =
		meterUserId !== input.userId ? input.userId : undefined
	const runner = createMeteredDurableObjectStub({
		env: input.env,
		userId: meterUserId,
		doClass: 'StorageRunner',
		stub: input.env.STORAGE_RUNNER.get(
			input.env.STORAGE_RUNNER.idFromName(
				storageRunnerDurableObjectName(input.userId, input.storageId),
			),
		) as unknown as {
			getValue: (
				payload: Parameters<StorageRunner['getValue']>[0],
			) => ReturnType<StorageRunner['getValue']>
			setValue: (
				payload: {
					key: string
					value: unknown
				},
				actor?: WriteAttribution,
			) => Promise<StorageSetResult>
			setValueWithinLimit: (
				payload: LimitedSetPayload & { recordWriteTiming?: boolean },
				actor?: WriteAttribution,
			) => Promise<LimitedSetOutcome>
			deleteValue: (
				payload: { key: string },
				actor?: WriteAttribution,
			) => Promise<StorageDeleteResult>
			clearStorage: (actor?: WriteAttribution) => Promise<StorageClearResult>
			getEstimatedBytes: () => Promise<StorageEstimateResult>
			listValues: (payload: {
				prefix?: string | null
				pageSize?: number
				startAfter?: string | null
			}) => Promise<StorageListResult>
			exportStorage: (payload: {
				pageSize?: number
				startAfter?: string | null
				maxBytes?: number
			}) => Promise<StorageExportResult>
			importStorage: (
				payload: {
					mode: 'replace'
					replacePage: 'first' | 'continue'
					entries: Array<{ key: string; valueJson: string }>
				},
				actor?: WriteAttribution,
			) => Promise<{ ok: true; written: number; cleared: boolean }>
			sqlQuery: (
				payload: {
					query: string
					params?: Array<unknown>
					writable?: boolean
				},
				actor?: WriteAttribution,
			) => Promise<StorageSqlQueryOutcome>
			sqlQueryWithinLimit: (
				payload: {
					query: string
					params?: Array<unknown>
					maxDatabaseBytes: number
				},
				actor?: WriteAttribution,
			) => Promise<StorageSqlQueryWithinLimitOutcome>
			sqlBatchWithinLimit: (
				payload: StorageSqlBatchPayload,
				actor?: WriteAttribution,
			) => Promise<StorageSqlBatchOutcome>
		},
		classifyResult: (resolved) =>
			resolved != null &&
			typeof resolved === 'object' &&
			('storageError' in resolved || 'statementError' in resolved)
				? 'error'
				: 'success',
	})

	// Registration must never run on a path that executes after the owning
	// user's D1 rows are removed. Account deletion clears StorageRunner DOs
	// via clearStorage, then deletes user_storage_buckets; registering on
	// clear would fire-and-forget an upsert that can recreate rows for a
	// deleted user. Clearing also is not evidence of use — prior writes
	// already registered the bucket.
	const registerOwnedBucket = () => {
		if (input.storageId.startsWith(previewStoragePrefix)) return
		registerStorageBucket({
			env: input.env,
			userId: input.userId,
			storageId: input.storageId,
			kind: storageBucketKindFromStorageId(input.storageId),
		})
	}

	// After a successful mutation, opportunistically refresh this bucket's
	// stored estimate on its inventory row (throttled per isolate) so the
	// storage-byte entitlement baseline can read it from D1 instead of
	// probing every bucket's Durable Object. The persist is UPDATE-only, so
	// unlike registration it is safe on clearStorage paths that run while a
	// user or bucket is being deleted: it can never recreate a removed row.
	const refreshOwnedBucketEstimate = () => {
		maybeRefreshStorageBucketEstimate({
			env: input.env,
			userId: input.userId,
			storageId: input.storageId,
			readEstimatedBytes: async () =>
				(
					await withStorageEstimateReadTimeout(
						() =>
							withDeadline(
								{
									label: 'runner.get_estimated_bytes',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() => runner.getEstimatedBytes(),
							),
						input.storageId,
					)
				).estimatedBytes,
		})
	}

	// In-write results already carry the bucket's size, so the throttled
	// refresh persists it without an estimate RPC.
	const recordMeasuredBucketEstimate = (estimatedBytes: number) => {
		maybeRefreshStorageBucketEstimate({
			env: input.env,
			userId: input.userId,
			storageId: input.storageId,
			readEstimatedBytes: async () => estimatedBytes,
		})
	}

	const attributedPackageId = packageIdFromStorageId(input.storageId)
	// Key-value reads on a SQLite-backed Durable Object are billed as rows
	// read: one per key (including cache hits) and one per listed entry. The
	// KV API exposes no cursor, so these are the billing units, not a guess.
	const recordRowsRead = (
		rowsRead: number,
		outcome: 'success' | 'error' = 'success',
	) => {
		if (input.storageId.startsWith(previewStoragePrefix)) return
		recordDurableObjectRowsRead({
			env: input.env,
			userId: meterUserId,
			doClass: 'StorageRunner',
			rowsRead,
			outcome,
			...(input.packageAppVisitorUserId !== undefined
				? { packageAppVisitorUserId: input.packageAppVisitorUserId }
				: {}),
			...(input.packageAppVisitorProfileId
				? { packageAppVisitorProfileId: input.packageAppVisitorProfileId }
				: {}),
			...(packageAppOwnerOrgId ? { packageAppOwnerOrgId } : {}),
			...(attributedPackageId ? { packageId: attributedPackageId } : {}),
		})
	}
	const finishSqlQuery = (collection: StorageSqlReadCollection) => {
		const settled = settleStorageSqlRead(collection)
		switch (settled.outcome) {
			case 'error':
				recordRowsRead(collection.rowsRead, 'error')
				console.warn('storage-sql-oversized-read', {
					userId: input.userId,
					storageId: input.storageId,
					rowsRead: collection.rowsRead,
					stopped: true,
				})
				throw settled.error
			case 'success':
				recordRowsRead(collection.rowsRead)
				if (settled.result.warning) {
					console.warn('storage-sql-oversized-read', {
						userId: input.userId,
						storageId: input.storageId,
						rowsRead: collection.rowsRead,
						stopped: false,
					})
				}
				return settled.result
			default: {
				const exhaustive: never = settled
				throw new Error(
					`Unknown storage sql read settlement: ${String(exhaustive)}`,
				)
			}
		}
	}

	return {
		getValue: async (payload: Parameters<StorageRunner['getValue']>[0]) => {
			const result = await withDeadline(
				{
					label: 'runner.get_value',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.getValue(payload),
			)
			recordRowsRead(1)
			return result
		},
		setValue: async (payload: { key: string; value: unknown }) => {
			assertCloneableStorageValue(payload.value)
			registerOwnedBucket()
			const result = await withDeadline(
				{
					label: 'runner.set_value',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.setValue(payload, writeAttribution),
			)
			refreshOwnedBucketEstimate()
			return result
		},
		setValueWithinLimit: async (
			payload: LimitedSetPayload,
			timing?: Array<ServerTimingEntry>,
		) => {
			const startedAt = timing ? Date.now() : 0
			assertCloneableStorageValue(payload.value)
			registerOwnedBucket()
			const dispatchedAt = timing ? Date.now() : 0
			timing?.push({
				name: 'storage_set_setup',
				durationMs: dispatchedAt - startedAt,
			})
			const result = await withDeadline(
				{
					label: 'runner.set_value_within_limit',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					runner.setValueWithinLimit(
						timing ? { ...payload, recordWriteTiming: true } : payload,
						writeAttribution,
					),
			)
			if ('storageError' in result) {
				throw new Error(result.storageError)
			}
			const receivedAt = timing ? Date.now() : 0
			if (result.withinLimit) recordMeasuredBucketEstimate(result.databaseBytes)
			if (timing) {
				timing.push({
					name: 'storage_set_post_write',
					durationMs: Date.now() - receivedAt,
				})
				const detail = result.writeTiming
				if (detail) {
					if (
						detail.enteredAt >= dispatchedAt &&
						detail.enteredAt <= receivedAt
					) {
						timing.push({
							name: 'storage_set_to_do_entry',
							durationMs: detail.enteredAt - dispatchedAt,
						})
					}
					timing.push({
						name: 'storage_set_sqlite',
						durationMs: detail.sqliteMs,
					})
				}
			}
			return result
		},
		deleteValue: async (payload: { key: string }) => {
			registerOwnedBucket()
			const result = await withDeadline(
				{
					label: 'runner.delete_value',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.deleteValue(payload, writeAttribution),
			)
			refreshOwnedBucketEstimate()
			return result
		},
		// clearStorage intentionally does not refresh the stored estimate:
		// nearly every clear precedes deletion of the inventory row (account,
		// package, and job cleanup), and the rare user-facing clear leaves at
		// most a stale-high estimate that over-counts (fail-safe) until the
		// bucket's next mutating write measures it live again.
		clearStorage: () =>
			withDeadline(
				{
					label: 'runner.clear_storage',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.clearStorage(writeAttribution),
			),
		getEstimatedBytes: () =>
			withDeadline(
				{
					label: 'runner.get_estimated_bytes',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.getEstimatedBytes(),
			),
		listValues: async (payload: {
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
		}) => {
			const result = await withDeadline(
				{
					label: 'runner.list_values',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.listValues(payload),
			)
			// The DO lists one extra entry to detect truncation.
			recordRowsRead(result.entries.length + (result.truncated ? 1 : 0))
			return result
		},
		exportStorage: (payload: {
			pageSize?: number
			startAfter?: string | null
			maxBytes?: number
		}) =>
			withDeadline(
				{
					label: 'runner.export_storage',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() => runner.exportStorage(payload),
			),
		importStorage: async (payload: {
			mode: 'replace'
			replacePage: 'first' | 'continue'
			entries: Array<{ key: string; valueJson: string }>
		}) => {
			registerOwnedBucket()
			const result = await withDeadline(
				{
					label: 'runner.import_storage',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() => runner.importStorage(payload, writeAttribution),
			)
			refreshOwnedBucketEstimate()
			return result
		},
		sqlQuery: async (payload: {
			query: string
			params?: Array<unknown>
			writable?: boolean
		}) => {
			const mutating =
				Boolean(payload.writable) && !isReadOnlyStorageSqlQuery(payload.query)
			if (mutating) {
				registerOwnedBucket()
			}
			const result = await withDeadline(
				{
					label: 'runner.sql_query',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.sqlQuery(payload, writeAttribution),
			)
			if ('storageError' in result) {
				throw new Error(result.storageError)
			}
			if (mutating) {
				refreshOwnedBucketEstimate()
			}
			return finishSqlQuery(result)
		},
		sqlQueryWithinLimit: async (payload: {
			query: string
			params?: Array<unknown>
			maxDatabaseBytes: number
		}): Promise<StorageWriteWithinLimitResult<StorageSqlReadResult>> => {
			const mutating = !isReadOnlyStorageSqlQuery(payload.query)
			if (mutating) registerOwnedBucket()
			const limited = await withDeadline(
				{
					label: 'runner.sql_query_within_limit',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.sqlQueryWithinLimit(payload, writeAttribution),
			)
			if ('storageError' in limited) {
				throw new Error(limited.storageError)
			}
			if (!limited.withinLimit) return limited
			if (mutating) recordMeasuredBucketEstimate(limited.databaseBytes)
			return { ...limited, result: finishSqlQuery(limited.result) }
		},
		sqlBatchWithinLimit: async (
			payload: StorageSqlBatchPayload,
		): Promise<StorageWriteWithinLimitResult<Array<StorageSqlReadResult>>> => {
			const statements =
				payload instanceof NormalizedSqlBatch
					? payload.statements
					: normalizeStorageSqlBatch(payload.statements)
			const mutating = statements.some(
				({ query }) => !isReadOnlyStorageSqlQuery(query),
			)
			if (mutating) registerOwnedBucket()
			const limited = await withDeadline(
				{
					label: 'runner.sql_batch_within_limit',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					runner.sqlBatchWithinLimit(
						{
							statements,
							maxDatabaseBytes: payload.maxDatabaseBytes,
						},
						writeAttribution,
					),
			)
			if ('statementError' in limited) {
				recordRowsRead(limited.rowsRead, 'error')
				throw new Error(limited.statementError)
			}
			if (!limited.withinLimit) {
				recordRowsRead(limited.rowsRead, 'error')
				return limited
			}
			if (mutating) recordMeasuredBucketEstimate(limited.databaseBytes)
			for (const result of limited.result) {
				recordRowsRead(result.rowsRead)
				if (result.warning) {
					console.warn('storage-sql-oversized-read', {
						userId: input.userId,
						storageId: input.storageId,
						rowsRead: result.rowsRead,
						stopped: false,
					})
				}
			}
			return limited
		},
	}
}

async function readStorageEstimateChunkWithRetry(input: {
	env: Env
	userId: OwnerId
	buckets: Array<{ storageId: string; kind: StorageBucketKind }>
	/** Backoff pauses between attempts; attempts = length + 1. */
	retryDelaysMs?: ReadonlyArray<number>
	/** When set, an exhausted read is reported to Sentry under this name. */
	reportOperation?: string
}): Promise<Array<StorageEstimateResult>> {
	const retryDelaysMs = input.retryDelaysMs ?? storageEstimateReadRetryDelaysMs
	const maxAttempts = retryDelaysMs.length + 1
	const inflightReads = new Map<string, Promise<StorageEstimateResult>>()
	const timedOutStorageIds = new Set<string>()
	const hedgedStorageIds = new Set<string>()
	const fulfilledStorageIds = new Set<string>()
	const sendRpc = (bucket: {
		storageId: string
		kind: StorageBucketKind
	}): Promise<StorageEstimateResult> => {
		const rpc = sendRawRpc(bucket).then((result) => {
			fulfilledStorageIds.add(bucket.storageId)
			return result
		})
		return rpc
	}
	const sendRawRpc = (bucket: {
		storageId: string
		kind: StorageBucketKind
	}): Promise<StorageEstimateResult> => {
		switch (bucket.kind) {
			case 'repo_session':
				return withDeadline(
					{
						label: 'repo_session.get_estimated_bytes',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						repoSessionRpc(
							input.env,
							repoSessionIdFromStorageBucketId(bucket.storageId),
						).getEstimatedBytes(),
				)
			case 'job':
			case 'package':
			case 'execute':
			case 'unknown':
				return withDeadline(
					{
						label: 'storage_runner.get_estimated_bytes',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						storageRunnerRpc({
							env: input.env,
							userId: input.userId,
							storageId: bucket.storageId,
						}).getEstimatedBytes(),
				)
			default: {
				const exhaustive: never = bucket.kind
				throw new Error(
					`Unsupported storage bucket kind: ${String(exhaustive)}`,
				)
			}
		}
	}
	const startOrReuseRead = (bucket: {
		storageId: string
		kind: StorageBucketKind
	}) => {
		const existing = inflightReads.get(bucket.storageId)
		let rpc: Promise<StorageEstimateResult>
		if (!existing) {
			rpc = sendRpc(bucket)
		} else if (
			timedOutStorageIds.has(bucket.storageId) &&
			!hedgedStorageIds.has(bucket.storageId) &&
			!fulfilledStorageIds.has(bucket.storageId)
		) {
			// One hedged resend per bucket on a fresh stub after a timeout, so
			// a lost RPC cannot fail every attempt. Capped at two calls per
			// bucket so a slow DO never sees a stacked queue of retries.
			hedgedStorageIds.add(bucket.storageId)
			rpc = firstFulfilled(existing, sendRpc(bucket))
		} else {
			return existing
		}
		// Keep a fulfilled read in the map until this baseline returns so a
		// timeout-then-success during backoff is reused instead of opening
		// another stub call. Only rejected RPCs are dropped so the next
		// attempt can start a new one.
		const tracked: Promise<StorageEstimateResult> = rpc.catch(
			(error: unknown) => {
				if (inflightReads.get(bucket.storageId) === tracked) {
					inflightReads.delete(bucket.storageId)
				}
				throw error
			},
		)
		inflightReads.set(bucket.storageId, tracked)
		return tracked
	}
	const readOne = (bucket: { storageId: string; kind: StorageBucketKind }) =>
		withStorageEstimateReadTimeout(
			() => startOrReuseRead(bucket),
			bucket.storageId,
		)

	const values: Array<StorageEstimateResult | undefined> = Array.from({
		length: input.buckets.length,
	})
	let pendingIndexes = input.buckets.map((_bucket, index) => index)
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		// Wait for every attempt's reads to settle before retrying so a fast
		// rejection cannot overlap still-pending peers and exceed the fan-out
		// cap.
		const results = await Promise.allSettled(
			pendingIndexes.map((index) =>
				readOne(
					input.buckets[index] ?? {
						storageId: 'unknown',
						kind: 'unknown',
					},
				),
			),
		)
		const failedIndexes: Array<number> = []
		let firstFailureReason: unknown
		for (const [resultIndex, result] of results.entries()) {
			const index = pendingIndexes[resultIndex]
			if (index === undefined) continue
			if (result.status === 'fulfilled') {
				values[index] = result.value
				continue
			}
			const storageId = input.buckets[index]?.storageId
			// readOne only produces a storage estimate error from its timer.
			if (storageId && isStorageEstimateReadError(result.reason)) {
				timedOutStorageIds.add(storageId)
			}
			if (failedIndexes.length === 0) {
				firstFailureReason = result.reason
			}
			failedIndexes.push(index)
		}
		if (failedIndexes.length === 0) break
		if (attempt === maxAttempts) {
			const failedBucket = input.buckets[failedIndexes[0] ?? -1]
			const reportOperation = input.reportOperation
			if (reportOperation) {
				deferWork('storage-estimate-hiccup-report-failed', () =>
					reportInfraHiccup({
						kind: 'storage_estimate_unavailable',
						operation: reportOperation,
						attempts: maxAttempts,
						errorClass: isStorageEstimateReadError(firstFailureReason)
							? 'timeout'
							: 'fast_failure',
						storageId: failedBucket?.storageId,
						bucketKind: failedBucket?.kind,
					}),
				)
			}
			// An unreadable bucket cannot safely be treated as zero usage.
			throw createStorageEstimateReadError({
				storageId: failedBucket?.storageId ?? 'unknown',
				attempts: maxAttempts,
				cause: firstFailureReason,
			})
		}
		pendingIndexes = failedIndexes
		const pendingReads = failedIndexes
			.map((index) => {
				const storageId = input.buckets[index]?.storageId
				return storageId ? inflightReads.get(storageId) : undefined
			})
			.filter((value): value is Promise<StorageEstimateResult> => value != null)
		await Promise.race([
			new Promise<void>((resolve) => {
				setTimeout(resolve, retryDelaysMs[attempt - 1] ?? 0)
			}),
			pendingReads.length > 0
				? Promise.allSettled(pendingReads).then(() => undefined)
				: new Promise<void>(() => {}),
		])
	}
	return values.map((value, index) => {
		if (value === undefined) {
			throw createStorageEstimateReadError({
				storageId: input.buckets[index]?.storageId ?? 'unknown',
				attempts: maxAttempts,
				cause: new Error('Storage estimate retry completed without a value.'),
			})
		}
		return value
	})
}

export async function readInventoriedStorageBucketEstimatedBytes(input: {
	env: Env
	userId: OwnerId
	storageId: string
	kind: StorageBucketKind
	retryDelaysMs?: ReadonlyArray<number>
}): Promise<number> {
	const estimates = await readStorageEstimateChunkWithRetry({
		env: input.env,
		userId: input.userId,
		buckets: [{ storageId: input.storageId, kind: input.kind }],
		retryDelaysMs: input.retryDelaysMs,
	})
	return estimates[0]?.estimatedBytes ?? 0
}

async function readStorageBytesEntitlementBaseline(input: {
	env: Env
	userId: OwnerId
	storageId: string
}) {
	const [d1Bytes, bucketEstimates] = await Promise.all([
		readStorageBytesFromUserMeter({
			db: input.env.APP_DB,
			env: input.env,
			userId: input.userId,
			now: new Date(),
		}),
		listUserStorageBucketEstimates({
			env: input.env,
			userId: input.userId,
		}),
	])
	// Registration is asynchronous, so include the bucket being written even
	// when its inventory row has not landed yet. The Map avoids double-counting
	// once it is registered.
	const estimatesByStorageId = new Map<
		string,
		{ kind: StorageBucketKind; estimatedBytes: number | null }
	>(
		bucketEstimates.map((bucket) => [
			bucket.storageId,
			{ kind: bucket.kind, estimatedBytes: bucket.estimatedBytes },
		]),
	)
	if (!estimatesByStorageId.has(input.storageId)) {
		estimatesByStorageId.set(input.storageId, {
			kind: storageBucketKindFromStorageId(input.storageId),
			estimatedBytes: null,
		})
	}
	// Live getEstimatedBytes RPCs are limited to the bucket that triggered
	// this baseline read (fresh measurement for the bucket about to grow)
	// plus any bucket whose inventory row has no stored estimate yet; probed
	// values are persisted below and the estimate backfill lane retries any
	// row that stays unmeasured. Every other bucket contributes its stored
	// D1 estimate, so the cold mutating path no longer fans out across the
	// whole inventory. With a run cache, a later write in the same run that
	// targets a different already-inventoried bucket reuses that bucket's
	// stored estimate rather than probing it live — bounded staleness the
	// run cache offsets by accumulating the run's own reserved bytes.
	let durableObjectBytes = 0
	const bucketsToProbe: Array<{
		storageId: string
		kind: StorageBucketKind
	}> = []
	for (const [storageId, bucket] of estimatesByStorageId) {
		if (storageId === input.storageId || bucket.estimatedBytes === null) {
			bucketsToProbe.push({ storageId, kind: bucket.kind })
			continue
		}
		durableObjectBytes += bucket.estimatedBytes
	}
	for (
		let offset = 0;
		offset < bucketsToProbe.length;
		offset += maxConcurrentStorageEstimateReads
	) {
		const chunk = bucketsToProbe.slice(
			offset,
			offset + maxConcurrentStorageEstimateReads,
		)
		const estimates = await readStorageEstimateChunkWithRetry({
			env: input.env,
			userId: input.userId,
			buckets: chunk,
			reportOperation: 'storage_entitlement_baseline',
		})
		for (const [index, estimate] of estimates.entries()) {
			durableObjectBytes += estimate.estimatedBytes
			// Fire-and-forget persist (UPDATE-only) so the next isolate reads
			// this bucket's estimate from D1 instead of probing the DO again.
			recordStorageBucketEstimate({
				env: input.env,
				userId: input.userId,
				storageId: chunk[index]?.storageId,
				estimatedBytes: estimate.estimatedBytes,
			})
		}
	}
	return {
		bytes: d1Bytes + durableObjectBytes,
		storageIds: new Set(estimatesByStorageId.keys()),
	}
}

async function assertStorageBytesWithKindSummary(input: {
	env: Env
	userId: OwnerId
	email: string | null | undefined
	requested?: number
	getCurrent: () => Promise<number>
}) {
	try {
		await assertWithinStorageBytesEntitlement({
			db: input.env.APP_DB,
			userId: input.userId,
			email: input.email,
			requested: input.requested,
			getCurrent: input.getCurrent,
		})
	} catch (error) {
		if (!(error instanceof EntitlementLimitError)) throw error
		if (error.details.resource !== 'storage_bytes') throw error
		const buckets = await listUserStorageBucketEstimates({
			env: input.env,
			userId: input.userId,
		}).catch((estimateError: unknown) => {
			reportHandledError(
				'assert-storage-bytes-with-kind-summary-bucket-estimates',
				estimateError,
			)
			return []
		})
		const summary = formatStorageBucketKindSummary(buckets)
		if (!summary) throw error
		const { code: _code, ...details } = error.details
		throw new EntitlementLimitError({
			...details,
			upgradeHint: `${details.upgradeHint} ${summary}`,
		})
	}
}

export async function assertStorageRunnerWriteWithinEntitlement(input: {
	env: Env
	userId: OwnerId
	email: string | null | undefined
	storageId: string
	requested?: number
	/**
	 * Optional per-sandbox memo. When set, the baseline read (D1 sums plus
	 * the bounded live probes) runs once; later asserts reuse the baseline
	 * and accumulate reserved bytes from earlier accepted writes in this run.
	 */
	cache?: StorageBytesEntitlementRunCache | null
}) {
	const cache = input.cache
	if (cache) {
		const beginBaselineRead = (storageId: string) => {
			const pending = readStorageBytesEntitlementBaseline({
				env: input.env,
				userId: input.userId,
				storageId,
			}).catch((error: unknown) => {
				// Do not memoize a transient failure for the whole run — the
				// uncached path recovers on retry; the cache must too.
				if (cache.baseline === pending) {
					cache.baseline = null
				}
				throw error
			})
			cache.baseline = pending
			return pending
		}
		const loadBaseline = () => {
			if (!cache.baseline) {
				return beginBaselineRead(input.storageId)
			}
			return cache.baseline
		}
		let baseline = await loadBaseline()
		if (!baseline.storageIds.has(input.storageId)) {
			// A write targeted a bucket missing from the first scan (registration
			// race or first touch). Recompute so the new bucket is counted.
			baseline = await beginBaselineRead(input.storageId)
		}
		await assertStorageBytesWithKindSummary({
			env: input.env,
			userId: input.userId,
			email: input.email,
			requested: input.requested,
			getCurrent: async () => baseline.bytes + cache.reservedBytes,
		})
		cache.reservedBytes += input.requested ?? 0
		return
	}

	await assertStorageBytesWithKindSummary({
		env: input.env,
		userId: input.userId,
		email: input.email,
		requested: input.requested,
		getCurrent: async () =>
			(
				await readStorageBytesEntitlementBaseline({
					env: input.env,
					userId: input.userId,
					storageId: input.storageId,
				})
			).bytes,
	})
}

async function readStorageEntitlementUsageSnapshot(input: {
	env: Env
	userId: OwnerId
	serverTiming?: Array<ServerTimingEntry>
}): Promise<StorageEntitlementUsageSnapshot> {
	const [meterBytes, bucketEstimates] = await Promise.all([
		pushServerTiming(input.serverTiming, 'storage_usage_meter', () =>
			readStorageBytesFromUserMeter({
				db: input.env.APP_DB,
				env: input.env,
				userId: input.userId,
				now: new Date(),
			}),
		),
		pushServerTiming(input.serverTiming, 'storage_usage_inventory', () =>
			listUserStorageBucketUsage({
				env: input.env,
				userId: input.userId,
				serverTiming: input.serverTiming,
			}),
		),
	])
	return {
		meterBytes,
		buckets: new Map(
			bucketEstimates.map(({ storageId, ...bucket }) => [storageId, bucket]),
		),
	}
}

/**
 * Storage bytes the owner uses outside `storageId`: UserMeter usage plus
 * every other bucket. Buckets this run already measured use that size;
 * others use their stored estimate, and only buckets without one are
 * probed live. Unreadable probes fail closed.
 */
async function readStorageBytesOutsideBucket(input: {
	env: Env
	userId: OwnerId
	storageId: string
	cache: StorageBytesEntitlementRunCache
	serverTiming?: Array<ServerTimingEntry>
}): Promise<number> {
	const cache = input.cache
	if (!cache.usage) {
		const pending = readStorageEntitlementUsageSnapshot(input).catch(
			(error: unknown) => {
				// Do not memoize a transient failure for the whole run.
				if (cache.usage === pending) cache.usage = null
				throw error
			},
		)
		cache.usage = pending
	}
	const usage = await cache.usage
	const bucketsToProbe: Array<{ storageId: string; kind: StorageBucketKind }> =
		[]
	for (const [storageId, bucket] of usage.buckets) {
		if (storageId === input.storageId) continue
		if (cache.bucketBytes.has(storageId)) continue
		if (bucket.estimatedBytes === null) {
			bucketsToProbe.push({ storageId, kind: bucket.kind })
		}
	}
	if (bucketsToProbe.length > 0) {
		await pushServerTiming(
			input.serverTiming,
			'storage_usage_probe',
			async () => {
				for (
					let offset = 0;
					offset < bucketsToProbe.length;
					offset += maxConcurrentStorageEstimateReads
				) {
					const chunk = bucketsToProbe.slice(
						offset,
						offset + maxConcurrentStorageEstimateReads,
					)
					const estimates = await readStorageEstimateChunkWithRetry({
						env: input.env,
						userId: input.userId,
						buckets: chunk,
						reportOperation: 'storage_entitlement_baseline',
					})
					for (const [index, estimate] of estimates.entries()) {
						const storageId = chunk[index]?.storageId
						if (!storageId) continue
						cache.bucketBytes.set(storageId, estimate.estimatedBytes)
						recordStorageBucketEstimate({
							env: input.env,
							userId: input.userId,
							storageId,
							estimatedBytes: estimate.estimatedBytes,
						})
					}
				}
			},
		)
	}
	let bytes = usage.meterBytes
	for (const [storageId, bucket] of usage.buckets) {
		if (storageId === input.storageId) continue
		bytes += cache.bucketBytes.get(storageId) ?? bucket.estimatedBytes ?? 0
	}
	for (const [storageId, measured] of cache.bucketBytes) {
		if (storageId === input.storageId || usage.buckets.has(storageId)) continue
		bytes += measured
	}
	// Bytes reserved by pre-write checks (older StorageRunner fallback) are
	// counted on top, which can only over-count.
	return bytes + cache.reservedBytes
}

/**
 * True when the StorageRunner handling the call predates `method` (a
 * rolling deploy can briefly route to the previous version). The call was
 * rejected before the Durable Object ran anything.
 */
export function isMissingStorageRunnerMethodError(
	error: unknown,
	method: string,
): boolean {
	if (!(error instanceof Error)) return false
	return (
		error.message.includes('RPC receiver does not implement') &&
		error.message.includes(`"${method}"`)
	)
}

/**
 * Run a storage mutation that the StorageRunner checks against the storage
 * byte entitlement inside its own transaction: the worker sends the bucket's
 * remaining room (limit minus usage outside the bucket) and the Durable
 * Object rolls the write back when its post-write size exceeds it. This
 * replaces a separate live size read of the target bucket before the write.
 *
 * An older StorageRunner without the in-write method falls back to the
 * pre-write check (`legacyRequested` then `legacyWrite`), which still fails
 * closed.
 */
export async function writeStorageWithinEntitlement<T>(input: {
	env: Env
	userId: OwnerId
	email: string | null | undefined
	storageId: string
	cache?: StorageBytesEntitlementRunCache | null
	serverTiming?: Array<ServerTimingEntry>
	method: 'setValueWithinLimit' | 'sqlQueryWithinLimit' | 'sqlBatchWithinLimit'
	write: (maxDatabaseBytes: number) => Promise<StorageWriteWithinLimitResult<T>>
	legacyRequested?: () => Promise<number> | number
	legacyWrite?: () => Promise<T>
}): Promise<T> {
	if (input.storageId.startsWith(previewStoragePrefix)) {
		const limited = await input.write(Number.MAX_SAFE_INTEGER)
		if (!limited.withinLimit)
			throw new Error('Preview storage exceeds the maximum database size.')
		return limited.result
	}
	const cache = input.cache ?? createStorageBytesEntitlementRunCache()
	const limit = await pushServerTiming(
		input.serverTiming,
		'storage_limit',
		() =>
			readStorageBytesEntitlementLimit({
				db: input.env.APP_DB,
				userId: input.userId,
				email: input.email,
			}),
	)
	const outsideBytes = Number.isFinite(limit)
		? await pushServerTiming(input.serverTiming, 'storage_usage', () =>
				readStorageBytesOutsideBucket({
					env: input.env,
					userId: input.userId,
					storageId: input.storageId,
					cache,
					serverTiming: input.serverTiming,
				}),
			)
		: 0
	const maxDatabaseBytes = Number.isFinite(limit)
		? limit - outsideBytes
		: Number.MAX_SAFE_INTEGER
	let limited: StorageWriteWithinLimitResult<T>
	try {
		limited = await input.write(maxDatabaseBytes)
	} catch (error) {
		if (
			!input.legacyRequested ||
			!input.legacyWrite ||
			!isMissingStorageRunnerMethodError(error, input.method)
		)
			throw error
		await assertStorageRunnerWriteWithinEntitlement({
			env: input.env,
			userId: input.userId,
			email: input.email,
			storageId: input.storageId,
			requested: await input.legacyRequested(),
			cache,
		})
		return await input.legacyWrite()
	}
	if (limited.withinLimit) {
		cache.bucketBytes.set(input.storageId, limited.databaseBytes)
		return limited.result
	}
	cache.bucketBytes.set(input.storageId, limited.previousDatabaseBytes)
	// Same error (and bucket summary) as the pre-write check: current is the
	// usage before this write, requested is what the write would have added.
	try {
		await assertStorageBytesWithKindSummary({
			env: input.env,
			userId: input.userId,
			email: input.email,
			requested: Math.max(
				0,
				limited.databaseBytes - limited.previousDatabaseBytes,
			),
			getCurrent: async () => outsideBytes + limited.previousDatabaseBytes,
		})
	} catch (error) {
		if (
			limited.statementIndex !== undefined &&
			error instanceof EntitlementLimitError &&
			error.details.resource === 'storage_bytes'
		) {
			error.message = storageSqlBatchStatementMessage(
				limited.statementIndex,
				error.message,
			)
		}
		throw error
	}
	// The limit may have changed, but the write still rolled back.
	const message =
		'Storage write was rolled back because it exceeded the storage byte limit. Retry the write.'
	throw new Error(
		limited.statementIndex === undefined
			? message
			: storageSqlBatchStatementMessage(limited.statementIndex, message),
	)
}

// Origin-local proof of normalization. JSON and RPC inputs cannot supply
// this prototype. Always send plain statements to the independently validating DO.
class NormalizedSqlBatch {
	readonly statements: ReturnType<typeof normalizeStorageSqlBatch>
	readonly maxDatabaseBytes: number
	constructor(
		statements: ReturnType<typeof normalizeStorageSqlBatch>,
		maxDatabaseBytes: number,
	) {
		this.statements = statements
		this.maxDatabaseBytes = maxDatabaseBytes
	}
}

type InspectBatchQueries = (
	queries: Array<string | null>,
) => Promise<
	Awaited<ReturnType<OrgHostClient['inspectBatchQueries']>> | undefined
>

/** Run one SQL batch; apply the storage-byte entitlement if it contains metered SQL. */
export async function writeStorageSqlBatchWithinEntitlement(
	input: Pick<
		Parameters<
			typeof writeStorageWithinEntitlement<Array<StorageSqlReadResult>>
		>[0],
		'env' | 'userId' | 'email' | 'storageId' | 'cache'
	> & {
		statements: unknown
		inspectBatchQueries?: InspectBatchQueries
		runner: Pick<ReturnType<typeof storageRunnerRpc>, 'sqlBatchWithinLimit'>
	},
) {
	// Only the lexical checks move. Never accept replacement SQL, parameters,
	// a bucket id or an entitlement decision from the host. StorageRunner
	// independently normalizes every batch before its transaction.
	const raw = input.statements
	const queries =
		input.inspectBatchQueries &&
		Array.isArray(raw) &&
		raw.length > 0 &&
		raw.length <= maxStorageSqlBatchStatements
			? raw.map((item: unknown) =>
					item &&
					typeof item === 'object' &&
					'query' in item &&
					typeof item.query === 'string'
						? item.query
						: null,
				)
			: undefined
	const issues =
		queries && input.inspectBatchQueries
			? await input.inspectBatchQueries(queries)
			: undefined
	if (issues && issues.length !== queries?.length)
		throw new Error('Invalid storage batch inspection.')
	const statements = normalizeStorageSqlBatch(raw, issues)
	const write = (maxDatabaseBytes: number) =>
		input.runner.sqlBatchWithinLimit(
			new NormalizedSqlBatch(statements, maxDatabaseBytes),
		)
	if (!statements.some(({ query }) => storageSqlNeedsWriteEntitlement(query))) {
		const result = await write(Number.MAX_SAFE_INTEGER)
		if (!result.withinLimit) {
			throw new Error('Storage batch exceeds the maximum database size.')
		}
		input.cache?.bucketBytes.set(input.storageId, result.databaseBytes)
		return result.result
	}
	return await writeStorageWithinEntitlement({
		env: input.env,
		userId: input.userId,
		email: input.email,
		storageId: input.storageId,
		cache: input.cache,
		method: 'sqlBatchWithinLimit',
		write,
	})
}

export function createStorageKodyTools(input: {
	inspectBatchQueries?: InspectBatchQueries
	env: Env
	userId: OwnerId
	email?: string | null
	storageId: string
	writable: boolean
	/**
	 * Optional per-sandbox memo shared across storage tool instances so many
	 * mutating SQL/set calls do not rescan every inventoried bucket.
	 */
	entitlementCache?: StorageBytesEntitlementRunCache | null
	serverTiming?: Array<ServerTimingEntry>
}) {
	const runner = storageRunnerRpc({
		env: input.env,
		userId: input.userId,
		storageId: input.storageId,
	})
	const writeWithinEntitlement = <T>(
		write: Pick<
			Parameters<typeof writeStorageWithinEntitlement<T>>[0],
			'method' | 'write' | 'legacyRequested' | 'legacyWrite' | 'serverTiming'
		>,
	) =>
		writeStorageWithinEntitlement<T>({
			env: input.env,
			userId: input.userId,
			email: input.email,
			storageId: input.storageId,
			cache: input.entitlementCache,
			...write,
		})
	return {
		storageGet: async (args: unknown) => {
			const key =
				typeof args === 'object' && args !== null && 'key' in args
					? String((args as { key: unknown }).key ?? '')
					: ''
			return await withDeadline(
				{
					label: 'runner.get_value',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => runner.getValue({ key }),
			)
		},
		storageList: async (args: unknown) => {
			const payload =
				typeof args === 'object' && args !== null
					? (args as {
							prefix?: string | null
							pageSize?: number
							startAfter?: string | null
						})
					: {}
			return await withDeadline(
				{
					label: 'runner.list_values',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					runner.listValues({
						prefix:
							typeof payload.prefix === 'string' ? payload.prefix : undefined,
						pageSize:
							typeof payload.pageSize === 'number'
								? payload.pageSize
								: undefined,
						startAfter:
							typeof payload.startAfter === 'string'
								? payload.startAfter
								: undefined,
					}),
			)
		},
		storageSql: async (args: unknown) => {
			const payload =
				typeof args === 'object' && args !== null
					? (args as {
							query?: unknown
							params?: unknown
							writable?: unknown
						})
					: {}
			const writable = input.writable
				? payload.writable === undefined
					? true
					: Boolean(payload.writable)
				: false
			const query = assertStorageSqlAllowed(
				typeof payload.query === 'string' ? payload.query : '',
				writable,
			)
			const params = normalizeSqlParams(payload.params)
			// packageStorage()/writable helpers always pass writable:true so
			// CREATE/INSERT are allowed, but pure reads must not pay the
			// all-bucket entitlement fan-out.
			if (writable && storageSqlNeedsWriteEntitlement(query)) {
				return await writeWithinEntitlement({
					method: 'sqlQueryWithinLimit',
					write: (maxDatabaseBytes) =>
						withDeadline(
							{
								label: 'runner.sql_query_within_limit',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								runner.sqlQueryWithinLimit({ query, params, maxDatabaseBytes }),
						),
					legacyRequested: () =>
						estimateEntitlementStorageSqlWriteBytes({ query, params }),
					legacyWrite: () =>
						withDeadline(
							{
								label: 'runner.sql_query',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => runner.sqlQuery({ query, params, writable }),
						),
				})
			}
			return await withDeadline(
				{
					label: 'runner.sql_query',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					runner.sqlQuery({
						query,
						params,
						writable,
					}),
			)
		},
		...(input.writable
			? {
					storageSqlBatch: async (args: unknown) =>
						await writeStorageSqlBatchWithinEntitlement({
							inspectBatchQueries: input.inspectBatchQueries,
							env: input.env,
							userId: input.userId,
							email: input.email,
							storageId: input.storageId,
							cache: input.entitlementCache,
							runner,
							statements: (args as { statements?: unknown } | null)?.statements,
						}),
					storageSet: async (args: unknown) => {
						const payload =
							typeof args === 'object' && args !== null
								? (args as { key?: unknown; value?: unknown })
								: {}
						const key = typeof payload.key === 'string' ? payload.key : ''
						return await writeWithinEntitlement({
							method: 'setValueWithinLimit',
							serverTiming: input.serverTiming,
							write: (maxDatabaseBytes) =>
								pushServerTiming(input.serverTiming, 'storage_set_rpc', () =>
									withDeadline(
										{
											label: 'runner.set_value_within_limit',
											timeoutMs: outboundTimeoutMs.durableObject,
										},
										() =>
											runner.setValueWithinLimit(
												{ key, value: payload.value, maxDatabaseBytes },
												input.serverTiming,
											),
									),
								),
							legacyRequested: async () => {
								const existing = await withDeadline(
									{
										label: 'runner.get_value',
										timeoutMs: outboundTimeoutMs.durableObject,
									},
									() => runner.getValue({ key }),
								)
								return estimateEntitlementStorageEntryByteDelta({
									next: { key, value: payload.value },
									existing:
										existing.value === null
											? null
											: { key, value: existing.value },
								})
							},
							legacyWrite: () =>
								withDeadline(
									{
										label: 'runner.set_value',
										timeoutMs: outboundTimeoutMs.durableObject,
									},
									() => runner.setValue({ key, value: payload.value }),
								),
						})
					},
					storageDelete: async (args: unknown) => {
						const key =
							typeof args === 'object' && args !== null && 'key' in args
								? String((args as { key: unknown }).key ?? '')
								: ''
						return await withDeadline(
							{
								label: 'runner.delete_value',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => runner.deleteValue({ key }),
						)
					},
					storageClear: async () => {
						return await withDeadline(
							{
								label: 'runner.clear_storage',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => runner.clearStorage(),
						)
					},
				}
			: {}),
	}
}

/**
 * Denial for a granted bucket reached by code that is not the bucket's own
 * package (GHSA-5fv3). The grant set says which buckets the run may touch;
 * the trusted per-package binding says whose code is calling.
 */
export function createPackageStorageOwnerOnlyMessage(packageId: string) {
	return (
		`packageStorage() for package "${packageId}" is only available to that package's own code. ` +
		'Importer code and other packages in the same run cannot read or write it by naming its package id; ' +
		'call an export of that package so its own packageStorage() does the reading and writing.'
	)
}

/**
 * Thrown for any write through a read-only package storage handle
 * (`readOnlyPackageStorage()`), or through any handle in a package app whose
 * app grant is read-only.
 */
export const packageStorageReadOnlyWriteMessage =
	'This package storage handle is read-only, so writes are not allowed. ' +
	'It can only get, list, and run a single read-only SQL statement (SELECT, WITH ... SELECT, EXPLAIN, or schema PRAGMA). ' +
	'Use packageStorage() from kody:runtime in a job, webhook, or export to write, or in the app when the app needs to write (its approval then asks for read and write).'

/** True when a `packageStorage*` call came from a read-only handle. */
export function isReadOnlyPackageStorageCall(args: unknown) {
	return (
		typeof args === 'object' &&
		args !== null &&
		(args as { readOnly?: unknown }).readOnly === true
	)
}

/** Reject SQL that is not a single read statement on a read-only handle. */
export function assertPackageStorageReadOnlySql(query: unknown) {
	if (typeof query !== 'string' || !isReadOnlyStorageSqlQuery(query)) {
		throw new Error(packageStorageReadOnlyWriteMessage)
	}
}

export function createPackageStorageAccessDeniedMessage(packageId: string) {
	return (
		`packageStorage() cannot access the storage of package "${packageId}" from this execution context. ` +
		'Package storage access is granted only from bundler-recorded provenance: the running package itself and ' +
		'the saved packages this bundle statically imported (kody:@scope/package/export). If the target package is ' +
		'known when the code is written, statically import one of its exports so the bundler records the dependency; ' +
		"otherwise import(specifier) a caller-owned or forked package when the name is data so that package's " +
		'own runtime does the reading and writing.'
	)
}

/**
 * `kody.package_storage_*` tools backing the `packageStorage()` runtime
 * helper. Unlike `createStorageKodyTools` (bound to one storage id for a
 * whole run) these take a `packageId` argument per call, because one bundle
 * can contain modules from several saved packages that each own a bucket.
 *
 * Security boundary: the sandbox-supplied `packageId` is honored only when
 * it is in `grantedPackageIds`, which the host computes from
 * bundler-controlled provenance metadata (the run's own package context and
 * the bundle's recorded static/dynamic package dependencies). Hand-written
 * module source claiming an arbitrary package id is rejected here even if it
 * forges a stamped-looking call, so a malicious package cannot reach other
 * installed packages' buckets. Cross-user access is structurally impossible:
 * `storageRunnerDurableObjectName` keys the durable object on this run's user id.
 */
export function createPackageStorageKodyTools(input: {
	consumer?: boolean
	inspectBatchQueries?: InspectBatchQueries
	env: Env
	userId: OwnerId
	email?: string | null
	grantedPackageIds: ReadonlySet<string>
	serverTiming?: Array<ServerTimingEntry>
	/**
	 * The run's own package (null for ad hoc execute). Calls through the
	 * generic dispatcher act as this package; calls through a trusted
	 * per-package binding act as the bound package (GHSA-5fv3).
	 */
	runPackageId?: string | null
}) {
	const runPackageId = input.runPackageId?.trim() || null
	// One cache for the whole sandbox so nested packageStorage() SQL across
	// granted packages (and repeated CREATE/INSERT in one export) does not
	// rescan every inventoried bucket on each statement.
	const entitlementCache = createStorageBytesEntitlementRunCache()
	const createGrantedStorageTools = (packageId: string) => {
		const {
			storageGet,
			storageList,
			storageSql,
			storageSqlBatch,
			storageSet,
			storageDelete,
			storageClear,
		} = createStorageKodyTools({
			env: input.env,
			userId: input.userId,
			email: input.email,
			storageId: buildPackageStorageId(packageId),
			inspectBatchQueries: input.inspectBatchQueries,
			writable: true,
			entitlementCache,
			serverTiming: input.serverTiming,
		})
		if (!storageSet || !storageDelete || !storageClear || !storageSqlBatch) {
			// createStorageKodyTools only omits these when writable is false.
			throw new Error('Writable package storage tools are missing writes.')
		}
		return {
			storageGet,
			storageList,
			storageSql,
			storageSqlBatch,
			storageSet,
			storageDelete,
			storageClear,
		}
	}
	const toolsByPackageId = new Map<
		string,
		ReturnType<typeof createGrantedStorageTools>
	>()
	const resolveTools = (args: unknown) => {
		const packageId =
			typeof args === 'object' && args !== null && 'packageId' in args
				? String((args as { packageId: unknown }).packageId ?? '').trim()
				: ''
		if (!packageId) {
			throw new Error('packageStorage requires a non-empty package id.')
		}
		if (!input.grantedPackageIds.has(packageId)) {
			throw new Error(createPackageStorageAccessDeniedMessage(packageId))
		}
		// Bucket identity comes from the host, never from the id the caller
		// names (GHSA-5fv3): a bound dispatcher stamps its own package, the
		// generic dispatcher acts as the run package.
		const callerPackageId =
			getSecretAuthorityScope()?.currentPackageId?.trim() || runPackageId
		if (callerPackageId !== packageId) {
			throw new Error(createPackageStorageOwnerOnlyMessage(packageId))
		}
		let tools = toolsByPackageId.get(packageId)
		if (!tools) {
			tools = createGrantedStorageTools(packageId)
			toolsByPackageId.set(packageId, tools)
		}
		return tools
	}
	const readTools = async (args: unknown) => {
		const tools = resolveTools(args)
		if (input.consumer)
			await recordOutputUse(
				input.env,
				String((args as { packageId: string }).packageId).trim(),
			)
		return tools
	}
	const resolveWriteTools = (args: unknown) => {
		const tools = resolveTools(args)
		if (isReadOnlyPackageStorageCall(args)) {
			throw new Error(packageStorageReadOnlyWriteMessage)
		}
		return tools
	}
	return {
		packageStorageGet: async (args: unknown) =>
			await (await readTools(args)).storageGet(args),
		packageStorageList: async (args: unknown) =>
			await (await readTools(args)).storageList(args),
		packageStorageSql: async (args: unknown) => {
			const tools = await readTools(args)
			if (isReadOnlyPackageStorageCall(args)) {
				assertPackageStorageReadOnlySql((args as { query?: unknown }).query)
				return await tools.storageSql({ ...(args as object), writable: false })
			}
			return await tools.storageSql(args)
		},
		packageStorageSet: async (args: unknown) =>
			await resolveWriteTools(args).storageSet!(args),
		packageStorageSqlBatch: async (args: unknown) =>
			await resolveWriteTools(args).storageSqlBatch(args),
		packageStorageDelete: async (args: unknown) =>
			await resolveWriteTools(args).storageDelete!(args),
		packageStorageClear: async (args: unknown) =>
			await resolveWriteTools(args).storageClear!(),
	}
}

/**
 * Sandbox-side factory behind the `packageStorage()` runtime export. The
 * virtual `kody:runtime` module resolves the declaring package id (from the
 * bundle-time stamp or the run's own package context) and calls this factory
 * through the AsyncLocalStorage runtime store; the host still validates the
 * id against the run's provenance grants in `createPackageStorageKodyTools`.
 */
export function createPackageStorageHelperPrelude() {
	// `id` mirrors buildPackageStorageId above (covered by a unit test).
	return `
const __kodyPackageStorage = (packageId, options = {}) =>
  options.readOnly === true
    ? {
        id: 'package:' + encodeURIComponent(packageId),
        readOnly: true,
        get: async (key) => (await ${kodyCallDispatcherName}('packageStorageGet', { packageId, key, readOnly: true })).value,
        list: async (listOptions = {}) => await ${kodyCallDispatcherName}('packageStorageList', { ...listOptions, packageId, readOnly: true }),
        sql: async (query, params = []) =>
          await ${kodyCallDispatcherName}('packageStorageSql', {
            packageId,
            query,
            params,
            writable: false,
            readOnly: true,
          }),
      }
    : {
        id: 'package:' + encodeURIComponent(packageId),
        get: async (key) => (await ${kodyCallDispatcherName}('packageStorageGet', { packageId, key })).value,
        list: async (listOptions = {}) => await ${kodyCallDispatcherName}('packageStorageList', { ...listOptions, packageId }),
        sql: async (query, params = []) =>
          await ${kodyCallDispatcherName}('packageStorageSql', {
            packageId,
            query,
            params,
            writable: true,
          }),
        sqlBatch: async (statements) =>
          await ${kodyCallDispatcherName}('packageStorageSqlBatch', { packageId, statements }),
        set: async (key, value) => await ${kodyCallDispatcherName}('packageStorageSet', { packageId, key, value }),
        delete: async (key) => await ${kodyCallDispatcherName}('packageStorageDelete', { packageId, key }),
        clear: async () => await ${kodyCallDispatcherName}('packageStorageClear', { packageId }),
      };
	`.trim()
}
