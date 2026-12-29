import {
	meterNamedWrites,
	withWriteAttribution,
	type WriteAttribution,
} from '#worker/usage/write-scope.ts'
import * as Sentry from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import { getRecoveryBookmark, restoreToBookmark } from '#worker/dr/do-pitr.ts'
import {
	StorageRunnerAdmission,
	acquireStorageRunnerPermit,
	acknowledgeStorageRunnerDrain,
	isStorageRunnerDrainPending,
} from '#worker/storage-runner-admission.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import { isPackagePreviewRunnable } from '#worker/package-previews/prod-review.ts'
import {
	getActivePackagePreview,
	isPackagePreviewStoragePurgeable,
} from '#worker/package-previews/repo.ts'
import {
	generationFromPreviewStorageId,
	previewIdFromRuntimeStorageId,
	previewStoragePrefix,
} from '#worker/package-previews/runtime-identity.ts'
import {
	countStorageSqlRows,
	exportStorageSqlSchema,
	finishStorageSqlImport,
	orgTransferSqlRowsPerPage,
	readStorageSqlRowsPage,
	readStorageSqlSchema,
	stageStorageSqlRows,
	type StorageSqlCursor,
	type StorageSqlExec,
	type StorageSqlRowsPage,
	type StorageSqlSchemaObject,
	type StorageSqlStagedTable,
	type StorageSqlValue as DumpSqlValue,
} from '#worker/storage-runner-sql-dump.ts'
import {
	collectStorageSqlCursor,
	type StorageSqlReadCollection,
	type StorageSqlReadResult,
	type StorageSqlReadRowObserver,
} from '@kody-internal/shared/storage-sql-read-policy.ts'
import {
	normalizeStorageSqlBatch,
	runStorageSqlBatchStatements,
	StorageSqlBatchStatementError,
} from '@kody-internal/shared/storage-sql-batch.ts'
import {
	hasMultipleSqlStatements,
	isReadOnlyStorageSqlQuery,
	isStorageSqlReturningMutation,
	isStorageSqlWrite,
	maskSqlLiteralsAndComments,
	maxStorageSqlQueryRows,
	normalizeSqlParams,
} from '@kody-internal/shared/storage-sql-statement.ts'
import { explainStorageLimitError } from '#worker/storage-sql-limit-error.ts'
import {
	hashOrgTransferStoragePage,
	measureOrgTransferStorageValue,
} from '#worker/org-transfer/storage-page-hash.ts'
import {
	resolveOrgTransferStorageHold,
	type OrgTransferStorageHold,
} from '#worker/org-transfer/staging-journal.ts'

const defaultStorageExportPageSize = 250
const maxStorageExportPageSize = 1_000
/**
 * `exportStorage({ maxBytes })` reads keys in batches this small so one page
 * never materializes hundreds of large values at once (DR exporter OOMs).
 */
const storageExportByteBoundedBatchSize = 8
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
			statementIndex?: number
	  }

export type StorageSqlBatchPayload = {
	statements: unknown
	maxDatabaseBytes: number
}
export type LimitedSetPayload = {
	key: string
	value: unknown
	maxDatabaseBytes: number
}
type LimitedSetResult = StorageWriteWithinLimitResult<StorageSetResult> & {
	writeTiming?: { enteredAt: number; sqliteMs: number }
}
type StorageRpcErrorOutcome = { storageError: string }
export type LimitedSetOutcome = LimitedSetResult | StorageRpcErrorOutcome
export type StorageSqlQueryOutcome =
	| StorageSqlReadCollection
	| StorageRpcErrorOutcome
export type StorageSqlQueryWithinLimitOutcome =
	| StorageWriteWithinLimitResult<StorageSqlReadCollection>
	| StorageRpcErrorOutcome
export type StorageSqlBatchOutcome = (
	| StorageWriteWithinLimitResult<Array<StorageSqlReadResult>>
	| { statementError: string }
) & { rowsRead: number }

class StorageWriteLimitExceeded extends Error {
	readonly databaseBytes: number
	readonly statementIndex: number | undefined
	constructor(databaseBytes: number, statementIndex?: number) {
		super('Storage write exceeds the bucket byte limit.')
		this.databaseBytes = databaseBytes
		this.statementIndex = statementIndex
	}
}

function runWithinDatabaseLimit<T>(
	storage: DurableObjectStorage,
	maxDatabaseBytes: number,
	write: (checkDatabaseLimit: (statementIndex?: number) => void) => T,
): StorageWriteWithinLimitResult<T> {
	const previousDatabaseBytes = storage.sql.databaseSize
	const checkDatabaseLimit = (statementIndex?: number) => {
		const databaseBytes = storage.sql.databaseSize
		if (databaseBytes > maxDatabaseBytes) {
			throw new StorageWriteLimitExceeded(databaseBytes, statementIndex)
		}
	}
	try {
		const result = storage.transactionSync(() => {
			const value = write(checkDatabaseLimit)
			checkDatabaseLimit()
			return value
		})
		return {
			withinLimit: true,
			result,
			databaseBytes: storage.sql.databaseSize,
			previousDatabaseBytes,
		}
	} catch (error) {
		if (!(error instanceof StorageWriteLimitExceeded)) throw error
		return {
			withinLimit: false,
			databaseBytes: error.databaseBytes,
			previousDatabaseBytes,
			...(error.statementIndex === undefined
				? {}
				: { statementIndex: error.statementIndex }),
		}
	}
}

