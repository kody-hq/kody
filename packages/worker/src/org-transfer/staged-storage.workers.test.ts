import { env } from 'cloudflare:workers'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { StorageRunner } from '#worker/storage-runner-object.ts'
import {
	projectedMinimumOrgTransferStorageSteps,
	stageOrgTransferStorage,
	verifyStagedOrgTransferStorage,
} from './stage-storage.ts'
import {
	abortOrgTransferStaging,
	commitOrgTransferStagingStatements,
	markOrgTransferStagingVerified,
	startOrgTransferStaging,
} from './staging-journal.ts'
import {
	cleanupOrgTransferStaging,
	orgTransferCleanupPageSize,
} from './staging-cleanup.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'

async function fixture() {
	const transferId = crypto.randomUUID()
	const from = 'fixture-source'
	const to = 'fixture-target'
	const fingerprint = 'fixture-fingerprint'
	const storageId = `package:${transferId}`
	const input = { transferId, from, to, fingerprint, storageIds: [storageId] }
	const journal = await startOrgTransferStaging(env.APP_DB, input)
	const namespace = env.STORAGE_RUNNER as DurableObjectNamespace<StorageRunner>
	const stub = (owner: string) =>
		namespace.get(namespace.idFromName(JSON.stringify([owner, storageId])))
	const source = stub(from)
	const target = stub(to)
	const hold = (role: 'source' | 'target', expiresAt = journal.expiresAt) => ({
		transferId,
		role,
		expiresAt,
		storageId,
		ownerId: role === 'source' ? from : to,
	})
	return { input, journal, source, target, hold }
}

test('pre-hold SQL row counts detect a lower bound above the workflow budget', async () => {
	const { input, source } = await fixture()
	await runInDurableObject(source, async (_object, state) => {
		state.storage.sql.exec('CREATE TABLE small_rows (id INTEGER PRIMARY KEY)')
		state.storage.sql.exec(
			`WITH RECURSIVE rows(n) AS (
				VALUES (1) UNION ALL SELECT n + 1 FROM rows WHERE n < 320000
			) INSERT INTO small_rows SELECT n FROM rows`,
		)
	})
	expect(
		await projectedMinimumOrgTransferStorageSteps({
			env,
			...input,
			from: ownerIdFromStored(input.from),
			availableSteps: 9996,
		}),
	).toBe(10001)
	expect(await source.countSqlRows()).toEqual({ small_rows: 320000 })
})

test('a lost SQL page response and a lost commit response do not duplicate rows or erase the target', async () => {
	const { input, journal, source, target, hold } = await fixture()
	const { transferId } = input
	const commit = () =>
		env.APP_DB.batch(commitOrgTransferStagingStatements(env.APP_DB, input))
	expect(await startOrgTransferStaging(env.APP_DB, input)).toEqual(journal)
	await expect(
		startOrgTransferStaging(env.APP_DB, {
			...input,
			storageIds: ['different'],
		}),
	).rejects.toThrow('no longer active')
	await source.setValue({ key: 'original', value: 5 })
	await source.holdForOrgTransfer(hold('source'))
	await target.holdForOrgTransfer(hold('target'))
	await runInDurableObject(source, async (runner) => {
		await expect(runner.getValue({ key: 'original' })).rejects.toThrow(
			/storage_moving/,
		)
	})
	await runInDurableObject(target, async (runner) => {
		await expect(runner.listValues({})).rejects.toThrow(/storage_moving/)
	})
	const objects = [
		{
			type: 'table' as const,
			name: 'notes',
			tableName: 'notes',
			sql: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)',
			withoutRowid: false,
		},
	]
	await target.writeOrgTransferPage({
		transferId,
		page: 0,
		next: 'rows',
		payload: { kind: 'schema', phase: 'tables', objects },
	})
	const page = {
		transferId,
		page: 1,
		next: 'finish',
		payload: {
			kind: 'sql' as const,
			table: 'notes',
			columns: ['id', 'body'],
			rows: [[1, 'entry']],
			rowids: [1],
		},
	}
	const cursor = await target.writeOrgTransferPage(page)
	await Promise.all([evictDurableObject(source), evictDurableObject(target)])
	await runInDurableObject(source, async (runner) => {
		await expect(runner.getValue({ key: 'original' })).rejects.toThrow(
			/storage_moving/,
		)
	})
	await runInDurableObject(target, async (runner) => {
		await expect(runner.listValues({})).rejects.toThrow(/storage_moving/)
	})
	expect(await target.writeOrgTransferPage(page)).toEqual(cursor)
	expect(await target.holdForOrgTransfer(hold('target'))).toEqual(cursor)
	const finish = {
		transferId,
		page: 2,
		next: null,
		payload: { kind: 'schema', phase: 'finish', objects } as const,
	}
	const finished = await target.writeOrgTransferPage(finish)
	expect(await target.writeOrgTransferPage(finish)).toEqual(finished)
	await expect(commit()).rejects.toThrow(/malformed JSON/)
	await markOrgTransferStagingVerified(env.APP_DB, input)
	await commit()
	expect(await abortOrgTransferStaging(env.APP_DB, transferId)).toBe(false)
	expect(await target.finishOrgTransferHold({ transferId })).toBe(true)
	expect(await target.finishOrgTransferHold({ transferId })).toBe(true)
	expect(await target.sqlQuery({ query: 'SELECT * FROM notes' })).toMatchObject(
		{
			rows: [{ id: 1, body: 'entry' }],
		},
	)
	expect(await source.finishOrgTransferHold({ transferId })).toBe(true)
})

