import { css } from '@tokenami/css'
import { xyChartDefaults } from './xy-chart-defaults.ts'
import { categoryTrendline } from './chart-trendline.ts'
import { decorative } from '@tanstack/charts/mark/decorative'
import { tooltipRows } from './tooltip-content.ts'
import { useMemo } from 'react'
import type { WorkbookChart } from '#universal/workspace-workbook.ts'
import {
	defineChart,
	barX,
	barY,
	lineX,
	lineY,
	group,
	stack,
	type SceneNode,
	type MarkScene,
} from '@tanstack/charts'
import { workbookContrastTextColor } from '#universal/workbook-display.ts'
import { colors } from '#universal/styles/tokens.ts'
import { focusGroupY } from '@tanstack/charts/focus'
import { Chart } from './chart.tsx'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scaleBand } from '@tanstack/charts/scales/band'
import { tooltip } from '@tanstack/charts/tooltip'
import {
	chartScrollerNewestFirstCss,
	formatCompactNumber,
	formatIntegerNumber,
} from '#client/charts/chart-theme.ts'

type StackedBarSeries = {
	label: string
	color: string
	/** One value per x label, oldest first. */
	values: Array<number | undefined>
}

type StackedBarChartProps = {
	/** Unique chart id (must be unique per page). */
	id: string
	series: Array<StackedBarSeries>
	xLabels: Array<string>
	ariaLabel: string
	xAxisTitle?: string
	yAxisTitle?: string
	valueAxisRange?: [number, number]
	hideGridlines?: boolean
	reverseDomain?: boolean
	showDataLabels?: boolean
	showTrendline?: boolean
	movingAveragePeriod?: number
	trendlineModel?: WorkbookChart['trendlineModel']
	polynomialDegree?: number
	orientation?: 'horizontal' | 'vertical'
	grouped?: boolean
	normalized?: boolean
	xTickEvery?: number
	height?: number
	/**
	 * Initial chart width. Use a smaller value for narrow cards to
	 * reduce the minimum scrollable width.
	 */
	viewBoxWidth?: number
}

const formatShare = new Intl.NumberFormat('en-US', {
	style: 'percent',
	maximumFractionDigits: 1,
}).format
const formatRawValue = new Intl.NumberFormat('en-US', {
	maximumSignificantDigits: 12,
}).format

