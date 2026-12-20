import { css } from '@tokenami/css'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { tooltipRows } from './tooltip-content.ts'
import { useMemo } from 'react'
import { defineChart } from '@tanstack/charts'
import { Chart } from './chart.tsx'
import { pie, polar, radialArc, radialText } from '@tanstack/charts/polar'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { workbookContrastTextColor } from '#universal/workbook-display.ts'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import {
	chartEmptyFill,
	formatIntegerNumber,
	formatPercentShare,
} from '#client/charts/chart-theme.ts'

type DonutSlice = {
	id?: string
	label: string
	value: number
	color: string
}

type DonutChartProps = {
	slices: Array<DonutSlice>
	centerLabel: string
	filled?: boolean
	formatValue?: (value: number) => string
	ariaLabel: string
	/** Text shown when every slice is zero. */
	emptyText?: string
	showLegend?: boolean
	sliceLabel?: 'value' | 'percentage'
	size?: number
}

export function DonutChart(props: DonutChartProps) {
	const {
		slices,
		centerLabel,
		filled = false,
		sliceLabel,
		ariaLabel,
		formatValue = formatIntegerNumber,
	} = props
	const total = slices.reduce((sum, slice) => sum + slice.value, 0)
	const definition = useMemo(() => {
		const arcs = pie(
			total > 0
				? slices
				: [{ label: centerLabel, value: 1, color: chartEmptyFill }],
			{ value: 'value' },
		)
		const labels =
			sliceLabel && total > 0
				? arcs.filter(({ fraction }) => fraction >= 0.04)
				: []
		return defineChart({
			marks: [
				polar({
					scales: {
						angle: null,
						radius: null,
						...(labels.length
							? {
									'slice-label-angle': {
										channel: 'angle' as const,
										scale: scaleLinear().domain([0, 2 * Math.PI]),
									},
									'slice-label-radius': {
										channel: 'radius' as const,
										scale: scaleLinear().domain([0, 1]),
									},
								}
							: {}),
					},
					inset: 11,
					marks: [
						radialArc(arcs, {
							key: (slice) => slice.id ?? slice.label,
							fill: (slice) => slice.color,
							innerRadius: ({ radius }) => (filled ? 0 : (radius * 53) / 79),
						}),
						...(labels.length
							? [
									radialText(labels, {
										id: 'slice-data-labels',
										angle: 'angle',
										angleScale: 'slice-label-angle',
										radius: () => (filled ? 0.65 : 0.83),
										radiusScale: 'slice-label-radius',
										key: (slice) => slice.id ?? slice.label,
										text: (slice) =>
											sliceLabel === 'percentage'
												? formatPercentShare(slice.fraction)
												: formatValue(slice.value),
										fill: (slice) =>
											/^#[0-9a-f]{6}$/i.test(slice.color)
												? workbookContrastTextColor(slice.color)
												: colors.text,
										fontSize: 11,
										fontWeight: 600,
									}),
								]
							: []),
					],
				}),
			],
			scales: { x: null, y: null },
			guides: false,
			tooltip:
				total > 0
					? {
							use: tooltip,
							portal,
							content: (points, context) =>
								tooltipRows(points, context, (datum) => ({
									label: datum.label,
									value: `${formatValue(datum.value)} (${formatPercentShare(datum.fraction)})`,
								})),
						}
					: undefined,
		})
	}, [slices, total, centerLabel, formatValue, filled, sliceLabel])
	return (
		<div
			{...css({
				'--display': 'flex',
				'--gap': spacing.lg,
				'--align-items': 'center',
				'--flex-wrap': 'wrap',
			})}
		>
			<div
				{...css({
					'--position': 'relative',
					'--width': `${props.size ?? 180}px`,
					'--max-width': '100%',
					'--flex-shrink': 0,
				})}
			>
				<Chart
					definition={definition}
					height={props.size ?? 180}
					initialWidth={props.size ?? 180}
					ariaLabel={ariaLabel}
				/>
				{!filled && (
					<div
						{...css({
							'--position': 'absolute',
							'--inset': '0',
							'--display': 'flex',
							'--flex-direction': 'column',
							'--align-items': 'center',
							'--justify-content': 'center',
							'--pointer-events': 'none',
						})}
					>
						<span
							{...css({
								'--color': colors.text,
								'--font-size': '26px',
								'--font-weight': typography.fontWeight.semibold,
							})}
						>
							{formatValue(total)}
						</span>
						<span
							{...css({ '--color': colors.textMuted, '--font-size': '11px' })}
						>
							{centerLabel}
						</span>
					</div>
				)}
			</div>
			{props.showLegend !== false ? (
				<ul
					{...css({
						'--list-style': 'none',
						'--margin': 0,
						'--padding': 0,
						'--display': 'grid',
						'--gap': spacing.xs,
						'--min-width': '0',
					})}
				>
					{total <= 0 ? (
						<li
							{...css({
								'--color': colors.textMuted,
								'--font-size': typography.fontSize.sm,
							})}
						>
							{props.emptyText ?? 'No data yet.'}
						</li>
					) : (
						slices
							.filter((slice) => slice.value > 0)
							.map((slice) => (
								<li
									key={slice.id ?? slice.label}
									{...css({
										'--display': 'flex',
										'--align-items': 'center',
										'--gap': spacing.sm,
										'--font-size': typography.fontSize.sm,
										'--color': colors.text,
									})}
								>
									<span
										aria-hidden="true"
										{...css({
											'--width': '0.625rem',
											'--height': '0.625rem',
											'--border-radius': '999px',
											'--background-color': slice.color,
											'--flex-shrink': 0,
										})}
									/>
									<span
										{...css({
											'--min-width': '0',
											'--overflow-wrap': 'anywhere',
										})}
									>
										{slice.label}
									</span>
									<span
										{...css({
											'--color': colors.textMuted,
											'--white-space': 'nowrap',
											'--margin-left': 'auto',
											'--padding-left': spacing.sm,
											'--font-variant-numeric': 'tabular-nums',
										})}
									>
										{formatValue(slice.value)} ·{' '}
										{formatPercentShare(slice.value / total)}
									</span>
								</li>
							))
					)}
				</ul>
			) : null}
		</div>
	)
}
