import { storageSqlBatchQueryIssue } from '@kody-internal/shared/storage-sql-batch.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { EntitlementLimitError } from '#worker/entitlements/errors.ts'
import { planLimits } from '#universal/plans.ts'
import type * as EntitlementsService from '#worker/entitlements/service.ts'
import type * as StorageBucketsService from '#worker/storage-buckets/service.ts'

const mockModule = vi.hoisted(() => ({
	listUserStorageBucketEstimates: vi.fn<
		typeof StorageBucketsService.listUserStorageBucketEstimates
	>(async () => [
		{ storageId: 'bucket-a', kind: 'unknown', estimatedBytes: null },
		{ storageId: 'bucket-b', kind: 'unknown', estimatedBytes: null },
	]),
	readStorageBytesFromUserMeter: vi.fn<
		typeof EntitlementsService.readStorageBytesFromUserMeter
	>(async () => 0),
	registerStorageBucket: vi.fn(),
	recordDurableObjectRowsRead: vi.fn(),
	recordStorageBucketEstimate: vi.fn(),
	maybeRefreshStorageBucketEstimate: vi.fn(),
	getEstimatedBytes: vi.fn(async () => ({ estimatedBytes: 64 })),
	sqlQuery: vi.fn(
		async (input: {
			query: string
			params?: Array<unknown>
			writable?: boolean
		}) => ({
			columns: [],
			rows: [],
			rowCount: 0,
			rowsRead: 0,
			rowsWritten: input.writable ? 1 : 0,
			truncated: false,
		}),
	),
}))

vi.mock('#worker/usage/durable-object-rows.ts', () => ({
	recordDurableObjectRowsRead: mockModule.recordDurableObjectRowsRead,
}))

vi.mock('#worker/storage-buckets/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof StorageBucketsService>()
	return {
		...actual,
		listUserStorageBucketEstimates: (
			...args: Parameters<
				typeof StorageBucketsService.listUserStorageBucketEstimates
			>
		) => mockModule.listUserStorageBucketEstimates(...args),
		listUserStorageBucketUsage: (
			...args: Parameters<
				typeof StorageBucketsService.listUserStorageBucketUsage
			>
		) => mockModule.listUserStorageBucketEstimates(...args),
		registerStorageBucket: (...args: Array<unknown>) =>
			mockModule.registerStorageBucket(...args),
		recordStorageBucketEstimate: (...args: Array<unknown>) =>
			mockModule.recordStorageBucketEstimate(...args),
		maybeRefreshStorageBucketEstimate: (...args: Array<unknown>) =>
			mockModule.maybeRefreshStorageBucketEstimate(...args),
		listPlatformStorageBuckets: async () => [],
	}
})

vi.mock('#worker/entitlements/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof EntitlementsService>()
	return {
		...actual,
		readStorageBytesFromUserMeter: (
			...args: Parameters<
				typeof EntitlementsService.readStorageBytesFromUserMeter
			>
		) => mockModule.readStorageBytesFromUserMeter(...args),
	}
})

const {
	assertStorageRunnerWriteWithinEntitlement,
	createStorageBytesEntitlementRunCache,
	createStorageKodyTools,
	isReadOnlyStorageSqlQuery,
	storageRunnerRpc,
	writeStorageSqlBatchWithinEntitlement,
	writeStorageWithinEntitlement,
	readOnlyStorageSqlDeniedMessage,
	storageEstimateReadRetryDelaysMs,
} = await import('#worker/storage-runner.ts')
const { isStorageSqlReturningMutation, isStorageSqlWrite } =
	await import('@kody-internal/shared/storage-sql-statement.ts')

