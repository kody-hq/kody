import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { ensureUserStorageBucketsTestSchema } from '#worker/storage-buckets/test-schema.ts'
import {
	storageRunnerRpc,
	storageRunnerTransferStub,
	type StorageRunnerTransferStub,
} from '#worker/storage-runner.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { ensureUsageRollupsTestSchema } from '#worker/usage/test-schema.ts'
import type { StorageRunner } from '#worker/storage-runner-object.ts'
import { storageRunnerDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import {
	clearOwnerStorage,
	copyOwnerStorage,
	isOwnerStorageEmpty,
	OrgTransferStorageNotEmptyError,
} from './storage-copy.ts'

async function storageCopyFixture() {
	silenceIncidentalRuntimeWarnings()
	await ensureUsageRollupsTestSchema(env.APP_DB)
	await ensureUserStorageBucketsTestSchema(env.APP_DB)
	resetIsolateState()
	const fromUserId = ownerIdFromStored(`org-from-${crypto.randomUUID()}`)
	const toUserId = ownerIdFromStored(`org-to-${crypto.randomUUID()}`)
	const storageId = `package:${crypto.randomUUID()}`
	return { env, fromUserId, toUserId, storageId }
}

async function seedSource() {
	const { fromUserId, toUserId, storageId } = await storageCopyFixture()
	const source = storageRunnerRpc({ env, userId: fromUserId, storageId })
	for (let index = 0; index < 205; index += 1) {
		await source.setValue({ key: `key-${index}`, value: { index } })
	}
	await source.sqlQuery({
		query:
			'create table notes (id integer primary key, body text not null, updated integer not null default 0)',
		writable: true,
	})
	await source.sqlQuery({
		query: 'create index notes_body on notes (body)',
		writable: true,
	})
	await source.sqlQuery({
		query:
			'create trigger notes_touch after insert on notes begin update notes set updated = updated + 1 where id = new.id; end',
		writable: true,
	})
	for (let index = 0; index < 3; index += 1) {
		await source.sqlQuery({
			query: 'insert into notes (body) values (?)',
			params: [`note ${index}`],
			writable: true,
		})
	}
	return { fromUserId, toUserId, storageId }
}

test('copyOwnerStorage copies KV pages and SQL tables and verifies counts', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	const result = await copyOwnerStorage({
		env,
		fromUserId,
		toUserId,
		storageId,
	})
	expect(result).toEqual({
		storageId,
		kvEntries: 205,
		sqlRows: { notes: 3 },
	})
	const target = storageRunnerRpc({ env, userId: toUserId, storageId })
	await expect(target.getValue({ key: 'key-204' })).resolves.toEqual({
		key: 'key-204',
		value: { index: 204 },
	})
	// Rows copy as stored: the trigger is replayed after the rows, so it did
	// not fire again during the copy.
	await expect(
		target.sqlQuery({ query: 'select body, updated from notes order by id' }),
	).resolves.toMatchObject({
		rows: [
			{ body: 'note 0', updated: 1 },
			{ body: 'note 1', updated: 1 },
			{ body: 'note 2', updated: 1 },
		],
	})
	await target.sqlQuery({
		query: 'insert into notes (body) values (?)',
		params: ['after copy'],
		writable: true,
	})
	await expect(
		target.sqlQuery({
			query: `select updated from notes where body = 'after copy'`,
		}),
	).resolves.toMatchObject({ rows: [{ updated: 1 }] })
})

test('copyOwnerStorage keeps structured-clone values that JSON would flatten', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	const when = new Date('2026-01-02T03:04:05.000Z')
	await storageRunnerTransferStub({
		env,
		userId: fromUserId,
		storageId,
	}).importStorageValues({
		replacePage: 'continue',
		entries: [
			{ key: 'when', value: when },
			{ key: 'tags', value: new Map([['a', 1]]) },
			{ key: 'bytes', value: new Uint8Array([1, 2, 3]) },
		],
	})
	await copyOwnerStorage({ env, fromUserId, toUserId, storageId })
	const target = storageRunnerRpc({ env, userId: toUserId, storageId })
	const copiedWhen = (await target.getValue({ key: 'when' })).value
	expect(copiedWhen).toBeInstanceOf(Date)
	expect((copiedWhen as Date).toISOString()).toBe(when.toISOString())
	expect((await target.getValue({ key: 'tags' })).value).toEqual(
		new Map([['a', 1]]),
	)
	expect((await target.getValue({ key: 'bytes' })).value).toEqual(
		new Uint8Array([1, 2, 3]),
	)
})

