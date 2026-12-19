import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'

// The RPC carries sample time. Reservation timing uses the meter's own clock
// and is tested under a controlled clock in the CPU window's Node tests.
test('UserMeter counts concurrent samples and returns the first grant independently per org', async () => {
	const userId = ownerIdFromStored('a'.repeat(64))
	const other = ownerIdFromStored('b'.repeat(64))
	const nowMs = Date.now()
	const meter = () => userMeterRpc({ env, userId })
	const sample = { nowMs, cpuMs: 2_500, reserveCacheWrite: false }
	const results = await Promise.all([
		meter().recordCapabilityProxyCpu(sample),
		meter().recordCapabilityProxyCpu(sample),
	])
	for (const result of results)
		expect(result).not.toHaveProperty('cacheWriteReserved')
	expect(
		await meter().recordCapabilityProxyCpu({
			nowMs,
			cpuMs: 1,
			reserveCacheWrite: true,
		}),
	).toMatchObject({
		cacheWriteReserved: true,
		cpuMsInWindow: 5_001,
	})
	const otherResult = await userMeterRpc({
		env,
		userId: other,
	}).recordCapabilityProxyCpu({ nowMs, cpuMs: 5_000, reserveCacheWrite: true })
	expect(otherResult).toMatchObject({
		cacheWriteReserved: true,
		cpuMsInWindow: 5_000,
	})
})

test('UserMeter round-trips recovery and refresh without adding a CPU sample', async () => {
	const userId = ownerIdFromStored('c'.repeat(64))
	const meter = () => userMeterRpc({ env, userId })
	const nowMs = Date.now()
	const { cacheRecoveryId } = await meter().checkCapabilityProxyCpuBudget({
		nowMs,
		cacheRecovery: 'begin',
	})
	if (!cacheRecoveryId) throw new Error('Expected recovery id')
	await meter().recordCapabilityProxyCpu({
		nowMs,
		cpuMs: 5_001,
		reserveCacheWrite: false,
	})
	expect(
		await meter().checkCapabilityProxyCpuBudget({
			nowMs,
			cacheRecovery: { completed: cacheRecoveryId, deletedAtMs: Date.now() },
		}),
	).toMatchObject({ cacheRefreshAfterMs: 2_000, cpuMsInWindow: 5_001 })
	expect(
		await meter().checkCapabilityProxyCpuBudget({
			nowMs,
			cacheRecovery: 'refresh',
		}),
	).toMatchObject({
		cacheWriteReserved: expect.any(Boolean),
		cpuMsInWindow: 5_001,
		exceeded: true,
	})
})
