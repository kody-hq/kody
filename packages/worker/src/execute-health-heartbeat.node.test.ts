import { expect, test } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { fleetExecuteHeartbeatCoalesceMs } from '@kody-internal/shared/execute-evidence.ts'
import {
	fleetExecuteLastSuccessKvKey,
	readFleetExecuteLastPlatformFailure,
	readFleetExecuteLastSuccess,
	recordFleetExecuteLastSuccess,
	scheduleFleetExecuteLastSuccess,
	scheduleFleetExecuteLastPlatformFailure,
	type FleetExecuteHeartbeatKv,
	type FleetExecuteHeartbeatMemory,
} from './execute-health-heartbeat.ts'

function memory(): FleetExecuteHeartbeatMemory {
	return { lastWriteAt: 0 }
}

function kv(
	initial?: string | null,
	hooks?: {
		onGet?: () => void
		onPut?: (key: string, value: string) => void
		getError?: Error
		putError?: Error
	},
): FleetExecuteHeartbeatKv & { store: Map<string, string> } {
	const store = new Map<string, string>()
	if (initial) store.set(fleetExecuteLastSuccessKvKey, initial)
	return {
		store,
		async get(key: string) {
			hooks?.onGet?.()
			if (hooks?.getError) throw hooks.getError
			return store.get(key) ?? null
		},
		async put(key: string, value: string) {
			hooks?.onPut?.(key, value)
			if (hooks?.putError) throw hooks.putError
			store.set(key, value)
		},
	} as FleetExecuteHeartbeatKv & { store: Map<string, string> }
}

test('heartbeat coalesces writes and stays fail-open so customer execute is not broken', async () => {
	const writes: Array<string> = []
	const store = kv(null, {
		onPut(_key, value) {
			writes.push(value)
		},
	})
	const shared = memory()
	const now = Date.parse('2026-09-07T17:00:00.000Z')

	for (const at of [now, now + 1_000, now + fleetExecuteHeartbeatCoalesceMs]) {
		await recordFleetExecuteLastSuccess({ kv: store, now: at, memory: shared })
	}
	expect(writes).toHaveLength(2)
	await expect(readFleetExecuteLastSuccess({ kv: store })).resolves.toEqual({
		at: now + fleetExecuteHeartbeatCoalesceMs,
		live: true,
	})

	consoleWarn.mockImplementation(() => {})
	const failing = kv(null, { putError: new Error('kv unavailable') })
	await expect(
		recordFleetExecuteLastSuccess({ kv: failing, now, memory: memory() }),
	).resolves.toBeUndefined()
	expect(consoleWarn).toHaveBeenCalledWith(
		'fleet-execute-heartbeat-failed',
		'kv unavailable',
	)

	const scheduled: Array<Promise<unknown>> = []
	scheduleFleetExecuteLastSuccess({
		waitUntil: (promise) => {
			scheduled.push(promise)
			throw new Error('waitUntil exploded')
		},
		kv: store,
		now: now + 90_000,
		memory: memory(),
	})
	expect(scheduled).toHaveLength(1)
	expect(consoleWarn).toHaveBeenCalledWith(
		'fleet-execute-heartbeat-schedule-failed',
		'waitUntil exploded',
	)

	const fallbackStore = kv(null)
	const fallbackNow = now + 180_000
	await scheduleFleetExecuteLastSuccess({
		kv: fallbackStore,
		now: fallbackNow,
		memory: memory(),
	})
	await expect(
		readFleetExecuteLastSuccess({ kv: fallbackStore }),
	).resolves.toEqual({ at: fallbackNow, live: true })
})

test('the first live success replaces an unmarked legacy heartbeat inside the coalescing window', async () => {
	const at = Date.parse('2026-09-07T17:00:00.000Z')
	const store = kv(JSON.stringify({ at }))
	await expect(readFleetExecuteLastSuccess({ kv: store })).resolves.toEqual({
		at,
	})
	await recordFleetExecuteLastSuccess({
		kv: store,
		now: at + 10_000,
		memory: memory(),
	})
	await expect(readFleetExecuteLastSuccess({ kv: store })).resolves.toEqual({
		at: at + 10_000,
		live: true,
	})
})

test('public evidence reads stay cheap and treat missing or invalid telemetry as unknown', async () => {
	const reads = await Promise.all(
		[
			undefined,
			kv('{"nope":true}'),
			kv(null, { getError: new Error('read failed') }),
			kv(JSON.stringify({ at: 1_725_000_000_000 })),
			kv(JSON.stringify({ at: 8_640_000_000_000_001 })),
		].map((store) => readFleetExecuteLastSuccess({ kv: store })),
	)
	expect(reads).toEqual([null, null, null, { at: 1_725_000_000_000 }, null])
})

test('concurrent heartbeat calls in one isolate write once', async () => {
	let puts = 0
	const store = kv(null, {
		onPut() {
			puts += 1
		},
	})
	const shared = memory()
	const now = Date.parse('2026-09-07T17:00:00.000Z')
	await Promise.all([
		recordFleetExecuteLastSuccess({ kv: store, now, memory: shared }),
		recordFleetExecuteLastSuccess({ kv: store, now, memory: shared }),
	])
	expect(puts).toBe(1)
})

test('platform failures coalesce separately from successful runs', async () => {
	const store = kv()
	const at = Date.parse('2026-09-07T17:00:00.000Z')
	await recordFleetExecuteLastSuccess({ kv: store, now: at, memory: memory() })
	const failureMemory = memory()
	await scheduleFleetExecuteLastPlatformFailure({
		kv: store,
		now: at + 1_000,
		memory: failureMemory,
		kind: 'd1_transient',
	})
	await scheduleFleetExecuteLastPlatformFailure({
		kv: store,
		now: at + 2_000,
		memory: failureMemory,
		kind: 'durable_object_transient',
	})
	await expect(readFleetExecuteLastSuccess({ kv: store })).resolves.toEqual({
		at,
		live: true,
	})
	await expect(
		readFleetExecuteLastPlatformFailure({ kv: store }),
	).resolves.toEqual({
		at: at + 1_000,
		kind: 'd1_transient',
	})
})

test('synthetic platform failures are recorded but never replace live failure evidence', async () => {
	const store = kv()
	const at = Date.parse('2026-09-07T17:00:00.000Z')
	await scheduleFleetExecuteLastPlatformFailure({
		kv: store,
		now: at,
		memory: memory(),
		kind: 'd1_transient',
		synthetic: true,
	})
	expect([...store.store.values()].map((value) => JSON.parse(value))).toEqual([
		{ at, kind: 'd1_transient' },
	])
	await expect(
		readFleetExecuteLastPlatformFailure({ kv: store }),
	).resolves.toBeNull()
})
