// effect-edge: Durable Object methods and capability callbacks require Promises
import * as Duration from 'effect/Duration'
import * as Clock from 'effect/Clock'
import * as Fiber from 'effect/Fiber'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Result from 'effect/Result'
import { getSecretAuthorityScope } from '#mcp/secrets/secret-authority.ts'
import * as Sentry from '@sentry/cloudflare'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { DurableObject } from 'cloudflare:workers'
import { getRecoveryBookmark, restoreToBookmark } from '#worker/dr/do-pitr.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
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
	maybeRefreshStorageBucketEstimate,
	recordStorageBucketEstimate,
	repoSessionIdFromStorageBucketId,
	registerStorageBucket,
	type StorageBucketKind,
	storageBucketKindFromStorageId,
} from '#worker/storage-buckets/service.ts'
import {
	createStorageEstimateReadError,
	isStorageEstimateReadError,
} from '#worker/storage-estimate-error.ts'
import { reportInfraHiccup } from '#worker/infra-hiccup-sentry.ts'
import {
	countStorageSqlRows,
	readStorageSqlRowsPage,
	readStorageSqlSchema,
	writeStorageSqlRows,
	writeStorageSqlSchema,
	type StorageSqlExec,
	type StorageSqlRowsPage,
	type StorageSqlSchemaObject,
	type StorageSqlValue as DumpSqlValue,
} from '#worker/storage-runner-sql-dump.ts'
import {
	buildPackageStorageId,
	packageIdFromStorageId,
} from '#worker/storage-ids.ts'
import { storageRunnerDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import {
	collectStorageSqlCursor,
	settleStorageSqlRead,
	type StorageSqlReadCollection,
	type StorageSqlReadResult,
} from '@kody-internal/shared/storage-sql-read-policy.ts'
import {
	isStorageSqlReturningMutation,
	isStorageSqlWrite,
	maskSqlLiteralsAndComments,
	maxStorageSqlQueryRows,
	normalizeSqlParams,
} from '@kody-internal/shared/storage-sql-statement.ts'
import { recordDurableObjectRowsRead } from '#worker/usage/durable-object-rows.ts'
import { createMeteredDurableObjectStub } from '#worker/usage/durable-object-usage.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { kodyCallDispatcherName } from '#worker/kody-evaluate-bindings.ts'

const defaultStorageExportPageSize = 250
const maxStorageExportPageSize = 1_000
/**
 * `exportStorage({ maxBytes })` reads keys in batches this small so one page
 * never materializes hundreds of large values at once (DR exporter OOMs).
 */
const storageExportByteBoundedBatchSize = 8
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

const readOnlyStorageSqlPrefixes = [
	'select',
	'explain',
	'pragma table_info(',
	'pragma index_list(',
	'pragma index_info(',
	'pragma database_list',
	'pragma table_list',
] as const

/**
 * Per-run memo for storage-byte entitlement totals. The first mutating write
 * in a sandbox pays the baseline read (D1 sums plus a live probe of the
 * target bucket and any buckets without a stored estimate); later writes
 * reuse that baseline and accumulate `reservedBytes` so the run still
 * accounts for its own earlier accepted writes without re-reading.
 */
export type StorageBytesEntitlementRunCache = {
	baseline: Effect.Effect<
		{
			bytes: number
			storageIds: ReadonlySet<string>
		},
		unknown
	> | null
	reservedBytes: number
	/** Usage outside storage buckets plus each bucket's stored estimate. */
	usage: Effect.Effect<StorageEntitlementUsageSnapshot, unknown> | null
	/** Bucket sizes measured by this run (in-write results or live probes). */
	bucketBytes: Map<string, number>
}

type StorageEntitlementUsageSnapshot = {
	meterBytes: number
	buckets: ReadonlyMap<
		string,
		{ kind: StorageBucketKind; estimatedBytes: number | null }
	>
}

export function createStorageBytesEntitlementRunCache(): StorageBytesEntitlementRunCache {
	return {
		baseline: null,
		reservedBytes: 0,
		usage: null,
		bucketBytes: new Map(),
	}
}

/**
 * Result of a mutation that the StorageRunner ran inside a transaction and
 * rolled back when the bucket's post-write size exceeded `maxDatabaseBytes`.
 */
export type StorageWriteWithinLimitResult<T> =
	| {
			withinLimit: true
			result: T
			databaseBytes: number
			previousDatabaseBytes: number
	  }
	| {
			withinLimit: false
			databaseBytes: number
			previousDatabaseBytes: number
	  }

class StorageWriteLimitExceeded extends Error {
	readonly databaseBytes: number
	constructor(databaseBytes: number) {
		super('Storage write exceeds the bucket byte limit.')
		this.databaseBytes = databaseBytes
	}
}

function runWithinDatabaseLimit<T>(
	storage: DurableObjectStorage,
	maxDatabaseBytes: number,
	write: () => T,
): StorageWriteWithinLimitResult<T> {
	const previousDatabaseBytes = storage.sql.databaseSize
	const transaction = Result.try({
		try: () =>
			storage.transactionSync(() => {
				const value = write()
				const databaseBytes = storage.sql.databaseSize
				if (databaseBytes > maxDatabaseBytes) {
					throw new StorageWriteLimitExceeded(databaseBytes)
				}
				return value
			}),
		catch: (error) => error,
	})
	if (Result.isSuccess(transaction)) {
		const result = transaction.success
		return {
			withinLimit: true,
			result,
			databaseBytes: storage.sql.databaseSize,
			previousDatabaseBytes,
		}
	}
	const error = transaction.failure

	if (!(error instanceof StorageWriteLimitExceeded)) throw error
	return {
		withinLimit: false,
		databaseBytes: error.databaseBytes,
		previousDatabaseBytes,
	}
}

function execStorageSqlQuery(
	storage: DurableObjectStorage,
	input: {
		query: string
		params?: Array<unknown>
		writable?: boolean
	},
): StorageSqlReadCollection {
	const query = assertStorageSqlAllowed(input.query, input.writable)
	const params = normalizeSqlParams(input.params)
	const cursor = storage.sql.exec<Record<string, StorageSqlValue>>(
		query,
		...params,
	)
	const writable = Boolean(input.writable)
	const drainOverflow = writable && isStorageSqlReturningMutation(query)
	return collectStorageSqlCursor(cursor, {
		drainOverflow,
		writeFinished: writable && isStorageSqlWrite(query),
		maxRows: maxStorageSqlQueryRows,
	})
}

type StorageEntry = {
	key: string
	value: unknown
}

type StorageExportResult = {
	entries: Array<StorageEntry>
	estimatedBytes: number
	truncated: boolean
	nextStartAfter: string | null
	pageSize: number
}

type StorageSqlValue = string | number | null

type StorageListResult = StorageExportResult

type StorageSetResult = {
	ok: true
	key: string
}

type StorageDeleteResult = {
	ok: true
	key: string
	deleted: boolean
}

export type StorageClearResult = {
	ok: true
}

export type StorageEstimateResult = {
	estimatedBytes: number
}

/**
 * Paged replace protocol for StorageRunner restore:
 * - `replacePage: 'first'` clears the entire bucket, then writes entries
 *   (JSON-parsed from `valueJson`).
 * - `replacePage: 'continue'` upserts additional entries without clearing.
 * - Callers must send pages in order for a single replace session; sending
 *   `'first'` again restarts the replace (idempotent retry of page 1).
 * - Empty `'first'` pages are valid and leave the bucket empty.
 */
export const applyImportStoragePage = Effect.fn(
	'storageRunner.applyImportStoragePage',
)(function* (
	storage: {
		deleteAll: () => Promise<void> | void
		put: (key: string, value: unknown) => Promise<void> | void
	},
	input: {
		mode: 'replace'
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; valueJson: string }>
	},
): Effect.fn.Return<{ ok: true; written: number; cleared: boolean }, unknown> {
	switch (input.mode) {
		case 'replace':
			break
		default: {
			const exhaustive: never = input.mode
			return yield* Effect.fail(
				new Error(`Unsupported importStorage mode: ${String(exhaustive)}`),
			)
		}
	}
	return yield* applyReplaceStoragePage(storage, {
		replacePage: input.replacePage,
		entries: input.entries.map((entry) => ({
			key: entry.key,
			read: () => {
				const parsed = Result.try({
					try: () => JSON.parse(entry.valueJson) as unknown,
					catch: () =>
						new Error(
							`importStorage received invalid valueJson for key ${normalizeStorageKey(entry.key)}`,
						),
				})
				if (Result.isFailure(parsed)) throw parsed.failure
				return parsed.success
			},
		})),
	})
})

