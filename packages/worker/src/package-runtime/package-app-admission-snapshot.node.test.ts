import { expect, test, vi } from 'vitest'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	packageAppAdmissionSnapshotKey,
	packageAppAdmissionSnapshotMaxAgeMs,
	purgePackageAppAdmissionSnapshots,
	readPackageAppAdmissionSnapshot,
} from './package-app-admission-snapshot.ts'

function setUp() {
	const data = new Map<string, string>()
	const kv = {
		get: vi.fn(async (key: string) => JSON.parse(data.get(key) ?? 'null')),
		put: vi.fn(async (key: string, value: string) => {
			data.set(key, value)
		}),
		delete: vi.fn(async (key: string) => {
			data.delete(key)
		}),
	}
	const key = packageAppAdmissionSnapshotKey({
		handle: 'owner',
		slug: 'app',
		includeSupplierFlag: false,
	})
	const read = (load: () => Promise<string | null>) =>
		readPackageAppAdmissionSnapshot({
			kv: kv as unknown as KVNamespace,
			key,
			decode: (value) => (typeof value === 'string' ? value : null),
			load,
			isCacheable: (value) => value === 'allow',
		})
	return { data, kv, key, read }
}

test('uses the D1 read timestamp, not KV expiration, to bound snapshot age', async () => {
	vi.useFakeTimers()
	try {
		const { read, kv, key, data } = setUp()
		const load = vi.fn(async () => 'allow')
		const first = await read(load)
		expect(kv.put).toHaveBeenCalledWith(key, JSON.stringify(first), {
			expirationTtl: 60,
		})
		await vi.advanceTimersByTimeAsync(packageAppAdmissionSnapshotMaxAgeMs - 1)
		expect(await read(load)).toEqual({ ...first, cached: true })
		expect(load).toHaveBeenCalledOnce()

		await vi.advanceTimersByTimeAsync(1)
		expect(data.has(key)).toBe(true)
		expect(await read(async () => 'deny')).toMatchObject({ value: 'deny' })
		expect(kv.put).toHaveBeenCalledOnce()
	} finally {
		vi.useRealTimers()
	}
})

test('does not cache missing, denied, or slow admission reads', async () => {
	vi.useFakeTimers()
	try {
		const { read, kv } = setUp()
		const load = vi.fn(async () => null)
		await read(load)
		await read(load)
		expect(load).toHaveBeenCalledTimes(2)
		await read(async () => 'deny')
		const slow = Promise.withResolvers<string>()
		const pending = read(() => slow.promise)
		await vi.advanceTimersByTimeAsync(2_000)
		slow.resolve('allow')
		expect((await pending).value).toBe('allow')
		expect(kv.put).not.toHaveBeenCalled()
	} finally {
		vi.useRealTimers()
	}
})

test('a delayed purge removes a competing fill that completes after the first purge', async () => {
	vi.useFakeTimers()
	try {
		const { read, kv, key, data } = setUp()
		const started = Promise.withResolvers<void>()
		const d1 = Promise.withResolvers<string>()
		const pending = read(() => {
			started.resolve()
			return d1.promise
		})
		await started.promise

		const work: Array<Promise<unknown>> = []
		await runWithDeferredWork(
			(promise) => work.push(promise),
			() =>
				purgePackageAppAdmissionSnapshots(kv as unknown as KVNamespace, [
					key,
					key,
				]),
		)
		expect(kv.delete).toHaveBeenCalledExactlyOnceWith(key)
		expect(work).toHaveLength(1)

		d1.resolve('allow')
		await pending
		expect(data.has(key)).toBe(true)
		await vi.advanceTimersByTimeAsync(5_000)
		await Promise.all(work)
		expect(kv.delete).toHaveBeenCalledTimes(2)
		expect(data.has(key)).toBe(false)
		expect((await read(async () => 'deny')).value).toBe('deny')
	} finally {
		vi.useRealTimers()
	}
})

test('failed deletes report the stale admission window and keep the purge registered', async () => {
	vi.useFakeTimers()
	try {
		const { kv, key } = setUp()
		const failure = new Error('KV unavailable')
		kv.delete.mockRejectedValue(failure)
		consoleWarn.mockImplementation(() => {})
		const afterRepurge = vi.fn()
		const work: Array<Promise<unknown>> = []
		await runWithDeferredWork(
			(promise) => work.push(promise),
			() =>
				purgePackageAppAdmissionSnapshots(
					kv as unknown as KVNamespace,
					[key],
					afterRepurge,
				),
		)
		await vi.advanceTimersByTimeAsync(5_000)
		await Promise.all(work)
		expect(afterRepurge).not.toHaveBeenCalled()
		for (const phase of ['immediate', 'delayed']) {
			expect(consoleWarn).toHaveBeenCalledWith(
				'package-app-admission-snapshot-purge-failed',
				{
					phase,
					snapshotCount: 1,
					maxSnapshotAgeMs: 60_000,
					impact: 'Anonymous requests may see stale admission or redirects.',
				},
				failure,
			)
		}
	} finally {
		vi.useRealTimers()
	}
})
