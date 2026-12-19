import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'

test('separate callers share a cache reservation through the same UserMeter RPC', async () => {
	const userId = ownerIdFromStored('a'.repeat(64))
	const other = ownerIdFromStored('b'.repeat(64))
	const nowMs = Date.now()
	const sample = { nowMs, cpuMs: 5_000, reserveCacheWrite: true }
	const record = () =>
		userMeterRpc({ env, userId }).recordCapabilityProxyCpu(sample)
	const results = await Promise.all([record(), record()])
	expect(results.map((r) => r.cacheWriteReserved).sort()).toEqual([false, true])
	const total = await userMeterRpc({
		env,
		userId,
	}).checkCapabilityProxyCpuBudget({ nowMs })
	expect(total.cpuMsInWindow).toBe(10_000)
	const otherResult = await userMeterRpc({
		env,
		userId: other,
	}).recordCapabilityProxyCpu(sample)
	expect(otherResult).toMatchObject({
		cacheWriteReserved: true,
		cpuMsInWindow: 5_000,
	})
})

test('only the last overlapping recovery schedules a refresh through UserMeter', async () => {
	const userId = ownerIdFromStored('c'.repeat(64))
	const meter = () => userMeterRpc({ env, userId })
	const nowMs = Date.now()
	const begin = async () => {
		const result = await meter().checkCapabilityProxyCpuBudget({
			nowMs,
			cacheRecovery: 'begin',
		})
		if (!result.cacheRecoveryId) throw new Error('Expected recovery id')
		return result.cacheRecoveryId
	}
	const finish = (completed: string) =>
		meter().checkCapabilityProxyCpuBudget({
			nowMs,
			cacheRecovery: { completed, deletedAtMs: Date.now() },
		})
	const [first, second] = await Promise.all([begin(), begin()])
	const record = (cpuMs: number) =>
		meter().recordCapabilityProxyCpu({ nowMs, cpuMs, reserveCacheWrite: true })
	expect((await record(5_000)).cacheWriteReserved).toBe(false)
	expect((await finish(second)).cacheRefreshAfterMs).toBeUndefined()
	expect((await record(1)).cacheWriteReserved).toBe(false)
	expect(await finish(first)).toMatchObject({
		cacheRefreshAfterMs: 2_000,
		cpuMsInWindow: 5_001,
	})
	expect(
		await meter().checkCapabilityProxyCpuBudget({
			nowMs: Date.now(),
			cacheRecovery: 'refresh',
		}),
	).toMatchObject({ cacheWriteReserved: false, cpuMsInWindow: 5_001 })
	expect(await record(1)).toMatchObject({
		cacheWriteReserved: false,
		cpuMsInWindow: 5_002,
	})
})