test('promotes a view even when storage has no SQL tables', async () => {
	const { input, journal, source, target } = await fixture()
	await runInDurableObject(source, (_runner, state) => {
		state.storage.sql.exec('CREATE VIEW answer AS SELECT 42 AS value')
	})
	const bucket = {
		...input,
		env,
		from: ownerIdFromStored(input.from),
		to: ownerIdFromStored(input.to),
		expiresAt: journal.expiresAt,
	}
	await stageOrgTransferStorage({
		...bucket,
		checkpoint: (_label, work) => work(),
	})
	await verifyStagedOrgTransferStorage(bucket)
	await runInDurableObject(target, (_runner, state) => {
		expect(state.storage.sql.exec('SELECT value FROM answer').one()).toEqual({
			value: 42,
		})
	})
})

test('promotes child-before-parent and cyclic SQL rows across pages, including empty tables', async () => {
	const { input, journal, source, target } = await fixture()
	await runInDurableObject(source, (_runner, state) => {
		const sql = state.storage.sql
		sql.exec(
			'CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id REFERENCES parent(id))',
		)
		sql.exec('CREATE TABLE parent (id INTEGER PRIMARY KEY)')
		sql.exec(
			'CREATE TABLE cycle (id INTEGER PRIMARY KEY, peer_id REFERENCES cycle(id))',
		)
		sql.exec(
			'CREATE TABLE KODY_SQL_TRANSFER_0_CATALOG (id INTEGER PRIMARY KEY)',
		)
		sql.exec('INSERT INTO parent VALUES (1)')
		sql.exec('INSERT INTO child VALUES (1, 1), (2, 1), (3, 1), (4, 1), (5, 1)')
		sql.exec(
			'INSERT INTO cycle VALUES (1, 5), (2, NULL), (3, NULL), (4, NULL), (5, 1)',
		)
	})
	const bucket = {
		...input,
		env,
		from: ownerIdFromStored(input.from),
		to: ownerIdFromStored(input.to),
		expiresAt: journal.expiresAt,
	}
	await stageOrgTransferStorage({
		...bucket,
		checkpoint: async (_name, work) => {
			const cursor = await work()
			await evictDurableObject(target)
			return cursor
		},
	})
	expect(await verifyStagedOrgTransferStorage(bucket)).toEqual([
		{
			storageId: input.storageIds[0],
			kvEntries: 0,
			sqlRows: {
				child: 5,
				cycle: 5,
				KODY_SQL_TRANSFER_0_CATALOG: 0,
				parent: 1,
			},
		},
	])
})