test('copyOwnerStorage restores paged FK cycles, self-references, and dependent rows', async () => {
	const input = await storageCopyFixture()
	const { storageId, fromUserId, toUserId } = input
	const source = storageRunnerRpc({ env, userId: fromUserId, storageId })
	for (const query of [
		'CREATE TABLE a_child (id INTEGER PRIMARY KEY, code TEXT REFERENCES z_parent(code))',
		'CREATE TABLE b_cycle (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES z_parent(id))',
		`CREATE TABLE z_parent (
		 id INTEGER PRIMARY KEY, code TEXT NOT NULL, cycle_id INTEGER REFERENCES b_cycle(id),
		 previous_id INTEGER REFERENCES z_parent(id)
		)`,
		'CREATE UNIQUE INDEX z_parent_code ON z_parent(code)',
		`WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 10)
		 INSERT INTO z_parent (id, code) SELECT i, 'code-' || i FROM n`,
		'INSERT INTO b_cycle SELECT id, id FROM z_parent',
		'UPDATE z_parent SET cycle_id = id, previous_id = NULLIF(id - 1, 0)',
		'INSERT INTO a_child SELECT id, code FROM z_parent',
	]) {
		expect(await source.sqlQuery({ query, writable: true })).not.toHaveProperty(
			'storageError',
		)
	}

	await expect(copyOwnerStorage(input)).resolves.toMatchObject({
		sqlRows: { a_child: 10, b_cycle: 10, z_parent: 10 },
	})
	const target = storageRunnerRpc({ env, userId: toUserId, storageId })
	await expect(
		target.sqlQuery({
			query: `SELECT p.id, p.cycle_id, b.parent_id, a.code, previous.code AS previous_code
			 FROM z_parent p JOIN b_cycle b ON b.id = p.cycle_id
			 JOIN a_child a ON a.code = p.code
			 JOIN z_parent previous ON previous.id = p.previous_id WHERE p.id = 9`,
		}),
	).resolves.toMatchObject({
		rows: [
			{
				id: 9,
				cycle_id: 9,
				parent_id: 9,
				code: 'code-9',
				previous_code: 'code-8',
			},
		],
	})
	await expect(
		target.sqlQuery({
			query: "INSERT INTO a_child VALUES (11, 'missing')",
			writable: true,
		}),
	).rejects.toThrow('FOREIGN KEY')
})

test('copyOwnerStorage copies a table named pragma_foreign_key_check', async () => {
	const input = await storageCopyFixture()
	const { storageId, fromUserId, toUserId } = input
	const source = storageRunnerRpc({ env, userId: fromUserId, storageId })
	for (const query of [
		'CREATE TABLE pragma_foreign_key_check (id INTEGER PRIMARY KEY, payload TEXT)',
		"INSERT INTO pragma_foreign_key_check VALUES (1, 'ok')",
	]) {
		expect(await source.sqlQuery({ query, writable: true })).not.toHaveProperty(
			'storageError',
		)
	}

	await expect(copyOwnerStorage(input)).resolves.toMatchObject({
		sqlRows: { pragma_foreign_key_check: 1 },
	})
	const target = storageRunnerRpc({ env, userId: toUserId, storageId })
	await expect(
		target.sqlQuery({
			query: 'SELECT id, payload FROM pragma_foreign_key_check',
		}),
	).resolves.toMatchObject({ rows: [{ id: 1, payload: 'ok' }] })
})

test('copyOwnerStorage refuses invalid foreign keys before promoting staged SQL', async () => {
	const input = await storageCopyFixture()
	const { storageId, fromUserId, toUserId } = input
	const namespace = env.STORAGE_RUNNER as DurableObjectNamespace<StorageRunner>
	const source = namespace.get(
		namespace.idFromName(storageRunnerDurableObjectName(fromUserId, storageId)),
	)
	await runInDurableObject(source, (_, state) => {
		state.storage.transactionSync(() => {
			const sql = state.storage.sql
			sql.exec('CREATE TABLE parent (id INTEGER PRIMARY KEY)')
			sql.exec('CREATE TABLE child (parent_id INTEGER REFERENCES parent(id))')
			sql.exec('PRAGMA defer_foreign_keys = ON')
			sql.exec('INSERT INTO child VALUES (123)')
			sql.exec('PRAGMA defer_foreign_keys = OFF')
		})
	})

	await expect(copyOwnerStorage(input)).rejects.toThrow(
		'Storage SQL foreign key check failed: child references parent.',
	)
	const target = storageRunnerTransferStub({ env, userId: toUserId, storageId })
	expect((await target.exportSqlSchema()).map(({ name }) => name)).toEqual([
		expect.stringMatching(/^kody_sql_transfer_/),
	])
	await expect(
		storageRunnerTransferStub({
			env,
			userId: fromUserId,
			storageId,
		}).countSqlRows(),
	).resolves.toEqual({ child: 1, parent: 0 })
})

