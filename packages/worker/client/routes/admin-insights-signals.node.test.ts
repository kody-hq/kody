import { expect, test } from 'vitest'
import {
	consumerMedian,
	countTrend,
	insightTab,
	insightSignals,
} from './admin-insights-signals.ts'

test('compares completed periods and excludes the partial bucket', () => {
	expect(countTrend([10, 15, 0])).toEqual({
		current: 15,
		previous: 10,
		typical: 10,
		unusual: false,
	})
	expect(countTrend([1, 2])).toBeNull()
	expect(countTrend([])).toBeNull()
})
test('requires eight valid baseline counts', () => {
	expect(countTrend([...Array<number>(7).fill(10), 100, 0])?.unusual).toBe(
		false,
	)
	expect(countTrend([2, NaN, 4, 0])).toBeNull()
	expect(countTrend([1, -1, 3, 0])).toBeNull()
	expect(countTrend([...Array<number>(8).fill(10), 100, 0])?.unusual).toBe(true)
})
test('flat and sparse baselines tolerate small changes but detect large departures including zero', () => {
	const zeros = Array<number>(10).fill(0)
	expect(countTrend(zeros)?.unusual).toBe(false)
	expect(countTrend([...zeros, 1, 0, 9, 0])?.unusual).toBe(false)
	expect(countTrend([...zeros, 10, 0])?.unusual).toBe(true)
	expect(countTrend([...Array<number>(10).fill(60), 0, 0])?.unusual).toBe(true)
	expect(countTrend([...Array<number>(10).fill(60), 89, 0])?.unusual).toBe(
		false,
	)
})
test('high dispersion suppresses noise and the trailing window forgets older counts', () => {
	expect(countTrend([10, 90, 10, 90, 10, 90, 10, 90, 100, 0])?.unusual).toBe(
		false,
	)
	expect(
		countTrend([
			...Array<number>(20).fill(1),
			...Array<number>(14).fill(60),
			90,
			0,
		]),
	).toMatchObject({ typical: 60, unusual: true })
})
test('outlier comparisons require five listed peers', () => {
	expect(consumerMedian([1, 2, 3, 90])).toBe(0)
	expect(consumerMedian([90, 10, 3, 2, 1, 8])).toBe(5.5)
})
test('unknown and missing tabs fall back to growth', () => {
	expect(insightTab('cost')).toBe('cost')
	for (const input of [null, undefined, 'bad', 'constructor'])
		expect(insightTab(input)).toBe('growth')
})

test('quiet dashboards have no actions and an auth spike points to the right card', () => {
	const data: Parameters<typeof insightSignals>[0] = {
		signupsByWeek: [],
		usageByMonth: [],
		emailByDay: [],
		emailDeliveryByDay: [],
		authByDay: Array.from({ length: 12 }, (_, i) => ({
			day: `2026-12-${String(i + 1).padStart(2, '0')}`,
			success: 20,
			failure: 2,
			rateLimited: 1,
		})),
		runLogCompleteness: {
			complete: true,
			snapshotUpdatedAt: null,
			usersLoaded: 0,
			usersAttempted: 0,
		},
		entitlementPressure: [],
		packageErrorRate: {
			available: false,
			updatedAt: null,
			environment: null,
			day: null,
			hour: null,
			lastAlertAt: null,
			concentration: null,
		},
		dynamicWorkerCost: {
			uniqueWorkerDays: 0,
			customerCodeCpuMs: 0,
			customerCodeCpuGrossUsd: 0,
			estimatedGrossUsd: 0,
			usdPerUniqueDay: 0,
			includedPerAccountMonth: 0,
			topConsumers: [],
			riskConsumers: [],
		},
	}
	expect(insightSignals(data).items).toEqual([])
	const sampled = insightSignals({
		...data,
		entitlementPressure: [
			{
				username: 'example',
				stableUserId: 'user',
				plan: 'free',
				pressuredResources: [
					{
						resource: 'saved_packages',
						label: 'Saved packages',
						current: 10,
						limit: 10,
						percentOfLimit: 100,
					},
				],
			},
		],
	})
	expect(sampled.items).toMatchObject([
		{
			target: 'limits',
			reason: expect.stringContaining(
				'top 15 accounts by event count this month',
			),
		},
	])
	data.authByDay[10]!.failure = 28
	expect(insightSignals(data).items).toMatchObject([
		{
			tab: 'email',
			target: 'auth',
			reason: expect.stringContaining('29 yesterday'),
			action: 'Inspect auth pulse',
		},
	])
	data.runLogCompleteness.complete = false
	expect(insightSignals(data).items[0]).toMatchObject({
		tab: 'reliability',
		target: 'outcomes',
	})
})