function execStorageSqlQuery(
	storage: DurableObjectStorage,
	input: {
		query: string
		params?: Array<unknown>
		writable?: boolean
	},
	onResultRow?: StorageSqlReadRowObserver,
): StorageSqlReadCollection {
	const query = assertStorageSqlAllowed(input.query, input.writable)
	const params = normalizeSqlParams(input.params)
	const writable = Boolean(input.writable)
	const drainOverflow = writable && isStorageSqlReturningMutation(query)
	try {
		const cursor = storage.sql.exec<Record<string, StorageSqlValue>>(
			query,
			...params,
		)
		return collectStorageSqlCursor(cursor, {
			drainOverflow,
			writeFinished: writable && isStorageSqlWrite(query),
			maxRows: maxStorageSqlQueryRows,
			onResultRow,
		})
	} catch (error) {
		throw explainStorageLimitError(error)
	}
}

type StorageEntry = {
	key: string
	value: unknown
}

export type StorageExportResult = {
	entries: Array<StorageEntry>
	estimatedBytes: number
	truncated: boolean
	nextStartAfter: string | null
	pageSize: number
}

type StorageSqlValue = string | number | null

export type StorageListResult = StorageExportResult

export type StorageSetResult = {
	ok: true
	key: string
}

export type StorageDeleteResult = {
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
export async function applyImportStoragePage(
	storage: {
		deleteAll: () => Promise<void> | void
		put: (key: string, value: unknown) => Promise<void> | void
	},
	input: {
		mode: 'replace'
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; valueJson: string }>
	},
): Promise<{ ok: true; written: number; cleared: boolean }> {
	switch (input.mode) {
		case 'replace':
			break
		default: {
			const exhaustive: never = input.mode
			throw new Error(`Unsupported importStorage mode: ${String(exhaustive)}`)
		}
	}
	return await applyReplaceStoragePage(storage, {
		replacePage: input.replacePage,
		entries: input.entries.map((entry) => ({
			key: entry.key,
			read: () => {
				try {
					return JSON.parse(entry.valueJson) as unknown
				} catch {
					throw new Error(
						`importStorage received invalid valueJson for key ${normalizeStorageKey(entry.key)}`,
					)
				}
			},
		})),
	})
}

/**
 * Same replace protocol as {@link applyImportStoragePage}, but values arrive
 * already structured-cloned over RPC, so Dates, Maps, typed arrays, and other
 * cloneable values survive (JSON would flatten them).
 */
async function applyImportStorageValuesPage(
	storage: {
		deleteAll: () => Promise<void> | void
		put: (key: string, value: unknown) => Promise<void> | void
	},
	input: {
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; value: unknown }>
	},
): Promise<{ ok: true; written: number; cleared: boolean }> {
	return await applyReplaceStoragePage(storage, {
		replacePage: input.replacePage,
		entries: input.entries.map((entry) => ({
			key: entry.key,
			read: () => entry.value,
		})),
	})
}

async function applyReplaceStoragePage(
	storage: {
		deleteAll: () => Promise<void> | void
		put: (key: string, value: unknown) => Promise<void> | void
	},
	input: {
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; read: () => unknown }>
	},
): Promise<{ ok: true; written: number; cleared: boolean }> {
	let cleared = false
	switch (input.replacePage) {
		case 'first': {
			await storage.deleteAll()
			cleared = true
			break
		}
		case 'continue':
			break
		default: {
			const exhaustive: never = input.replacePage
			throw new Error(
				`Unsupported importStorage replacePage: ${String(exhaustive)}`,
			)
		}
	}
	let written = 0
	for (const entry of input.entries) {
		const key = normalizeStorageKey(entry.key)
		await storage.put(key, entry.read())
		written += 1
	}
	return { ok: true, written, cleared }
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
	try {
		structuredClone(value)
	} catch (error) {
		throw new Error(storageValueNotCloneableMessage, { cause: error })
	}
}

function readCloneableStorageValue(value: unknown) {
	if (value == null) return null
	try {
		return structuredClone(value)
	} catch (error) {
		throw new Error(storageValueNotCloneableMessage, { cause: error })
	}
}

const storageExportByteEncoder = new TextEncoder()

function utf8Bytes(value: string) {
	return storageExportByteEncoder.encode(value).byteLength
}

function estimateStorageValueJsonBytes(value: unknown) {
	try {
		const json = JSON.stringify(value)
		return json === undefined ? 0 : utf8Bytes(json)
	} catch {
		return 0
	}
}

function normalizePageSize(pageSize: number | undefined) {
	const requested =
		typeof pageSize === 'number' && Number.isFinite(pageSize)
			? Math.trunc(pageSize)
			: defaultStorageExportPageSize
	return Math.min(Math.max(requested, 1), maxStorageExportPageSize)
}