function createEstimateEnv() {
	return {
		APP_DB: {
			// The limit error reads the org for its billing path. Without email
			// nothing else in APP_DB should be queried.
			prepare(query: string) {
				if (/\bFROM orgs WHERE id = \?/.test(query)) {
					return { bind: () => ({ first: async () => null }) }
				}
				throw new Error('APP_DB should not be queried when email is absent')
			},
		},
		STORAGE_RUNNER: {
			idFromName: (name: string) => name,
			get: () => ({
				getEstimatedBytes: () => mockModule.getEstimatedBytes(),
				sqlQuery: (input: {
					query: string
					params?: Array<unknown>
					writable?: boolean
				}) => mockModule.sqlQuery(input),
				sqlQueryWithinLimit: async (input: {
					query: string
					params?: Array<unknown>
					maxDatabaseBytes: number
				}) => ({
					withinLimit: true as const,
					result: await mockModule.sqlQuery({ ...input, writable: true }),
					databaseBytes: 64,
					previousDatabaseBytes: 0,
				}),
				sqlBatchWithinLimit: async () => ({
					withinLimit: true as const,
					result: [],
					databaseBytes: 64,
					previousDatabaseBytes: 64,
					rowsRead: 0,
				}),
				getValue: async ({ key }: { key: string }) => ({
					key,
					value: null,
				}),
				setValue: async ({ key }: { key: string }) => ({
					ok: true as const,
					key,
				}),
				deleteValue: async () => ({
					ok: true as const,
					key: 'x',
					deleted: true,
				}),
				clearStorage: async () => ({ ok: true as const }),
				listValues: async () => ({
					entries: [],
					estimatedBytes: 0,
					truncated: false,
					nextStartAfter: null,
					pageSize: 50,
				}),
			}),
		},
	} as unknown as Env
}

function clearCalls() {
	for (const mock of [
		mockModule.getEstimatedBytes,
		mockModule.listUserStorageBucketEstimates,
		mockModule.registerStorageBucket,
		mockModule.recordStorageBucketEstimate,
		mockModule.maybeRefreshStorageBucketEstimate,
		mockModule.sqlQuery,
	]) {
		mock.mockClear()
	}
}

function storageTools(writable: boolean) {
	return createStorageKodyTools({
		env: createEstimateEnv(),
		userId: ownerIdFromStored('user-1'),
		email: null,
		storageId: 'package:skills',
		writable,
	})
}

function assertWrite(
	storageId: string,
	options: {
		env?: Env
		requested?: number
		cache?: ReturnType<typeof createStorageBytesEntitlementRunCache>
	} = {},
) {
	return assertStorageRunnerWriteWithinEntitlement({
		env: options.env ?? createEstimateEnv(),
		userId: ownerIdFromStored('user-1'),
		email: null,
		storageId,
		requested: options.requested ?? 1,
		cache: options.cache,
	})
}

function fakeTimers() {
	vi.useFakeTimers()
	return {
		[Symbol.dispose]: () => {
			vi.useRealTimers()
		},
	}
}

