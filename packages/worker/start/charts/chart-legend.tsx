/** @jsxImportSource @emotion/react */

import { colors, spacing, typography } from '#universal/styles/tokens.ts'

type ChartLegendItem = {
	id?: string
	label: string
	color: string
	value?: string
}

type ChartLegendProps = {
	items: Array<ChartLegendItem>
	vertical?: boolean
}

/** Wrapped inline legend of colored dots for the larger charts. */
export function ChartLegend(props: ChartLegendProps) {
	return (
		<ul
			aria-label="Chart legend"
			css={{
				listStyle: 'none',
				margin: 0,
				padding: 0,
				display: 'flex',
				flexDirection: props.vertical ? 'column' : 'row',
				flexWrap: props.vertical ? 'nowrap' : 'wrap',
				gap: `${spacing.xs} ${spacing.lg}`,
			}}
		>
			{props.items.map((item) => (
				<li
					key={item.id ?? item.label}
					css={{
						display: 'flex',
						alignItems: 'center',
						gap: spacing.sm,
						fontSize: typography.fontSize.sm,
						color: colors.textMuted,
					}}
				>
					<span
						aria-hidden="true"
						css={{
							width: '0.625rem',
							height: '0.625rem',
							borderRadius: '999px',
							backgroundColor: item.color,
							flexShrink: 0,
						}}
					/>
					<span css={{ overflowWrap: 'anywhere' }}>{item.label}</span>
					{item.value ? (
						<span
							css={{
								color: colors.text,
								fontWeight: typography.fontWeight.medium,
								fontVariantNumeric: 'tabular-nums',
							}}
						>
							{item.value}
						</span>
					) : null}
				</li>
			))}
		</ul>
	)
}
