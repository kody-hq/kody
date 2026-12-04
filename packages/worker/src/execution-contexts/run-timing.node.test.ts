import { expect, test } from 'vitest'
import { ecpHopAttributionMaxBytes } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { runTiming } from './run-timing.ts'

test('adds Kody-side time and splits out transit from what the daemon reported', () => {
	expect(
		runTiming(
			{
				queueMs: 1,
				setupMs: 40.4,
				packageGraphMs: 30,
				packageGraphCached: false,
				executeMs: 6,
				hopCount: 3,
				hopMs: 12.6,
				daemonMs: 48,
			},
			1_000,
			1_120,
		),
	).toEqual({
		queueMs: 1,
		setupMs: 40,
		packageGraphMs: 30,
		packageGraphCached: false,
		executeMs: 6,
		hopCount: 3,
		hopMs: 13,
		daemonMs: 48,
		serverMs: 120,
		transitMs: 72,
	})
})

test('drops timing it cannot trust instead of reporting nonsense', () => {
	expect(runTiming(undefined, 1_000, 1_100)).toBeUndefined()
	expect(runTiming({ executeMs: 5 }, 1_000, 1_100)).toBeUndefined()
	expect(runTiming({ daemonMs: 5 }, null, 1_100)).toBeUndefined()
	expect(
		runTiming({ daemonMs: 500, executeMs: -3, setupMs: 'x' }, 1_000, 1_100),
	).toEqual({
		queueMs: 0,
		setupMs: 0,
		executeMs: 0,
		daemonMs: 500,
		serverMs: 100,
		transitMs: 0,
	})
})

test('retains only known attribution fields and enforces row and byte caps', () => {
	const num = Number.MAX_VALUE
	const fields = {
		count: num,
		totalMs: num,
		p50Ms: num,
		p95Ms: num,
		maxMs: num,
		serverMs: num,
		accountStateMs: num,
		writeLeaseMs: num,
		dispatchMs: num,
		failed: num,
		atMs: num,
		ms: num,
		leaseMs: num,
	}
	const duplicate = { op: 'x'.repeat(120), ...fields, args: ['not retained'] }
	const timing = runTiming(
		{
			daemonMs: 22,
			hopOperationMs: 7,
			packageGraphCacheMiss: 'revision_changed',
			hopOps: [
				{ op: '/ignored?args=private' },
				...Array.from({ length: 30 }, () => duplicate),
			],
			hopSlowest: Array.from({ length: 20 }, () => duplicate),
		},
		0,
		25,
	)
	expect(timing?.hopOperationMs).toBe(7)
	expect(timing?.packageGraphCacheMiss).toBe('revision_changed')
	expect(timing?.hopOps?.length).toBeLessThanOrEqual(20)
	expect(timing?.hopSlowest?.length).toBeLessThan(10)
	expect(timing?.hopOps?.[0]?.op).toEqual('x'.repeat(80))
	expect(timing?.hopOps?.[0]).not.toHaveProperty('args')
	expect(
		new TextEncoder().encode(
			JSON.stringify({
				hopOps: timing?.hopOps,
				hopSlowest: timing?.hopSlowest,
			}),
		).byteLength,
	).toBeLessThanOrEqual(ecpHopAttributionMaxBytes)
})