export function StackedBarChart(props: StackedBarChartProps) {
	const {
		id,
		series,
		xLabels,
		ariaLabel,
		orientation,
		grouped,
		normalized,
		xAxisTitle,
		yAxisTitle,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
		showDataLabels,
		showTrendline,
		movingAveragePeriod,
		trendlineModel,
		polynomialDegree,
	} = props
	const definition = useMemo(() => {
		const rows = series.flatMap((entry, seriesIndex) =>
			xLabels.map((label, index) => ({
				index,
				label,
				series: entry.label,
				seriesIndex,
				color: entry.color,
				value: entry.values[index] ?? 0,
				key: `${seriesIndex}:${index}`,
			})),
		)
		let max = 1
		let min = 0
		if (grouped) {
			for (const { value } of rows) {
				max = Math.max(max, value)
				min = Math.min(min, value)
			}
		} else {
			for (const index of xLabels.keys()) {
				let positive = 0
				let negative = 0
				for (const entry of series) {
					const value = entry.values[index] ?? 0
					positive += Math.max(value, 0)
					negative += Math.min(value, 0)
				}
				max = Math.max(max, positive)
				min = Math.min(min, negative)
			}
		}
		const totals = normalized
			? xLabels.map((_, index) =>
					series.reduce((sum, entry) => sum + (entry.values[index] ?? 0), 0),
				)
			: []
		const every = props.xTickEvery ?? Math.max(1, Math.ceil(xLabels.length / 6))
		const horizontal = orientation === 'horizontal'
		const trendlines =
			showTrendline && !normalized
				? series.flatMap(({ color, values }, seriesIndex) => {
						const fit = categoryTrendline(
							values,
							movingAveragePeriod,
							trendlineModel,
							polynomialDegree,
						)
						if (fit.length < 2) return []
						for (const { y } of fit) {
							min = Math.min(min, y)
							max = Math.max(max, y)
						}
						const line = horizontal ? lineX : lineY
						return [
							decorative(
								line(fit, {
									id: 'bar-trend-' + seriesIndex,
									x: horizontal ? 'y' : 'x',
									y: horizontal ? 'x' : 'y',
									stroke: color,
									strokeWidth: 2,
									strokeDasharray: '5 4',
								}),
							),
						]
					})
				: []
		const categories = {
			scale: () => scaleBand<number>().padding(0.38),
			domain: xLabels.map((_, index) => index),
			reverse: reverseDomain,
			axis: {
				label: horizontal ? yAxisTitle : xAxisTitle,
				ticks: {
					values: xLabels
						.map((_, index) => index)
						.filter((index) => index % every === 0),
					format: (index: number) => xLabels[index] ?? '',
				},
			},
		}
		const values = {
			scale:
				!normalized && valueAxisRange
					? scaleLinear().domain(valueAxisRange)
					: scaleLinear,
			domain: normalized ? [0, 1] : [min, max],
			nice: !normalized && !valueAxisRange,
			grid: !hideGridlines,
			axis: {
				label: horizontal ? xAxisTitle : yAxisTitle,
				ticks: { format: normalized ? formatShare : formatCompactNumber },
			},
		}
		const barOptions = {
			z: 'seriesIndex',
			key: 'key',
			fill: (row: (typeof rows)[number]) => row.color,
			maxThickness: 34,
			radius: { end: 5 },
			layout: normalized
				? stack({ offset: 'normalize' })
				: grouped
					? group({ scale: () => scaleBand<number>().padding(0.16) })
					: undefined,
		} as const
		const bars = horizontal
			? barX(rows, { ...barOptions, x: 'value', y: 'index' })
			: barY(rows, { ...barOptions, x: 'index', y: 'value' })
		function labelNodes(nodes: ReadonlyArray<SceneNode>): Array<SceneNode> {
			return nodes.flatMap((node): Array<SceneNode> => {
				if (node.kind === 'group')
					return [{ ...node, children: labelNodes(node.children) }]
				if (node.kind !== 'rect' || !node.interaction?.point) return [node]
				const datum = node.interaction.point.datum as (typeof rows)[number]
				if (!datum.value) return [node]
				const label = normalized
					? formatShare(datum.value / totals[datum.index]!)
					: formatRawValue(datum.value)
				if (node.width < label.length * 6.5 + 6 || node.height < 15)
					return [node]
				return [
					node,
					{
						kind: 'label',
						key: 'label:' + node.key,
						className: 'workbook-bar-label',
						x: node.x + node.width / 2,
						y: node.y + node.height / 2,
						text: label,
						anchor: 'middle',
						baseline: 'middle',
						fontSize: 11,
						fontWeight: 600,
						ariaHidden: true,
						style: {
							fill: /^#[0-9a-f]{6}$/i.test(datum.color)
								? workbookContrastTextColor(datum.color)
								: colors.text,
						},
					},
				]
			})
		}
		const labeledBars: typeof bars = showDataLabels
			? {
					...bars,
					initialize(context) {
						const mark = bars.initialize(context)
						const addLabels = (scene: MarkScene) => ({
							...scene,
							nodes: labelNodes(scene.nodes),
						})
						return {
							...mark,
							postDomain: (scene) =>
								addLabels(mark.postDomain?.(scene) ?? scene),
							resolveLayout:
								mark.resolveLayout &&
								((layout) => {
									const resolved = mark.resolveLayout!(layout)
									return {
										...resolved,
										postDomain: (scene) =>
											addLabels(
												(resolved.postDomain ?? mark.postDomain)?.(scene) ??
													scene,
											),
									}
								}),
						}
					},
				}
			: bars
		return defineChart({
			clip: !normalized && Boolean(valueAxisRange),
			focus: horizontal ? focusGroupY : xyChartDefaults.focus,
			marks: [labeledBars, ...trendlines],
			scales: horizontal
				? { x: values, y: categories }
				: { x: categories, y: values },
			tooltip: {
				use: tooltip,
				content: (points, context) =>
					tooltipRows(
						points,
						context,
						(datum) => ({
							label: datum.series,
							value: normalized
								? formatRawValue(datum.value) +
									' (' +
									formatShare(
										totals[datum.index]
											? datum.value / totals[datum.index]!
											: 0,
									) +
									')'
								: formatIntegerNumber(datum.value),
						}),
						points[0]?.datum.label,
					),
			},
		})
	}, [
		series,
		xLabels,
		props.xTickEvery,
		orientation,
		grouped,
		normalized,
		xAxisTitle,
		yAxisTitle,
		valueAxisRange,
		hideGridlines,
		reverseDomain,
		showDataLabels,
		showTrendline,
		movingAveragePeriod,
		trendlineModel,
		polynomialDegree,
	])
	if (series.length === 0 || xLabels.length === 0) {
		return (
			<div
				role="img"
				aria-label={`${ariaLabel}: no activity`}
				{...css({
					'--height': `${props.height ?? 230}px`,
					'--display': 'grid',
					'--place-items': 'center',
				})}
			>
				No activity in this period.
			</div>
		)
	}
	return (
		<div {...css(chartScrollerNewestFirstCss)}>
			<div
				{...css({
					'--min-width': `${(props.viewBoxWidth ?? 720) * 0.85}px`,
					'--direction': 'ltr',
				})}
			>
				<Chart
					definition={definition}
					height={props.height ?? 230}
					initialWidth={props.viewBoxWidth ?? 720}
					idPrefix={id}
					ariaLabel={ariaLabel}
				/>
			</div>
		</div>
	)
}
