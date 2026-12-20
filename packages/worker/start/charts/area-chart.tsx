import { css } from '@tokenami/css'
import { xyChartDefaults } from './xy-chart-defaults.ts'
import { categoryTrendline } from './chart-trendline.ts'
import { tooltipRows } from './tooltip-content.ts'
import { useMemo } from 'react'
import type { WorkbookChart } from '#universal/workspace-workbook.ts'
import {
	defineChart,
	areaY,
	lineY,
	dot,
	stack,
	barY,
	group,
	text,
} from '@tanstack/charts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { Chart } from './chart.tsx'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scaleBand } from '@tanstack/charts/scales/band'
import { d3Curve } from '@tanstack/charts/d3/shape'
import { curveMonotoneX } from 'd3-shape'
import { colors } from '#universal/styles/tokens.ts'
import { tooltip } from '@tanstack/charts/tooltip'
import {
	chartScrollerNewestFirstCss,
	formatCompactNumber,
	formatIntegerNumber,
	formatPercentShare,
} from '#client/charts/chart-theme.ts'

const smoothCurve = d3Curve(curveMonotoneX)
const formatDataLabel = new Intl.NumberFormat('en-US', {
	maximumSignificantDigits: 12,
}).format

type AreaChartSeries = {
	label: string
	color: string
	values: Array<number | undefined>
	mark?: 'line' | 'column'
}

type AreaChartProps = {
	/** Unique chart id (must be unique per page). */
	id: string
	series: Array<AreaChartSeries>
	/** One label per data point, oldest first. */
	xLabels: Array<string>
	ariaLabel: string
	/** Format unnormalized ticks, data labels and tooltip values in the series' units. */
	formatValue?: (value: number) => string
	xAxisTitle?: string
	yAxisTitle?: string
	valueAxisRange?: [number, number]
	hideGridlines?: boolean
	reverseDomain?: boolean
	showDataLabels?: boolean
	connectMissingValues?: boolean
	smoothLines?: boolean
	showTrendline?: boolean
	movingAveragePeriod?: number
	trendlineModel?: WorkbookChart['trendlineModel']
	polynomialDegree?: number
	pointRadius?: number
	/** Render every nth x axis label (default: fit about six labels). */
	xTickEvery?: number
	variant?: 'area' | 'line' | 'stacked-area' | 'percent-area' | 'combo'
	height?: number
}