test('a foreign key violation rolls back finish and abort clears only the target staging SQL', async () => {
	const { input, source, target, hold } = await fixture()
	const { transferId } = input
	await runInDurableObject(source, (_runner, state) => {
		const sql = state.storage.sql
		sql.exec('CREATE TABLE parent (id INTEGER PRIMARY KEY)')
		sql.exec(
			'CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id REFERENCES parent(id))',
		)
		sql.exec('INSERT INTO parent VALUES (1)')
		sql.exec('INSERT INTO child VALUES (1, 1)')
	})
	await source.holdForOrgTransfer(hold('source'))
	await target.holdForOrgTransfer(hold('target'))
	const schema = await source.readOrgTransferPage({
		transferId,
		request: { kind: 'schema' },
	})
	if (schema.kind !== 'schema') throw new Error('Expected SQL schema.')
	await target.writeOrgTransferPage({
		transferId,
		page: 0,
		next: 'child',
		payload: { ...schema, phase: 'tables' },
	})
	await target.writeOrgTransferPage({
		transferId,
		page: 1,
		next: 'parent',
		payload: {
			kind: 'sql',
			table: 'child',
			columns: ['id', 'parent_id'],
			rows: [[1, 999]],
			rowids: [1],
		},
	})
	const cursor = await target.writeOrgTransferPage({
		transferId,
		page: 2,
		next: 'finish',
		payload: {
			kind: 'sql',
			table: 'parent',
			columns: ['id'],
			rows: [[1]],
			rowids: [1],
		},
	})
	const sqlTables = () =>
		runInDurableObject(target, (_runner, state) =>
			state.storage.sql
				.exec(
					"SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB '_cf_*' ORDER BY name",
				)
				.toArray(),
		)
	const stagedTables = await sqlTables()
	expect(stagedTables).toHaveLength(3)
	const finish = {
		transferId,
		page: 3,
		next: null,
		payload: { ...schema, phase: 'finish' } as const,
	}
	const expectFinishFailure = () =>
		runInDurableObject(target, async (runner) => {
			await expect(runner.writeOrgTransferPage(finish)).rejects.toThrow(
				'Storage SQL foreign key check failed: child references parent.',
			)
		})
	await expectFinishFailure()
	await evictDurableObject(target)
	expect(
		await target.verifyOrgTransferHold({ transferId, role: 'target' }),
	).toEqual(cursor)
	expect(await sqlTables()).toEqual(stagedTables)
	await expectFinishFailure()
	const holdKey = '\norg-transfer-hold\n'
	const bookmarkHold = await runInDurableObject(target, (_runner, state) =>
		state.storage.get(holdKey),
	)
	expect(bookmarkHold).toBeDefined()
	await cleanupOrgTransferStaging({
		env,
		transferId,
		now: Date.now(),
		abort: true,
	})
	expect(await sqlTables()).toEqual([])
	expect(await target.isEmptyForTransfer()).toBe(true)
	expect(await source.countSqlRows()).toEqual({ child: 1, parent: 1 })
	expect(
		await source.sqlQuery({ query: 'SELECT parent_id FROM child' }),
	).toMatchObject({ rows: [{ parent_id: 1 }] })
	await runInDurableObject(target, async (_runner, state) => {
		await state.storage.put(holdKey, bookmarkHold)
		for (const { sql } of stagedTables) state.storage.sql.exec(String(sql))
		state.storage.sql.exec('CREATE TABLE restored (id INTEGER PRIMARY KEY)')
		state.storage.sql.exec('INSERT INTO restored VALUES (42)')
	})
	await evictDurableObject(target)
	expect(await target.finishOrgTransferHold({ transferId })).toBe(true)
	expect(await target.countSqlRows()).toEqual({ restored: 1 })
})

