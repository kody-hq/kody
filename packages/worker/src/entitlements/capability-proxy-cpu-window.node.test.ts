import { expect, test, vi } from 'vitest'
import {
	CapabilityProxyCpuWindow,
	defaultCapabilityProxyCpuBudgetLimitMs,
	defaultCapabilityProxyCpuBudgetWindowMs,
} from './capability-proxy-cpu-window.ts'

test('stays under budget below 5 CPU-seconds per rolling minute', () => {
	const window = new CapabilityProxyCpuWindow()
	const t0 = 1_700_000_000_000

	const first = window.record({ nowMs: t0, cpuMs: 2_000 })
	expect(first).toEqual({
		exceeded: false,
		cpuMsInWindow: 2_000,
		limitMs: defaultCapabilityProxyCpuBudgetLimitMs,
		windowMs: defaultCapabilityProxyCpuBudgetWindowMs,
		retryAfterMs: 0,
	})

	const second = window.record({ nowMs: t0 + 10_000, cpuMs: 2_999 })
	expect(second.exceeded).toBe(false)
	expect(second.cpuMsInWindow).toBe(4_999)
	expect(second.retryAfterMs).toBe(0)
})

test('trips at 5 CPU-seconds and computes exact retryAfterMs from oldest buckets', () => {
	const window = new CapabilityProxyCpuWindow()
	const t0 = 1_700_000_000_000

	// 3s at t=0, 2.5s at t=20s -> 5.5s total at t=20s.
	// Dropping the t=0 bucket (at t=60s) brings total to 2.5s (< 5s), so
	// retryAfterMs at t=20s is 40s.
	window.record({ nowMs: t0, cpuMs: 3_000 })
	const tripped = window.record({ nowMs: t0 + 20_000, cpuMs: 2_500 })

	expect(tripped.exceeded).toBe(true)
	expect(tripped.cpuMsInWindow).toBe(5_500)
	expect(tripped.retryAfterMs).toBe(40_000)

	// check() does not add CPU and reflects rolling decay as time advances.
	const mid = window.check({ nowMs: t0 + 50_000 })
	expect(mid.exceeded).toBe(true)
	expect(mid.retryAfterMs).toBe(10_000)

	// At t=60s the t=0 bucket ages out -> back under budget (2.5s remaining).
	const recovered = window.check({ nowMs: t0 + 60_000 })
	expect(recovered.exceeded).toBe(false)
	expect(recovered.cpuMsInWindow).toBe(2_500)
	expect(recovered.retryAfterMs).toBe(0)
})

test('ignores zero, negative, and non-finite CPU samples', () => {
	const window = new CapabilityProxyCpuWindow()
	const t0 = 1_700_000_000_000

	window.record({ nowMs: t0, cpuMs: 0 })
	window.record({ nowMs: t0, cpuMs: -50 })
	window.record({ nowMs: t0, cpuMs: Number.NaN })

	const status = window.check({ nowMs: t0 + 1_000 })
	expect(status.exceeded).toBe(false)
	expect(status.cpuMsInWindow).toBe(0)
})

test('each org reserves cache writes by receipt time while counting every sample', () => {
	const first = new CapabilityProxyCpuWindow()
	const second = new CapabilityProxyCpuWindow()
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const sample = { nowMs: t, cpuMs: 5_000, reserveCacheWrite: true }
	expect(first.record({ ...sample, cpuMs: 4_999 })).not.toHaveProperty(
		'cacheWriteReserved',
	)
	expect(first.record({ ...sample, cpuMs: 1 })).toMatchObject({
		cpuMsInWindow: 5_000,
		exceeded: true,
		cacheWriteReserved: true,
	})
	const ordinary = second.record(sample)
	expect(ordinary.cacheWriteReserved).toBe(true)
	expect(ordinary).not.toHaveProperty('cacheWriteId')

	// A future sample cannot move the write reservation forward. A late one
	// cannot push it back. The original rolling window still uses sample time.
	clock.mockReturnValue(t + 1_999)
	expect(first.record({ ...sample, nowMs: t + 4_500, cpuMs: 1 })).toMatchObject(
		{
			cpuMsInWindow: 5_001,
			cacheWriteReserved: false,
		},
	)
	clock.mockReturnValue(t + 2_000)
	expect(first.check({ nowMs: t + 2_000 })).not.toHaveProperty(
		'cacheWriteReserved',
	)
	expect(first.record({ ...sample, cpuMs: 0 }).cacheWriteReserved).toBe(false)
	expect(first.record({ ...sample, cpuMs: 2 })).toMatchObject({
		cpuMsInWindow: 5_003,
		cacheWriteReserved: true,
	})
	expect(first.check({ nowMs: t + 60_000 }).cpuMsInWindow).toBe(1)
})