/**
 * Same replace protocol as {@link applyImportStoragePage}, but values arrive
 * already structured-cloned over RPC, so Dates, Maps, typed arrays, and other
 * cloneable values survive (JSON would flatten them).
 */
export const applyImportStorageValuesPage = Effect.fn(
	'storageRunner.applyImportStorageValuesPage',
)(function* (
	storage: {
		deleteAll: () => Promise<void> | void
		put: (key: string, value: unknown) => Promise<void> | void
	},
	input: {
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; value: unknown }>
	},
): Effect.fn.Return<{ ok: true; written: number; cleared: boolean }, unknown> {
	return yield* applyReplaceStoragePage(storage, {
		replacePage: input.replacePage,
		entries: input.entries.map((entry) => ({
			key: entry.key,
			read: () => entry.value,
		})),
	})
})

const applyReplaceStoragePage = Effect.fn(
	'storageRunner.applyReplaceStoragePage',
)(function* (
	storage: {
		deleteAll: () => Promise<void> | void
		put: (key: string, value: unknown) => Promise<void> | void
	},
	input: {
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; read: () => unknown }>
	},
): Effect.fn.Return<{ ok: true; written: number; cleared: boolean }, unknown> {
	let cleared = false
	switch (input.replacePage) {
		case 'first': {
			yield* storageIo('storage.import.deleteAll', () => storage.deleteAll())
			cleared = true
			break
		}
		case 'continue':
			break
		default: {
			const exhaustive: never = input.replacePage
			return yield* Effect.fail(
				new Error(
					`Unsupported importStorage replacePage: ${String(exhaustive)}`,
				),
			)
		}
	}
	let written = 0
	for (const entry of input.entries) {
		const key = normalizeStorageKey(entry.key)
		yield* storageIo('storage.import.put', () => storage.put(key, entry.read()))
		written += 1
	}
	return { ok: true, written, cleared }
})

export function createExecuteStorageId() {
	return `exec:${crypto.randomUUID()}`
}

export function createJobStorageId(jobId: string) {
	return `job:${jobId}`
}

function normalizeStorageKey(key: string) {
	const trimmed = key.trim()
	if (!trimmed) {
		throw new Error('Storage key must be a non-empty string.')
	}
	return trimmed
}

export const storageValueNotCloneableMessage =
	'Storage values must be structured-cloneable (plain objects, arrays, strings, numbers, booleans, null, and Dates). Proxies, functions, and other RPC-incompatible values cannot be stored.'

/**
 * Reject Proxies and other non-cloneable values on the host before the
 * StorageRunner RPC. Passing a runtime Proxy (`kody`, `email`, `events`,
 * or a metered stub) as a value otherwise fails at the DO boundary with
 * "Proxy could not be serialized because it is not a valid RPC receiver
 * type" and can make a later read of any key look broken.
 */
export function assertCloneableStorageValue(value: unknown) {
	readCloneableStorageValue(value)
}

function readCloneableStorageValue(value: unknown) {
	if (value == null) return null
	const result = Result.try({
		try: () => structuredClone(value),
		catch: (cause) => new Error(storageValueNotCloneableMessage, { cause }),
	})
	if (Result.isFailure(result)) throw result.failure
	return result.success
}

const storageExportByteEncoder = new TextEncoder()

function utf8Bytes(value: string) {
	return storageExportByteEncoder.encode(value).byteLength
}

function estimateStorageValueJsonBytes(value: unknown) {
	const result = Result.try({
		try: () => JSON.stringify(value),
		catch: () => undefined,
	})
	const json = Result.getOrElse(result, () => undefined)
	return json === undefined ? 0 : utf8Bytes(json)
}

function normalizePageSize(pageSize: number | undefined) {
	const requested =
		typeof pageSize === 'number' && Number.isFinite(pageSize)
			? Math.trunc(pageSize)
			: defaultStorageExportPageSize
	return Math.min(Math.max(requested, 1), maxStorageExportPageSize)
}

function hasSqlContentAfterSemicolon(query: string, startIndex: number) {
	let inLineComment = false
	let inBlockComment = false

	for (let index = startIndex; index < query.length; index += 1) {
		const current = query.charAt(index)
		const next = query.charAt(index + 1)

		if (inLineComment) {
			if (current === '\n') {
				inLineComment = false
			}
			continue
		}

		if (inBlockComment) {
			if (current === '*' && next === '/') {
				inBlockComment = false
				index += 1
			}
			continue
		}

		if (current === '-' && next === '-') {
			inLineComment = true
			index += 1
			continue
		}

		if (current === '/' && next === '*') {
			inBlockComment = true
			index += 1
			continue
		}

		if (!/\s/.test(current)) {
			return true
		}
	}

	return false
}

function hasMultipleSqlStatements(query: string) {
	let inSingleQuote = false
	let inDoubleQuote = false
	let inBacktickQuote = false
	let inBracketQuote = false
	let inLineComment = false
	let inBlockComment = false

	for (let index = 0; index < query.length; index += 1) {
		const current = query.charAt(index)
		const next = query.charAt(index + 1)

		if (inLineComment) {
			if (current === '\n') {
				inLineComment = false
			}
			continue
		}

		if (inBlockComment) {
			if (current === '*' && next === '/') {
				inBlockComment = false
				index += 1
			}
			continue
		}

		if (inSingleQuote) {
			if (current === "'" && next === "'") {
				index += 1
				continue
			}
			if (current === "'") {
				inSingleQuote = false
			}
			continue
		}

		if (inDoubleQuote) {
			if (current === '"' && next === '"') {
				index += 1
				continue
			}
			if (current === '"') {
				inDoubleQuote = false
			}
			continue
		}

		if (inBacktickQuote) {
			if (current === '`') {
				inBacktickQuote = false
			}
			continue
		}

		if (inBracketQuote) {
			if (current === ']') {
				inBracketQuote = false
			}
			continue
		}

		if (current === '-' && next === '-') {
			inLineComment = true
			index += 1
			continue
		}

		if (current === '/' && next === '*') {
			inBlockComment = true
			index += 1
			continue
		}

		if (current === "'") {
			inSingleQuote = true
			continue
		}

		if (current === '"') {
			inDoubleQuote = true
			continue
		}

		if (current === '`') {
			inBacktickQuote = true
			continue
		}

		if (current === '[') {
			inBracketQuote = true
			continue
		}

		if (current === ';' && hasSqlContentAfterSemicolon(query, index + 1)) {
			return true
		}
	}

	return false
}