test('stages and verifies 26 representative storage buckets inside the freeze window', async () => {
	const transferId = crypto.randomUUID()
	const from = ownerIdFromStored('fixture-timing-source')
	const to = ownerIdFromStored('fixture-timing-target')
	const storageIds = Array.from(
		{ length: 26 },
		(_, index) => `package:${transferId}:${index}`,
	)
	const namespace = env.STORAGE_RUNNER as DurableObjectNamespace<StorageRunner>
	const stub = (owner: string, id: string) =>
		namespace.get(namespace.idFromName(JSON.stringify([owner, id])))
	const value = 'x'.repeat(64 * 1024)
	for (const id of storageIds) {
		const source = stub(from, id)
		await source.setValue({ key: 'fixture', value })
		await source.sqlQuery({
			query: 'CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)',
			writable: true,
		})
		await source.sqlQuery({
			query: 'INSERT INTO notes VALUES (1, ?), (2, ?), (3, ?), (4, ?), (5, ?)',
			params: [value, value, value, value, value],
			writable: true,
		})
	}
	const manifest = {
		transferId,
		from,
		to,
		fingerprint: 'timing-fixture',
		storageIds,
	}
	const startedAt = performance.now()
	const { expiresAt } = await startOrgTransferStaging(env.APP_DB, manifest)
	let steps = 0
	let maxCheckpointBytes = 0
	await stageOrgTransferStorage({
		...manifest,
		env,
		expiresAt,
		checkpoint: async (_name, work) => {
			steps++
			const cursor = await work()
			maxCheckpointBytes = Math.max(
				maxCheckpointBytes,
				new TextEncoder().encode(JSON.stringify(cursor)).byteLength,
			)
			return cursor
		},
	})
	const stagedAt = performance.now()
	expect(await verifyStagedOrgTransferStorage({ ...manifest, env })).toEqual(
		storageIds.map((storageId) => ({
			storageId,
			kvEntries: 1,
			sqlRows: { notes: 5 },
		})),
	)
	const verifiedAt = performance.now()
	await markOrgTransferStagingVerified(env.APP_DB, manifest)
	await env.APP_DB.batch(
		commitOrgTransferStagingStatements(env.APP_DB, manifest),
	)
	const elapsedMs = performance.now() - startedAt
	expect(steps).toBe(52)
	expect(maxCheckpointBytes).toBeLessThan(1024 * 1024)
	expect(elapsedMs).toBeLessThan(5 * 60_000)
	console.info('26-bucket transfer timing', {
		stageMs: Math.round(stagedAt - startedAt),
		verifyMs: Math.round(verifiedAt - stagedAt),
		elapsedMs: Math.round(elapsedMs),
		steps,
		maxCheckpointBytes,
	})
}, 60_000)

test('expired storage holds abort without exposing staged target data', async () => {
	const { input, source, target, hold } = await fixture()
	const { transferId } = input
	await source.setValue({ key: 'original', value: 5 })
	await source.holdForOrgTransfer(hold('source'))
	await target.holdForOrgTransfer(hold('target'))
	await target.writeOrgTransferPage({
		transferId,
		page: 0,
		next: null,
		payload: { kind: 'kv', entries: [{ key: 'staged', value: 5 }] },
	})
	await markOrgTransferStagingVerified(env.APP_DB, input)
	const expiredAt = Date.now() - 1
	await env.APP_DB.prepare(
		'UPDATE org_transfer_staging SET expires_at_ms = ? WHERE transfer_id = ?',
	)
		.bind(expiredAt, transferId)
		.run()
	const holdKey = '\norg-transfer-hold\n'
	for (const runner of [source, target]) {
		await runInDurableObject(runner, async (_object, state) => {
			const current = await state.storage.get<Record<string, unknown>>(holdKey)
			expect(current).toBeDefined()
			await state.storage.put(holdKey, { ...current, expiresAt: expiredAt })
		})
	}
	await expect(
		env.APP_DB.batch(commitOrgTransferStagingStatements(env.APP_DB, input)),
	).rejects.toThrow(/malformed JSON/)
	expect(await source.listValues({})).toMatchObject({
		entries: [{ key: 'original', value: 5 }],
	})
	expect(await target.listValues({})).toMatchObject({ entries: [] })
	expect(await source.finishOrgTransferHold({ transferId })).toBe(true)
	expect(await target.finishOrgTransferHold({ transferId })).toBe(true)
})

