import { css } from '@tokenami/css'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
type ChartLegendItem = {
	label: string
	color: string
	value?: string
}
type ChartLegendProps = {
	items: Array<ChartLegendItem>
}
/** Wrapped inline legend of colored dots for the larger charts. */
export function ChartLegend(props: ChartLegendProps) {
	return (
		<ul
			{...css({
				'--list-style': 'none',
				'--margin': 0,
				'--padding': 0,
				'--display': 'flex',
				'--flex-wrap': 'wrap',
				'--gap': `${spacing.xs} ${spacing.lg}`,
			})}
		>
			{props.items.map((item) => (
				<li
					key={item.label}
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.sm,
						'--font-size': typography.fontSize.sm,
						'--color': colors.textMuted,
					})}
				>
					<span
						aria-hidden="true"
						{...css({
							'--width': '0.625rem',
							'--height': '0.625rem',
							'--border-radius': '999px',
							'--background-color': item.color,
							'--flex-shrink': 0,
						})}
					/>
					{item.label}
					{item.value ? (
						<span
							{...css({
								'--color': colors.text,
								'--font-weight': typography.fontWeight.medium,
								'--font-variant-numeric': 'tabular-nums',
							})}
						>
							{item.value}
						</span>
					) : null}
				</li>
			))}
		</ul>
	)
}
