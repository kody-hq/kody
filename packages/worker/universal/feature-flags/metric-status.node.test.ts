import { expect, test } from 'vitest'
import {
	minMetricCohortUsers,
	summarizeFeatureFlagMetric,
} from './metric-status.ts'
import type {
	AdminFeatureFlag,
	AdminFeatureFlagMetricReadout,
	FeatureFlagMetricCohort,
} from './types.ts'

const emptyCohort: FeatureFlagMetricCohort = {
	users: 0,
	eventCount: 0,
	errorCount: 0,
	errorRate: null,
	avgDurationMs: null,
}

function cohort(
	users: number,
	eventCount: number,
	errorRate: number | null = null,
	avgDurationMs: number | null = null,
): FeatureFlagMetricCohort {
	return { users, eventCount, errorCount: 0, errorRate, avgDurationMs }
}

function readout(
	input: Partial<Extract<AdminFeatureFlagMetricReadout, { status: 'ok' }>> & {
		on: FeatureFlagMetricCohort
		off: FeatureFlagMetricCohort
	},
): AdminFeatureFlagMetricReadout {
	return {
		status: 'ok',
		windowStart: '2026-12-01T00:00:00.000Z',
		windowEnd: '2026-12-01T15:00:00.000Z',
		override: emptyCohort,
		overrideUsers: 0,
		orgOverride: emptyCohort,
		orgOverrideUsers: 0,
		mixedUsers: 0,
		...input,
	}
}

function makeFlag(overrides: Partial<AdminFeatureFlag> = {}): AdminFeatureFlag {
	return {
		key: 'test-flag',
		description: 'Test flag',
		defaultEnabled: false,
		defaultAudience: 'everyone',
		stale: false,
		successMetric: {
			eventType: 'execute',
			measure: 'event_count',
			goal: 'increase',
			hypothesis: 'Users run more execute calls.',
		},
		metricReadout: readout({
			on: cohort(42, 318),
			off: cohort(210, 974),
		}),
		global: null,
		overrides: [],
		orgOverrides: [],
		...overrides,
	}
}

test('no metric for unmeasured and stale flags', () => {
	const unmeasured = summarizeFeatureFlagMetric(
		makeFlag({ successMetric: null, metricReadout: undefined }),
	)
	expect(unmeasured.kind).toBe('no-metric')
	expect(unmeasured.label).toBe('No metric')
	expect(unmeasured.detail).toBe('None declared')

	const stale = summarizeFeatureFlagMetric(makeFlag({ stale: true }))
	expect(stale.kind).toBe('no-metric')
	expect(stale.detail).toBe('Stale flags are not measured')
})

test('not enough data when readout is missing or unavailable', () => {
	const missing = summarizeFeatureFlagMetric(
		makeFlag({ metricReadout: undefined }),
	)
	expect(missing.kind).toBe('not-enough-data')
	expect(missing.detail).toBe('No readout yet')

	const unavailable = summarizeFeatureFlagMetric(
		makeFlag({
			metricReadout: { status: 'unavailable', reason: 'Analytics offline' },
		}),
	)
	expect(unavailable.kind).toBe('not-enough-data')
	expect(unavailable.detail).toBe('Readout unavailable')
	expect(unavailable.verdict).toBe('Analytics offline')
})

test('not enough data for small cohorts, override-only exposure, and missing off cohort', () => {
	const smallOn = summarizeFeatureFlagMetric(
		makeFlag({
			metricReadout: readout({
				on: cohort(minMetricCohortUsers - 1, 90),
				off: cohort(100, 500),
			}),
		}),
	)
	expect(smallOn.kind).toBe('not-enough-data')
	expect(smallOn.detail).toBe('9 on users (need 10)')

	const smallOff = summarizeFeatureFlagMetric(
		makeFlag({
			metricReadout: readout({
				on: cohort(25, 100),
				off: cohort(4, 20),
			}),
		}),
	)
	expect(smallOff.kind).toBe('not-enough-data')
	expect(smallOff.detail).toBe('4 off users (need 10)')

	const overrideOnly = summarizeFeatureFlagMetric(
		makeFlag({
			metricReadout: readout({
				on: emptyCohort,
				off: cohort(198, 640),
				orgOverride: cohort(8, 22),
				orgOverrideUsers: 8,
			}),
		}),
	)
	expect(overrideOnly.kind).toBe('not-enough-data')
	expect(overrideOnly.detail).toBe('No fair on cohort')

	const missingOff = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'git_push',
				measure: 'error_rate',
				goal: 'decrease',
				hypothesis: 'Lower error rate.',
			},
			metricReadout: readout({
				on: cohort(64, 890, 0.012, 1840),
				off: emptyCohort,
			}),
		}),
	)
	expect(missingOff.kind).toBe('not-enough-data')
	expect(missingOff.detail).toBe('No off cohort · on is 1.2%')
})

test('event_count compares per-user rates, not raw totals', () => {
	// Raw total for on (318) is much smaller than off (974),
	// but per-user rate is 7.57 vs 4.64 (+63%), so goal=increase is on track.
	const result = summarizeFeatureFlagMetric(makeFlag())
	expect(result.kind).toBe('on-track')
	expect(result.mode).toBe('on-vs-off')
	expect(result.label).toBe('On track')
	expect(result.detail).toBe('7.6 vs 4.6 / user (+63%)')

	// Flip goal to decrease: higher per-user rate is behind.
	const behind = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'dynamic_worker_day',
				measure: 'event_count',
				goal: 'decrease',
				hypothesis: 'Fewer worker-days per user.',
			},
			metricReadout: readout({
				on: cohort(11, 28),
				off: cohort(240, 410),
			}),
		}),
	)
	expect(behind.kind).toBe('behind')
	expect(behind.label).toBe('Behind')
	expect(behind.detail).toBe('2.5 vs 1.7 / user (+49%)')
})