test('abort cleanup resumes after a failed artifact delete and leaves canonical payloads alone', async () => {
	const { input, journal, source, target, hold } = await fixture()
	const { transferId } = input
	const key = 'fixture-transfer-cleanup'
	const stagedKey = transferArtifactKey(key, transferId)
	const healthyKey = transferArtifactKey('healthy', transferId)
	await source.setValue({ key: 'data', value: 5 })
	await source.holdForOrgTransfer(hold('source'))
	await target.holdForOrgTransfer(hold('target'))
	await target.writeOrgTransferPage({
		transferId,
		page: 0,
		next: null,
		payload: { kind: 'kv', entries: [{ key: 'data', value: 5 }] },
	})
	const values = new Map([
		[key, 'canonical'],
		[stagedKey, 'staged'],
		[healthyKey, 'healthy'],
	])
	let fail = true
	const cleanupEnv = {
		...env,
		BUNDLE_ARTIFACTS_KV: {
			async delete(name: string) {
				if (fail && name === stagedKey)
					throw new Error('Fixture deletion failed')
				values.delete(name)
			},
		} as unknown as KVNamespace,
	}
	for (const artifactKey of [stagedKey, healthyKey])
		await env.APP_DB.prepare(
			"INSERT INTO org_transfer_staged_resources (transfer_id, kind, resource_key) VALUES (?, 'artifact', ?)",
		)
			.bind(transferId, artifactKey)
			.run()
	const cleanup = () =>
		cleanupOrgTransferStaging({
			env: cleanupEnv,
			transferId,
			now: journal.expiresAt + 3 * 60_000,
			abort: true,
		})
	await expect(cleanup()).rejects.toThrow('Fixture deletion failed')
	expect(await source.getValue({ key: 'data' })).toEqual({
		key: 'data',
		value: 5,
	})
	expect(await target.listValues({})).toMatchObject({ entries: [] })
	expect(values.has(stagedKey)).toBe(true)
	expect(values.has(healthyKey)).toBe(false)
	fail = false
	await cleanup()
	await cleanup()
	expect([...values]).toEqual([[key, 'canonical']])
	expect(
		await env.APP_DB.prepare(
			'SELECT state, cleaned_at_ms FROM org_transfer_staging WHERE transfer_id = ?',
		)
			.bind(transferId)
			.first(),
	).toEqual({
		state: 'aborted',
		cleaned_at_ms: journal.expiresAt + 3 * 60_000,
	})
})

test('storage page checkpoints resume through KV, multiple SQL pages, and finish schema', async () => {
	const { input, journal, source, target } = await fixture()
	const { transferId } = input
	const bucket = {
		env,
		transferId,
		from: ownerIdFromStored(input.from),
		to: ownerIdFromStored(input.to),
		storageIds: input.storageIds,
		expiresAt: journal.expiresAt,
	}
	await source.setValue({ key: 'original', value: { nested: [5] } })
	await source.setValue({
		key: 'error',
		value: new TypeError('stored failure'),
	})
	await source.setValue({
		key: 'buffer',
		value: new Uint8Array([1, 2, 3]).buffer,
	})
	for (const key of ['map-a', 'map-b'])
		await source.setValue({
			key,
			value: new Map([['binary', new ArrayBuffer(1100 * 1024)]]),
		})
	await source.sqlQuery({
		query:
			'CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, doubled INTEGER GENERATED ALWAYS AS (id * 2) STORED)',
		writable: true,
	})
	await source.sqlQuery({
		query:
			'WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id + 1 FROM ids WHERE id < 49) INSERT INTO notes (id) SELECT id FROM ids',
		writable: true,
	})
	await source.sqlQuery({
		query: 'INSERT INTO notes (id) VALUES (100)',
		writable: true,
	})
	await source.sqlQuery({
		query: 'DELETE FROM notes WHERE id = 100',
		writable: true,
	})
	await source.sqlQuery({
		query: 'CREATE VIEW note_view AS SELECT id, doubled FROM notes',
		writable: true,
	})
	const checkpoints: Array<string> = []
	await stageOrgTransferStorage({
		...bucket,
		checkpoint: async (name, work) => {
			checkpoints.push(name)
			const result = await work()
			expect(await work()).toEqual(result)
			return result
		},
	})
	expect(checkpoints).toEqual([
		'Stage storage bucket 1 hold',
		'Stage storage bucket 1 page 1',
		'Stage storage bucket 1 page 9',
		'Stage storage bucket 1 page 17',
	])
	expect(await verifyStagedOrgTransferStorage(bucket)).toEqual([
		{ storageId: input.storageIds[0], kvEntries: 5, sqlRows: { notes: 49 } },
	])
	await runInDurableObject(target, async (_runner, state) => {
		await state.storage.put('original', { nested: [6] })
	})
	await expect(verifyStagedOrgTransferStorage(bucket)).rejects.toThrow(
		'Staged storage did not match the source',
	)
	await runInDurableObject(target, async (_runner, state) => {
		await state.storage.put('original', { nested: [5] })
		state.storage.sql.exec('UPDATE notes SET id = 50 WHERE id = 49')
	})
	await expect(verifyStagedOrgTransferStorage(bucket)).rejects.toThrow(
		'Staged storage did not match the source',
	)
	await runInDurableObject(target, (_runner, state) => {
		state.storage.sql.exec('UPDATE notes SET id = 49 WHERE id = 50')
	})
	await verifyStagedOrgTransferStorage(bucket)
	await markOrgTransferStagingVerified(env.APP_DB, input)
	await env.APP_DB.batch(commitOrgTransferStagingStatements(env.APP_DB, input))
	await target.finishOrgTransferHold({ transferId })
	expect(await target.getValue({ key: 'original' })).toEqual({
		key: 'original',
		value: { nested: [5] },
	})
	expect(
		await target.sqlQuery({ query: 'SELECT id FROM note_view ORDER BY id' }),
	).toMatchObject({
		rows: Array.from({ length: 49 }, (_, index) => ({ id: index + 1 })),
	})
	expect(
		await target.sqlQuery({
			query: 'INSERT INTO notes DEFAULT VALUES RETURNING id, doubled',
			writable: true,
		}),
	).toMatchObject({ rows: [{ id: 101, doubled: 202 }] })
})

