import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { deleteKvKeys, deleteKvKeysByPrefix } from './kv-delete.ts'

test('deleteKvKeys accepts 100 keys and runs four deletes concurrently', async () => {
	const keys = Array.from({ length: 100 }, (_, index) => `key-${index}`)
	let active = 0
	let maxActive = 0
	const kv = {
		delete: vi.fn(async () => {
			active += 1
			maxActive = Math.max(maxActive, active)
			await Promise.resolve()
			active -= 1
		}),
	}

	expect(await deleteKvKeys(kv, keys)).toEqual({ deleted: keys, failed: [] })
	expect(kv.delete).toHaveBeenCalledTimes(100)
	expect(maxActive).toBe(4)
})

test('deleteKvKeys rejects more than 100 keys before deleting any', async () => {
	const kv = { delete: vi.fn() }
	const keys = Array.from({ length: 101 }, (_, index) => `key-${index}`)

	await expect(deleteKvKeys(kv, keys)).rejects.toBeInstanceOf(McpCallerError)
	expect(kv.delete).not.toHaveBeenCalled()
})

test('deleteKvKeys reports each failure and continues with the remaining keys', async () => {
	const kv = {
		delete: vi.fn(async (key: string) => {
			if (key === 'forbidden') throw new Error('access denied')
			if (key === 'unavailable') throw 'storage unavailable'
		}),
	}

	expect(
		await deleteKvKeys(kv, [
			'forbidden',
			'first',
			'unavailable',
			'second',
			'third',
		]),
	).toEqual({
		deleted: ['first', 'second', 'third'],
		failed: [
			{ key: 'forbidden', reason: 'access denied' },
			{ key: 'unavailable', reason: 'storage unavailable' },
		],
	})
	expect(kv.delete).toHaveBeenCalledTimes(5)
})

test('deleteKvKeys moves on when its KV deadline expires', async () => {
	vi.useFakeTimers()
	try {
		const stuck = ['stuck-1', 'stuck-2', 'stuck-3', 'stuck-4']
		const kv = {
			delete: vi.fn((key: string) =>
				stuck.includes(key) ? new Promise<void>(() => {}) : Promise.resolve(),
			),
		}
		const result = deleteKvKeys(kv, [...stuck, 'next'])

		await vi.advanceTimersByTimeAsync(outboundTimeoutMs.kv - 1)
		expect(kv.delete).not.toHaveBeenCalledWith('next')

		await vi.advanceTimersByTimeAsync(1)
		expect(await result).toEqual({
			deleted: ['next'],
			failed: stuck.map((key) => ({
				key,
				reason: `KV delete exceeded its ${outboundTimeoutMs.kv}ms deadline`,
			})),
		})
	} finally {
		vi.useRealTimers()
	}
})

test('deleteKvKeysByPrefix requests bounded pages and deletes across cursors', async () => {
	const keys = Array.from(
		{ length: 101 },
		(_, index) => `prefix/key-${index}`,
	).sort()
	const { kv, store } = createMemoryKvNamespace(
		Object.fromEntries(keys.map((key) => [key, 'value'])),
	)
	const list = vi.spyOn(kv, 'list')
	const afterPageDeleted = vi.fn()

	expect(
		await deleteKvKeysByPrefix({ kv, prefix: 'prefix/', afterPageDeleted }),
	).toBe(101)
	expect(list).toHaveBeenNthCalledWith(1, {
		prefix: 'prefix/',
		cursor: undefined,
		limit: 100,
	})
	expect(list).toHaveBeenNthCalledWith(2, {
		prefix: 'prefix/',
		cursor: expect.any(String),
		limit: 100,
	})
	expect(afterPageDeleted).toHaveBeenNthCalledWith(1, keys.slice(0, 100))
	expect(afterPageDeleted).toHaveBeenNthCalledWith(2, keys.slice(100))
	expect(store.size).toBe(0)
})

test('deleteKvKeysByPrefix reports partial cleanup and surfaces the failures', async () => {
	const { kv, store } = createMemoryKvNamespace({
		'prefix/a': 'value',
		'prefix/b': 'value',
	})
	vi.spyOn(kv, 'delete').mockRejectedValueOnce(new Error('access denied'))
	const afterPageDeleted = vi.fn()

	await expect(
		deleteKvKeysByPrefix({ kv, prefix: 'prefix/', afterPageDeleted }),
	).rejects.toThrow('Failed to delete 1 KV key(s).')
	expect(afterPageDeleted).toHaveBeenCalledWith(['prefix/b'])
	expect([...store.keys()]).toEqual(['prefix/a'])
})
