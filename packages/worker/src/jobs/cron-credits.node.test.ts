import { expect, test, vi } from 'vitest'
import { projectedJobRuns } from './schedule.ts'
import { projectedCronSpend, readCronFunding } from './cron-credits.ts'
import { monthlyCreditCapNanos } from '#worker/billing/tracked-counter.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { buildWaitingStatusItems } from '#universal/waiting.ts'

const { meter, controls } = vi.hoisted(() => ({
	meter: vi.fn(),
	controls: vi.fn(),
}))
vi.mock('#worker/billing/tracked-usage.ts', () => ({
	readTrackedUsage: meter,
}))
vi.mock('#worker/billing/usage-payments.ts', () => ({
	readUsageControls: controls,
}))

const now = Date.parse('2026-10-01T12:00:00Z')
const end = now + 86400000
const job = {
	timezone: 'UTC',
	expiresAt: null,
	nextRunAt: new Date(now).toISOString(),
	schedule: { type: 'interval', every: '5m' },
} as const

const funding = () =>
	readCronFunding(
		{ SENTRY_ENVIRONMENT: 'production' } as Env,
		ownerIdFromStored('workspace'),
		new Date(now),
	)

const exhausted = {
	cost: 10_000_000_000,
	covered: 10_000_000_000,
	allowanceCents: 1000,
	prepaidMicroUsd: 0,
	creditFunding: {
		eligibleFrom: new Date(now).toISOString(),
		remainingNanos: 0,
	},
}

test('ignores paid plans and workspaces still on a subscription gift', async () => {
	meter.mockResolvedValueOnce({ cost: 0, covered: 0, allowanceCents: 0 })
	expect(await funding()).toBeNull()
	meter.mockResolvedValueOnce({
		...exhausted,
		creditFunding: {
			eligibleFrom: new Date(end).toISOString(),
			remainingNanos: 0,
		},
	})
	expect(await funding()).toBeNull()
	expect(controls).not.toHaveBeenCalled()
})

test('limits exhausted schedules only with auto-refill off and restores the next slot on a grant', async () => {
	meter.mockResolvedValue(exhausted)
	controls.mockResolvedValue({ enabled: true })
	expect((await funding())?.hourly).toBe(false)
	controls.mockResolvedValue({ enabled: false, pending: true })
	const limited = await funding()
	expect(limited?.hourly).toBe(true)
	expect(projectedJobRuns(job, now, end, limited!.hourly)).toBe(24)
	meter.mockResolvedValueOnce({
		...exhausted,
		creditFunding: { ...exhausted.creditFunding, remainingNanos: 5 },
	})
	const restored = await readCronFunding(
		{ SENTRY_ENVIRONMENT: 'production' } as Env,
		ownerIdFromStored('workspace'),
		new Date(now + 300000),
	)
	expect(restored).toEqual({ hourly: false, remaining: 5 })
	expect(projectedJobRuns(job, now, end, restored!.hourly)).toBe(288)
})

test('caps the forecast without treating a safety stop as an empty balance', async () => {
	const funded = {
		...exhausted,
		creditFunding: { ...exhausted.creditFunding, remainingNanos: 1000 },
		prepaidMicroUsd: 1,
	}
	meter.mockResolvedValueOnce({
		...funded,
		cost: monthlyCreditCapNanos - 50,
		legacyDebitNanos: 30,
	})
	expect(await funding()).toEqual({ hourly: false, remaining: 20 })
	meter.mockResolvedValueOnce({ ...funded, cost: monthlyCreditCapNanos })
	expect(await funding()).toEqual({ hourly: false, remaining: 0 })
})

test('projects upcoming slots, expiration, and hourly spacing', () => {
	expect(projectedJobRuns(job, now, end, false)).toBe(288)
	expect(projectedJobRuns(job, now, end, true)).toBe(24)
	expect(
		projectedJobRuns(
			{ ...job, expiresAt: new Date(now + 1).toISOString() },
			now,
			end,
			false,
		),
	).toBe(1)
	const cron = {
		...job,
		schedule: { type: 'cron', expression: '*/5 12 * * *' },
	} as const
	expect(projectedJobRuns(cron, now, end, false)).toBe(12)
	expect(projectedJobRuns(cron, now, end, true)).toBe(1)
	expect(
		projectedJobRuns(
			{ ...job, nextRunAt: new Date(end).toISOString() },
			now,
			end,
			false,
		),
	).toBe(0)
})

test('applies run, CPU and read pricing once', () => {
	expect(
		projectedCronSpend(2, {
			package_id: 'example',
			workerDays: 1,
			cpu: 10,
			reads: 200,
			days: 2,
		}),
	).toBe(5041000)
})

test('run-out card links to the workspace Usage page and clears with the signal', () => {
	const signals = { errorRate: null, entitlementCaps: [], firstUseMissing: [] }
	expect(buildWaitingStatusItems(signals, 'example')).toEqual([])
	expect(
		buildWaitingStatusItems({ ...signals, cronRunout: true }, 'example'),
	).toMatchObject([{ href: '/@example/-/usage' }])
})