export { isReadOnlyStorageSqlQuery }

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
	'Read-only storage.sql only allows a single SELECT (including WITH ... SELECT), EXPLAIN, or schema PRAGMA statement. Pass writable: true to allow multi-statement or mutating queries.'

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

/**
 * Thrown while a selected-package transfer copies this storage to another
 * owner. Callers already retry (webhook queue retry, job retry, sync
 * webhook 503), so a write during the copy is retried after commit instead
 * of landing in the source copy and being lost.
 */
const storageMovingErrorMessage =
	'storage_moving: this package storage is moving to another org; retry shortly.'

const storageTransferFreezeMaxMs = 5 * 60_000
const orgTransferHoldKey = '\norg-transfer-hold\n'
const orgTransferMaxPageBytes = 2 * 1024 * 1024

export type OrgTransferStoragePage =
	| { kind: 'kv'; entries: Array<StorageEntry> }
	| {
			kind: 'schema'
			objects: Array<StorageSqlSchemaObject>
			phase: 'tables' | 'finish'
	  }
	| {
			kind: 'sql'
			table: string
			columns: Array<string>
			rows: Array<Array<DumpSqlValue>>
			rowids: Array<number> | null
	  }

export type OrgTransferStorageCursor = {
	page: number
	next: string | null
}

// Keep the journal identity on the moved source so older runners can
// reconcile it like a terminal hold. The marker has no package data.
type RetiredStorageSource = OrgTransferStorageHold & { retiredUntil: number }

type StoredOrgTransferHold = OrgTransferStorageHold & {
	previousSource?: RetiredStorageSource
	cursor: OrgTransferStorageCursor
	sql?: { prefix: string; tableCount: number }
}

function orgTransferSqlStagingPrefix(objects: Array<StorageSqlSchemaObject>) {
	const occupied = new Set(
		objects.map(
			({ name }) => /^kody_sql_transfer_\d+_/u.exec(name.toLowerCase())?.[0],
		),
	)
	let suffix = 0
	while (occupied.has(`kody_sql_transfer_${suffix}_`)) suffix++
	return `kody_sql_transfer_${suffix}_`
}