test('writable storageSql skips read-only fan-out and enforces mutating entitlement', async () => {
	const readOnlyCases: Array<[string, boolean]> = [
		['SELECT 1', true],
		['  explain query plan select 1', true],
		['PRAGMA table_info(skills)', true],
		['CREATE TABLE skills (id TEXT)', false],
		['SELECT 1; CREATE TABLE skills (id TEXT)', false],
		['', false],
		['/* newest first */ SELECT 1', true],
		['-- newest first\nselect 1', true],
		['/* select */ DELETE FROM skills', false],
		['WITH c AS (SELECT 1 AS n) SELECT n FROM c', true],
		["SELECT :a, @b, ?1, $c::d FROM t WHERE x = ';'", true],
		['SELECT price$usd FROM t', true],
		[`SELECT 1${'; '.repeat(100_000)}`, true],
		['SELECT $a(") ; DELETE FROM t; SELECT $b(")', false],
		['WITH c AS (SELECT $a(")) DELETE FROM t WHERE 1 OR $b(")', false],
	]
	expect(
		readOnlyCases.filter(
			([query, want]) => isReadOnlyStorageSqlQuery(query) !== want,
		),
	).toEqual([])
	const returningMutationCases: Array<[string, boolean]> = [
		['INSERT INTO t VALUES (1)', true],
		[
			'WITH s AS (SELECT 1 AS i) INSERT INTO t SELECT i FROM s RETURNING i',
			true,
		],
		[
			'WITH recursive seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < 10) SELECT i FROM seq',
			false,
		],
		['SELECT 1', false],
		["WITH c AS (SELECT 'insert' AS label) SELECT label FROM c", false],
		['WITH c AS (SELECT 1) /* insert */ SELECT 1', false],
		['CREATE TABLE snapshot AS SELECT * FROM source', false],
		["WITH c AS (SELECT 'a' AS v) SELECT replace(v, 'a', 'b') FROM c", false],
		['WITH s AS (SELECT 1 AS i) REPLACE INTO t SELECT i FROM s', true],
	]
	const writeCases: Array<[string, boolean]> = [
		['CREATE TABLE snapshot AS SELECT * FROM source', true],
		['DROP TABLE snapshot', true],
		["WITH c AS (SELECT 'insert' AS label) SELECT label FROM c", false],
		['WITH s AS (SELECT 1 AS i) INSERT INTO t SELECT i FROM s', true],
		['SELECT created FROM t', false],
		['WITH create AS (SELECT 1) SELECT * FROM create', false],
		['WITH drop AS (SELECT 1 AS alter) SELECT alter FROM drop', false],
		['WITH s AS (SELECT 1 AS i) REPLACE INTO t SELECT i FROM s', true],
	]
	expect(
		returningMutationCases.filter(
			([query, want]) => isStorageSqlReturningMutation(query) !== want,
		),
	).toEqual([])
	expect(
		writeCases.filter(([query, want]) => isStorageSqlWrite(query) !== want),
	).toEqual([])

	clearCalls()
	const tools = storageTools(true)
	await expect(
		tools.storageSql({
			query: 'SELECT id FROM skills',
			params: [],
			writable: true,
		}),
	).resolves.toMatchObject({ rowCount: 0 })
	expect(mockModule.listUserStorageBucketEstimates).not.toHaveBeenCalled()
	expect(mockModule.getEstimatedBytes).not.toHaveBeenCalled()
	expect(mockModule.maybeRefreshStorageBucketEstimate).not.toHaveBeenCalled()
	expect(mockModule.registerStorageBucket).not.toHaveBeenCalled()

	await expect(
		tools.storageSql({
			query: 'CREATE TABLE IF NOT EXISTS skills (id TEXT)',
			params: [],
			writable: true,
		}),
	).resolves.toMatchObject({ rowsWritten: 1 })
	// Idempotent DDL adds only schema bytes, so it skips the baseline.
	expect(mockModule.registerStorageBucket).toHaveBeenCalledOnce()
	expect(mockModule.listUserStorageBucketEstimates).not.toHaveBeenCalled()
	expect(mockModule.getEstimatedBytes).not.toHaveBeenCalled()
	expect(mockModule.maybeRefreshStorageBucketEstimate).toHaveBeenCalledTimes(1)

	clearCalls()
	await expect(
		tools.storageSql({
			query: 'INSERT INTO skills (id) VALUES (?)',
			params: ['a'],
			writable: true,
		}),
	).resolves.toMatchObject({ rowsWritten: 1 })
	expect(mockModule.listUserStorageBucketEstimates).toHaveBeenCalledTimes(1)
	// Only inventoried peers without stored estimates are probed; the
	// StorageRunner checks the target bucket inside the write.
	expect(mockModule.getEstimatedBytes).toHaveBeenCalledTimes(2)
	expect(mockModule.recordStorageBucketEstimate).toHaveBeenCalledTimes(2)
	expect(mockModule.maybeRefreshStorageBucketEstimate).toHaveBeenCalledTimes(1)

	clearCalls()
	await expect(
		storageTools(false).storageSql({
			query: 'create table if not exists notes (name text)',
		}),
	).rejects.toThrow(readOnlyStorageSqlDeniedMessage)
	expect(mockModule.sqlQuery).not.toHaveBeenCalled()

	clearCalls()
	mockModule.listUserStorageBucketEstimates.mockResolvedValueOnce([
		{ storageId: 'bucket-a', kind: 'unknown', estimatedBytes: 100 },
		{ storageId: 'bucket-b', kind: 'unknown', estimatedBytes: 200 },
		{ storageId: 'package:skills', kind: 'unknown', estimatedBytes: 999 },
	])
	await expect(assertWrite('package:skills')).resolves.toBeUndefined()
	// Only the bucket being written is probed live; peers use stored estimates.
	expect(mockModule.getEstimatedBytes).toHaveBeenCalledTimes(1)
	expect(mockModule.recordStorageBucketEstimate).toHaveBeenCalledWith({
		env: expect.anything(),
		userId: ownerIdFromStored('user-1'),
		storageId: 'package:skills',
		estimatedBytes: 64,
	})

	clearCalls()
	const freeStorageBytes = planLimits.free.maxStorageBytes
	mockModule.listUserStorageBucketEstimates.mockResolvedValueOnce([
		{
			storageId: 'bucket-a',
			kind: 'unknown',
			estimatedBytes: freeStorageBytes,
		},
	])
	const denied = await assertWrite('package:skills').then(
		() => null,
		(thrown: unknown) => thrown,
	)
	if (!(denied instanceof EntitlementLimitError)) {
		throw new Error('Expected an EntitlementLimitError.')
	}
	expect(denied.details).toMatchObject({
		resource: 'storage_bytes',
		limit: freeStorageBytes,
		current: freeStorageBytes + 64,
	})
	expect(mockModule.getEstimatedBytes).toHaveBeenCalledTimes(1)
})