/**
 * True when `query` is a single SELECT / EXPLAIN / schema PRAGMA that the
 * read-only storage.sql contract accepts. Mutating SQL (and multi-statement
 * batches) return false even when the caller passed `writable: true`.
 * Comments before the statement do not change the answer.
 *
 * Used to skip the all-bucket storage-byte entitlement fan-out on pure reads:
 * `packageStorage().sql(...)` always marks calls writable so CREATE/INSERT
 * work, but SELECT-heavy package exports were paying that fan-out on every
 * query and timing out under large bucket inventories.
 */
export function isReadOnlyStorageSqlQuery(query: string) {
	const trimmed = query.trim()
	if (!trimmed || hasMultipleSqlStatements(trimmed)) {
		return false
	}
	const normalized = maskSqlLiteralsAndComments(trimmed).trim().toLowerCase()
	return readOnlyStorageSqlPrefixes.some((prefix) =>
		normalized.startsWith(prefix),
	)
}

const idempotentStorageSqlDdlPattern = /^create\s+table\s+if\s+not\s+exists\b/

const storageSqlCreateTableAsPattern = /^[^(]*\bas\b/

/**
 * True for a single `CREATE TABLE … IF NOT EXISTS` with a column list (so
 * never `CREATE TABLE … AS SELECT`, `AS VALUES`, or `AS WITH`, which store
 * rows). Package apps run these on every new isolate; a new table starts
 * empty and adds only schema bytes, so they skip the storage-byte entitlement
 * baseline. Later writes are still metered.
 * `CREATE INDEX` is excluded: on a populated table it materializes rows.
 */
export function isIdempotentStorageSqlDdl(query: string) {
	const trimmed = query.trim()
	if (!trimmed || hasMultipleSqlStatements(trimmed)) return false
	const normalized = maskSqlLiteralsAndComments(trimmed).trim().toLowerCase()
	return (
		idempotentStorageSqlDdlPattern.test(normalized) &&
		!storageSqlCreateTableAsPattern.test(normalized)
	)
}

/**
 * True when a writable statement must pass the storage-byte entitlement
 * check before it runs: not a pure read and not idempotent DDL.
 */
export function storageSqlNeedsWriteEntitlement(query: string) {
	return !isReadOnlyStorageSqlQuery(query) && !isIdempotentStorageSqlDdl(query)
}

export const readOnlyStorageSqlDeniedMessage =
	'Read-only storage.sql only allows a single SELECT, EXPLAIN, or schema PRAGMA statement. Pass writable: true to allow multi-statement or mutating queries.'

export function assertStorageSqlAllowed(
	query: string,
	writable: boolean | undefined,
) {
	const trimmed = query.trim()
	if (!trimmed) {
		throw new Error('storage.sql requires a non-empty query.')
	}
	if (writable) return trimmed
	if (!isReadOnlyStorageSqlQuery(trimmed)) {
		throw new Error(readOnlyStorageSqlDeniedMessage)
	}
	return trimmed
}

function withStorageEstimateReadTimeout<T>(
	read: Effect.Effect<T, unknown>,
	storageId: string,
) {
	return read.pipe(
		Effect.timeoutOrElse({
			duration: storageEstimateReadTimeoutMs,
			orElse: () =>
				Effect.fail(
					createStorageEstimateReadError({
						storageId,
						attempts: 1,
						cause: new Error(
							`Storage estimate read timed out after ${storageEstimateReadTimeoutMs}ms.`,
						),
					}),
				),
		}),
	)
}

function storageIo<T>(label: string, run: () => PromiseLike<T> | T) {
	return outbound(label, run, { timeout: Duration.infinity }).pipe(
		Effect.mapError(outboundCause),
	)
}

class StorageRunnerBase extends DurableObject<Env> {
	getRecoveryBookmark(input: {
		timestampMs: number
	}): Promise<{ bookmark: string }> {
		return runEdge(
			Effect.gen(
				function* (
					this: StorageRunnerBase,
				): Effect.fn.Return<{ bookmark: string }, unknown> {
					return yield* legacy('getRecoveryBookmark', () =>
						getRecoveryBookmark(this.ctx, input, {
							environment: this.env,
						}),
					)
				}.bind(this),
			),
		)
	}

	restoreToBookmark(input: {
		bookmark: string
	}): Promise<{ undoBookmark: string }> {
		return runEdge(
			Effect.gen(
				function* (
					this: StorageRunnerBase,
				): Effect.fn.Return<{ undoBookmark: string }, unknown> {
					return yield* legacy('restoreToBookmark', () =>
						restoreToBookmark(this.ctx, input, {
							objectKind: 'storage-runner',
							environment: this.env,
						}),
					)
				}.bind(this),
			),
		)
	}

	getValue(input: { key: string }) {
		return runEdge(
			Effect.gen(
				function* (this: StorageRunnerBase) {
					const key = normalizeStorageKey(input.key)
					return {
						key,
						value: readCloneableStorageValue(
							yield* storageIo('storage.get', () => this.ctx.storage.get(key)),
						),
					}
				}.bind(this),
			),
		)
	}

	setValue(input: { key: string; value: unknown }): Promise<StorageSetResult> {
		return runEdge(
			Effect.gen(
				function* (
					this: StorageRunnerBase,
				): Effect.fn.Return<StorageSetResult, unknown> {
					const key = normalizeStorageKey(input.key)
					assertCloneableStorageValue(input.value)
					yield* storageIo('storage.put', () =>
						this.ctx.storage.put(key, input.value),
					)
					return { ok: true, key }
				}.bind(this),
			),
		)
	}

	setValueWithinLimit(input: {
		key: string
		value: unknown
		maxDatabaseBytes: number
	}): Promise<StorageWriteWithinLimitResult<StorageSetResult>> {
		return runEdge(
			Effect.sync((): StorageWriteWithinLimitResult<StorageSetResult> => {
				const key = normalizeStorageKey(input.key)
				assertCloneableStorageValue(input.value)
				return runWithinDatabaseLimit(
					this.ctx.storage,
					input.maxDatabaseBytes,
					() => {
						this.ctx.storage.kv.put(key, input.value)
						return { ok: true as const, key }
					},
				)
			}),
		)
	}

	deleteValue(input: { key: string }): Promise<StorageDeleteResult> {
		return runEdge(
			Effect.gen(
				function* (
					this: StorageRunnerBase,
				): Effect.fn.Return<StorageDeleteResult, unknown> {
					const key = normalizeStorageKey(input.key)
					const deleted = yield* storageIo('storage.delete', () =>
						this.ctx.storage.delete(key),
					)
					return {
						ok: true,
						key,
						deleted,
					}
				}.bind(this),
			),
		)
	}

	clearStorage(): Promise<StorageClearResult> {
		return runEdge(
			Effect.gen(
				function* (
					this: StorageRunnerBase,
				): Effect.fn.Return<StorageClearResult, unknown> {
					yield* storageIo('storage.deleteAll', () =>
						this.ctx.storage.deleteAll(),
					)
					return { ok: true }
				}.bind(this),
			),
		)
	}

	getEstimatedBytes(): Promise<StorageEstimateResult> {
		return runEdge(
			Effect.sync((): StorageEstimateResult => {
				return { estimatedBytes: this.ctx.storage.sql.databaseSize }
			}),
		)
	}

	listValues(input: {
		prefix?: string | null
		pageSize?: number
		startAfter?: string | null
	}): Promise<StorageListResult> {
		return runEdge(
			Effect.gen(
				function* (
					this: StorageRunnerBase,
				): Effect.fn.Return<StorageListResult, unknown> {
					const pageSize = normalizePageSize(input.pageSize)
					const prefix = input.prefix?.trim() || undefined
					const startAfter = input.startAfter?.trim() || undefined
					const listedEntries = yield* storageIo('storage.list', () =>
						this.ctx.storage.list({
							...(prefix ? { prefix } : {}),
							...(startAfter ? { startAfter } : {}),
							limit: pageSize + 1,
						}),
					)
					const entries: Array<StorageEntry> = []
					let nextStartAfter: string | null = null
					let truncated = false
					for (const [key, value] of listedEntries) {
						if (entries.length === pageSize) {
							truncated = true
							break
						}
						entries.push({ key, value: readCloneableStorageValue(value) })
						nextStartAfter = key
					}
					return {
						entries,
						estimatedBytes: this.ctx.storage.sql.databaseSize,
						truncated,
						nextStartAfter: truncated ? nextStartAfter : null,
						pageSize,
					}
				}.bind(this),
			),
		)
	}

	/**
	 * With `maxBytes`, the page also stops once the JSON size of its values
	 * reaches that budget (at least one entry is always returned), so a bucket
	 * of large values pages through in bounded chunks instead of one RPC
	 * payload that can exceed Worker memory. `truncated` may then be true with
	 * an empty next page.
	 */
	exportStorage(input: {
		pageSize?: number
		startAfter?: string | null
		maxBytes?: number
	}): Promise<StorageExportResult> {
		return runEdge(
			Effect.gen(
				function* (
					this: StorageRunnerBase,
				): Effect.fn.Return<StorageExportResult, unknown> {
					if (
						typeof input.maxBytes !== 'number' ||
						!Number.isFinite(input.maxBytes)
					) {
						return yield* storageIo('storage.listValues', () =>
							this.listValues({
								pageSize: input.pageSize,
								startAfter: input.startAfter,
							}),
						)
					}
					const pageSize = normalizePageSize(input.pageSize)
					const maxBytes = Math.max(1, Math.trunc(input.maxBytes))
					const entries: Array<StorageEntry> = []
					let cursor = input.startAfter?.trim() || undefined
					let bytes = 0
					for (;;) {
						const batch = yield* storageIo('storage.list', () =>
							this.ctx.storage.list({
								...(cursor ? { startAfter: cursor } : {}),
								limit: storageExportByteBoundedBatchSize,
							}),
						)
						let listed = 0
						for (const [key, value] of batch) {
							listed += 1
							cursor = key
							const readable = readCloneableStorageValue(value)
							entries.push({ key, value: readable })
							bytes += utf8Bytes(key) + estimateStorageValueJsonBytes(readable)
							if (entries.length >= pageSize || bytes >= maxBytes) {
								return {
									entries,
									estimatedBytes: this.ctx.storage.sql.databaseSize,
									truncated: true,
									nextStartAfter: key,
									pageSize,
								}
							}
						}
						if (listed < storageExportByteBoundedBatchSize) {
							return {
								entries,
								estimatedBytes: this.ctx.storage.sql.databaseSize,
								truncated: false,
								nextStartAfter: null,
								pageSize,
							}
						}
					}
				}.bind(this),
			),
		)
	}

	/**
	 * Paged restore counterpart of {@link exportStorage}.
	 * See {@link applyImportStoragePage} for the replace protocol.
	 */
	importStorage(input: {
		mode: 'replace'
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; valueJson: string }>
	}): Promise<{
		ok: true
		written: number
		cleared: boolean
	}> {
		return runEdge(
			Effect.gen(
				function* (this: StorageRunnerBase): Effect.fn.Return<
					{
						ok: true
						written: number
						cleared: boolean
					},
					unknown
				> {
					return yield* applyImportStoragePage(this.ctx.storage, input)
				}.bind(this),
			),
		)
	}

	/** Owner-to-owner copy counterpart of {@link exportStorage}; lossless. */
	importStorageValues(input: {
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; value: unknown }>
	}): Promise<{
		ok: true
		written: number
		cleared: boolean
	}> {
		return runEdge(
			Effect.gen(
				function* (this: StorageRunnerBase): Effect.fn.Return<
					{
						ok: true
						written: number
						cleared: boolean
					},
					unknown
				> {
					return yield* applyImportStorageValuesPage(this.ctx.storage, input)
				}.bind(this),
			),
		)
	}

	private readonly sqlExec: StorageSqlExec = (query, ...params) =>
		this.ctx.storage.sql.exec<Record<string, DumpSqlValue>>(query, ...params)

	exportSqlSchema(): Promise<Array<StorageSqlSchemaObject>> {
		return runEdge(
			Effect.sync((): Array<StorageSqlSchemaObject> => {
				return readStorageSqlSchema(this.sqlExec)
			}),
		)
	}

	exportSqlRows(input: {
		table: string
		cursor: number | null
		pageSize?: number
	}): Promise<StorageSqlRowsPage> {
		return runEdge(
			Effect.sync((): StorageSqlRowsPage => {
				return readStorageSqlRowsPage(this.sqlExec, input)
			}),
		)
	}

	importSqlSchema(input: {
		objects: Array<StorageSqlSchemaObject>
		phase: 'tables' | 'finish'
	}): Promise<{ ok: true }> {
		return runEdge(
			Effect.sync((): { ok: true } => {
				this.ctx.storage.transactionSync(() =>
					writeStorageSqlSchema(this.sqlExec, input),
				)
				return { ok: true }
			}),
		)
	}

	importSqlRows(input: {
		table: string
		columns: Array<string>
		rows: Array<Array<DumpSqlValue>>
	}): Promise<{ written: number }> {
		return runEdge(
			Effect.sync((): { written: number } => {
				return {
					written: this.ctx.storage.transactionSync(() =>
						writeStorageSqlRows(this.sqlExec, input),
					),
				}
			}),
		)
	}

	countSqlRows(): Promise<Record<string, number>> {
		return runEdge(
			Effect.sync((): Record<string, number> => {
				return countStorageSqlRows(this.sqlExec)
			}),
		)
	}

	sqlQuery(input: {
		query: string
		params?: Array<unknown>
		writable?: boolean
	}): Promise<StorageSqlReadCollection> {
		return runEdge(
			Effect.sync((): StorageSqlReadCollection => {
				return execStorageSqlQuery(this.ctx.storage, input)
			}),
		)
	}

	sqlQueryWithinLimit(input: {
		query: string
		params?: Array<unknown>
		maxDatabaseBytes: number
	}): Promise<StorageWriteWithinLimitResult<StorageSqlReadCollection>> {
		return runEdge(
			Effect.sync(
				(): StorageWriteWithinLimitResult<StorageSqlReadCollection> => {
					return runWithinDatabaseLimit(
						this.ctx.storage,
						input.maxDatabaseBytes,
						() =>
							execStorageSqlQuery(this.ctx.storage, {
								query: input.query,
								params: input.params,
								writable: true,
							}),
					)
				},
			),
		)
	}
}

