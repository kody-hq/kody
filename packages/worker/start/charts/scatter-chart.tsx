import { useMemo } from 'react'
import { scaleLog } from 'd3-scale'
import { curveMonotoneX } from 'd3-shape'
import { d3Curve } from '@tanstack/charts/d3/shape'
import type { WorkbookChart } from '#universal/workspace-workbook.ts'
import { defineChart, dot, lineY, text } from '@tanstack/charts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { tooltip } from '@tanstack/charts/tooltip'
import { formatCompactNumber } from '#client/charts/chart-theme.ts'
import { colors } from '#universal/styles/tokens.ts'
import { Chart } from './chart.tsx'
import { chartTrendline } from './chart-trendline.ts'
import { tooltipRows } from './tooltip-content.ts'

export type ScatterPoint = {
	id: string
	x: number
	y: number
	series: string
	seriesId: string
	color: string
	label?: string
	annotation?: string
	size?: number
}

const smoothCurve = d3Curve(curveMonotoneX)

const formatCoordinate = new Intl.NumberFormat('en-US', {
	maximumSignificantDigits: 12,
}).format

function domain(
	points: Array<ScatterPoint>,
	axis: 'x' | 'y',
	singlePointPadding?: number,
): [number, number] {
	let min = Infinity
	let max = -Infinity
	for (const point of points) {
		min = Math.min(min, point[axis])
		max = Math.max(max, point[axis])
	}
	if (!points.length) return [0, 1]
	if (min !== max) return [min, max]
	const padding = singlePointPadding ?? (Math.abs(min) * 0.05 || 1)
	return [min - padding, max + padding]
}

export function ScatterChart({
	points,
	xLabel,
	formatX,
	yAxisTitle,
	valueAxisRange,
	xAxisRange,
	logX,
	logY,
	hideGridlines,
	reverseDomain,
	scatterStyle,
	showTrendline,
	movingAveragePeriod,
	trendlineModel,
	polynomialDegree,
	showDataLabels,
	ariaLabel,
	height = 300,
}: {
	points: Array<ScatterPoint>
	xLabel: string
	formatX?: (value: number) => string
	yAxisTitle?: string
	valueAxisRange?: [number, number]
	xAxisRange?: [number, number]
	logX?: boolean
	logY?: boolean
	hideGridlines?: boolean
	reverseDomain?: boolean
	scatterStyle?: WorkbookChart['scatterStyle']
	showTrendline?: boolean
	movingAveragePeriod?: number
	trendlineModel?: WorkbookChart['trendlineModel']
	polynomialDegree?: number
	showDataLabels?: boolean
	ariaLabel: string
	height?: number
}) {
	const definition = useMemo(() => {
		const maxSize = points.reduce(
			(maximum, point) => Math.max(maximum, point.size ?? 0),
			0,
		)
		const groups = new Map<string, Array<ScatterPoint>>()
		for (const point of points) {
			const group = groups.get(point.seriesId)
			if (group) group.push(point)
			else groups.set(point.seriesId, [point])
		}
		const observations = [...groups.values()]
		const showMarkers = scatterStyle !== 'straight' && scatterStyle !== 'smooth'
		const connections = scatterStyle
			? observations
					.filter((group) => group.length > 1)
					.map((group) => {
						const line = lineY(
							group.toSorted((a, b) => a.x - b.x),
							{
								id: 'scatter-line-' + group[0]!.seriesId,
								x: 'x',
								y: 'y',
								key: 'id',
								stroke: group[0]!.color,
								strokeWidth: 2.5,
								curve: scatterStyle.startsWith('smooth')
									? smoothCurve
									: undefined,
							},
						)
						return showMarkers ? decorative(line) : line
					})
			: []
		const trendlines = showTrendline
			? observations.flatMap((group) => {
					const first = group[0]!
					const fit = chartTrendline(
						group,
						movingAveragePeriod,
						trendlineModel,
						false,
						polynomialDegree,
					)
					if (
						fit.length < 2 ||
						fit.some(({ x, y }) => (logX && x <= 0) || (logY && y <= 0))
					)
						return []
					const predicted = fit.map(({ x, y }, index): ScatterPoint => ({
						...first,
						x,
						y,
						id: `trend-${first.seriesId}-${index}`,
						series:
							first.series +
							(movingAveragePeriod ? ' moving average' : ' trendline'),
					}))
					return [
						lineY(predicted, {
							id: 'trend-' + first.seriesId,
							x: 'x',
							y: 'y',
							stroke: first.color,
							strokeWidth: 2,
							strokeDasharray: '5 4',
						}),
					]
				})
			: []
		return defineChart({
			clip: Boolean(valueAxisRange || xAxisRange),
			marks: [
				...trendlines,
				...connections,
				...(showMarkers
					? observations.map((group) =>
							dot(group, {
								x: 'x',
								y: 'y',
								key: 'id',
								fill: group[0]!.color,
								stroke: colors.surface,
								strokeWidth: 1,
								r: (point) =>
									point.size !== undefined && maxSize > 0
										? Math.max(3, 22 * Math.sqrt(point.size / maxSize))
										: point.annotation
											? 7
											: 5,
								fillOpacity: maxSize ? 0.72 : undefined,
							}),
						)
					: []),
				...(showDataLabels
					? [
							decorative(
								text(points, {
									id: 'data-labels',
									x: 'x',
									y: 'y',
									key: 'id',
									dy: -11,
									fill: colors.text,
									fontSize: 11,
									text: (point) =>
										point.label ??
										[formatCoordinate(point.y), point.annotation]
											.filter(Boolean)
											.join(' · '),
								}),
							),
						]
					: []),
			],
			scales: {
				x: {
					scale: logX
						? scaleLog().domain(xAxisRange ?? domain(points, 'x'))
						: xAxisRange
							? scaleLinear().domain(xAxisRange)
							: scaleLinear,
					domain: xAxisRange ?? domain(points, 'x', formatX ? 1 : undefined),
					reverse: reverseDomain,
					nice: !xAxisRange,
					axis: {
						label: xLabel,
						ticks: { format: formatX ?? formatCompactNumber },
					},
				},
				y: {
					scale: logY
						? scaleLog().domain(valueAxisRange ?? domain(points, 'y'))
						: valueAxisRange
							? scaleLinear().domain(valueAxisRange)
							: scaleLinear,
					domain: domain(points, 'y'),
					nice: !valueAxisRange,
					grid: !hideGridlines,
					axis: { label: yAxisTitle, ticks: { format: formatCompactNumber } },
				},
			},
			tooltip: {
				use: tooltip,
				content: (points, context) =>
					tooltipRows(
						points,
						context,
						(point) => ({
							label: point.label ?? point.series,
							value:
								point.size === undefined
									? formatCoordinate(point.y)
									: 'Y: ' +
										formatCoordinate(point.y) +
										' · Size: ' +
										formatCoordinate(point.size),
						}),
						points[0] &&
							xLabel + ': ' + (formatX ?? formatCoordinate)(points[0].datum.x),
					),
			},
		})
	}, [
		points,
		xLabel,
		formatX,
		yAxisTitle,
		valueAxisRange,
		xAxisRange,
		logX,
		logY,
		hideGridlines,
		reverseDomain,
		scatterStyle,
		showTrendline,
		movingAveragePeriod,
		trendlineModel,
		polynomialDegree,
		showDataLabels,
	])
	return <Chart definition={definition} height={height} ariaLabel={ariaLabel} />
}
