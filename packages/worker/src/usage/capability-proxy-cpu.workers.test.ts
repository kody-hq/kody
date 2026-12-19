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