export const StorageRunner = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	StorageRunnerBase,
)
export type StorageRunner = InstanceType<typeof StorageRunner>

export type StorageRunnerTransferStub = {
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
		cursor: number | null
		pageSize?: number
	}) => Promise<StorageSqlRowsPage>
	importSqlSchema: (payload: {
		objects: Array<StorageSqlSchemaObject>
		phase: 'tables' | 'finish'
	}) => Promise<{ ok: true }>
	importSqlRows: (payload: {
		table: string
		columns: Array<string>
		rows: Array<Array<DumpSqlValue>>
	}) => Promise<{ written: number }>
	countSqlRows: () => Promise<Record<string, number>>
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
			getValue: (payload: { key: string }) => Promise<{
				key: string
				value: unknown
			}>
			setValue: (payload: {
				key: string
				value: unknown
			}) => Promise<StorageSetResult>
			setValueWithinLimit: (payload: {
				key: string
				value: unknown
				maxDatabaseBytes: number
			}) => Promise<StorageWriteWithinLimitResult<StorageSetResult>>
			deleteValue: (payload: { key: string }) => Promise<StorageDeleteResult>
			clearStorage: () => Promise<StorageClearResult>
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
			importStorage: (payload: {
				mode: 'replace'
				replacePage: 'first' | 'continue'
				entries: Array<{ key: string; valueJson: string }>
			}) => Promise<{ ok: true; written: number; cleared: boolean }>
			sqlQuery: (payload: {
				query: string
				params?: Array<unknown>
				writable?: boolean
			}) => Promise<StorageSqlReadCollection>
			sqlQueryWithinLimit: (payload: {
				query: string
				params?: Array<unknown>
				maxDatabaseBytes: number
			}) => Promise<StorageWriteWithinLimitResult<StorageSqlReadCollection>>
		},
	})

	// Registration must never run on a path that executes after the owning
	// user's D1 rows are removed. Account deletion clears StorageRunner DOs
	// via clearStorage, then deletes user_storage_buckets; registering on
	// clear would fire-and-forget an upsert that can recreate rows for a
	// deleted user. Clearing also is not evidence of use — prior writes
	// already registered the bucket.
	const registerOwnedBucket = () => {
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
			readEstimatedBytes: () =>
				runEdge(
					withStorageEstimateReadTimeout(
						storageIo('storage.refreshEstimate', () =>
							runner.getEstimatedBytes(),
						),
						input.storageId,
					).pipe(Effect.map((estimate) => estimate.estimatedBytes)),
				),
		})
	}

	// In-write results already carry the bucket's size, so the throttled
	// refresh persists it without an estimate RPC.
	const recordMeasuredBucketEstimate = (estimatedBytes: number) => {
		maybeRefreshStorageBucketEstimate({
			env: input.env,
			userId: input.userId,
			storageId: input.storageId,
			readEstimatedBytes: () => runEdge(Effect.succeed(estimatedBytes)),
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
		getValue: (payload: { key: string }) => {
			return runEdge(
				Effect.gen(function* () {
					const result = yield* storageIo('storage.getValue', () =>
						runner.getValue(payload),
					)
					recordRowsRead(1)
					return result
				}),
			)
		},
		setValue: (payload: { key: string; value: unknown }) => {
			return runEdge(
				Effect.gen(function* () {
					assertCloneableStorageValue(payload.value)
					registerOwnedBucket()
					const result = yield* storageIo('storage.setValue', () =>
						runner.setValue(payload),
					)
					refreshOwnedBucketEstimate()
					return result
				}),
			)
		},
		setValueWithinLimit: (payload: {
			key: string
			value: unknown
			maxDatabaseBytes: number
		}) => {
			return runEdge(
				Effect.gen(function* () {
					assertCloneableStorageValue(payload.value)
					registerOwnedBucket()
					const result = yield* storageIo('storage.setValueWithinLimit', () =>
						runner.setValueWithinLimit(payload),
					)
					if (result.withinLimit)
						recordMeasuredBucketEstimate(result.databaseBytes)
					return result
				}),
			)
		},
		deleteValue: (payload: { key: string }) => {
			return runEdge(
				Effect.gen(function* () {
					registerOwnedBucket()
					const result = yield* storageIo('storage.deleteValue', () =>
						runner.deleteValue(payload),
					)
					refreshOwnedBucketEstimate()
					return result
				}),
			)
		},
		// clearStorage intentionally does not refresh the stored estimate:
		// nearly every clear precedes deletion of the inventory row (account,
		// package, and job cleanup), and the rare user-facing clear leaves at
		// most a stale-high estimate that over-counts (fail-safe) until the
		// bucket's next mutating write measures it live again.
		clearStorage: () => runner.clearStorage(),
		getEstimatedBytes: () => runner.getEstimatedBytes(),
		listValues: (payload: {
			prefix?: string | null
			pageSize?: number
			startAfter?: string | null
		}) => {
			return runEdge(
				Effect.gen(function* () {
					const result = yield* storageIo('storage.listValues', () =>
						runner.listValues(payload),
					)
					// The DO lists one extra entry to detect truncation.
					recordRowsRead(result.entries.length + (result.truncated ? 1 : 0))
					return result
				}),
			)
		},
		exportStorage: (payload: {
			pageSize?: number
			startAfter?: string | null
			maxBytes?: number
		}) => runner.exportStorage(payload),
		importStorage: (payload: {
			mode: 'replace'
			replacePage: 'first' | 'continue'
			entries: Array<{ key: string; valueJson: string }>
		}) => {
			return runEdge(
				Effect.gen(function* () {
					registerOwnedBucket()
					const result = yield* storageIo('storage.importStorage', () =>
						runner.importStorage(payload),
					)
					refreshOwnedBucketEstimate()
					return result
				}),
			)
		},
		sqlQuery: (payload: {
			query: string
			params?: Array<unknown>
			writable?: boolean
		}) => {
			return runEdge(
				Effect.gen(function* () {
					const mutating =
						Boolean(payload.writable) &&
						!isReadOnlyStorageSqlQuery(payload.query)
					if (payload.writable) {
						registerOwnedBucket()
					}
					const result = yield* storageIo('storage.sqlQuery', () =>
						runner.sqlQuery(payload),
					)
					if (mutating) {
						refreshOwnedBucketEstimate()
					}
					return finishSqlQuery(result)
				}),
			)
		},
		sqlQueryWithinLimit: (payload: {
			query: string
			params?: Array<unknown>
			maxDatabaseBytes: number
		}): Promise<StorageWriteWithinLimitResult<StorageSqlReadResult>> => {
			return runEdge(
				Effect.gen(function* (): Effect.fn.Return<
					StorageWriteWithinLimitResult<StorageSqlReadResult>,
					unknown
				> {
					registerOwnedBucket()
					const limited = yield* storageIo('storage.sqlQueryWithinLimit', () =>
						runner.sqlQueryWithinLimit(payload),
					)
					if (!limited.withinLimit) return limited
					recordMeasuredBucketEstimate(limited.databaseBytes)
					return { ...limited, result: finishSqlQuery(limited.result) }
				}),
			)
		},
	}
}

const readStorageEstimateChunkWithRetry = Effect.fn(
	'storageRunner.readStorageEstimateChunkWithRetry',
)(function* (input: {
	env: Env
	userId: OwnerId
	buckets: Array<{ storageId: string; kind: StorageBucketKind }>
	/** Backoff pauses between attempts; attempts = length + 1. */
	retryDelaysMs?: ReadonlyArray<number>
	/** When set, an exhausted read is reported to Sentry under this name. */
	reportOperation?: string
}): Effect.fn.Return<Array<StorageEstimateResult>, unknown> {
	const retryDelaysMs = input.retryDelaysMs ?? storageEstimateReadRetryDelaysMs
	const maxAttempts = retryDelaysMs.length + 1
	const inflightReads = new Map<
		string,
		Fiber.Fiber<StorageEstimateResult, unknown>
	>()
	const timedOutStorageIds = new Set<string>()
	const hedgedStorageIds = new Set<string>()
	const fulfilledStorageIds = new Set<string>()
	const sendRpc = (bucket: { storageId: string; kind: StorageBucketKind }) =>
		storageIo('storage.readEstimate', () => sendRawRpc(bucket)).pipe(
			Effect.tap(() =>
				Effect.sync(() => {
					fulfilledStorageIds.add(bucket.storageId)
				}),
			),
		)
	const sendRawRpc = (bucket: {
		storageId: string
		kind: StorageBucketKind
	}): Promise<StorageEstimateResult> => {
		switch (bucket.kind) {
			case 'repo_session':
				return repoSessionRpc(
					input.env,
					repoSessionIdFromStorageBucketId(bucket.storageId),
				).getEstimatedBytes()
			case 'job':
			case 'package':
			case 'execute':
			case 'unknown':
				return storageRunnerRpc({
					env: input.env,
					userId: input.userId,
					storageId: bucket.storageId,
				}).getEstimatedBytes()
			default: {
				const exhaustive: never = bucket.kind
				throw new Error(
					`Unsupported storage bucket kind: ${String(exhaustive)}`,
				)
			}
		}
	}
	const startOrReuseRead = Effect.fnUntraced(function* (bucket: {
		storageId: string
		kind: StorageBucketKind
	}) {
		const existing = inflightReads.get(bucket.storageId)
		let read = sendRpc(bucket)
		if (existing) {
			if (
				!timedOutStorageIds.has(bucket.storageId) ||
				hedgedStorageIds.has(bucket.storageId) ||
				fulfilledStorageIds.has(bucket.storageId)
			) {
				return yield* Fiber.join(existing)
			}
			// Keep the original RPC alive and send at most one hedge.
			hedgedStorageIds.add(bucket.storageId)
			read = Effect.race(Fiber.join(existing), read)
		}
		const fiber = yield* Effect.forkDetach(read, { startImmediately: true })
		inflightReads.set(bucket.storageId, fiber)
		fiber.addObserver((exit) => {
			if (
				exit._tag === 'Failure' &&
				inflightReads.get(bucket.storageId) === fiber
			) {
				inflightReads.delete(bucket.storageId)
			}
		})
		return yield* Fiber.join(fiber)
	})
	const readOne = (bucket: { storageId: string; kind: StorageBucketKind }) =>
		withStorageEstimateReadTimeout(startOrReuseRead(bucket), bucket.storageId)
	const values: Array<StorageEstimateResult | undefined> = Array.from({
		length: input.buckets.length,
	})
	let pendingIndexes = input.buckets.map((_bucket, index) => index)
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		// Wait for every attempt's reads to settle before retrying so a fast
		// rejection cannot overlap still-pending peers and exceed the fan-out
		// cap.
		const results = yield* Effect.forEach(
			pendingIndexes,
			(index) =>
				readOne(
					input.buckets[index] ?? { storageId: 'unknown', kind: 'unknown' },
				).pipe(Effect.result),
			{ concurrency: 'unbounded' },
		)
		const failedIndexes: Array<number> = []
		let firstFailureReason: unknown
		for (const [resultIndex, result] of results.entries()) {
			const index = pendingIndexes[resultIndex]
			if (index === undefined) continue
			if (Result.isSuccess(result)) {
				values[index] = result.success
				continue
			}
			const storageId = input.buckets[index]?.storageId
			// readOne only produces a storage estimate error from its timer.
			if (storageId && isStorageEstimateReadError(result.failure)) {
				timedOutStorageIds.add(storageId)
			}
			if (failedIndexes.length === 0) {
				firstFailureReason = result.failure
			}
			failedIndexes.push(index)
		}
		if (failedIndexes.length === 0) break
		if (attempt === maxAttempts) {
			const failedBucket = input.buckets[failedIndexes[0] ?? -1]
			if (input.reportOperation) {
				yield* reportInfraHiccup({
					kind: 'storage_estimate_unavailable',
					operation: input.reportOperation,
					attempts: maxAttempts,
					errorClass: isStorageEstimateReadError(firstFailureReason)
						? 'timeout'
						: 'fast_failure',
					storageId: failedBucket?.storageId,
					bucketKind: failedBucket?.kind,
				}).pipe(Effect.forkDetach({ startImmediately: true }))
			}
			// An unreadable bucket cannot safely be treated as zero usage.
			return yield* Effect.fail(
				createStorageEstimateReadError({
					storageId: failedBucket?.storageId ?? 'unknown',
					attempts: maxAttempts,
					cause: firstFailureReason,
				}),
			)
		}
		pendingIndexes = failedIndexes
		const pendingReads = failedIndexes
			.map((index) => {
				const storageId = input.buckets[index]?.storageId
				return storageId ? inflightReads.get(storageId) : undefined
			})
			.filter((value) => value != null)
		const delay = Effect.sleep(retryDelaysMs[attempt - 1] ?? 0)
		yield* pendingReads.length > 0
			? Effect.raceFirst(
					delay,
					Effect.forEach(pendingReads, Fiber.await, {
						concurrency: 'unbounded',
						discard: true,
					}),
				)
			: delay
	}
	return yield* Effect.forEach(values, (value, index) =>
		value === undefined
			? Effect.fail(
					createStorageEstimateReadError({
						storageId: input.buckets[index]?.storageId ?? 'unknown',
						attempts: maxAttempts,
						cause: new Error(
							'Storage estimate retry completed without a value.',
						),
					}),
				)
			: Effect.succeed(value),
	)
})