function writeWithinLimit(
	options: Pick<
		Parameters<typeof writeStorageWithinEntitlement<string>>[0],
		'cache' | 'write'
	> & { legacyWrite?: () => Promise<string>; storageId?: string },
) {
	return writeStorageWithinEntitlement<string>({
		env: createEstimateEnv(),
		userId: ownerIdFromStored('user-1'),
		email: null,
		storageId: options.storageId ?? 'package:skills',
		cache: options.cache,
		method: 'sqlQueryWithinLimit',
		legacyRequested: () => 1,
		legacyWrite: options.legacyWrite ?? (async () => 'legacy'),
		write: options.write,
	})
}

const olderRunnerError = () =>
	new TypeError(
		'The RPC receiver does not implement the method "sqlQueryWithinLimit".',
	)

test('preview writes do not read or charge the live storage allowance', async () => {
	clearCalls()
	mockModule.readStorageBytesFromUserMeter.mockResolvedValueOnce(
		planLimits.free.maxStorageBytes,
	)
	mockModule.listUserStorageBucketEstimates.mockResolvedValueOnce([])
	const cache = createStorageBytesEntitlementRunCache()
	const write = vi.fn(async (_maxDatabaseBytes: number) => ({
		withinLimit: true as const,
		result: 'written',
		databaseBytes: 2_000,
		previousDatabaseBytes: 1_000,
	}))
	await expect(
		writeWithinLimit({
			storageId: 'preview:preview-id:package%3Askills',
			cache,
			write,
		}),
	).resolves.toBe('written')
	expect(cache.bucketBytes.size).toBe(0)
	expect(mockModule.readStorageBytesFromUserMeter).not.toHaveBeenCalled()
	await writeWithinLimit({ cache, write })
	expect(write).toHaveBeenLastCalledWith(0)
})

test('preview storage reads do not enter the customer row-read meter', async () => {
	mockModule.recordDurableObjectRowsRead.mockClear()
	const env = {
		STORAGE_RUNNER: {
			idFromName: (name: string) => name,
			get: () => ({ getValue: async () => ({ key: 'missing', value: null }) }),
		},
	} as unknown as Env
	const userId = ownerIdFromStored('user-1')
	const read = (storageId: string) =>
		storageRunnerRpc({ env, userId, storageId }).getValue({ key: 'missing' })
	await expect(
		read('preview:preview-id:package%3Askills'),
	).resolves.toMatchObject({ value: null })
	expect(mockModule.recordDurableObjectRowsRead).not.toHaveBeenCalled()
	await read('package:skills')
	expect(mockModule.recordDurableObjectRowsRead).toHaveBeenCalledWith(
		expect.objectContaining({ rowsRead: 1 }),
	)
})

