import { expect, test, vi } from 'vitest'
import { projectedJobRuns } from './schedule.ts'
import {
	projectedCronSpend,
	remainingCronCredits,
	readCronFunding,
} from './cron-credits.ts'
import { monthlyCreditCapNanos } from '#worker/billing/tracked-counter.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { buildWaitingStatusItems } from '#universal/waiting.ts'

const { wallet, controls } = vi.hoisted(() => ({
	wallet: vi.fn(),
	controls: vi.fn(),
}))
vi.mock('#worker/billing/credit-wallet.ts', () => ({
	readCreditWallet: wallet,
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

test('checks fresh wallet and auto-refill settings including pending payments', async () => {
	const funding = () =>
		readCronFunding(
			{ SENTRY_ENVIRONMENT: 'production' } as Env,
			ownerIdFromStored('workspace'),
			new Date(now),
		)
	wallet.mockResolvedValue({ balanceMicroUsd: 0 })
	controls.mockResolvedValue({ enabled: false, pending: true })
	expect((await funding())?.hourly).toBe(true)
	controls.mockResolvedValue({ enabled: true })
	expect((await funding())?.hourly).toBe(false)
	controls.mockResolvedValue({ enabled: false })
	wallet.mockResolvedValue({ balanceMicroUsd: 1 })
	expect((await funding())?.hourly).toBe(false)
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

test('applies run, CPU and read pricing once and respects reserved funds and cap', () => {
	expect(
		projectedCronSpend(2, {
			package_id: 'example',
			workerDays: 1,
			cpu: 10,
			reads: 200,
			days: 2,
		}),
	).toBe(5041000)
	const snapshot = {
		cost: 100,
		covered: 100,
		allowanceCents: 1,
		prepaidMicroUsd: 1,
	}
	expect(remainingCronCredits(snapshot, 1000)).toBe(10000900)
	expect(
		remainingCronCredits(
			{ ...snapshot, cost: monthlyCreditCapNanos - 50, legacyDebitNanos: 30 },
			1000,
		),
	).toBe(20)
	expect(
		remainingCronCredits(
			{ ...snapshot, covered: 10000000, prepaidMicroUsd: 0 },
			1000,
		),
	).toBe(0)
})

test('run-out card links to the workspace Usage page and clears with the signal', () => {
	const signals = { errorRate: null, entitlementCaps: [], firstUseMissing: [] }
	expect(buildWaitingStatusItems(signals, 'example')).toEqual([])
	expect(
		buildWaitingStatusItems({ ...signals, cronRunout: true }, 'example'),
	).toMatchObject([{ href: '/@example/-/usage' }])
})
