import type { FeatureFlagSuccessMetricMeasure } from './registry.ts'
import type { AdminFeatureFlag, FeatureFlagMetricCohort } from './types.ts'

/** UI rule, not a backend field: fair cohorts need at least this many users. */
export const minMetricCohortUsers = 10

export type MetricKind = 'on-track' | 'behind' | 'not-enough-data' | 'no-metric'

export type MetricComparisonMode = 'none' | 'on-vs-off' | 'target'

export type MetricView = {
	kind: MetricKind
	mode: MetricComparisonMode
	label: string
	tone: 'accent' | 'neutral' | 'warning' | 'danger'
	detail: string
	verdict: string
	onValue: number | null
	offValue: number | null
	targetValue: number | null
	onDisplay: string
	offDisplay: string
	targetDisplay: string | null
	onSample: string
	offSample: string
}

export function formatMetricMeasureLabel(
	measure: FeatureFlagSuccessMetricMeasure,
): string {
	switch (measure) {
		case 'event_count':
			return 'event count'
		case 'error_rate':
			return 'error rate'
		case 'avg_duration_ms':
			return 'average duration'
		default:
			measure satisfies never
			return measure
	}
}

export function cohortMeasureValue(
	measure: FeatureFlagSuccessMetricMeasure,
	cohort: FeatureFlagMetricCohort,
): number | null {
	switch (measure) {
		case 'event_count':
			return cohort.users === 0 ? null : cohort.eventCount / cohort.users
		case 'error_rate':
			return cohort.errorRate
		case 'avg_duration_ms':
			return cohort.avgDurationMs
		default:
			measure satisfies never
			return null
	}
}

export function formatCohortMeasure(
	measure: FeatureFlagSuccessMetricMeasure,
	value: number | null,
): string {
	if (value === null) return 'n/a'
	switch (measure) {
		case 'event_count':
			return `${value.toFixed(1)} / user`
		case 'error_rate':
			return `${(value * 100).toFixed(1)}%`
		case 'avg_duration_ms':
			return `${Math.round(value)} ms`
		default:
			measure satisfies never
			return 'n/a'
	}
}

function formatSample(cohort: FeatureFlagMetricCohort): string {
	const users = `${cohort.users} user${cohort.users === 1 ? '' : 's'}`
	const events = `${cohort.eventCount} event${cohort.eventCount === 1 ? '' : 's'}`
	return `${users} · ${events}`
}

function emptyMetricView(
	kind: MetricKind,
	mode: MetricComparisonMode,
	label: string,
	tone: MetricView['tone'],
	detail: string,
	verdict: string,
	targetValue: number | null = null,
	targetDisplay: string | null = null,
): MetricView {
	return {
		kind,
		mode,
		label,
		tone,
		detail,
		verdict,
		onValue: null,
		offValue: null,
		targetValue,
		onDisplay: 'n/a',
		offDisplay: 'n/a',
		targetDisplay,
		onSample: '',
		offSample: '',
	}
}