test('copyOwnerStorage refuses a target that already holds data', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	await storageRunnerRpc({ env, userId: toUserId, storageId }).setValue({
		key: 'existing',
		value: true,
	})
	const copy = copyOwnerStorage({ env, fromUserId, toUserId, storageId })
	await expect(copy).rejects.toThrow(
		`Target storage ${storageId} is not empty.`,
	)
	await expect(copy).rejects.toBeInstanceOf(OrgTransferStorageNotEmptyError)
	await expect(
		storageRunnerRpc({ env, userId: toUserId, storageId }).getValue({
			key: 'existing',
		}),
	).resolves.toMatchObject({ value: true })
})

test('clearOwnerStorage empties the copy so a retry can start over', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	await copyOwnerStorage({ env, fromUserId, toUserId, storageId })
	await clearOwnerStorage({ env, userId: toUserId, storageId })
	await expect(
		copyOwnerStorage({ env, fromUserId, toUserId, storageId }),
	).resolves.toMatchObject({ kvEntries: 205 })
})

test('the transfer emptiness probe detects a SQL-only store with no rows', async () => {
	await ensureUserStorageBucketsTestSchema(env.APP_DB)
	await ensureUsageRollupsTestSchema(env.APP_DB)
	const userId = ownerIdFromStored(`org-${crypto.randomUUID()}`)
	const storageId = `package:${crypto.randomUUID()}`
	const input = { env, userId, storageId }
	await expect(isOwnerStorageEmpty(input)).resolves.toBe(true)
	await storageRunnerRpc(input).sqlQuery({
		query: 'create table notes (id integer primary key)',
		writable: true,
	})
	await expect(isOwnerStorageEmpty(input)).resolves.toBe(false)
})

test('copyOwnerStorage keeps user columns, row identity, sequences, and generated values', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	const source = storageRunnerRpc({ env, userId: fromUserId, storageId })
	const write = (query: string) => source.sqlQuery({ query, writable: true })
	await write('create table legacy (__kody_rowid integer, body text)')
	await write(`insert into legacy values (42, 'a'), (7, 'b')`)
	await write('create table dup (ROWID integer, body text)')
	for (let index = 0; index < 9; index += 1) {
		await write(`insert into dup values (1, 'row ${index}')`)
	}
	await write(
		'create table events (id integer primary key autoincrement, base integer, doubled integer generated always as (base * 2) stored, label text generated always as (base || "!") virtual)',
	)
	await write('insert into events (base) values (1), (2), (null)')
	await write('delete from events where id = 3')

	await expect(
		copyOwnerStorage({ env, fromUserId, toUserId, storageId }),
	).resolves.toMatchObject({ sqlRows: { dup: 9, events: 2, legacy: 2 } })

	const target = storageRunnerRpc({ env, userId: toUserId, storageId })
	const dump = async (
		runner: typeof source,
		table: string,
	): Promise<Array<unknown>> =>
		(
			await runner.sqlQuery({
				query: `select _rowid_ as rid, * from ${table} order by 1`,
			})
		).rows
	for (const table of ['legacy', 'dup', 'events']) {
		expect(await dump(target, table)).toEqual(await dump(source, table))
	}
	expect(await dump(target, 'legacy')).toEqual([
		{ rid: 1, __kody_rowid: 42, body: 'a' },
		{ rid: 2, __kody_rowid: 7, body: 'b' },
	])
	await target.sqlQuery({
		query: 'insert into events (base) values (5)',
		writable: true,
	})
	await expect(
		target.sqlQuery({ query: 'select id, doubled from events where base = 5' }),
	).resolves.toMatchObject({ rows: [{ id: 4, doubled: 10 }] })
})

function overrideStorageRunnerMethod(
	targetId: DurableObjectId,
	method: string,
	override: (
		stub: StorageRunnerTransferStub,
		payload: never,
	) => Promise<unknown>,
) {
	return {
		idFromName: (name: string) => env.STORAGE_RUNNER.idFromName(name),
		get: (id: DurableObjectId) => {
			const stub = env.STORAGE_RUNNER.get(id)
			if (!id.equals(targetId)) return stub
			const transfer = stub as unknown as StorageRunnerTransferStub
			return new Proxy(stub, {
				get(stubTarget, property) {
					if (property === method) {
						return (payload: never) => override(transfer, payload)
					}
					if (typeof property !== 'string' || property === 'then') {
						return undefined
					}
					return (...args: Array<unknown>) =>
						(
							stubTarget as unknown as Record<
								string,
								(...args: Array<unknown>) => unknown
							>
						)[property]!(...args)
				},
			})
		},
	} as unknown as typeof env.STORAGE_RUNNER
}

