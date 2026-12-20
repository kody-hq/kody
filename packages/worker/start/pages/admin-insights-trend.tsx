import { css } from '@tokenami/css'
import { formatIntegerNumber } from '#client/charts/chart-theme.ts'
import type { countTrend } from '#client/routes/admin-insights-signals.ts'
import { colors, typography } from '#universal/styles/tokens.ts'

export function Trend({
	trend,
	label,
	period,
}: {
	trend: ReturnType<typeof countTrend>
	label: string
	period: 'day' | 'week' | 'month'
}) {
	if (!trend) return null
	const change = trend.current - trend.previous
	const direction = change > 0 ? '↑' : '↓'
	return (
		<p
			{...css({
				'--margin': 0,
				'--font-size': typography.fontSize.sm,
				'--font-variant-numeric': 'tabular-nums',
			})}
		>
			{label} {period === 'day' ? 'yesterday' : `last ${period}`}{' '}
			<strong>{formatIntegerNumber(trend.current)}</strong>
			{' · '}
			{change === 0
				? 'Unchanged'
				: `${direction} ${formatIntegerNumber(Math.abs(change))}`}{' '}
			vs prior {period}
			{trend.unusual ? (
				<strong {...css({ '--color': colors.warningText })}> · Unusual</strong>
			) : null}
		</p>
	)
}
