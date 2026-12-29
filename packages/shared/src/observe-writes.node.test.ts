import { expect, test, vi } from 'vitest'
import { observeDurableObjectWrites } from './observe-writes.ts'

function fixture() {
	const writes = vi.fn()
	const sql = {
		exec: vi.fn(() => ({ rowsWritten: 3, rowsRead: 50 })),
	}
	const rollback = vi.fn()
	const storage = {
		sql,
		kv: { put: vi.fn(), delete: vi.fn(() => false) },
		put: vi.fn(async () => {}),
		delete: vi.fn(async () => 2),
		setAlarm: vi.fn(async () => {}),
		transactionSync: (work: () => unknown) => work(),
		transaction: async (work: (tx: unknown) => Promise<unknown>) => {
			const tx = { put: storage.put, rollback }
			await work(tx)
			return work(tx)
		},
	}
	const ctx = { storage } as unknown as DurableObjectState
	return {
		storage: observeDurableObjectWrites(ctx, writes).storage,
		writes,
		sql,
	}
}

test('SQL reports cursor writes, never reads, and returns the native cursor', () => {
	const { writes, sql, storage } = fixture()
	const cursor = { rowsWritten: 0, rowsRead: 99 }
	sql.exec.mockReturnValueOnce(cursor)
	expect(storage.sql.exec('SELECT 1')).toBe(cursor)
	expect(writes).not.toHaveBeenCalled()
	storage.sql.exec('INSERT INTO t VALUES (?)', 1)
	expect(sql.exec).toHaveBeenLastCalledWith('INSERT INTO t VALUES (?)', 1)
	expect(writes.mock.calls).toEqual([[3]])
})

test('SQL and KV in a sync transaction count once on commit and never on rollback', () => {
	const { writes, storage } = fixture()
	function change() {
		storage.sql.exec('DELETE FROM t')
		storage.kv.put('k', 1)
		expect(storage.kv.delete('absent')).toBe(false)
	}
	expect(() =>
		storage.transactionSync(() => {
			change()
			throw new Error('abort')
		}),
	).toThrow('abort')
	expect(writes).not.toHaveBeenCalled()
	storage.transactionSync(change)
	expect(writes.mock.calls).toEqual([[4]])
})

test('async KV uses successful key counts and ignores transaction retries and rollbacks', async () => {
	const { writes, storage } = fixture()
	await storage.put({ a: 1, b: 2 })
	expect(await storage.delete(['a', 'b', 'c'])).toBe(2)
	await storage.setAlarm(Date.now())
	await storage.transaction(async (tx) => {
		await tx.put('c', 1)
		tx.rollback()
	})
	await storage.transaction(async (tx) => {
		await tx.put('d', 2)
	})
	expect(writes.mock.calls).toEqual([[2], [2], [1], [1]])
})

test('direct SQL inside async transactions shares only the committing attempt', async () => {
	const { writes, storage } = fixture()
	const mixed = async (tx: DurableObjectTransaction) => {
		storage.sql.exec('INSERT INTO catalog VALUES (1)')
		await tx.put('file', 1)
		storage.kv.put('index', 1)
	}
	await expect(
		storage.transaction(async (tx) => {
			await mixed(tx)
			throw new Error('abort')
		}),
	).rejects.toThrow('abort')
	expect(writes).not.toHaveBeenCalled()
	await Promise.all([
		storage.transaction(async (tx) => {
			await mixed(tx)
			tx.rollback()
		}),
		storage.transaction(mixed),
		storage.put('independent', 1),
	])
	expect(writes.mock.calls).toEqual([[1], [5]])
})