test('a delayed write cannot repopulate a moved source, including after eviction and an aborted move back', async () => {
	const { input, source, hold } = await fixture()
	await source.setValue({ key: 'original', value: 'before' })
	await source.holdForOrgTransfer(hold('source'))
	await markOrgTransferStagingVerified(env.APP_DB, input)
	await env.APP_DB.batch(commitOrgTransferStagingStatements(env.APP_DB, input))
	await cleanupOrgTransferStaging({
		env,
		transferId: input.transferId,
		now: Date.now(),
	})
	await evictDurableObject(source)
	const stale = async () => await source.setValue({ key: 'stale', value: 1 })
	await expect(stale()).rejects.toThrow(/storage_moving/)
	expect(await source.listValues({})).toMatchObject({ entries: [] })
	expect(await source.isEmptyForTransfer()).toBe(true)
	expect(await source.countKvEntriesForTransfer()).toBe(0)
	expect(await source.exportStorage({ maxBytes: 1024 })).toMatchObject({
		entries: [],
	})
	for (const decision of ['abort', 'commit']) {
		const back = {
			...input,
			transferId: crypto.randomUUID(),
			from: input.to,
			to: input.from,
		}
		const { expiresAt } = await startOrgTransferStaging(env.APP_DB, back)
		expect(
			await source.holdForOrgTransfer({
				...hold('target', expiresAt),
				transferId: back.transferId,
				ownerId: back.to,
			}),
		).toMatchObject({ page: 0 })
		if (decision === 'abort') {
			await abortOrgTransferStaging(env.APP_DB, back.transferId)
			await cleanupOrgTransferStaging({
				env,
				transferId: back.transferId,
				now: Date.now(),
			})
			await evictDurableObject(source)
			await expect(stale()).rejects.toThrow(/storage_moving/)
		} else {
			await markOrgTransferStagingVerified(env.APP_DB, back)
			await env.APP_DB.batch(
				commitOrgTransferStagingStatements(env.APP_DB, back),
			)
			await cleanupOrgTransferStaging({
				env,
				transferId: back.transferId,
				now: Date.now(),
			})
			await source.setValue({ key: 'current', value: 2 })
			expect(await source.getValue({ key: 'current' })).toMatchObject({
				value: 2,
			})
		}
	}
})