test('in-write check sends the room left outside the target bucket', async () => {
	clearCalls()
	const freeStorageBytes = planLimits.free.maxStorageBytes
	mockModule.readStorageBytesFromUserMeter.mockResolvedValueOnce(50)
	mockModule.listUserStorageBucketEstimates.mockResolvedValueOnce([
		{ storageId: 'bucket-a', kind: 'unknown', estimatedBytes: 100 },
		{ storageId: 'bucket-b', kind: 'unknown', estimatedBytes: null },
		{ storageId: 'package:skills', kind: 'unknown', estimatedBytes: 999 },
	])
	const write = vi.fn(async (_maxDatabaseBytes: number) => ({
		withinLimit: true as const,
		result: 'written',
		databaseBytes: 2_000,
		previousDatabaseBytes: 1_000,
	}))
	await expect(writeWithinLimit({ write })).resolves.toBe('written')
	// Meter + stored peer + probed peer; the target is measured in-write.
	expect(write).toHaveBeenCalledWith(freeStorageBytes - (50 + 100 + 64))
	expect(mockModule.getEstimatedBytes).toHaveBeenCalledTimes(1)
})

test('a schema-only SQL batch refreshes the cached size used by writes to another bucket', async () => {
	clearCalls()
	const cache = createStorageBytesEntitlementRunCache()
	const storageId = 'bucket-a'
	cache.bucketBytes.set(storageId, 64)
	const sqlBatchWithinLimit = vi.fn(async () => ({
		withinLimit: true as const,
		result: [],
		databaseBytes: 128,
		previousDatabaseBytes: 64,
	}))
	await writeStorageSqlBatchWithinEntitlement({
		env: createEstimateEnv(),
		userId: ownerIdFromStored('user-1'),
		email: null,
		storageId,
		cache,
		statements: [{ query: 'CREATE TABLE IF NOT EXISTS notes (id INTEGER)' }],
		runner: { sqlBatchWithinLimit },
	})
	expect(sqlBatchWithinLimit).toHaveBeenCalledWith(
		expect.objectContaining({ maxDatabaseBytes: Number.MAX_SAFE_INTEGER }),
	)
	expect(mockModule.listUserStorageBucketEstimates).not.toHaveBeenCalled()
	mockModule.listUserStorageBucketEstimates.mockResolvedValueOnce([
		{ storageId, kind: 'unknown', estimatedBytes: 64 },
	])
	const write = vi.fn(async (_maxDatabaseBytes: number) => ({
		withinLimit: true as const,
		result: 'written',
		databaseBytes: 64,
		previousDatabaseBytes: 64,
	}))
	await expect(writeWithinLimit({ cache, write })).resolves.toBe('written')
	expect(write).toHaveBeenCalledWith(planLimits.free.maxStorageBytes - 128)
})

test('a read-only SQL batch does not register a storage bucket', async () => {
	clearCalls()
	const tools = storageTools(true)
	await tools.storageSqlBatch!({ statements: [{ query: 'SELECT 1' }] })
	expect(mockModule.registerStorageBucket).not.toHaveBeenCalled()
	expect(mockModule.recordStorageBucketEstimate).not.toHaveBeenCalled()
})

test('in-write check rejects a rolled-back write with the entitlement error', async () => {
	clearCalls()
	const freeStorageBytes = planLimits.free.maxStorageBytes
	const peers = [
		{ storageId: 'bucket-a', kind: 'unknown' as const, estimatedBytes: 100 },
	]
	// Once for the usage read, once for the bucket summary on the error.
	mockModule.listUserStorageBucketEstimates
		.mockResolvedValueOnce(peers)
		.mockResolvedValueOnce(peers)
	const denied = await writeWithinLimit({
		write: async (maxDatabaseBytes) => ({
			withinLimit: false,
			databaseBytes: maxDatabaseBytes + 10,
			previousDatabaseBytes: 64,
		}),
	}).then(
		() => null,
		(thrown: unknown) => thrown,
	)
	if (!(denied instanceof EntitlementLimitError)) {
		throw new Error('Expected an EntitlementLimitError.')
	}
	expect(denied.details).toMatchObject({
		resource: 'storage_bytes',
		limit: freeStorageBytes,
		current: 100 + 64,
	})
	expect(mockModule.getEstimatedBytes).not.toHaveBeenCalled()
})