/**
 * One bucket's live `getEstimatedBytes`, bounded by the estimate read
 * timeout and retried per `retryDelaysMs` (defaults to the entitlement
 * policy). Throws the fail-closed estimate read error when every attempt
 * fails. Used by the estimate backfill lane.
 */
export const readStorageBucketEstimatedBytes = Effect.fn(
	'storageRunner.readStorageBucketEstimatedBytes',
)(function* (input: {
	env: Env
	userId: OwnerId
	storageId: string
	retryDelaysMs?: ReadonlyArray<number>
}): Effect.fn.Return<number, unknown> {
	const estimates = yield* readStorageEstimateChunkWithRetry({
		env: input.env,
		userId: input.userId,
		buckets: [
			{
				storageId: input.storageId,
				kind: storageBucketKindFromStorageId(input.storageId),
			},
		],
		retryDelaysMs: input.retryDelaysMs,
	})
	return estimates[0]?.estimatedBytes ?? 0
})

export const readInventoriedStorageBucketEstimatedBytes = Effect.fn(
	'storageRunner.readInventoriedStorageBucketEstimatedBytes',
)(function* (input: {
	env: Env
	userId: OwnerId
	storageId: string
	kind: StorageBucketKind
	retryDelaysMs?: ReadonlyArray<number>
}): Effect.fn.Return<number, unknown> {
	const estimates = yield* readStorageEstimateChunkWithRetry({
		env: input.env,
		userId: input.userId,
		buckets: [{ storageId: input.storageId, kind: input.kind }],
		retryDelaysMs: input.retryDelaysMs,
	})
	return estimates[0]?.estimatedBytes ?? 0
})