export function AreaChart(props: AreaChartProps) {
	const {
		id,
		series,
		xLabels,
		ariaLabel,
		formatValue,
		xAxisTitle,
		yAxisTitle,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
		showDataLabels,
		connectMissingValues,
		smoothLines,
		showTrendline,
		movingAveragePeriod,
		trendlineModel,
		polynomialDegree,
		pointRadius,
		variant = 'area',
	} = props
	const definition = useMemo(() => {
		const normalized = variant === 'percent-area'
		const stacked = normalized || variant === 'stacked-area'
		const rows = series.flatMap((entry, seriesIndex) => {
			let segment = 0
			return xLabels.flatMap((label, index) => {
				const value = entry.values[index]
				if (value === undefined) {
					if (connectMissingValues === false) segment++
					if (
						connectMissingValues !== undefined ||
						variant === 'line' ||
						variant === 'combo'
					)
						return []
				}
				return [
					{
						index,
						label,
						series: entry.label,
						seriesIndex,
						segment: `${seriesIndex}:${segment}`,
						mark: entry.mark,
						color: entry.color,
						gradient: `area-${seriesIndex}`,
						value: value ?? 0,
						key: `${seriesIndex}:${index}`,
					},
				]
			})
		})
		const totals = xLabels.map(() => 0)
		const negatives = xLabels.map(() => 0)
		let max = 1
		let min = 0
		for (const { index, value } of rows) {
			if (stacked) {
				totals[index] = (totals[index] ?? 0) + Math.max(0, value)
				negatives[index] = (negatives[index] ?? 0) + Math.min(0, value)
				max = Math.max(max, totals[index]!)
				min = Math.min(min, negatives[index]!)
			} else {
				max = Math.max(max, value)
				min = Math.min(min, value)
			}
		}
		const trendlines =
			variant === 'line' && showTrendline
				? series.flatMap(({ color, values }, seriesIndex) => {
						const fit = categoryTrendline(
							values,
							movingAveragePeriod,
							trendlineModel,
							polynomialDegree,
							trendlineModel !== 'polynomial',
						)
						if (fit.length < 2) return []
						for (const { y } of fit) {
							min = Math.min(min, y)
							max = Math.max(max, y)
						}
						return [
							decorative(
								lineY(fit, {
									id: 'line-trend-' + seriesIndex,
									x: 'x',
									y: 'y',
									stroke: color,
									strokeWidth: 2,
									strokeDasharray: '5 4',
								}),
							),
						]
					})
				: []
		const every = props.xTickEvery ?? Math.max(1, Math.ceil(xLabels.length / 6))
		return defineChart({
			clip: !normalized && Boolean(valueAxisRange),
			...xyChartDefaults,
			gradients:
				variant === 'area'
					? series.map((entry, index) => ({
							id: `area-${index}`,
							x1: 0,
							x2: 0,
							y1: 0,
							y2: 1,
							stops: [
								{ offset: 0, color: entry.color, opacity: 0.32 },
								{ offset: 1, color: entry.color, opacity: 0 },
							],
						}))
					: undefined,
			marks: [
				...(variant === 'combo'
					? [
							barY(
								rows.filter((row) => row.mark === 'column'),
								{
									x: 'index',
									y: 'value',
									z: 'seriesIndex',
									key: 'key',
									fill: (row) => row.color,
									maxThickness: 34,
									layout: group({
										scale: () => scaleBand<number>().padding(0.16),
									}),
								},
							),
							lineY(
								rows.filter((row) => row.mark === 'line'),
								{
									x: 'index',
									y: 'value',
									z: 'segment',
									key: 'key',
									stroke: (row) => row.color,
									strokeWidth: 2.5,
								},
							),
							...series.flatMap((entry, seriesIndex) =>
								entry.mark === 'line'
									? [
											decorative(
												dot(
													rows.filter((row) => row.seriesIndex === seriesIndex),
													{
														x: 'index',
														y: 'value',
														key: 'key',
														fill: entry.color,
														r: 3,
													},
												),
											),
										]
									: [],
							),
						]
					: stacked
						? [
								areaY(rows, {
									x: 'index',
									y: 'value',
									z: 'seriesIndex',
									key: 'key',
									fill: (row) => row.color,
									fillOpacity: 0.72,
									layout: stack(
										normalized ? { offset: 'normalize' } : undefined,
									),
								}),
							]
						: [
								...(variant === 'area'
									? [
											decorative(
												areaY(rows, {
													x: 'index',
													y1: 0,
													y2: 'value',
													z: 'segment',
													key: 'key',
													fill: (row) => `url(#${row.gradient})`,
													fillOpacity: 1,
													curve: smoothCurve,
												}),
											),
										]
									: []),
								lineY(rows, {
									x: 'index',
									y: 'value',
									z: 'segment',
									key: 'key',
									stroke: (row) => row.color,
									strokeWidth: 2.5,
									curve:
										variant === 'area' || smoothLines ? smoothCurve : undefined,
								}),
								...series.flatMap((entry, seriesIndex) =>
									pointRadius === 0
										? []
										: [
												decorative(
													dot(
														rows.filter(
															(row) =>
																row.seriesIndex === seriesIndex &&
																(pointRadius !== undefined ||
																	(connectMissingValues === false &&
																		entry.values[row.index - 1] === undefined &&
																		entry.values[row.index + 1] ===
																			undefined) ||
																	row.index ===
																		(variant === 'area' &&
																		connectMissingValues === undefined
																			? xLabels.length - 1
																			: entry.values.findLastIndex(
																					(value) => value !== undefined,
																				))),
														),
														{
															x: 'index',
															y: 'value',
															fill: entry.color,
															r: pointRadius ?? 4,
															key: 'key',
															stroke: colors.surface,
															strokeWidth: 1.5,
														},
													),
												),
											],
								),
							]),
				...trendlines,
				...(showDataLabels && (variant === 'area' || variant === 'line')
					? [
							decorative(
								text(
									rows.filter(
										(row) =>
											series[row.seriesIndex]?.values[row.index] !== undefined,
									),
									{
										id: 'data-labels',
										x: 'index',
										y: 'value',
										key: 'key',
										fill: colors.text,
										dy: -9,
										fontSize: 11,
										text: (row) => (formatValue ?? formatDataLabel)(row.value),
									},
								),
							),
						]
					: []),
			],
			scales: {
				x: {
					scale:
						variant === 'combo'
							? () => scaleBand<number>().padding(0.38)
							: scaleLinear,
					reverse: reverseDomain,
					domain:
						variant === 'combo'
							? xLabels.map((_, index) => index)
							: xLabels.length === 1
								? [-0.5, 0.5]
								: [0, Math.max(1, xLabels.length - 1)],
					axis: {
						label: xAxisTitle,
						ticks: {
							values: xLabels
								.map((_, index) => index)
								.filter((index) => index % every === 0),
							format: (index) => xLabels[index] ?? '',
						},
					},
				},
				y: {
					scale:
						!normalized && valueAxisRange
							? scaleLinear().domain(valueAxisRange)
							: scaleLinear,
					domain: normalized ? [0, 1] : [min, max],
					nice: !normalized && !valueAxisRange,
					grid: !hideGridlines,
					axis: {
						label: yAxisTitle,
						ticks: {
							format: normalized
								? formatPercentShare
								: (formatValue ?? formatCompactNumber),
						},
					},
				},
			},
			tooltip: {
				use: tooltip,
				content: (points, context) =>
					tooltipRows(
						points,
						context,
						(datum) => ({
							label: datum.series,
							value: normalized
								? String(datum.value) +
									' (' +
									formatPercentShare(
										totals[datum.index]
											? datum.value / totals[datum.index]!
											: 0,
									) +
									')'
								: (formatValue ?? formatIntegerNumber)(datum.value),
						}),
						points[0]?.datum.label,
					),
			},
		})
	}, [
		series,
		xLabels,
		formatValue,
		props.xTickEvery,
		variant,
		xAxisTitle,
		yAxisTitle,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
		showDataLabels,
		connectMissingValues,
		smoothLines,
		showTrendline,
		movingAveragePeriod,
		trendlineModel,
		polynomialDegree,
		pointRadius,
	])
	return (
		<div {...css(chartScrollerNewestFirstCss)}>
			<div {...css({ '--min-width': '612px', '--direction': 'ltr' })}>
				<Chart
					definition={definition}
					height={props.height ?? 230}
					initialWidth={720}
					idPrefix={id}
					ariaLabel={ariaLabel}
				/>
			</div>
		</div>
	)
}
