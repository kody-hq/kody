import { useMemo } from 'react'
import { defineChart } from '@tanstack/charts'
import {
	angleGrid,
	polar,
	radialDot,
	radialGrid,
	radialLine,
	radialText,
} from '@tanstack/charts/polar'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scalePoint } from 'd3-scale'
import { tooltip } from '@tanstack/charts/tooltip'
import { curveLinearClosed } from 'd3-shape'
import { formatCompactNumber } from '#client/charts/chart-theme.ts'
import { colors } from '#universal/styles/tokens.ts'
import { Chart } from './chart.tsx'
import { tooltipRows } from './tooltip-content.ts'

export function RadarChart({
	series,
	categories,
	ariaLabel,
	height,
	valueAxisRange,
	hideGridlines,
	reverseDomain,
	showDataLabels,
}: {
	series: Array<{
		label: string
		color: string
		values: Array<number | undefined>
	}>
	categories: Array<string>
	ariaLabel: string
	height: number
	valueAxisRange?: [number, number]
	hideGridlines?: boolean
	reverseDomain?: boolean
	showDataLabels?: boolean
}) {
	const definition = useMemo(() => {
		const domain =
			valueAxisRange ??
			series.reduce<[number, number]>(
				(bounds, { values }) => {
					for (const value of values) {
						if (value === undefined || !Number.isFinite(value)) continue
						bounds[0] = Math.min(bounds[0], value)
						bounds[1] = Math.max(bounds[1], value)
					}
					return bounds
				},
				[0, 0],
			)
		const [low, high] = domain
		const span = high - low
		if (!Number.isFinite(span)) return
		const radius = scaleLinear().domain(span ? domain : [0, 1])
		const categoriesByIndex = categories.map((_, index) => index)
		const marks = series.flatMap(({ values, label, color }, index) => {
			const points = values.map((value, category) => ({
				category,
				label,
				value:
					value !== undefined && value >= low && value <= high
						? value
						: undefined,
			}))
			const valid = points.filter((point) => point.value !== undefined)
			return [
				radialLine(points, {
					id: 'series-line-' + index,
					angle: 'category',
					radius: 'value',
					key: 'category',
					stroke: color,
					strokeWidth: 2.5,
					points: false,
					curve:
						valid.length === categories.length ? curveLinearClosed : undefined,
				}),
				radialDot(valid, {
					id: 'series-point-' + index,
					angle: 'category',
					radius: 'value',
					key: 'category',
					fill: color,
					r: 4,
				}),
				...(showDataLabels
					? [
							radialText(valid, {
								id: 'series-label-' + index,
								angle: 'category',
								radius: 'value',
								key: 'category',
								fill: colors.text,
								fontSize: 11,
								dy: -8,
								text: (point) => formatCompactNumber(point.value ?? 0),
							}),
						]
					: []),
			]
		})
		return defineChart({
			marks: [
				polar({
					radiusRatio: 0.7,
					scales: {
						angle: {
							scale: scalePoint<number>().domain(
								reverseDomain
									? categoriesByIndex.toReversed()
									: categoriesByIndex,
							),
							wrap: true,
						},
						radius: { scale: radius },
					},
					guides: [
						...(!hideGridlines
							? [
									radialGrid({
										values: radius.ticks(4),
										shape: 'polygon',
										labels: true,
										format: (value) =>
											typeof value === 'number'
												? formatCompactNumber(value)
												: String(value),
									}),
								]
							: []),
						angleGrid({
							labels: true,
							format: (value) => categories[Number(value)] ?? '',
						}),
					],
					marks,
				}),
			],
			scales: { x: null, y: null },
			tooltip: {
				use: tooltip,
				content: (points, context) =>
					tooltipRows(
						points,
						context,
						(point) => ({
							label: point.label,
							value:
								point.value === undefined
									? ''
									: formatCompactNumber(point.value),
						}),
						points[0] && categories[points[0].datum.category],
					),
			},
		})
	}, [
		series,
		categories,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
		showDataLabels,
	])
	if (!definition) return <p>The values span too large a range to plot.</p>
	return <Chart definition={definition} ariaLabel={ariaLabel} height={height} />
}