test('an older StorageRunner falls back to the pre-write check, which still fails closed', async () => {
	clearCalls()
	// Once for the in-write usage read, once for the pre-write baseline.
	mockModule.listUserStorageBucketEstimates
		.mockResolvedValueOnce([])
		.mockResolvedValueOnce([])
	const legacyWrite = vi.fn(async () => 'legacy')
	await expect(
		writeWithinLimit({
			write: async () => {
				throw olderRunnerError()
			},
			legacyWrite,
		}),
	).resolves.toBe('legacy')
	// The pre-write check probes the target bucket live.
	expect(mockModule.getEstimatedBytes).toHaveBeenCalledTimes(1)
	expect(legacyWrite).toHaveBeenCalledTimes(1)

	clearCalls()
	legacyWrite.mockClear()
	const fullPeer = [
		{
			storageId: 'bucket-a',
			kind: 'unknown' as const,
			estimatedBytes: planLimits.free.maxStorageBytes,
		},
	]
	mockModule.listUserStorageBucketEstimates
		.mockResolvedValueOnce(fullPeer)
		.mockResolvedValueOnce(fullPeer)
	await expect(
		writeWithinLimit({
			write: async () => {
				throw olderRunnerError()
			},
			legacyWrite,
		}),
	).rejects.toBeInstanceOf(EntitlementLimitError)
	expect(legacyWrite).not.toHaveBeenCalled()

	await expect(
		writeWithinLimit({
			write: async () => {
				throw new Error('storage runner reset')
			},
			legacyWrite,
		}),
	).rejects.toThrow('storage runner reset')
	expect(legacyWrite).not.toHaveBeenCalled()
})

test('entitlement run cache pays the fan-out once across mutating writes', async () => {
	const cache = createStorageBytesEntitlementRunCache()
	const env = createEstimateEnv()
	for (let write = 0; write < 3; write += 1) {
		await assertWrite('package:skills', { env, requested: 10, cache })
	}

	expect(mockModule.listUserStorageBucketEstimates).toHaveBeenCalledTimes(1)
	expect(mockModule.getEstimatedBytes).toHaveBeenCalledTimes(3)
	expect(cache.reservedBytes).toBe(30)
})

test('entitlement run cache drops a rejected baseline so later writes retry', async () => {
	mockModule.listUserStorageBucketEstimates.mockResolvedValue([
		{ storageId: 'bucket-a', kind: 'unknown', estimatedBytes: null },
	])
	// Exhaust the whole retry policy so the baseline read fails closed.
	for (
		let attempt = 0;
		attempt <= storageEstimateReadRetryDelaysMs.length;
		attempt += 1
	) {
		mockModule.getEstimatedBytes.mockRejectedValueOnce(
			new Error('transient estimate failure'),
		)
	}
	mockModule.getEstimatedBytes.mockResolvedValue({ estimatedBytes: 64 })
	const cache = createStorageBytesEntitlementRunCache()
	const env = createEstimateEnv()

	{
		using _timers = fakeTimers()
		const first = assertWrite('bucket-a', { env, cache })
		// Attach before advancing timers so the rejection is not unhandled.
		// oxlint-disable-next-line vitest/valid-expect
		const expectation = expect(first).rejects.toThrow(/could not be read/)
		await vi.advanceTimersByTimeAsync(
			storageEstimateReadRetryDelaysMs.reduce(
				(total, delay) => total + delay,
				0,
			),
		)
		await expectation
	}
	expect(cache.baseline).toBeNull()

	await expect(assertWrite('bucket-a', { env, cache })).resolves.toBeUndefined()
	expect(cache.reservedBytes).toBe(1)
})

