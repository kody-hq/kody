import { useMemo } from 'react'
import { barY, defineChart, link, tickY } from '@tanstack/charts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { chartColor, formatCompactNumber } from '#client/charts/chart-theme.ts'
import type { workbookStockValues } from '#universal/workspace-workbook.ts'
import { Chart } from './chart.tsx'
import { tooltipRows } from './tooltip-content.ts'

type StockPoint = NonNullable<ReturnType<typeof workbookStockValues>> & {
	label: string
}

export function StockChart({
	points,
	height,
	ariaLabel,
	xAxisTitle,
	yAxisTitle,
	valueAxisRange,
	hideGridlines,
	reverseDomain,
}: {
	points: Array<StockPoint>
	height: number
	ariaLabel: string
	xAxisTitle?: string
	yAxisTitle?: string
	valueAxisRange?: [number, number]
	hideGridlines?: boolean
	reverseDomain?: boolean
}) {
	const definition = useMemo(() => {
		const rows = points.map((point, index) => ({
			...point,
			index,
			color:
				point.open === undefined || point.close === point.open
					? chartColor.blue
					: point.close > point.open
						? chartColor.emerald
						: chartColor.rose,
		}))
		const bodies = rows.filter(
			({ open, close }) => open !== undefined && open !== close,
		)
		const closeTicks = rows.filter(
			({ open, close }) => open === undefined || open === close,
		)
		const every = Math.max(1, Math.ceil(rows.length / 8))
		const domain = rows.reduce<[number, number]>(
			([low, high], point) => [
				Math.min(low, point.low),
				Math.max(high, point.high),
			],
			[Infinity, -Infinity],
		)
		return defineChart({
			clip: Boolean(valueAxisRange),
			marks: [
				decorative(
					link(rows, {
						x1: 'index',
						x2: 'index',
						y1: 'low',
						y2: 'high',
						key: 'index',
						stroke: (row) => row.color,
						strokeWidth: 2,
					}),
				),
				barY(bodies, {
					x: 'index',
					y1: 'open',
					y2: 'close',
					key: 'index',
					fill: (row) => row.color,
					maxThickness: 32,
				}),
				tickY(closeTicks, {
					x: 'index',
					y: 'close',
					key: 'index',
					stroke: (row) => row.color,
					strokeWidth: 3,
					length: 16,
				}),
			],
			scales: {
				x: {
					scale: () => scaleBand<number>().padding(0.35),
					reverse: reverseDomain,
					axis: {
						label: xAxisTitle,
						ticks: {
							values: rows
								.filter(({ index }) => index % every === 0)
								.map(({ index }) => index),
							format: (index: number) => rows[index]?.label ?? '',
						},
					},
				},
				y: {
					scale: valueAxisRange
						? scaleLinear().domain(valueAxisRange)
						: scaleLinear,
					domain: rows.length ? domain : [0, 1],
					nice: !valueAxisRange,
					grid: !hideGridlines,
					axis: { label: yAxisTitle, ticks: { format: formatCompactNumber } },
				},
			},
			tooltip: {
				use: tooltip,
				content: (points, context) =>
					tooltipRows(points, context, (row) => ({
						label: row.label,
						value: [
							row.open === undefined
								? null
								: 'Open ' + formatCompactNumber(row.open),
							'High ' + formatCompactNumber(row.high),
							'Low ' + formatCompactNumber(row.low),
							'Close ' + formatCompactNumber(row.close),
						]
							.filter(Boolean)
							.join(' · '),
					})),
			},
		})
	}, [
		points,
		xAxisTitle,
		yAxisTitle,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
	])
	return <Chart definition={definition} height={height} ariaLabel={ariaLabel} />
}
