import { useMemo } from 'react'
import { boxY, defineChart } from '@tanstack/charts'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { formatCompactNumber } from '#client/charts/chart-theme.ts'
import { Chart } from './chart.tsx'
import { tooltipRows } from './tooltip-content.ts'

type Distribution = { label: string; color: string; values: Array<number> }

export function BoxWhiskerChart({
	distributions,
	ariaLabel,
	height,
	xAxisTitle,
	yAxisTitle,
	valueAxisRange,
	hideGridlines,
	reverseDomain,
}: {
	distributions: Array<Distribution>
	ariaLabel: string
	height: number
	xAxisTitle?: string
	yAxisTitle?: string
	valueAxisRange?: [number, number]
	hideGridlines?: boolean
	reverseDomain?: boolean
}) {
	const definition = useMemo(() => {
		const observations = new Map<
			string,
			Array<{ group: number; value: number; id: string }>
		>()
		for (const [group, { color, values }] of distributions.entries()) {
			const points = observations.get(color) ?? []
			for (const [index, value] of values.entries())
				points.push({ group, value, id: group + ':' + index })
			observations.set(color, points)
		}
		const tickEvery = Math.max(1, Math.ceil(distributions.length / 8))
		return defineChart({
			clip: Boolean(valueAxisRange),
			marks: Array.from(observations, ([color, points]) =>
				boxY(points, {
					x: 'group',
					y: 'value',
					key: 'id',
					fill: color,
					stroke: color,
					fillOpacity: 0.35,
				}),
			),
			scales: {
				x: {
					scale: () => scaleBand<number>().padding(0.4),
					domain: distributions.map((_, index) => index),
					reverse: reverseDomain,
					axis: {
						label: xAxisTitle,
						ticks: {
							values: distributions.flatMap((_, index) =>
								index % tickEvery === 0 ? [index] : [],
							),
							format: (index: number) => distributions[index]?.label ?? '',
						},
					},
				},
				y: {
					scale: valueAxisRange
						? scaleLinear().domain(valueAxisRange)
						: scaleLinear,
					nice: !valueAxisRange,
					grid: !hideGridlines,
					axis: { label: yAxisTitle, ticks: { format: formatCompactNumber } },
				},
			},
			tooltip: {
				use: tooltip,
				content: (points, context) =>
					tooltipRows(points, context, (row) => ({
						label: distributions[row.category]?.label ?? '',
						value:
							row.kind === 'outlier'
								? 'Outlier: ' + formatCompactNumber(row.value)
								: [
										'Low ' + formatCompactNumber(row.whiskerLow),
										'Q1 ' + formatCompactNumber(row.q1),
										'Median ' + formatCompactNumber(row.median),
										'Q3 ' + formatCompactNumber(row.q3),
										'High ' + formatCompactNumber(row.whiskerHigh),
									].join(' · '),
					})),
			},
		})
	}, [
		distributions,
		xAxisTitle,
		yAxisTitle,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
	])
	return <Chart definition={definition} ariaLabel={ariaLabel} height={height} />
}