test('copyOwnerStorage fails when the target drops copied rowids', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	const targetId = env.STORAGE_RUNNER.idFromName(
		storageRunnerDurableObjectName(toUserId, storageId),
	)
	const olderTarget = overrideStorageRunnerMethod(
		targetId,
		'stageSqlRows',
		async (
			stub,
			payload: Parameters<StorageRunnerTransferStub['stageSqlRows']>[0],
		) => {
			await stub.stageSqlRows({ ...payload, rowids: null })
			return { ok: true }
		},
	)

	await expect(
		copyOwnerStorage({
			env: { STORAGE_RUNNER: olderTarget },
			fromUserId,
			toUserId,
			storageId,
		}),
	).rejects.toThrow(/dropped rowids for notes/)
})

test('copyOwnerStorage replays DDL that ran on the source during the KV copy', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	const sourceRpc = storageRunnerRpc({ env, userId: fromUserId, storageId })
	const sourceId = env.STORAGE_RUNNER.idFromName(
		storageRunnerDurableObjectName(fromUserId, storageId),
	)
	let altered = false
	const runner = overrideStorageRunnerMethod(
		sourceId,
		'exportStorage',
		async (
			stub,
			payload: Parameters<StorageRunnerTransferStub['exportStorage']>[0],
		) => {
			const page = await stub.exportStorage(payload)
			if (!altered) {
				altered = true
				await sourceRpc.sqlQuery({
					query: 'create index notes_updated on notes (updated)',
					writable: true,
				})
			}
			return page
		},
	)

	await copyOwnerStorage({
		env: { STORAGE_RUNNER: runner },
		fromUserId,
		toUserId,
		storageId,
	})

	const target = storageRunnerRpc({ env, userId: toUserId, storageId })
	const indexes = await target.sqlQuery({
		query: "select name from sqlite_master where type = 'index' and name = ?",
		params: ['notes_updated'],
	})
	expect(indexes.rows).toEqual([{ name: 'notes_updated' }])
})

test('copyOwnerStorage accepts an older target when nothing needed acknowledging', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	const targetId = env.STORAGE_RUNNER.idFromName(
		storageRunnerDurableObjectName(toUserId, storageId),
	)
	const olderTarget = overrideStorageRunnerMethod(
		targetId,
		'finishSqlImport',
		async (
			stub,
			payload: Parameters<StorageRunnerTransferStub['finishSqlImport']>[0],
		) => {
			await stub.finishSqlImport(payload)
			return { ok: true }
		},
	)

	await expect(
		copyOwnerStorage({
			env: { STORAGE_RUNNER: olderTarget },
			fromUserId,
			toUserId,
			storageId,
		}),
	).resolves.toMatchObject({ kvEntries: 205 })
})

test('copyOwnerStorage keeps row identity from an older source page format', async () => {
	const { fromUserId, toUserId, storageId } = await seedSource()
	const source = storageRunnerRpc({ env, userId: fromUserId, storageId })
	await source.sqlQuery({
		query: 'delete from notes where id = 1',
		writable: true,
	})
	const sourceId = env.STORAGE_RUNNER.idFromName(
		storageRunnerDurableObjectName(fromUserId, storageId),
	)
	const olderSource = overrideStorageRunnerMethod(
		sourceId,
		'exportSqlRows',
		async (
			stub,
			payload: Parameters<StorageRunnerTransferStub['exportSqlRows']>[0],
		) => {
			const { rowids, ...page } = await stub.exportSqlRows(payload)
			if (!rowids) return page
			return {
				...page,
				columns: ['rowid', ...page.columns],
				rows: page.rows.map((row, index) => [rowids[index]!, ...row]),
			}
		},
	)

	await copyOwnerStorage({
		env: { STORAGE_RUNNER: olderSource },
		fromUserId,
		toUserId,
		storageId,
	})

	const target = storageRunnerRpc({ env, userId: toUserId, storageId })
	const query = { query: 'select rowid, * from notes order by rowid' }
	expect((await target.sqlQuery(query)).rows).toEqual(
		(await source.sqlQuery(query)).rows,
	)
	expect((await target.sqlQuery(query)).rows).toHaveLength(2)
})