test('previous callers and recorders without KV do not claim a cache update', () => {
	const meter = new CapabilityProxyCpuWindow()
	const sample = { nowMs: 1_700_000_000_000, cpuMs: 5000 }
	expect(meter.record(sample)).not.toHaveProperty('cacheWriteReserved')
	expect(
		meter.record({ ...sample, reserveCacheWrite: false }),
	).not.toHaveProperty('cacheWriteReserved')
	expect(meter.record({ ...sample, reserveCacheWrite: true })).toMatchObject({
		cpuMsInWindow: 15000,
		cacheWriteReserved: true,
	})
})

test.each([undefined, 1_900])(
	'a missing or delayed delete confirmation (%s ms) preserves a confirmed write',
	(offset) => {
		const t = 1_700_000_000_000
		using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
		const window = new CapabilityProxyCpuWindow()
		const { cacheRecoveryId } = window.check({
			nowMs: t,
			cacheRecovery: 'begin',
		})
		if (!cacheRecoveryId) throw new Error('Expected recovery id')
		const sample = { nowMs: t, cpuMs: 5_000, reserveCacheWrite: true }
		expect(window.record(sample).cacheWriteReserved).toBe(false)
		clock.mockReturnValue(t + 2_000)
		const grant = window.record({ ...sample, cpuMs: 1 })
		expect(grant.cacheWriteReserved).toBe(true)
		if (!grant.cacheWriteId) throw new Error('Expected a write id')
		window.check({
			nowMs: Date.now(),
			cacheRecovery: { written: grant.cacheWriteId },
		})
		expect(
			window.check({
				nowMs: t + 2_001,
				cacheRecovery: {
					completed: cacheRecoveryId,
					deletedAtMs: offset === undefined ? undefined : t + offset,
				},
			}),
		).not.toHaveProperty('cacheRefreshAfterMs')
		expect(window.record({ ...sample, cpuMs: 1 })).toMatchObject({
			cacheWriteReserved: false,
			cpuMsInWindow: 5_002,
		})
	},
)

test('an overlapping recovery keeps its full hold after the first deadline', () => {
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const window = new CapabilityProxyCpuWindow()
	const begin = () => {
		const id = window.check({
			nowMs: Date.now(),
			cacheRecovery: 'begin',
		}).cacheRecoveryId
		if (!id) throw new Error('Expected recovery id')
		return id
	}
	const finish = (completed: string) =>
		window.check({
			nowMs: Date.now(),
			cacheRecovery: { completed, deletedAtMs: Date.now() },
		})
	const first = begin()
	clock.mockReturnValue(t + 1_950)
	const second = begin()
	expect(finish(first)).not.toHaveProperty('cacheRefreshAfterMs')
	clock.mockReturnValue(t + 2_050)
	const crossing = window.record({
		nowMs: Date.now(),
		cpuMs: 5_000,
		reserveCacheWrite: true,
	})
	expect(crossing.cacheWriteReserved).toBe(false)
	clock.mockReturnValue(t + 2_100)
	expect(finish(second)).toMatchObject({
		cpuMsInWindow: 5_000,
		cacheRefreshAfterMs: 2_000,
	})
	const refresh = () =>
		window.check({ nowMs: Date.now(), cacheRecovery: 'refresh' })
	clock.mockReturnValue(t + 4_099)
	expect(refresh().cacheWriteReserved).toBe(false)
	clock.mockReturnValue(t + 4_100)
	expect(refresh().cacheWriteReserved).toBe(true)
	expect(refresh().cacheWriteReserved).toBe(false)
})

test('an expired cleanup cannot release the hold for a newer delete', () => {
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const window = new CapabilityProxyCpuWindow()
	const older = window.check({
		nowMs: t,
		cacheRecovery: 'begin',
	}).cacheRecoveryId
	clock.mockReturnValue(t + 2_100)
	const newer = window.check({
		nowMs: t + 2_100,
		cacheRecovery: 'begin',
	}).cacheRecoveryId
	if (!older || !newer) throw new Error('Expected recovery ids')
	expect(newer).not.toBe(older)
	const record = window.record({
		nowMs: t + 2_100,
		cpuMs: 5_000,
		reserveCacheWrite: true,
	})
	expect(record.cacheWriteReserved).toBe(false)
	const complete = (completed: string) =>
		window.check({
			nowMs: Date.now(),
			cacheRecovery: {
				completed,
				deletedAtMs: Date.now(),
			},
		})
	clock.mockReturnValue(t + 2_200)
	expect(complete(older)).not.toHaveProperty('cacheRefreshAfterMs')
	clock.mockReturnValue(t + 2_300)
	expect(complete(newer).cacheRefreshAfterMs).toBe(2_000)
})

