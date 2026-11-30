import * as Effect from 'effect/Effect'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import { deleteKvKeys } from './kv-delete.ts'

afterEach(() => vi.useRealTimers())

function keys(count: number) {
	return Array.from({ length: count }, (_, index) => `key-${index}`)
}

function runDelete(
	remove: KVNamespace['delete'],
	input: ReadonlyArray<string>,
) {
	return Effect.runPromise(
		deleteKvKeys({ delete: remove } as KVNamespace, input),
	)
}

test('accepts an empty batch without calling KV', async () => {
	const remove = vi.fn(async (_key: string) => {})
	expect(await runDelete(remove, [])).toEqual({ deleted: [], failed: [] })
	expect(remove).not.toHaveBeenCalled()
})

test('deletes a single key', async () => {
	const remove = vi.fn(async (_key: string) => {})
	expect(await runDelete(remove, ['one'])).toEqual({
		deleted: ['one'],
		failed: [],
	})
	expect(remove).toHaveBeenCalledExactlyOnceWith('one')
})

test('accepts exactly 100 keys and deletes every key once', async () => {
	const remove = vi.fn(async (_key: string) => {})
	const input = keys(100)
	const result = await runDelete(remove, input)
	expect(result.deleted.toSorted()).toEqual(input.toSorted())
	expect(result.failed).toEqual([])
	expect(remove.mock.calls.flat().toSorted()).toEqual(input.toSorted())
})

test('rejects 101 keys with a caller error before deleting anything', async () => {
	const remove = vi.fn(async (_key: string) => {})
	await expect(runDelete(remove, keys(101))).rejects.toBeInstanceOf(
		McpCallerError,
	)
	expect(remove).not.toHaveBeenCalled()
})

test('uses four parallel slots and never exceeds four', async () => {
	vi.useFakeTimers()
	let active = 0
	let peak = 0
	const remove = vi.fn(async (_key: string) => {
		active++
		peak = Math.max(peak, active)
		await new Promise<void>((resolve) => setTimeout(resolve, 10))
		active--
	})
	const completion = runDelete(remove, keys(19))
	await vi.advanceTimersByTimeAsync(100)
	expect((await completion).deleted).toHaveLength(19)
	expect(peak).toBe(4)
})

test('classifies partial failures and processes keys after a rejection', async () => {
	const input = keys(10)
	const remove = vi.fn(async (key: string) => {
		if (key === 'key-0' || key === 'key-4')
			throw new Error(`cannot delete ${key}`)
	})
	const result = await runDelete(remove, input)
	expect(result.deleted.toSorted()).toEqual(
		input.filter((key) => key !== 'key-0' && key !== 'key-4').toSorted(),
	)
	expect(result.failed.toSorted((a, b) => a.key.localeCompare(b.key))).toEqual([
		{ key: 'key-0', reason: expect.stringContaining('cannot delete key-0') },
		{ key: 'key-4', reason: expect.stringContaining('cannot delete key-4') },
	])
	expect(remove).toHaveBeenCalledTimes(input.length)
})

test('reports a synchronous KV error as an individual failure', async () => {
	const result = await runDelete(
		(key) => {
			if (key === 'bad') throw new Error('synchronous error')
			return Promise.resolve()
		},
		['bad', 'good'],
	)
	expect(result).toEqual({
		deleted: ['good'],
		failed: [
			{ key: 'bad', reason: expect.stringContaining('synchronous error') },
		],
	})
})

test('returns failure details when every key rejects', async () => {
	const input = keys(9)
	const result = await runDelete(async () => {
		throw new Error('KV unavailable')
	}, input)
	expect(result.deleted).toEqual([])
	expect(result.failed.map(({ key }) => key).toSorted()).toEqual(
		input.toSorted(),
	)
	expect(
		result.failed.every(({ reason }) => reason.includes('KV unavailable')),
	).toBe(true)
})

test('reports a hung delete at the outbound KV deadline and keeps successful keys', async () => {
	vi.useFakeTimers()
	const settled = vi.fn()
	const completion = runDelete(
		(key) => (key === 'hung' ? new Promise<void>(() => {}) : Promise.resolve()),
		['hung', 'healthy'],
	).then((result) => {
		settled()
		return result
	})
	await vi.advanceTimersByTimeAsync(outboundTimeoutMs.kv - 1)
	expect(settled).not.toHaveBeenCalled()
	await vi.advanceTimersByTimeAsync(2)
	expect(settled).toHaveBeenCalledOnce()
	expect(await completion).toEqual({
		deleted: ['healthy'],
		failed: [
			{
				key: 'hung',
				reason: expect.stringMatching(/deadline|timed? out|timeout/i),
			},
		],
	})
})

test('gives a later key its own deadline when it starts', async () => {
	vi.useFakeTimers()
	const half = Math.floor(outboundTimeoutMs.kv / 2)
	const remove = vi.fn((key: string) => {
		if (key === 'hung') return new Promise<void>(() => {})
		return new Promise<void>((resolve) =>
			setTimeout(resolve, key === 'later' ? half + 20 : half),
		)
	})
	const completion = runDelete(remove, [...keys(3), 'hung', 'later'])
	await vi.advanceTimersByTimeAsync(outboundTimeoutMs.kv + 100)
	const result = await completion
	expect(result.deleted.toSorted()).toEqual([...keys(3), 'later'].toSorted())
	expect(result.failed.map(({ key }) => key)).toEqual(['hung'])
})