const readStorageBytesEntitlementBaseline = Effect.fn(
	'storageRunner.readStorageBytesEntitlementBaseline',
)(function* (input: { env: Env; userId: OwnerId; storageId: string }) {
	const now = new Date(yield* Clock.currentTimeMillis)
	const [d1Bytes, bucketEstimates] = yield* Effect.all(
		[
			legacy('readStorageBytesFromUserMeter', () =>
				readStorageBytesFromUserMeter({
					db: input.env.APP_DB,
					env: input.env,
					userId: input.userId,
					now,
				}),
			),
			legacy('listUserStorageBucketEstimates', () =>
				listUserStorageBucketEstimates({
					env: input.env,
					userId: input.userId,
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)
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
		const estimates = yield* readStorageEstimateChunkWithRetry({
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
})

const assertStorageBytesWithKindSummary = Effect.fn(
	'storageRunner.assertStorageBytesWithKindSummary',
)(function* (input: {
	env: Env
	userId: OwnerId
	email: string | null | undefined
	requested?: number
	getCurrent: () => Promise<number>
}) {
	const checked = yield* legacy('assertWithinStorageBytesEntitlement', () =>
		assertWithinStorageBytesEntitlement({
			db: input.env.APP_DB,
			userId: input.userId,
			email: input.email,
			requested: input.requested,
			getCurrent: input.getCurrent,
		}),
	).pipe(Effect.result)
	if (Result.isFailure(checked)) {
		const error = checked.failure
		if (!(error instanceof EntitlementLimitError))
			return yield* Effect.fail(error)
		if (error.details.resource !== 'storage_bytes')
			return yield* Effect.fail(error)
		const buckets = yield* legacy('listUserStorageBucketEstimates', () =>
			listUserStorageBucketEstimates({
				env: input.env,
				userId: input.userId,
			}),
		).pipe(Effect.orElseSucceed(() => []))
		const summary = formatStorageBucketKindSummary(buckets)
		if (!summary) return yield* Effect.fail(error)
		const { code: _code, ...details } = error.details
		return yield* Effect.fail(
			new EntitlementLimitError({
				...details,
				upgradeHint: `${details.upgradeHint} ${summary}`,
			}),
		)
	}
})

export const assertStorageRunnerWriteWithinEntitlement = Effect.fn(
	'storageRunner.assertStorageRunnerWriteWithinEntitlement',
)(function* (input: {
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
		const beginBaselineRead = Effect.fnUntraced(function* (storageId: string) {
			const pending = yield* Effect.cached(
				readStorageBytesEntitlementBaseline({
					env: input.env,
					userId: input.userId,
					storageId,
				}).pipe(
					Effect.tapError(() =>
						Effect.sync(() => {
							// Do not memoize a transient failure for the whole run — the
							// uncached path recovers on retry; the cache must too.
							if (cache.baseline === pending) {
								cache.baseline = null
							}
						}),
					),
				),
			)
			cache.baseline = pending
			return yield* pending
		})
		const loadBaseline = () => {
			if (!cache.baseline) {
				return beginBaselineRead(input.storageId)
			}
			return cache.baseline
		}
		let baseline = yield* loadBaseline()
		if (!baseline.storageIds.has(input.storageId)) {
			// A write targeted a bucket missing from the first scan (registration
			// race or first touch). Recompute so the new bucket is counted.
			baseline = yield* beginBaselineRead(input.storageId)
		}
		yield* assertStorageBytesWithKindSummary({
			env: input.env,
			userId: input.userId,
			email: input.email,
			requested: input.requested,
			getCurrent: () =>
				runEdge(Effect.sync(() => baseline.bytes + cache.reservedBytes)),
		})
		cache.reservedBytes += input.requested ?? 0
		return
	}

	yield* assertStorageBytesWithKindSummary({
		env: input.env,
		userId: input.userId,
		email: input.email,
		requested: input.requested,
		getCurrent: () =>
			runEdge(
				readStorageBytesEntitlementBaseline({
					env: input.env,
					userId: input.userId,
					storageId: input.storageId,
				}).pipe(Effect.map((baseline) => baseline.bytes)),
			),
	})
})

const readStorageEntitlementUsageSnapshot = Effect.fn(
	'storageRunner.readStorageEntitlementUsageSnapshot',
)(function* (input: {
	env: Env
	userId: OwnerId
}): Effect.fn.Return<StorageEntitlementUsageSnapshot, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis)
	const [meterBytes, bucketEstimates] = yield* Effect.all(
		[
			legacy('readStorageBytesFromUserMeter', () =>
				readStorageBytesFromUserMeter({
					db: input.env.APP_DB,
					env: input.env,
					userId: input.userId,
					now,
				}),
			),
			legacy('listUserStorageBucketEstimates', () =>
				listUserStorageBucketEstimates({
					env: input.env,
					userId: input.userId,
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		meterBytes,
		buckets: new Map(
			bucketEstimates.map((bucket) => [
				bucket.storageId,
				{ kind: bucket.kind, estimatedBytes: bucket.estimatedBytes },
			]),
		),
	}
})

/**
 * Storage bytes the owner uses outside `storageId`: UserMeter usage plus
 * every other bucket. Buckets this run already measured use that size;
 * others use their stored estimate, and only buckets without one are
 * probed live. Unreadable probes fail closed.
 */
const readStorageBytesOutsideBucket = Effect.fn(
	'storageRunner.readStorageBytesOutsideBucket',
)(function* (input: {
	env: Env
	userId: OwnerId
	storageId: string
	cache: StorageBytesEntitlementRunCache
}): Effect.fn.Return<number, unknown> {
	const cache = input.cache
	if (!cache.usage) {
		const pending = yield* Effect.cached(
			readStorageEntitlementUsageSnapshot(input).pipe(
				Effect.tapError(() =>
					Effect.sync(() => {
						if (cache.usage === pending) cache.usage = null
					}),
				),
			),
		)
		cache.usage = pending
	}
	const usage = yield* cache.usage
	const bucketsToProbe: Array<{ storageId: string; kind: StorageBucketKind }> =
		[]
	for (const [storageId, bucket] of usage.buckets) {
		if (storageId === input.storageId) continue
		if (cache.bucketBytes.has(storageId)) continue
		if (bucket.estimatedBytes === null) {
			bucketsToProbe.push({ storageId, kind: bucket.kind })
		}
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
		const estimates = yield* readStorageEstimateChunkWithRetry({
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
})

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
export const writeStorageWithinEntitlement = Effect.fn(
	'storageRunner.writeStorageWithinEntitlement',
)(function* <T>(input: {
	env: Env
	userId: OwnerId
	email: string | null | undefined
	storageId: string
	cache?: StorageBytesEntitlementRunCache | null
	method: 'setValueWithinLimit' | 'sqlQueryWithinLimit'
	write: (maxDatabaseBytes: number) => Promise<StorageWriteWithinLimitResult<T>>
	legacyRequested: () => Promise<number> | number
	legacyWrite: () => Promise<T>
}): Effect.fn.Return<T, unknown> {
	const cache = input.cache ?? createStorageBytesEntitlementRunCache()
	const limit = yield* legacy('readStorageBytesEntitlementLimit', () =>
		readStorageBytesEntitlementLimit({
			db: input.env.APP_DB,
			userId: input.userId,
			email: input.email,
		}),
	)
	const outsideBytes = Number.isFinite(limit)
		? yield* readStorageBytesOutsideBucket({
				env: input.env,
				userId: input.userId,
				storageId: input.storageId,
				cache,
			})
		: 0
	const maxDatabaseBytes = Number.isFinite(limit)
		? limit - outsideBytes
		: Number.MAX_SAFE_INTEGER
	const written = yield* storageIo('storage.writeWithinLimit', () =>
		input.write(maxDatabaseBytes),
	).pipe(Effect.result)
	if (Result.isFailure(written)) {
		const error = written.failure
		if (!isMissingStorageRunnerMethodError(error, input.method))
			return yield* Effect.fail(error)
		const requested = yield* storageIo(
			'storage.legacyRequested',
			input.legacyRequested,
		)
		yield* assertStorageRunnerWriteWithinEntitlement({
			env: input.env,
			userId: input.userId,
			email: input.email,
			storageId: input.storageId,
			requested,
			cache,
		})
		return yield* storageIo('storage.legacyWrite', input.legacyWrite)
	}
	const limited = written.success
	if (limited.withinLimit) {
		cache.bucketBytes.set(input.storageId, limited.databaseBytes)
		return limited.result
	}
	cache.bucketBytes.set(input.storageId, limited.previousDatabaseBytes)
	// Same error (and bucket summary) as the pre-write check: current is the
	// usage before this write, requested is what the write would have added.
	yield* assertStorageBytesWithKindSummary({
		env: input.env,
		userId: input.userId,
		email: input.email,
		requested: Math.max(
			0,
			limited.databaseBytes - limited.previousDatabaseBytes,
		),
		getCurrent: () =>
			runEdge(Effect.succeed(outsideBytes + limited.previousDatabaseBytes)),
	})
	// The limit was raised between the read above and this check; the write
	// was still rolled back, so ask the caller to retry rather than succeed.
	return yield* Effect.fail(
		new Error(
			'Storage write was rolled back because it exceeded the storage byte limit. Retry the write.',
		),
	)
})

export function createStorageKodyTools(input: {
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
}) {
	const runner = storageRunnerRpc({
		env: input.env,
		userId: input.userId,
		storageId: input.storageId,
	})
	const writeWithinEntitlement = <T>(
		write: Pick<
			Parameters<typeof writeStorageWithinEntitlement<T>>[0],
			'method' | 'write' | 'legacyRequested' | 'legacyWrite'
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
		storageGet: (args: unknown) => {
			return runEdge(
				Effect.gen(function* () {
					const key =
						typeof args === 'object' && args !== null && 'key' in args
							? String((args as { key: unknown }).key ?? '')
							: ''
					return yield* storageIo('storage.getValue', () =>
						runner.getValue({ key }),
					)
				}),
			)
		},
		storageList: (args: unknown) => {
			return runEdge(
				Effect.gen(function* () {
					const payload =
						typeof args === 'object' && args !== null
							? (args as {
									prefix?: string | null
									pageSize?: number
									startAfter?: string | null
								})
							: {}
					return yield* storageIo('storage.listValues', () =>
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
				}),
			)
		},
		storageSql: (args: unknown) => {
			return runEdge(
				Effect.gen(function* () {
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
						return yield* writeWithinEntitlement({
							method: 'sqlQueryWithinLimit',
							write: (maxDatabaseBytes) =>
								runner.sqlQueryWithinLimit({ query, params, maxDatabaseBytes }),
							legacyRequested: () =>
								estimateEntitlementStorageSqlWriteBytes({ query, params }),
							legacyWrite: () => runner.sqlQuery({ query, params, writable }),
						})
					}
					return yield* storageIo('storage.sqlQuery', () =>
						runner.sqlQuery({
							query,
							params,
							writable,
						}),
					)
				}),
			)
		},
		...(input.writable
			? {
					storageSet: (args: unknown) => {
						return runEdge(
							Effect.gen(function* () {
								const payload =
									typeof args === 'object' && args !== null
										? (args as { key?: unknown; value?: unknown })
										: {}
								const key = typeof payload.key === 'string' ? payload.key : ''
								return yield* writeWithinEntitlement({
									method: 'setValueWithinLimit',
									write: (maxDatabaseBytes) =>
										runner.setValueWithinLimit({
											key,
											value: payload.value,
											maxDatabaseBytes,
										}),
									legacyRequested: () =>
										runEdge(
											Effect.gen(function* () {
												const existing = yield* storageIo(
													'storage.getValue',
													() => runner.getValue({ key }),
												)
												return estimateEntitlementStorageEntryByteDelta({
													next: { key, value: payload.value },
													existing:
														existing.value === null
															? null
															: { key, value: existing.value },
												})
											}),
										),
									legacyWrite: () =>
										runner.setValue({ key, value: payload.value }),
								})
							}),
						)
					},
					storageDelete: (args: unknown) => {
						return runEdge(
							Effect.gen(function* () {
								const key =
									typeof args === 'object' && args !== null && 'key' in args
										? String((args as { key: unknown }).key ?? '')
										: ''
								return yield* storageIo('storage.deleteValue', () =>
									runner.deleteValue({ key }),
								)
							}),
						)
					},
					storageClear: () => {
						return runEdge(
							Effect.gen(function* () {
								return yield* storageIo('storage.clearStorage', () =>
									runner.clearStorage(),
								)
							}),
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
	env: Env
	userId: OwnerId
	email?: string | null
	grantedPackageIds: ReadonlySet<string>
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
			storageSet,
			storageDelete,
			storageClear,
		} = createStorageKodyTools({
			env: input.env,
			userId: input.userId,
			email: input.email,
			storageId: buildPackageStorageId(packageId),
			writable: true,
			entitlementCache,
		})
		if (!storageSet || !storageDelete || !storageClear) {
			// createStorageKodyTools only omits these when writable is false.
			throw new Error('Writable package storage tools are missing writes.')
		}
		return {
			storageGet,
			storageList,
			storageSql,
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
	return {
		packageStorageGet: (args: unknown) =>
			runEdge(
				storageIo('storage.packageStorageGet', () =>
					resolveTools(args).storageGet(args),
				),
			),
		packageStorageList: (args: unknown) =>
			runEdge(
				storageIo('storage.packageStorageList', () =>
					resolveTools(args).storageList(args),
				),
			),
		packageStorageSql: (args: unknown) =>
			runEdge(
				storageIo('storage.packageStorageSql', () =>
					resolveTools(args).storageSql(args),
				),
			),
		packageStorageSet: (args: unknown) =>
			runEdge(
				storageIo('storage.packageStorageSet', () =>
					resolveTools(args).storageSet!(args),
				),
			),
		packageStorageDelete: (args: unknown) =>
			runEdge(
				storageIo('storage.packageStorageDelete', () =>
					resolveTools(args).storageDelete!(args),
				),
			),
		packageStorageClear: (args: unknown) =>
			runEdge(
				storageIo('storage.packageStorageClear', () =>
					resolveTools(args).storageClear!(),
				),
			),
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
const __kodyPackageStorage = (packageId) => ({
  id: 'package:' + encodeURIComponent(packageId),
  get: async (key) => (await ${kodyCallDispatcherName}('packageStorageGet', { packageId, key })).value,
  list: async (options = {}) => await ${kodyCallDispatcherName}('packageStorageList', { ...options, packageId }),
  sql: async (query, params = []) =>
    await ${kodyCallDispatcherName}('packageStorageSql', {
      packageId,
      query,
      params,
      writable: true,
    }),
  set: async (key, value) => await ${kodyCallDispatcherName}('packageStorageSet', { packageId, key, value }),
  delete: async (key) => await ${kodyCallDispatcherName}('packageStorageDelete', { packageId, key }),
  clear: async () => await ${kodyCallDispatcherName}('packageStorageClear', { packageId }),
});
	`.trim()
}