export function summarizeFeatureFlagMetric(flag: AdminFeatureFlag): MetricView {
	if (flag.stale || !flag.successMetric) {
		return emptyMetricView(
			'no-metric',
			'none',
			'No metric',
			'neutral',
			flag.stale ? 'Stale flags are not measured' : 'None declared',
			flag.stale
				? 'Stale flags are absent from the registry, so they have no success metric.'
				: 'This flag does not declare a success metric, so there is no on/off readout.',
		)
	}

	const { measure, goal, target } = flag.successMetric
	const hasTarget = target !== undefined && Number.isFinite(target)
	const mode: MetricComparisonMode = hasTarget ? 'target' : 'on-vs-off'
	const targetValue = hasTarget ? target : null
	const targetDisplay = hasTarget ? formatCohortMeasure(measure, target) : null
	const readout = flag.metricReadout

	if (!readout) {
		return emptyMetricView(
			'not-enough-data',
			mode,
			'Not enough data',
			'neutral',
			'No readout yet',
			'A success metric is declared, but no month-to-date readout is attached yet.',
			targetValue,
			targetDisplay,
		)
	}
	if (readout.status === 'unavailable') {
		return emptyMetricView(
			'not-enough-data',
			mode,
			'Not enough data',
			'neutral',
			'Readout unavailable',
			readout.reason,
			targetValue,
			targetDisplay,
		)
	}

	const onValue = cohortMeasureValue(measure, readout.on)
	const offValue = cohortMeasureValue(measure, readout.off)
	const onDisplay = formatCohortMeasure(measure, onValue)
	const offDisplay = formatCohortMeasure(measure, offValue)
	const onSample = formatSample(readout.on)
	const offSample = formatSample(readout.off)
	const excluded = readout.overrideUsers + readout.orgOverrideUsers
	const excludedNote =
		excluded > 0
			? ` ${readout.overrideUsers} user and ${readout.orgOverrideUsers} org override users are excluded from the fair comparison.`
			: ''

	function withValues(
		kind: MetricKind,
		label: string,
		tone: MetricView['tone'],
		detail: string,
		verdict: string,
	): MetricView {
		return {
			kind,
			mode,
			label,
			tone,
			detail,
			verdict,
			onValue,
			offValue,
			targetValue,
			onDisplay,
			offDisplay,
			targetDisplay,
			onSample,
			offSample,
		}
	}

	if (hasTarget && targetDisplay !== null) {
		if (readout.on.users < minMetricCohortUsers) {
			if (readout.on.users === 0 && excluded > 0) {
				return withValues(
					'not-enough-data',
					'Not enough data',
					'neutral',
					'No fair on cohort',
					`There is no fair on cohort to compare against the ${targetDisplay} target: override users are excluded.${excludedNote} A comparable readout needs at least ${minMetricCohortUsers} users in the fair on cohort.`,
				)
			}
			const short = `${readout.on.users} on user${readout.on.users === 1 ? '' : 's'} (need ${minMetricCohortUsers})`
			return withValues(
				'not-enough-data',
				'Not enough data',
				'neutral',
				short,
				`Sample is too small to compare against the ${targetDisplay} target: ${onSample} on. A comparable readout needs at least ${minMetricCohortUsers} users in the fair on cohort.${excludedNote}`,
			)
		}
		if (onValue === null) {
			return withValues(
				'not-enough-data',
				'Not enough data',
				'neutral',
				'On cohort has no measure',
				`The fair on cohort does not have a ${formatMetricMeasureLabel(measure)} this window.`,
			)
		}
		const onTrack = goal === 'increase' ? onValue >= target : onValue <= target
		const detail =
			measure === 'event_count'
				? goal === 'increase' && target > 0
					? `${onValue.toFixed(1)} / ${target.toFixed(1)} / user (${Math.round((onValue / target) * 100)}%)`
					: `${onValue.toFixed(1)} / ${target.toFixed(1)} / user target`
				: `${onDisplay} / ${targetDisplay} target`
		const measureLabel = formatMetricMeasureLabel(measure)
		const verdict = onTrack
			? goal === 'increase'
				? `The on cohort's ${measureLabel} (${onDisplay}) meets the ${targetDisplay} target.`
				: `The on cohort's ${measureLabel} (${onDisplay}) is at or below the ${targetDisplay} target.`
			: goal === 'increase'
				? `The on cohort's ${measureLabel} (${onDisplay}) is below the ${targetDisplay} target.`
				: `The on cohort's ${measureLabel} (${onDisplay}) is above the ${targetDisplay} target.`
		return withValues(
			onTrack ? 'on-track' : 'behind',
			onTrack ? 'On track' : 'Behind',
			onTrack ? 'accent' : 'warning',
			detail,
			verdict,
		)
	}

	if (
		readout.on.users < minMetricCohortUsers ||
		readout.off.users < minMetricCohortUsers
	) {
		if (readout.on.users === 0 && excluded > 0) {
			return withValues(
				'not-enough-data',
				'Not enough data',
				'neutral',
				'No fair on cohort',
				`There is no fair on cohort to compare: override users are excluded from on/off.${excludedNote} The off cohort has ${readout.off.users} user${readout.off.users === 1 ? '' : 's'}. A comparable readout needs at least ${minMetricCohortUsers} users in each fair cohort.`,
			)
		}
		if (readout.off.users === 0) {
			return withValues(
				'not-enough-data',
				'Not enough data',
				'neutral',
				`No off cohort · on is ${onDisplay}`,
				`The on cohort is ${onDisplay} (${onSample}), but there is no off cohort this window to compare against. A comparable readout needs at least ${minMetricCohortUsers} users in each fair cohort.`,
			)
		}
		const short =
			readout.on.users < minMetricCohortUsers
				? `${readout.on.users} on user${readout.on.users === 1 ? '' : 's'} (need ${minMetricCohortUsers})`
				: `${readout.off.users} off user${readout.off.users === 1 ? '' : 's'} (need ${minMetricCohortUsers})`
		return withValues(
			'not-enough-data',
			'Not enough data',
			'neutral',
			short,
			`Sample is too small to compare on vs off: ${onSample} on, ${offSample} off. A comparable readout needs at least ${minMetricCohortUsers} users in each fair cohort.${excludedNote}`,
		)
	}

	if (onValue === null || offValue === null) {
		return withValues(
			'not-enough-data',
			'Not enough data',
			'neutral',
			'A cohort has no measure',
			`At least one fair cohort does not have a ${formatMetricMeasureLabel(measure)} this window.`,
		)
	}

	if (onValue === offValue) {
		return withValues(
			'not-enough-data',
			'Even',
			'neutral',
			`Even with off · ${onDisplay}`,
			`The on and off cohorts are even at ${onDisplay}. The goal is to ${goal} ${formatMetricMeasureLabel(measure)}.`,
		)
	}

	const better = goal === 'increase' ? onValue > offValue : onValue < offValue
	const change =
		offValue === 0 ? null : (onValue - offValue) / Math.abs(offValue)
	const changeShort =
		change === null
			? null
			: `${change >= 0 ? '+' : '-'}${Math.abs(change * 100).toFixed(0)}%`
	const relative =
		change === null
			? `${onDisplay} vs ${offDisplay} off`
			: `${Math.abs(change * 100).toFixed(0)}% ${change > 0 ? 'higher' : 'lower'} than off`
	const detail =
		measure === 'event_count'
			? changeShort
				? `${onValue.toFixed(1)} vs ${offValue.toFixed(1)} / user (${changeShort})`
				: `${onValue.toFixed(1)} vs ${offValue.toFixed(1)} / user`
			: changeShort
				? `${onDisplay} vs ${offDisplay} (${changeShort})`
				: `${onDisplay} vs ${offDisplay}`

	if (better) {
		return withValues(
			'on-track',
			'On track',
			'accent',
			detail,
			`The on cohort's ${formatMetricMeasureLabel(measure)} is ${relative}, which is the goal.`,
		)
	}

	return withValues(
		'behind',
		'Behind',
		'warning',
		detail,
		`The on cohort's ${formatMetricMeasureLabel(measure)} is ${relative}, but the goal is to ${goal} it.`,
	)
}