class StorageRunnerBase extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(meterNamedWrites(ctx, env, 'StorageRunner'), env)
	}

	#withWriteAdmission<T>(
		actor: WriteAttribution | undefined,
		work: () => Promise<T>,
	) {
		return this.#withAdmission(() => withWriteAttribution(actor ?? {}, work))
	}

	#withAdmission<T>(work: () => Promise<T>) {
		if (this.env.STORAGE_RUNNER_ADMISSION_ARMED !== 'true') return work()
		return (this.#admission ??= new StorageRunnerAdmission(() =>
			acquireStorageRunnerPermit(this.env.APP_DB, this.ctx.id.toString()),
		)).run(work)
	}

	#transferFreezeUntilMs = 0
	#previewPurged = false
	#pitrResetPending = false
	#observedOrgTransferHold?: string
	#admission?: StorageRunnerAdmission

	admissionVersion() {
		return this.env.STORAGE_RUNNER_ADMISSION_ARMED === 'true'
			? (this.env.CF_VERSION_METADATA?.id ?? null)
			: null
	}

	async drainForMaintenance(generation: number, version: string) {
		const db = this.env.APP_DB
		const objectId = this.ctx.id.toString()
		if (
			!version ||
			this.admissionVersion() !== version ||
			!(await isStorageRunnerDrainPending(db, generation, objectId, version))
		) {
			return { drained: false }
		}
		await this.#admission?.drain()
		if (this.#pitrResetPending) return { drained: false }
		await this.ctx.storage.sync()
		return {
			drained: await acknowledgeStorageRunnerDrain(
				db,
				generation,
				objectId,
				version,
			),
		}
	}

	#previewStorageOwner() {
		const name = this.ctx.id.name
		if (!name?.includes(`,"${previewStoragePrefix}`)) return null
		const [orgId, storageId] = JSON.parse(name) as [string, string]
		const id = previewIdFromRuntimeStorageId(storageId)
		return id
			? {
					orgId,
					id,
					storageGeneration: generationFromPreviewStorageId(storageId),
				}
			: null
	}

	async #assertPreviewStorageActive() {
		await this.#settleExpiredOrgTransferHold()
		const owner = this.#previewStorageOwner()
		if (!owner) return
		const preview = await getActivePackagePreview({
			db: this.env.APP_DB,
			id: owner.id,
		})
		if (
			this.#previewPurged ||
			!preview?.artifact_digest ||
			!(await isPackagePreviewRunnable(this.env, preview)) ||
			(preview.storage_generation ?? null) !== owner.storageGeneration ||
			preview.org_id !== owner.orgId
		) {
			throw new Error('Preview runtime is unavailable.')
		}
	}

	async purgePreviewStorage() {
		return this.#withAdmission(async () => {
			const owner = this.#previewStorageOwner()
			if (
				!owner ||
				!(await isPackagePreviewStoragePurgeable({
					db: this.env.APP_DB,
					id: owner.id,
					orgId: owner.orgId,
					storageGeneration: owner.storageGeneration,
				}))
			) {
				return { purged: false }
			}
			this.#previewPurged = true
			await this.ctx.storage.deleteAll()
			return { purged: true }
		})
	}

	#assertNotFrozenForTransfer(operation: 'write' | 'list' = 'write') {
		const state = this.#readOrgTransferState()
		if (
			Date.now() < this.#transferFreezeUntilMs ||
			(state && (operation === 'write' || !('retiredUntil' in state)))
		)
			throw new Error(storageMovingErrorMessage)
	}

	#assertNoOrgTransferHold() {
		if (this.#readOrgTransferHold()) throw new Error(storageMovingErrorMessage)
	}

	#readOrgTransferState() {
		const state = this.ctx.storage.kv.get<
			StoredOrgTransferHold | RetiredStorageSource
		>(orgTransferHoldKey)
		if (state && 'retiredUntil' in state && state.retiredUntil <= Date.now()) {
			this.ctx.storage.kv.delete(orgTransferHoldKey)
			return undefined
		}
		return state
	}

	#readOrgTransferHold() {
		const state = this.#readOrgTransferState()
		return state && !('retiredUntil' in state) ? state : undefined
	}

	async #settleExpiredOrgTransferHold() {
		const hold = this.#readOrgTransferHold()
		if (
			hold &&
			(hold.expiresAt <= Date.now() ||
				this.#observedOrgTransferHold !== hold.transferId)
		) {
			await this.#finishOrgTransferHold({ transferId: hold.transferId })
			this.#observedOrgTransferHold = hold.transferId
		}
	}

	async holdForOrgTransfer(hold: OrgTransferStorageHold) {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			return await this.ctx.blockConcurrencyWhile(async () => {
				if (
					this.ctx.id.name !== JSON.stringify([hold.ownerId, hold.storageId]) ||
					hold.expiresAt <= Date.now() ||
					Date.now() < this.#transferFreezeUntilMs ||
					(await resolveOrgTransferStorageHold(this.env.APP_DB, hold)) !==
						'staging'
				)
					throw new Error('Storage transfer hold is no longer available.')
				const current = this.#readOrgTransferState()
				if (current && !('retiredUntil' in current)) {
					if (
						current.transferId !== hold.transferId ||
						current.role !== hold.role
					)
						throw new Error(storageMovingErrorMessage)
					return current.cursor
				}
				if (current && hold.role === 'source')
					throw new Error(storageMovingErrorMessage)
				if (hold.role === 'target' && !(await this.#isEmptyForTransfer()))
					return null
				if (hold.expiresAt <= Date.now())
					throw new Error('Storage transfer hold is no longer available.')
				const cursor = { page: 0, next: null }
				this.ctx.storage.kv.put(orgTransferHoldKey, {
					...hold,
					cursor,
					...(current && { previousSource: current }),
				})
				this.#observedOrgTransferHold = hold.transferId
				return cursor
			})
		})
	}

	#requireOrgTransferHold(
		transferId: string,
		role: OrgTransferStorageHold['role'],
	) {
		const hold = this.#readOrgTransferHold()
		if (
			hold?.transferId !== transferId ||
			hold.role !== role ||
			hold.expiresAt <= Date.now()
		)
			throw new Error('Storage transfer hold is no longer available.')
		return hold
	}

	async verifyOrgTransferHold(input: {
		transferId: string
		role: OrgTransferStorageHold['role']
	}) {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			return this.#requireOrgTransferHold(input.transferId, input.role).cursor
		})
	}

	async inspectOrgTransferStorage(input: {
		transferId: string
		role: OrgTransferStorageHold['role']
	}) {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#requireOrgTransferHold(input.transferId, input.role)
			const kvEntries = await this.#countKvEntriesForTransfer()
			const { cursor } = this.#requireOrgTransferHold(
				input.transferId,
				input.role,
			)
			return { cursor, kvEntries, sqlRows: countStorageSqlRows(this.#sqlExec) }
		})
	}

	async readOrgTransferPage(input: {
		transferId: string
		role?: OrgTransferStorageHold['role']
		request:
			| { kind: 'kv'; cursor: string | null }
			| { kind: 'schema' }
			| { kind: 'sql'; table: string; cursor: StorageSqlCursor }
	}) {
		return this.#withAdmission(() => this.#readOrgTransferPage(input))
	}

	async #readOrgTransferPage(
		input: Parameters<StorageRunnerBase['readOrgTransferPage']>[0],
	) {
		await this.#settleExpiredOrgTransferHold()
		const role = input.role ?? 'source'
		this.#requireOrgTransferHold(input.transferId, role)
		const request = input.request
		switch (request.kind) {
			case 'kv': {
				const { entries, nextStartAfter } = await this.#exportStorage({
					startAfter: request.cursor,
					pageSize: 16,
					maxBytes: orgTransferMaxPageBytes,
					transferPage: true,
				})
				await this.#settleExpiredOrgTransferHold()
				this.#requireOrgTransferHold(input.transferId, role)
				return { kind: 'kv' as const, entries, next: nextStartAfter }
			}
			case 'schema': {
				const objects = exportStorageSqlSchema(this.#sqlExec)
				if (utf8Bytes(JSON.stringify(objects)) > orgTransferMaxPageBytes)
					throw new Error('Storage SQL schema exceeds the transfer page size.')
				return { kind: 'schema' as const, objects }
			}
			case 'sql':
				return {
					kind: 'sql' as const,
					...readStorageSqlRowsPage(this.#sqlExec, {
						...request,
						pageSize: orgTransferSqlRowsPerPage,
						maxBytes: orgTransferMaxPageBytes,
					}),
				}
		}
	}

	async hashOrgTransferPage(
		input: Parameters<StorageRunnerBase['readOrgTransferPage']>[0],
	) {
		return this.#withAdmission(async () => {
			const page = await this.#readOrgTransferPage(input)
			const hash = hashOrgTransferStoragePage(page)
			switch (page.kind) {
				case 'kv':
					return { kind: page.kind, hash, next: page.next }
				case 'sql':
					return { kind: page.kind, hash, next: page.nextCursor }
				case 'schema':
					return {
						kind: page.kind,
						hash,
						tables: page.objects
							.filter(({ type }) => type === 'table')
							.map(({ name }) => name),
					}
			}
		})
	}

	async writeOrgTransferPage(input: {
		transferId: string
		page: number
		next: string | null
		payload: OrgTransferStoragePage
	}) {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			return this.ctx.storage.transactionSync(() => {
				const hold = this.#requireOrgTransferHold(input.transferId, 'target')
				if (input.page < hold.cursor.page) return hold.cursor
				if (input.page !== hold.cursor.page)
					throw new Error('Storage transfer page arrived out of order.')
				const payload = input.payload
				let sql = hold.sql
				switch (payload.kind) {
					case 'kv':
						for (const { key, value } of payload.entries)
							this.ctx.storage.kv.put(normalizeStorageKey(key), value)
						break
					case 'schema':
						if (payload.phase === 'tables') {
							sql = {
								prefix: orgTransferSqlStagingPrefix(payload.objects),
								tableCount: 0,
							}
						} else {
							if (!sql) throw new Error('Storage SQL staging has not started.')
							this.#finishOrgTransferSql(sql, payload.objects)
							sql = undefined
						}
						break
					case 'sql':
						if (!sql) throw new Error('Storage SQL staging has not started.')
						sql = this.#stageOrgTransferSql(sql, payload)
						break
				}
				const cursor = { page: input.page + 1, next: input.next }
				this.ctx.storage.kv.put(orgTransferHoldKey, { ...hold, cursor, sql })
				return cursor
			})
		})
	}

	#stageOrgTransferSql(
		sql: NonNullable<StoredOrgTransferHold['sql']>,
		payload: Extract<OrgTransferStoragePage, { kind: 'sql' }>,
	) {
		if (payload.rows.length === 0) return sql
		const { table, columns, rows, rowids } = payload
		const catalog = `${sql.prefix}catalog`
		if (sql.tableCount === 0) {
			this.#sqlExec(
				`CREATE TABLE ${catalog} (name TEXT PRIMARY KEY, descriptor TEXT NOT NULL)`,
			)
		}
		const [saved] = this.#sqlExec(
			`SELECT descriptor FROM ${catalog} WHERE name = ?`,
			table,
		).toArray()
		const hasRowids = rowids !== null
		let staged: StorageSqlStagedTable
		if (saved) {
			staged = JSON.parse(String(saved.descriptor)) as StorageSqlStagedTable
			if (
				staged.hasRowids !== hasRowids ||
				staged.columns.length !== columns.length ||
				staged.columns.some((column, index) => column !== columns[index])
			) {
				throw new Error(`Storage SQL columns changed during copy of ${table}.`)
			}
		} else {
			staged = {
				table,
				stagingTable: `${sql.prefix}${sql.tableCount}`,
				columns,
				hasRowids,
			}
			this.#sqlExec(
				`INSERT INTO ${catalog} (name, descriptor) VALUES (?, ?)`,
				table,
				JSON.stringify(staged),
			)
			sql = { ...sql, tableCount: sql.tableCount + 1 }
		}
		stageStorageSqlRows(this.#sqlExec, { ...staged, rows, rowids })
		return sql
	}

	#finishOrgTransferSql(
		sql: NonNullable<StoredOrgTransferHold['sql']>,
		objects: Array<StorageSqlSchemaObject>,
	) {
		const catalog = `${sql.prefix}catalog`
		const tables = sql.tableCount
			? this.#sqlExec(`SELECT descriptor FROM ${catalog} ORDER BY rowid`)
					.toArray()
					.map(
						({ descriptor }) =>
							JSON.parse(String(descriptor)) as StorageSqlStagedTable,
					)
			: []
		if (sql.tableCount) this.#sqlExec(`DROP TABLE ${catalog}`)
		finishStorageSqlImport(this.#sqlExec, { objects, tables })
	}

	async finishOrgTransferHold(input: { transferId: string }) {
		return this.#withAdmission(() => this.#finishOrgTransferHold(input))
	}

	#releaseOrgTransferHold(hold: StoredOrgTransferHold) {
		this.ctx.storage.transactionSync(() => {
			const sql = hold.sql
			if (sql?.tableCount) {
				for (let index = 0; index < sql.tableCount; index++) {
					this.#sqlExec(`DROP TABLE IF EXISTS ${sql.prefix}${index}`)
				}
				this.#sqlExec(`DROP TABLE IF EXISTS ${sql.prefix}catalog`)
			}
			this.ctx.storage.kv.delete(orgTransferHoldKey)
		})
	}

	async #finishOrgTransferHold(input: { transferId: string }) {
		return await this.ctx.blockConcurrencyWhile(async () => {
			const hold = this.#readOrgTransferHold()
			if (hold?.transferId !== input.transferId) return true
			const state = await resolveOrgTransferStorageHold(this.env.APP_DB, hold)
			if (state === 'cleaned') {
				this.#releaseOrgTransferHold(hold)
				return true
			}
			if (state === 'aborted' || state === 'committed') {
				if ((state === 'aborted') === (hold.role === 'target')) {
					await this.ctx.storage.deleteAll()
					// Already-started package calls can still address the old owner.
					// Start a full write fence at cleanup, even if the original
					// deadline has passed. Keep the original expiresAt for
					// journal reconciliation. An aborted return preserves the
					// prior fence without extending it.
					const retired: RetiredStorageSource | undefined =
						state === 'committed'
							? {
									role: hold.role,
									ownerId: hold.ownerId,
									transferId: hold.transferId,
									storageId: hold.storageId,
									expiresAt: hold.expiresAt,
									retiredUntil: Date.now() + storageTransferFreezeMaxMs,
								}
							: hold.previousSource
					if (retired && retired.retiredUntil > Date.now())
						this.ctx.storage.kv.put(orgTransferHoldKey, retired)
				} else this.#releaseOrgTransferHold(hold)
				return true
			}
			return false
		})
	}

	/**
	 * Refuse package reads and writes until unfrozen or `ttlMs` passes, while
	 * the operator export and clear paths keep working. In memory only: the
	 * copy keeps the object busy, and the ttl bounds a stuck freeze.
	 */
	async freezeForTransfer(input: { ttlMs: number }): Promise<{ ok: true }> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			const ttlMs = Math.min(
				Math.max(input.ttlMs, 1),
				storageTransferFreezeMaxMs,
			)
			this.#transferFreezeUntilMs = Date.now() + ttlMs
			return { ok: true }
		})
	}

	async unfreezeForTransfer(): Promise<{ ok: true }> {
		return this.#withAdmission(async () => {
			this.#transferFreezeUntilMs = 0
			return { ok: true }
		})
	}

	async getRecoveryBookmark(input: {
		timestampMs: number
	}): Promise<{ bookmark: string }> {
		return this.#withAdmission(async () => {
			return await getRecoveryBookmark(this.ctx, input, {
				environment: this.env,
			})
		})
	}

	async restoreToBookmark(input: {
		bookmark: string
	}): Promise<{ undoBookmark: string }> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return await restoreToBookmark(this.ctx, input, {
				objectKind: 'storage-runner',
				environment: this.env,
				scheduleAbort: (reset) => {
					this.#pitrResetPending = true
					setTimeout(reset, 0)
				},
			})
		})
	}

	async getValue(input: { key: string; measureTiming?: true }) {
		return this.#withAdmission(async () => {
			const enteredAt = input.measureTiming ? Date.now() : undefined
			await this.#assertPreviewStorageActive()
			this.#assertNoOrgTransferHold()
			const key = normalizeStorageKey(input.key)
			return {
				key,
				value: readCloneableStorageValue(await this.ctx.storage.get(key)),
				...(enteredAt === undefined
					? {}
					: {
							timing: {
								enteredAt,
								doReadMs: Math.max(0, Date.now() - enteredAt),
							},
						}),
			}
		})
	}

	async setValue(
		input: {
			key: string
			value: unknown
		},
		actor?: WriteAttribution,
	): Promise<StorageSetResult> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#assertPreviewStorageActive()
			this.#assertNotFrozenForTransfer()
			const key = normalizeStorageKey(input.key)
			assertCloneableStorageValue(input.value)
			try {
				await this.ctx.storage.put(key, input.value)
			} catch (error) {
				throw explainStorageLimitError(error)
			}
			return { ok: true, key }
		})
	}

	async setValueWithinLimit(
		input: LimitedSetPayload & { recordWriteTiming?: boolean },
		actor?: WriteAttribution,
	): Promise<LimitedSetOutcome> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#assertPreviewStorageActive()
			const enteredAt = input.recordWriteTiming ? Date.now() : undefined
			this.#assertNotFrozenForTransfer()
			const key = normalizeStorageKey(input.key)
			assertCloneableStorageValue(input.value)
			const sqliteStartedAt = enteredAt === undefined ? undefined : Date.now()
			let result: StorageWriteWithinLimitResult<StorageSetResult>
			try {
				result = runWithinDatabaseLimit(
					this.ctx.storage,
					input.maxDatabaseBytes,
					() => {
						try {
							this.ctx.storage.kv.put(key, input.value)
						} catch (error) {
							throw explainStorageLimitError(error)
						}
						return { ok: true as const, key }
					},
				)
			} catch (error) {
				return {
					storageError: error instanceof Error ? error.message : String(error),
				}
			}
			if (enteredAt !== undefined && sqliteStartedAt !== undefined) {
				return {
					...result,
					writeTiming: { enteredAt, sqliteMs: Date.now() - sqliteStartedAt },
				}
			}
			return result
		})
	}

	async deleteValue(
		input: { key: string },
		actor?: WriteAttribution,
	): Promise<StorageDeleteResult> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#assertPreviewStorageActive()
			this.#assertNotFrozenForTransfer()
			const key = normalizeStorageKey(input.key)
			const deleted = await this.ctx.storage.delete(key)
			return {
				ok: true,
				key,
				deleted,
			}
		})
	}

	async clearStorage(actor?: WriteAttribution): Promise<StorageClearResult> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#assertPreviewStorageActive()
			this.#assertNotFrozenForTransfer()
			return await this.#clearStorage()
		})
	}

	/** Operator clear for a transfer; works while the storage is frozen. */
	async clearStorageForTransfer(): Promise<StorageClearResult> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return await this.#clearStorage()
		})
	}

	async #clearStorage(): Promise<StorageClearResult> {
		await this.ctx.storage.deleteAll()
		return { ok: true }
	}

	async getEstimatedBytes(): Promise<StorageEstimateResult> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return { estimatedBytes: this.ctx.storage.sql.databaseSize }
		})
	}

	async listValues(input: {
		prefix?: string | null
		pageSize?: number
		startAfter?: string | null
	}): Promise<StorageListResult> {
		return this.#withAdmission(async () => {
			await this.#assertPreviewStorageActive()
			this.#assertNotFrozenForTransfer('list')
			return this.#listEntries(input)
		})
	}

	async #listEntries(input: {
		prefix?: string | null
		pageSize?: number
		startAfter?: string | null
	}): Promise<StorageListResult> {
		const pageSize = normalizePageSize(input.pageSize)
		const prefix = input.prefix?.trim() || undefined
		const startAfter = input.startAfter?.trim() || undefined
		const listedEntries = await this.ctx.storage.list({
			...(prefix ? { prefix } : {}),
			...(startAfter ? { startAfter } : {}),
			// One lookahead plus the optional source marker.
			limit: pageSize + (this.#readOrgTransferState() ? 2 : 1),
		})
		const entries: Array<StorageEntry> = []
		let nextStartAfter: string | null = null
		let truncated = false
		for (const [key, value] of listedEntries) {
			if (key === orgTransferHoldKey) continue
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
	}

	/**
	 * With `maxBytes`, the page also stops once the JSON size of its values
	 * reaches that budget (at least one entry is always returned), so a bucket
	 * of large values pages through in bounded chunks instead of one RPC
	 * payload that can exceed Worker memory. `truncated` may then be true with
	 * an empty next page.
	 */
	async exportStorage(input: {
		pageSize?: number
		startAfter?: string | null
		maxBytes?: number
	}): Promise<StorageExportResult> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return await this.#exportStorage(input)
		})
	}

	async #exportStorage(input: {
		pageSize?: number
		startAfter?: string | null
		maxBytes?: number
		transferPage?: boolean
	}): Promise<StorageExportResult> {
		if (
			typeof input.maxBytes !== 'number' ||
			!Number.isFinite(input.maxBytes)
		) {
			return await this.#listEntries({
				pageSize: input.pageSize,
				startAfter: input.startAfter,
			})
		}
		const pageSize = normalizePageSize(input.pageSize)
		const maxBytes = Math.max(1, Math.trunc(input.maxBytes))
		const entries: Array<StorageEntry> = []
		let cursor = input.startAfter?.trim() || undefined
		let bytes = 0
		for (;;) {
			const batch = await this.ctx.storage.list({
				...(cursor ? { startAfter: cursor } : {}),
				limit: storageExportByteBoundedBatchSize,
			})
			let listed = 0
			for (const [key, value] of batch) {
				listed += 1
				cursor = key
				if (key === orgTransferHoldKey) continue
				const readable = readCloneableStorageValue(value)
				const entryBytes =
					utf8Bytes(key) +
					(input.transferPage
						? measureOrgTransferStorageValue(readable)
						: estimateStorageValueJsonBytes(readable))
				const previous = entries.at(-1)
				if (input.transferPage && previous && bytes + entryBytes > maxBytes) {
					return {
						entries,
						estimatedBytes: this.ctx.storage.sql.databaseSize,
						truncated: true,
						nextStartAfter: previous.key,
						pageSize,
					}
				}
				entries.push({ key, value: readable })
				bytes += entryBytes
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
	}

	/**
	 * Paged restore counterpart of {@link exportStorage}.
	 * See {@link applyImportStoragePage} for the replace protocol.
	 */
	async importStorage(
		input: {
			mode: 'replace'
			replacePage: 'first' | 'continue'
			entries: Array<{ key: string; valueJson: string }>
		},
		actor?: WriteAttribution,
	): Promise<{
		ok: true
		written: number
		cleared: boolean
	}> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return await applyImportStoragePage(this.ctx.storage, input)
		})
	}

	/** Owner-to-owner copy counterpart of {@link exportStorage}; lossless. */
	async importStorageValues(input: {
		replacePage: 'first' | 'continue'
		entries: Array<{ key: string; value: unknown }>
	}): Promise<{
		ok: true
		written: number
		cleared: boolean
	}> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return await applyImportStorageValuesPage(this.ctx.storage, input)
		})
	}

	readonly #sqlExec: StorageSqlExec = (query, ...params) =>
		this.ctx.storage.sql.exec<Record<string, DumpSqlValue>>(query, ...params)

	async exportSqlSchema(): Promise<Array<StorageSqlSchemaObject>> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return exportStorageSqlSchema(this.#sqlExec)
		})
	}

	async isEmptyForTransfer(): Promise<boolean> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return await this.#isEmptyForTransfer()
		})
	}

	async #isEmptyForTransfer(): Promise<boolean> {
		const first = await this.ctx.storage.list({ limit: 2 })
		return (
			first.size === Number(first.has(orgTransferHoldKey)) &&
			readStorageSqlSchema(this.#sqlExec).length === 0
		)
	}

	async countKvEntriesForTransfer(): Promise<number> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return this.#countKvEntriesForTransfer()
		})
	}

	async #countKvEntriesForTransfer(): Promise<number> {
		let count = 0
		let startAfter: string | undefined
		for (;;) {
			const batch = await this.ctx.storage.list({
				startAfter,
				limit: storageExportByteBoundedBatchSize,
			})
			count += batch.size - Number(batch.has(orgTransferHoldKey))
			if (batch.size < storageExportByteBoundedBatchSize) return count
			for (const key of batch.keys()) startAfter = key
		}
	}

	async exportSqlRows(input: {
		table: string
		cursor: StorageSqlCursor
		pageSize?: number
	}): Promise<StorageSqlRowsPage> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return readStorageSqlRowsPage(this.#sqlExec, input)
		})
	}

	async stageSqlRows(
		input: StorageSqlStagedTable & {
			rows: Array<Array<DumpSqlValue>>
			rowids?: Array<number> | null
		},
	): Promise<{ ok: true; rowidsStaged: number }> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			const { rowidsStaged } = this.ctx.storage.transactionSync(() =>
				stageStorageSqlRows(this.#sqlExec, input),
			)
			return { ok: true, rowidsStaged }
		})
	}

	async finishSqlImport(input: {
		objects: Array<StorageSqlSchemaObject>
		tables: Array<StorageSqlStagedTable>
	}): Promise<{ ok: true; sequencesWritten: number }> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			const { sequencesWritten } = this.ctx.storage.transactionSync(() =>
				finishStorageSqlImport(this.#sqlExec, input),
			)
			return { ok: true, sequencesWritten }
		})
	}

	async countSqlRows(): Promise<Record<string, number>> {
		return this.#withAdmission(async () => {
			await this.#settleExpiredOrgTransferHold()
			this.#assertNoOrgTransferHold()
			return countStorageSqlRows(this.#sqlExec)
		})
	}

	async sqlQuery(
		input: {
			query: string
			params?: Array<unknown>
			writable?: boolean
		},
		actor?: WriteAttribution,
	): Promise<StorageSqlQueryOutcome> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#assertPreviewStorageActive()
			this.#assertNotFrozenForTransfer()
			try {
				return execStorageSqlQuery(this.ctx.storage, input)
			} catch (error) {
				return {
					storageError: error instanceof Error ? error.message : String(error),
				}
			}
		})
	}

	async sqlQueryWithinLimit(
		input: {
			query: string
			params?: Array<unknown>
			maxDatabaseBytes: number
		},
		actor?: WriteAttribution,
	): Promise<StorageSqlQueryWithinLimitOutcome> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#assertPreviewStorageActive()
			this.#assertNotFrozenForTransfer()
			try {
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
			} catch (error) {
				return {
					storageError: error instanceof Error ? error.message : String(error),
				}
			}
		})
	}

	async sqlBatchWithinLimit(
		input: StorageSqlBatchPayload,
		actor?: WriteAttribution,
	): Promise<StorageSqlBatchOutcome> {
		return this.#withWriteAdmission(actor, async () => {
			await this.#assertPreviewStorageActive()
			this.#assertNotFrozenForTransfer()
			const statements = normalizeStorageSqlBatch(input.statements)
			let rowsRead = 0
			try {
				const result = runWithinDatabaseLimit(
					this.ctx.storage,
					input.maxDatabaseBytes,
					(checkDatabaseLimit) =>
						runStorageSqlBatchStatements(
							statements,
							(statement, onResultRow) =>
								execStorageSqlQuery(
									this.ctx.storage,
									{ ...statement, writable: true },
									onResultRow,
								),
							(count) => {
								rowsRead += count
							},
							(statement, index) => {
								if (!isReadOnlyStorageSqlQuery(statement.query))
									checkDatabaseLimit(index)
							},
						),
				)
				return { ...result, rowsRead }
			} catch (error) {
				const statementError =
					error instanceof StorageSqlBatchStatementError
						? error
						: new StorageSqlBatchStatementError(statements.length - 1, error)
				return { statementError: statementError.message, rowsRead }
			}
		})
	}
}

export const StorageRunner = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	StorageRunnerBase,
)
export type StorageRunner = InstanceType<typeof StorageRunner>
