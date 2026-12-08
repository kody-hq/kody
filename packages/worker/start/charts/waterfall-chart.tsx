import { useMemo } from 'react'
import { barY, defineChart, link, text } from '@tanstack/charts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { chartColor, formatCompactNumber } from '#client/charts/chart-theme.ts'
import { colors } from '#universal/styles/tokens.ts'
import { Chart } from './chart.tsx'
import { tooltipRows } from './tooltip-content.ts'

export const waterfallColors = {
	increase: chartColor.emerald,
	decrease: chartColor.rose,
	total: chartColor.blue,
}

type WaterfallValue = {
	label: string
	value: number
	subtotal?: { label?: string; useCellValue?: true }
}

export function waterfallIntervals(
	values: Array<WaterfallValue>,
	hideTotal?: boolean,
) {
	const rows: Array<{
		label: string
		index: number
		start: number
		end: number
		delta: number
		kind: keyof typeof waterfallColors
	}> = []
	let balance = 0
	function addTotal(label: string) {
		rows.push({
			index: rows.length,
			label,
			start: 0,
			end: balance,
			delta: balance,
			kind: 'total',
		})
	}
	for (const { label, value, subtotal } of values) {
		if (!Number.isFinite(value)) continue
		if (subtotal?.useCellValue) {
			balance = value
			addTotal(subtotal.label ?? label)
			continue
		}
		const next = balance + value
		if (!Number.isFinite(next)) return
		rows.push({
			index: rows.length,
			label,
			start: balance,
			end: next,
			delta: value,
			kind: value < 0 ? 'decrease' : 'increase',
		})
		balance = next
		if (subtotal) addTotal(subtotal.label ?? 'Subtotal')
	}
	if (!hideTotal && rows.length) addTotal('Total')
	return rows
}

export function WaterfallChart({
	values,
	ariaLabel,
	height,
	xAxisTitle,
	yAxisTitle,
	valueAxisRange,
	hideGridlines,
	reverseDomain,
	showDataLabels,
	hideTotal,
}: {
	values: Array<WaterfallValue>
	ariaLabel: string
	height: number
	xAxisTitle?: string
	yAxisTitle?: string
	valueAxisRange?: [number, number]
	hideGridlines?: boolean
	reverseDomain?: boolean
	showDataLabels?: boolean
	hideTotal?: boolean
}) {
	const definition = useMemo(() => {
		const rows = waterfallIntervals(values, hideTotal)
		if (!rows) return
		const connectors = rows
			.slice(0, -1)
			.filter(
				(row) =>
					rows[row.index + 1]?.kind !== 'total' ||
					rows[row.index + 1]?.end === row.end,
			)
		const tickEvery = Math.max(1, Math.ceil(rows.length / 8))
		return defineChart({
			clip: Boolean(valueAxisRange),
			marks: [
				decorative(
					link(connectors, {
						x1: 'index',
						x2: (row) => row.index + 1,
						y1: 'end',
						y2: 'end',
						key: 'index',
						stroke: colors.textMuted,
						strokeWidth: 1,
						strokeDasharray: '3 3',
					}),
				),
				barY(rows, {
					x: 'index',
					y1: 'start',
					y2: 'end',
					key: 'index',
					fill: (row) => waterfallColors[row.kind],
				}),
				...(showDataLabels
					? [
							decorative(
								text(rows, {
									x: 'index',
									y: 'end',
									key: 'index',
									dy: -8,
									fill: colors.text,
									fontSize: 11,
									text: (row) => formatCompactNumber(row.delta),
								}),
							),
						]
					: []),
			],
			scales: {
				x: {
					scale: () => scaleBand<number>().padding(0.32),
					reverse: reverseDomain,
					axis: {
						label: xAxisTitle,
						ticks: {
							values: rows
								.filter(
									({ index, kind }) =>
										index % tickEvery === 0 || kind === 'total',
								)
								.map(({ index }) => index),
							format: (index: number) => rows[index]?.label ?? '',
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
						label: row.label,
						value:
							row.kind === 'total'
								? formatCompactNumber(row.end)
								: formatCompactNumber(row.delta) +
									' · Running total: ' +
									formatCompactNumber(row.end),
					})),
			},
		})
	}, [
		values,
		xAxisTitle,
		yAxisTitle,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
		showDataLabels,
		hideTotal,
	])
	if (!definition) return <p>The running total is too large to plot.</p>
	return <Chart definition={definition} ariaLabel={ariaLabel} height={height} />
}