test('on-vs-off error_rate and avg_duration_ms for increase and decrease', () => {
	const errorRateOnTrack = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'git_push',
				measure: 'error_rate',
				goal: 'decrease',
				hypothesis: 'Fewer push errors.',
			},
			metricReadout: readout({
				on: cohort(20, 200, 0.01, 500),
				off: cohort(40, 400, 0.04, 600),
			}),
		}),
	)
	expect(errorRateOnTrack.kind).toBe('on-track')
	expect(errorRateOnTrack.detail).toBe('1.0% vs 4.0% (-75%)')

	const durationBehind = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'execute',
				measure: 'avg_duration_ms',
				goal: 'decrease',
				hypothesis: 'Faster runs.',
			},
			metricReadout: readout({
				on: cohort(15, 150, 0.01, 600),
				off: cohort(30, 300, 0.01, 400),
			}),
		}),
	)
	expect(durationBehind.kind).toBe('behind')
	expect(durationBehind.detail).toBe('600 ms vs 400 ms (+50%)')

	const even = summarizeFeatureFlagMetric(
		makeFlag({
			metricReadout: readout({
				on: cohort(10, 50),
				off: cohort(20, 100),
			}),
		}),
	)
	expect(even.kind).toBe('not-enough-data')
	expect(even.label).toBe('Even')
})

test('optional target evaluates fair on cohort against target for increase and decrease', () => {
	const increaseBehind = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'execute',
				measure: 'event_count',
				goal: 'increase',
				hypothesis: 'Reach 10 runs per user.',
				target: 10,
			},
			metricReadout: readout({
				on: cohort(42, 318),
				off: cohort(210, 974),
			}),
		}),
	)
	expect(increaseBehind.kind).toBe('behind')
	expect(increaseBehind.mode).toBe('target')
	expect(increaseBehind.detail).toBe('7.6 / 10.0 / user (76%)')
	expect(increaseBehind.targetDisplay).toBe('10.0 / user')

	const increaseOnTrack = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'execute',
				measure: 'event_count',
				goal: 'increase',
				hypothesis: 'Reach 10 runs per user.',
				target: 10,
			},
			metricReadout: readout({
				on: cohort(20, 200),
				off: emptyCohort,
			}),
		}),
	)
	expect(increaseOnTrack.kind).toBe('on-track')
	expect(increaseOnTrack.mode).toBe('target')
	expect(increaseOnTrack.detail).toBe('10.0 / 10.0 / user (100%)')

	const decreaseBehind = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'git_push',
				measure: 'error_rate',
				goal: 'decrease',
				hypothesis: 'Keep error rate at or below 1%.',
				target: 0.01,
			},
			metricReadout: readout({
				on: cohort(64, 890, 0.012, 1840),
				off: emptyCohort,
			}),
		}),
	)
	expect(decreaseBehind.kind).toBe('behind')
	expect(decreaseBehind.mode).toBe('target')
	expect(decreaseBehind.detail).toBe('1.2% / 1.0% target')

	const decreaseOnTrack = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'git_push',
				measure: 'error_rate',
				goal: 'decrease',
				hypothesis: 'Keep error rate at or below 1%.',
				target: 0.01,
			},
			metricReadout: readout({
				on: cohort(64, 890, 0.01, 1840),
				off: emptyCohort,
			}),
		}),
	)
	expect(decreaseOnTrack.kind).toBe('on-track')
	expect(decreaseOnTrack.detail).toBe('1.0% / 1.0% target')

	const durationTargetOnTrack = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'execute',
				measure: 'avg_duration_ms',
				goal: 'decrease',
				hypothesis: 'Keep duration under 500 ms.',
				target: 500,
			},
			metricReadout: readout({
				on: cohort(25, 250, 0.01, 420),
				off: cohort(50, 500, 0.02, 700),
			}),
		}),
	)
	expect(durationTargetOnTrack.kind).toBe('on-track')
	expect(durationTargetOnTrack.detail).toBe('420 ms / 500 ms target')
})

test('target still requires at least 10 fair on users', () => {
	const tooSmall = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'execute',
				measure: 'event_count',
				goal: 'increase',
				hypothesis: 'Reach 10 runs per user.',
				target: 10,
			},
			metricReadout: readout({
				on: cohort(9, 180),
				off: cohort(100, 200),
			}),
		}),
	)
	expect(tooSmall.kind).toBe('not-enough-data')
	expect(tooSmall.mode).toBe('target')
	expect(tooSmall.detail).toBe('9 on users (need 10)')

	const overrideOnly = summarizeFeatureFlagMetric(
		makeFlag({
			successMetric: {
				eventType: 'execute',
				measure: 'event_count',
				goal: 'increase',
				hypothesis: 'Reach 10 runs per user.',
				target: 10,
			},
			metricReadout: readout({
				on: emptyCohort,
				off: cohort(100, 200),
				override: cohort(15, 300),
				overrideUsers: 15,
			}),
		}),
	)
	expect(overrideOnly.kind).toBe('not-enough-data')
	expect(overrideOnly.detail).toBe('No fair on cohort')
})