test('a delayed refresh cannot spend a second reservation or revive expired CPU', () => {
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const meter = new CapabilityProxyCpuWindow()
	const first = meter.check({ nowMs: t, cacheRecovery: 'begin' })
	if (!first.cacheRecoveryId) throw new Error('Expected recovery id')
	const sample = (cpuMs: number) =>
		meter.record({ nowMs: Date.now(), cpuMs, reserveCacheWrite: true })
	const refresh = () =>
		meter.check({ nowMs: Date.now(), cacheRecovery: 'refresh' })
	expect(sample(5_000).cacheWriteReserved).toBe(false)
	expect(
		meter.check({
			nowMs: t,
			cacheRecovery: { completed: first.cacheRecoveryId, deletedAtMs: t },
		}).cacheRefreshAfterMs,
	).toBe(2_000)
	// A nonparticipating read and a new sample cannot shorten the delay.
	clock.mockReturnValue(t + 1_999)
	meter.check({ nowMs: Date.now() })
	expect(sample(1).cacheWriteReserved).toBe(false)
	clock.mockReturnValue(t + 2_000)
	expect(sample(1).cacheWriteReserved).toBe(true)
	expect(refresh().cacheWriteReserved).toBe(false)
	clock.mockReturnValue(t + 60_000)
	expect(refresh()).toMatchObject({ cpuMsInWindow: 2, exceeded: false })
	expect(refresh()).not.toHaveProperty('cacheWriteReserved')
	expect(sample(5_000).cacheWriteReserved).toBe(true)
})

test.each([1, 2])(
	'a failed delete after expiry still hands off a suppressed crossing with %i probe(s)',
	(probes) => {
		const t = 1_700_000_000_000
		using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
		const meter = new CapabilityProxyCpuWindow()
		const begin = () =>
			meter.check({ nowMs: Date.now(), cacheRecovery: 'begin' }).cacheRecoveryId
		const id = begin()
		if (!id) throw new Error('Expected recovery id')
		if (probes === 2) {
			expect(begin()).toBe(id)
			expect(
				meter.check({
					nowMs: t,
					cacheRecovery: { completed: id, deletedAtMs: t },
				}),
			).not.toHaveProperty('cacheRefreshAfterMs')
		}
		clock.mockReturnValue(t + 1_900)
		expect(
			meter.record({ nowMs: Date.now(), cpuMs: 5_000, reserveCacheWrite: true })
				.cacheWriteReserved,
		).toBe(false)
		clock.mockReturnValue(t + 2_000)
		// An unrelated status read must not erase the pending handoff.
		meter.check({ nowMs: Date.now() })
		clock.mockReturnValue(t + 2_100)
		const fail = () =>
			meter.check({ nowMs: Date.now(), cacheRecovery: { completed: id } })
		expect(fail()).toMatchObject({
			cacheRefreshAfterMs: 2_000,
			cpuMsInWindow: 5_000,
		})
		expect(fail()).not.toHaveProperty('cacheRefreshAfterMs')
		clock.mockReturnValue(t + 4_100)
		expect(
			meter.check({ nowMs: Date.now(), cacheRecovery: 'refresh' }),
		).toMatchObject({ cacheWriteReserved: true, cpuMsInWindow: 5_000 })
	},
)

test('an older write confirmation cannot cancel recovery for a newer failed grant', () => {
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const meter = new CapabilityProxyCpuWindow()
	const { cacheRecoveryId } = meter.check({ nowMs: t, cacheRecovery: 'begin' })
	if (!cacheRecoveryId) throw new Error('Expected a recovery id')
	const sample = (cpuMs: number) =>
		meter.record({ nowMs: Date.now(), cpuMs, reserveCacheWrite: true })
	expect(sample(5_000).cacheWriteReserved).toBe(false)
	clock.mockReturnValue(t + 2_000)
	const first = meter.check({ nowMs: Date.now(), cacheRecovery: 'refresh' })
	if (!first.cacheWriteId) throw new Error('Expected a refresh write id')
	clock.mockReturnValue(t + 4_000)
	const second = sample(1)
	expect(second.cacheWriteId).toEqual(expect.any(String))
	expect(second.cacheWriteId).not.toBe(first.cacheWriteId)
	meter.check({
		nowMs: Date.now(),
		cacheRecovery: { written: first.cacheWriteId },
	})
	expect(
		meter.check({
			nowMs: Date.now(),
			cacheRecovery: { completed: cacheRecoveryId, deletedAtMs: t + 3_000 },
		}),
	).toMatchObject({
		cpuMsInWindow: 5_001,
		cacheRefreshAfterMs: 2_000,
	})
})

test('a late put confirmation cannot retire another recovery', () => {
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const meter = new CapabilityProxyCpuWindow()
	const begin = () =>
		meter.check({ nowMs: Date.now(), cacheRecovery: 'begin' }).cacheRecoveryId
	expect(begin()).toBeDefined()
	const sample = () =>
		meter.record({ nowMs: Date.now(), cpuMs: 5_000, reserveCacheWrite: true })
	clock.mockReturnValue(t + 2_000)
	const { cacheWriteId } = sample()
	if (!cacheWriteId) throw new Error('Expected a write id')
	clock.mockReturnValue(t + 62_000)
	const current = begin()
	if (!current) throw new Error('Expected a second recovery')
	meter.check({ nowMs: Date.now(), cacheRecovery: { written: cacheWriteId } })
	expect(sample().cacheWriteReserved).toBe(false)
	expect(
		meter.check({ nowMs: Date.now(), cacheRecovery: { completed: current } })
			.cacheRefreshAfterMs,
	).toBe(2_000)
})