test('only a single CREATE TABLE IF NOT EXISTS that stores no rows skips the write entitlement', async () => {
	const { isIdempotentStorageSqlDdl, storageSqlNeedsWriteEntitlement } =
		await import('./storage-runner.ts')
	expect(
		storageSqlNeedsWriteEntitlement(
			'WITH c AS (SELECT 1 AS n) SELECT n FROM c',
		),
	).toBe(false)
	for (const query of [
		'CREATE TABLE IF NOT EXISTS skills (id TEXT)',
		'  create table if not exists notes (name text)',
		'CREATE TABLE IF NOT EXISTS totals (a INTEGER, b INTEGER AS (a + 1))',
	]) {
		expect(isIdempotentStorageSqlDdl(query)).toBe(true)
		expect(storageSqlNeedsWriteEntitlement(query)).toBe(false)
	}
	for (const query of [
		'CREATE TABLE skills (id TEXT)',
		// A new index on a populated table materializes its rows.
		'create index if not exists by_name on notes (name)',
		'CREATE UNIQUE INDEX IF NOT EXISTS skills_id ON skills (id)',
		'CREATE TABLE IF NOT EXISTS copy AS SELECT * FROM skills',
		// VALUES stores rows without the word SELECT.
		'CREATE TABLE IF NOT EXISTS copy AS VALUES (1), (2)',
		'create table if not exists copy as with c (a) as (values (1)) values (2)',
		'CREATE TABLE IF NOT EXISTS a (id TEXT); INSERT INTO a VALUES (1)',
		'CREATE TRIGGER IF NOT EXISTS t AFTER INSERT ON a BEGIN SELECT 1; END',
		'INSERT INTO skills (id) VALUES (1)',
	]) {
		expect(isIdempotentStorageSqlDdl(query)).toBe(false)
		expect(storageSqlNeedsWriteEntitlement(query)).toBe(true)
	}
})

test('batch inspection receives no bound parameters and cannot replay a committed write', async () => {
	clearCalls()
	const query = 'CREATE TABLE IF NOT EXISTS notes (id INTEGER)'
	const result: Array<never> = []
	const sqlBatchWithinLimit = vi.fn(async () => ({
		withinLimit: true as const,
		result,
		databaseBytes: 128,
		previousDatabaseBytes: 64,
	}))
	const inspectBatchQueries = vi.fn(async (queries: Array<string | null>) =>
		queries.map(storageSqlBatchQueryIssue),
	)
	const run = (statements: unknown) =>
		writeStorageSqlBatchWithinEntitlement({
			env: createEstimateEnv(),
			email: null,
			userId: ownerIdFromStored('user-1'),
			storageId: 'bucket-a',
			statements,
			runner: { sqlBatchWithinLimit },
			inspectBatchQueries,
		})
	const failure = new Error('disconnect')
	inspectBatchQueries.mockRejectedValueOnce(failure)
	await expect(run([{ query }])).rejects.toBe(failure)
	await expect(
		run([{ query: 'select 1', params: [{}] }, { query: 'commit' }]),
	).rejects.toThrow('statement index 0: storage.sql params')
	await expect(run([{ query: 'commit' }])).rejects.toThrow(
		'statement index 0: Transaction control',
	)
	expect(sqlBatchWithinLimit).not.toHaveBeenCalled()
	const statements = [{ query }, { query: 'SELECT ?', params: ['private'] }]
	expect(await run(statements)).toBe(result)
	expect(inspectBatchQueries).toHaveBeenLastCalledWith([query, 'SELECT ?'])
	expect(sqlBatchWithinLimit).toHaveBeenCalledExactlyOnceWith({
		statements: [{ query, params: [] }, statements[1]],
		maxDatabaseBytes: Number.MAX_SAFE_INTEGER,
	})
})

test('a plain SQL batch cannot claim prior inspection before bucket registration', async () => {
	const runner = storageRunnerRpc({
		env: createEstimateEnv(),
		userId: ownerIdFromStored('user-1'),
		storageId: 'bucket-a',
	})
	const payload = {
		statements: [{ query: 'commit', params: [] }],
		maxDatabaseBytes: 100,
		inspected: true,
	}
	await expect(runner.sqlBatchWithinLimit(payload)).rejects.toThrow(
		'statement index 0: Transaction control',
	)
})