test('the source write fence starts at cleanup and expires without another transfer', async () => {
	const { input, source, hold } = await fixture()
	await source.holdForOrgTransfer(hold('source'))
	await markOrgTransferStagingVerified(env.APP_DB, input)
	await env.APP_DB.batch(commitOrgTransferStagingStatements(env.APP_DB, input))
	const beforeCleanup = Date.now()
	await cleanupOrgTransferStaging({
		env,
		transferId: input.transferId,
		now: beforeCleanup,
	})
	const holdKey = '\norg-transfer-hold\n'
	const fence = await runInDurableObject(source, (_object, state) =>
		state.storage.get<{ retiredUntil: number; expiresAt: number }>(holdKey),
	)
	expect(fence?.expiresAt).toBe(hold('source').expiresAt)
	expect(fence?.retiredUntil).toBeGreaterThanOrEqual(beforeCleanup + 5 * 60_000)
	expect(fence).not.toHaveProperty('cursor')
	expect(await source.listValues({ pageSize: 1_000 })).toMatchObject({
		entries: [],
		truncated: false,
	})
	await runInDurableObject(source, async (_object, state) => {
		await state.storage.put(holdKey, { ...fence, retiredUntil: Date.now() - 1 })
	})
	await evictDurableObject(source)
	await source.setValue({ key: 'fresh', value: 'new' })
	expect(await source.getValue({ key: 'fresh' })).toMatchObject({
		value: 'new',
	})
	expect(
		await runInDurableObject(source, (_object, state) =>
			state.storage.get(holdKey),
		),
	).toBeUndefined()
})

test('a restored terminal hold is removed without deleting restored user data', async () => {
	const { input, source, hold } = await fixture()
	const { transferId } = input
	await source.holdForOrgTransfer(hold('source'))
	const holdKey = '\norg-transfer-hold\n'
	const bookmarkHold = await runInDurableObject(source, (_object, state) =>
		state.storage.get(holdKey),
	)
	expect(bookmarkHold).toBeDefined()
	await markOrgTransferStagingVerified(env.APP_DB, input)
	await env.APP_DB.batch(commitOrgTransferStagingStatements(env.APP_DB, input))
	await cleanupOrgTransferStaging({ env, transferId, now: Date.now() })
	await runInDurableObject(source, async (_object, state) => {
		await state.storage.put(holdKey, bookmarkHold)
		await state.storage.put('restored', 42)
	})
	await evictDurableObject(source)
	expect(await source.getValue({ key: 'restored' })).toMatchObject({
		value: 42,
	})
})

test('committed storage cleanup releases a second page of destination holds', async () => {
	const from = ownerIdFromStored('cleanup-from')
	const to = ownerIdFromStored('cleanup-to')
	const transferId = crypto.randomUUID()
	const storageIds = Array.from(
		{ length: 33 },
		(_, index) => `package:${transferId}:${index}`,
	)
	const manifest = {
		from,
		to,
		transferId,
		storageIds,
		fingerprint: 'paged-cleanup',
	}
	const { expiresAt } = await startOrgTransferStaging(env.APP_DB, manifest)
	const namespace = env.STORAGE_RUNNER as DurableObjectNamespace<StorageRunner>
	const targets = await Promise.all(
		storageIds.map(async (storageId) => {
			const stub = namespace.getByName(JSON.stringify([to, storageId]))
			await stub.holdForOrgTransfer({
				transferId,
				storageId,
				expiresAt,
				role: 'target',
				ownerId: to,
			})
			return stub
		}),
	)
	await markOrgTransferStagingVerified(env.APP_DB, manifest)
	await env.APP_DB.batch(
		commitOrgTransferStagingStatements(env.APP_DB, manifest),
	)
	for (
		let index = 0;
		index < storageIds.length;
		index += orgTransferCleanupPageSize
	)
		await cleanupOrgTransferStaging({
			env,
			transferId,
			now: Date.now(),
			storageIds: storageIds.slice(index, index + orgTransferCleanupPageSize),
		})
	for (const stub of targets)
		expect(await stub.listValues({})).toMatchObject({ entries: [] })
})

test('staging reports the nonempty target bucket without changing it', async () => {
	const { input, journal, target } = await fixture()
	await target.setValue({ key: 'user-data', value: 42 })
	await expect(
		stageOrgTransferStorage({
			...input,
			env,
			from: ownerIdFromStored(input.from),
			to: ownerIdFromStored(input.to),
			expiresAt: journal.expiresAt,
			checkpoint: (_label, work) => work(),
		}),
	).rejects.toMatchObject({ storageId: input.storageIds[0] })
	await cleanupOrgTransferStaging({
		env,
		transferId: input.transferId,
		now: Date.now(),
		abort: true,
	})
	expect(await target.getValue({ key: 'user-data' })).toMatchObject({
		value: 42,
	})
})
