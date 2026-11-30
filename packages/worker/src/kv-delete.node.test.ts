import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import { deleteAllKvKeys, deleteKvKeys, kvDeleteMaxKeys } from './kv-delete.ts'

afterEach(() => {
	vi.useRealTimers()
})

function trackingKv(
	deleteKey: (key: string) => Promise<void> = () =>
		new Promise((resolve) => setTimeout(resolve, 1)),
) {
	const calls: Array<string> = []
	let active = 0
	let maxActive = 0
	const kv = {
		async delete(key: string) {
			calls.push(key)
			active += 1
			maxActive = Math.max(maxActive, active)
			try {
				await deleteKey(key)
			} finally {
				active -= 1
			}
		},
	} as KVNamespace
	return { kv, calls, maxActive: () => maxActive }
}

test('deleteKvKeys deletes every key with concurrency 4', async () => {
	const keys = Array.from({ length: kvDeleteMaxKeys }, (_, i) => `key-${i}`)
	const { kv, calls, maxActive } = trackingKv()

	const result = await runEdge(deleteKvKeys(kv, keys))

	expect(result).toEqual({ deleted: keys, failed: [] })
	expect(calls.sort()).toEqual([...keys].sort())
	expect(maxActive()).toBe(4)
})

test('deleteKvKeys reports a failing key without stopping the others', async () => {
	const keys = ['a', 'b', 'c', 'd', 'e', 'f']
	const { kv } = trackingKv(async (key) => {
		if (key === 'b') throw new Error('KV delete rejected')
	})

	const result = await runEdge(deleteKvKeys(kv, keys))

	expect(result).toEqual({
		deleted: ['a', 'c', 'd', 'e', 'f'],
		failed: [{ key: 'b', reason: 'KV delete rejected' }],
	})
})

test('deleteKvKeys fails a hung key at the KV outbound deadline', async () => {
	vi.useFakeTimers()
	const { kv } = trackingKv((key) =>
		key === 'hung' ? new Promise(() => {}) : Promise.resolve(),
	)

	const pending = runEdge(deleteKvKeys(kv, ['ok', 'hung']))
	await vi.advanceTimersByTimeAsync(outboundTimeoutMs.kv)

	await expect(pending).resolves.toEqual({
		deleted: ['ok'],
		failed: [
			{
				key: 'hung',
				reason: expect.stringContaining('kvDelete.deleteKey timed out'),
			},
		],
	})
})

test('deleteKvKeys rejects more than 100 keys as a caller error', async () => {
	const keys = Array.from({ length: kvDeleteMaxKeys + 1 }, (_, i) => `k${i}`)
	const { kv, calls } = trackingKv()

	const error = await runEdge(deleteKvKeys(kv, keys)).catch((e) => e)

	expect(error).toBeInstanceOf(McpCallerError)
	expect(error.message).toContain('at most 100 keys')
	expect(calls).toEqual([])
})

test('deleteAllKvKeys batches past 100 keys and fails when any key fails', async () => {
	const keys = Array.from({ length: 250 }, (_, i) => `key-${i}`)
	const { kv, calls } = trackingKv(async (key) => {
		if (key === 'key-120') throw new Error('boom')
	})

	const error = await runEdge(deleteAllKvKeys(kv, keys)).catch((e) => e)

	expect(calls.sort()).toEqual([...keys].sort())
	expect(error).toBeInstanceOf(Error)
	expect(error.message).toBe(
		'Failed to delete 1 of 250 KV keys; first: key-120 (boom)',
	)

	const { kv: healthyKv } = trackingKv(() => Promise.resolve())
	await expect(runEdge(deleteAllKvKeys(healthyKv, keys))).resolves.toBe(
		undefined,
	)
})
