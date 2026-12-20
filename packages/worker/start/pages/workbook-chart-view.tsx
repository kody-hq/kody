import { mergeProps } from '@base-ui/react/merge-props'
import { css } from '@tokenami/css'
import { useResourceLifetime } from '../lib/primitives.ts'
import { Checkbox } from '../components/choice-controls.tsx'
import { Input } from '../components/input.tsx'
import { Button, getButtonCss } from '../components/button.tsx'
import { chartColor, formatPercentShare } from '#client/charts/chart-theme.ts'
import { useRef, useState } from 'react'
import {
	Menu,
	MenuContent,
	MenuItem,
	MenuTrigger,
} from '../components/menu.tsx'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import {
	resolveWorkbookAddress,
	workbookHistogram,
	validateWorkbookChartShape,
	workbookChartSource,
	workbookChartAggregations,
	workbookChartCanAggregate,
	aggregateWorkbookChartRecords,
	summarizeWorkbookChartValues,
	workbookChartUsesFirstField,
	workbookStockValues,
	workbookTimelineDate,
	workbookDateEpoch,
	workbookMillisecondsPerDay,
	type WorkbookChart,
	type WorkspaceWorkbook,
} from '#universal/workspace-workbook.ts'
import { spacing, colors } from '#universal/styles/tokens.ts'
import { workbookColumnLabel } from '#universal/workbook-display.ts'
import { ChartLegend } from '../charts/chart-legend.tsx'
import {
	copyWorkbookChartImage,
	downloadWorkbookChart,
} from '../charts/workbook-chart-export.ts'
import { ScatterChart, type ScatterPoint } from '../charts/scatter-chart.tsx'
import { DonutChart } from '../charts/donut-chart.tsx'
import { AreaChart } from '../charts/area-chart.tsx'
import { StackedBarChart } from '../charts/stacked-bar-chart.tsx'
import { WaterfallChart, waterfallColors } from '../charts/waterfall-chart.tsx'
import { StockChart } from '../charts/stock-chart.tsx'
import { GaugeChart } from '../charts/gauge-chart.tsx'
import { RadarChart } from '../charts/radar-chart.tsx'
import { OrganizationChart, workbookOrgLayout } from '../charts/org-chart.tsx'
import {
	TreemapChart,
	workbookTreemapHierarchy,
} from '../charts/treemap-chart.tsx'
import { BoxWhiskerChart } from '../charts/box-whisker-chart.tsx'
import { Combobox } from '../components/combobox.tsx'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { renderIcon } from '../components/icon.tsx'
import { ShareIcon } from './public-share-actions.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import { WorkbookColorMenu } from './workbook-color-menu.tsx'
import {
	WorkbookTableChart,
	workbookTableChartData,
} from './workbook-table-chart.tsx'

type Sheet = WorkspaceWorkbook['sheets'][number]

const timelineDateFormat = new Intl.DateTimeFormat('en-US', {
	dateStyle: 'medium',
	timeZone: 'UTC',
})
function formatTimelineDate(serial: number) {
	return timelineDateFormat.format(
		workbookDateEpoch + serial * workbookMillisecondsPerDay,
	)
}

const formatSliceValue = new Intl.NumberFormat('en-US', {
	maximumSignificantDigits: 12,
}).format

function parseChartAxisBounds(
	minimum: string,
	maximum: string,
	axis: string,
): [number, number] | undefined {
	const min = minimum.trim()
	const max = maximum.trim()
	if (!min && !max) return undefined
	const start = Number(min)
	const end = Number(max)
	if (!min || !max || !Number.isFinite(end - start) || start >= end)
		throw new Error(
			axis +
				': enter a minimum and a larger maximum, or clear both for automatic bounds.',
		)
	return [start, end]
}

const scatterStyles = [
	{ id: 'markers', label: 'Markers only' },
	{ id: 'straight-with-markers', label: 'Straight lines and markers' },
	{ id: 'straight', label: 'Straight lines' },
	{ id: 'smooth-with-markers', label: 'Smooth lines and markers' },
	{ id: 'smooth', label: 'Smooth lines' },
] as const

const chartPointSizes = [
	{ id: 'auto', label: 'Automatic', radius: undefined },
	{ id: '0', label: 'None', radius: 0 },
	{ id: '2', label: 'Small', radius: 2 },
	{ id: '4', label: 'Medium', radius: 4 },
	{ id: '6', label: 'Large', radius: 6 },
] as const

function canSetChartPointSize(kind: WorkbookChart['kind']) {
	return kind === 'line' || kind === 'area'
}

const legendPositions = [
	{ id: 'top', label: 'Top' },
	{ id: 'bottom', label: 'Bottom' },
	{ id: 'left', label: 'Left' },
	{ id: 'right', label: 'Right' },
] as const

function workbookLegendPosition(chart: WorkbookChart) {
	return (
		chart.legendPosition ??
		(chart.kind === 'pie' || chart.kind === 'doughnut' ? 'right' : 'bottom')
	)
}

const chartLabels = {
	column: 'Column chart',
	'grouped-column': 'Grouped column chart',
	bar: 'Bar chart',
	'stacked-bar': 'Stacked bar chart',
	'percent-bar': '100% stacked bar chart',
	'percent-column': '100% stacked column chart',
	area: 'Area chart',
	'stacked-area': 'Stacked area chart',
	'percent-area': '100% stacked area chart',
	line: 'Line chart',
	combo: 'Combo chart',
	doughnut: 'Doughnut chart',
	pie: 'Pie chart',
	scatter: 'Scatter chart',
	bubble: 'Bubble chart',
	waterfall: 'Waterfall chart',
	'annotated-timeline': 'Annotated timeline',
	stock: 'Stock chart',
	'box-whisker': 'Box and whisker chart',
	gauge: 'Gauge chart',
	radar: 'Radar chart',
	treemap: 'Treemap',
	org: 'Organization chart',
	table: 'Table chart',
	histogram: 'Histogram',
	scorecard: 'Scorecard',
} satisfies Record<WorkbookChart['kind'], string>
const chartTypes = Object.entries(chartLabels).map(([id, label]) => ({
	id,
	label,
}))

function chartRange(sheet: Sheet, chart: WorkbookChart) {
	const first =
		workbookColumnLabel(sheet.columns.indexOf(chart.firstColumn)) +
		(sheet.rows.indexOf(chart.firstRow) + 1)
	const last =
		workbookColumnLabel(sheet.columns.indexOf(chart.lastColumn)) +
		(sheet.rows.indexOf(chart.lastRow) + 1)
	return `${first}:${last}`
}

function scorecardBaselineAddress(
	sheet: Sheet,
	baseline: WorkbookChart['scorecardBaseline'],
) {
	if (!baseline) return ''
	const address = (row: string, column: string) => {
		const rowIndex = sheet.rows.indexOf(row)
		const columnIndex = sheet.columns.indexOf(column)
		return rowIndex >= 0 && columnIndex >= 0
			? workbookColumnLabel(columnIndex) + (rowIndex + 1)
			: ''
	}
	const first = address(baseline.row, baseline.column)
	const last = address(
		baseline.lastRow ?? baseline.row,
		baseline.lastColumn ?? baseline.column,
	)
	return first && last ? (first === last ? first : first + ':' + last) : ''
}

export function workbookChartTitle(sheet: Sheet, chart: WorkbookChart) {
	return (
		chart.title ?? `${chartLabels[chart.kind]} · ${chartRange(sheet, chart)}`
	)
}

type WorkbookChartDataProps = {
	sheet: Sheet
	chart: WorkbookChart
	display: (key: string) => string
	cellNumber: (key: string) => number | undefined
}

function canShowTrendline(kind: WorkbookChart['kind']) {
	return (
		kind === 'scatter' ||
		kind === 'line' ||
		kind === 'column' ||
		kind === 'grouped-column' ||
		kind === 'bar'
	)
}

function canConnectMissingValues(kind: WorkbookChart['kind']) {
	return kind === 'line' || kind === 'area' || kind === 'combo'
}

function usesNumericAxes(kind: WorkbookChart['kind']) {
	return kind === 'scatter' || kind === 'bubble'
}

function workbookChartPresentation(
	{ sheet, chart, display, cellNumber }: WorkbookChartDataProps,
	embeddedHeight?: number,
) {
	const rowStart = sheet.rows.indexOf(chart.firstRow)
	const rowEnd = sheet.rows.indexOf(chart.lastRow)
	const columnStart = sheet.columns.indexOf(chart.firstColumn)
	const columnEnd = sheet.columns.indexOf(chart.lastColumn)
	const source = workbookChartSource(
		sheet,
		{ top: rowStart, bottom: rowEnd, left: columnStart, right: columnEnd },
		chart,
	)
	const fields = source.fields.slice()
	const aggregation = workbookChartCanAggregate(chart, fields.length)
		? chart.aggregation
		: undefined
	const labelField = workbookChartUsesFirstField(chart, fields.length)
		? fields.shift()
		: undefined
	const palette = Object.values(chartColor)
	const fieldLabel = (id: string) =>
		chart.transpose
			? String(sheet.rows.indexOf(id) + 1)
			: workbookColumnLabel(sheet.columns.indexOf(id))
	const records = source.records.flatMap((record, index) => {
		const values = fields.map((field) => cellNumber(source.key(record, field)))
		if (
			!(
				(canConnectMissingValues(chart.kind) || chart.kind === 'radar') &&
				!aggregation
			) &&
			!values.some((value) => value !== undefined)
		)
			return []
		const label = labelField ? display(source.key(record, labelField)) : ''
		const sourceIndex =
			(chart.transpose ? columnStart : rowStart) + Number(chart.header) + index
		return [
			{
				id: record,
				label: aggregation
					? label
					: label ||
						(chart.transpose
							? workbookColumnLabel(sourceIndex)
							: String(sourceIndex + 1)),
				values,
			},
		]
	})
	const data = aggregation
		? aggregateWorkbookChartRecords(records, aggregation).map((record) => ({
				...record,
				label: record.label || '(Blank)',
			}))
		: records
	const scorecard =
		chart.kind === 'scorecard'
			? summarizeWorkbookChartValues(
					records.flatMap(({ values }) =>
						values.flatMap((value) =>
							value !== undefined && Number.isFinite(value) ? [value] : [],
						),
					),
					chart.aggregation ?? 'sum',
				)
			: undefined
	const baselineRange =
		chart.kind === 'scorecard' ? chart.scorecardBaseline : undefined
	let baseline: number | undefined
	if (baselineRange) {
		const top = sheet.rows.indexOf(baselineRange.row)
		const bottom = sheet.rows.indexOf(
			baselineRange.lastRow ?? baselineRange.row,
		)
		const left = sheet.columns.indexOf(baselineRange.column)
		const right = sheet.columns.indexOf(
			baselineRange.lastColumn ?? baselineRange.column,
		)
		if (top >= 0 && left >= 0 && bottom >= top && right >= left) {
			const values: Array<number> = []
			for (const row of sheet.rows.slice(top, bottom + 1)) {
				for (const column of sheet.columns.slice(left, right + 1)) {
					const value = cellNumber(row + ':' + column)
					if (value !== undefined && Number.isFinite(value)) values.push(value)
				}
			}
			baseline =
				top === bottom && left === right
					? values[0]
					: summarizeWorkbookChartValues(values, chart.aggregation ?? 'sum')
		}
	}

	const title = workbookChartTitle(sheet, chart)
	const horizontal =
		chart.kind === 'bar' ||
		chart.kind === 'stacked-bar' ||
		chart.kind === 'percent-bar'
	const normalized =
		chart.kind === 'percent-bar' || chart.kind === 'percent-column'
	const invalidShares =
		(normalized || chart.kind === 'percent-area') &&
		(fields.length < 2 ||
			data.some(({ values }) =>
				values.some((value) => value !== undefined && value < 0),
			) ||
			!data.some(({ values }) =>
				values.some((value) => value !== undefined && value > 0),
			))
	const lineFields = chart.lineSeries ?? fields.slice(-1)
	const series = fields.map((field, index) => ({
		label:
			(source.header ? display(source.key(source.header, field)) : '') ||
			fieldLabel(field),
		color: chart.markColors?.[field] ?? palette[index % palette.length]!,
		mark: lineFields.includes(field) ? ('line' as const) : ('column' as const),
		values: data.map((row) => row.values[index]),
	}))
	let histogram: ReturnType<typeof workbookHistogram> | undefined
	let histogramError = ''
	if (chart.kind === 'histogram') {
		try {
			histogram = workbookHistogram(
				series.map(({ values }) => values),
				chart.bucketSize,
			)
		} catch (error) {
			histogramError =
				error instanceof Error
					? error.message
					: 'Could not group the histogram values.'
		}
	}
	const showShares = chart.kind === 'doughnut' || chart.kind === 'pie'
	const slices = showShares
		? data.flatMap(({ id, label, values }, index) => {
				const value = values[0]
				return value !== undefined && value > 0
					? [
							{
								id,
								label,
								value,
								color:
									chart.markColors?.[id] ?? palette[index % palette.length]!,
							},
						]
					: []
			})
		: []
	const validSlices =
		fields.length === 1 &&
		slices.length > 0 &&
		data.every(({ values }) => (values[0] ?? 0) >= 0) &&
		Number.isFinite(slices.reduce((sum, { value }) => sum + value, 0))
	const scatterPoints: Array<ScatterPoint> =
		chart.kind === 'scatter' && labelField
			? data.flatMap(({ id, values }) => {
					const x = cellNumber(source.key(id, labelField))
					if (x === undefined || !Number.isFinite(x)) return []
					return values.flatMap((y, index) =>
						y === undefined || !Number.isFinite(y)
							? []
							: [
									{
										id: source.key(id, fields[index]!),
										x,
										y,
										series: series[index]!.label,
										seriesId: fields[index]!,
										color: series[index]!.color,
									},
								],
					)
				})
			: []
	const bubbleGroups = new Map<string, string>()
	const bubblePoints: Array<ScatterPoint> =
		chart.kind === 'bubble' && (fields.length === 3 || fields.length === 4)
			? data.flatMap(({ id, label, values }) => {
					const [x, y] = values
					const size = values.at(-1)
					if (
						x === undefined ||
						y === undefined ||
						size === undefined ||
						![x, y, size].every(Number.isFinite) ||
						size <= 0
					)
						return []
					const group =
						fields.length === 4 ? display(source.key(id, fields[2]!)) : ''
					const series = group || (fields.length === 4 ? '(Blank)' : 'Bubbles')
					let color = bubbleGroups.get(series)
					if (!color) {
						color = palette[bubbleGroups.size % palette.length]!
						bubbleGroups.set(series, color)
					}
					return [{ id, x, y, size, series, seriesId: series, color, label }]
				})
			: []
	const numericPoints = chart.kind === 'bubble' ? bubblePoints : scatterPoints
	const points = numericPoints.filter(
		({ x, y }) =>
			(!chart.logScatterX || x > 0) && (!chart.logScatterY || y > 0),
	)
	const omittedLogPoints = numericPoints.length - points.length
	const sliceTotal = slices.reduce((total, slice) => total + slice.value, 0)
	const subtotals = new Map(
		chart.waterfallSubtotals?.map((subtotal) => [
			subtotal.row + ':' + subtotal.column,
			subtotal,
		]),
	)
	const waterfallValues =
		chart.kind === 'waterfall'
			? data.flatMap(({ id, label, values }) =>
					values.flatMap((value, index) =>
						value === undefined || !Number.isFinite(value)
							? []
							: [
									{
										label:
											fields.length === 1
												? label
												: label + ' · ' + series[index]!.label,
										value,
										subtotal: subtotals.get(source.key(id, fields[index]!)),
									},
								],
					),
				)
			: []
	const stockPoints =
		chart.kind === 'stock'
			? data.flatMap(({ label, values }) => {
					const point = workbookStockValues(values)
					return point ? [{ ...point, label }] : []
				})
			: []
	const distributions = new Map<
		string,
		{ label: string; color: string; values: Array<number> }
	>()
	if (chart.kind === 'box-whisker') {
		for (const { id, values } of data) {
			const category = labelField
				? display(source.key(id, labelField)) || '(Blank)'
				: ''
			for (const [index, value] of values.entries()) {
				if (value === undefined || !Number.isFinite(value)) continue
				const field = series[index]!
				const key = JSON.stringify([category, index])
				let distribution = distributions.get(key)
				if (!distribution) {
					distribution = {
						label: !category
							? field.label
							: fields.length === 1
								? category
								: category + ' · ' + field.label,
						color: field.color,
						values: [],
					}
					distributions.set(key, distribution)
				}
				distribution.values.push(value)
			}
		}
	}
	let treemapNodes: ReturnType<typeof workbookTreemapHierarchy> | undefined
	let treemapError = ''
	if (chart.kind === 'treemap') {
		const [name, parent, size, color] = source.fields
		if (name && parent && size) {
			try {
				treemapNodes = workbookTreemapHierarchy(
					source.records.flatMap((record) => {
						const id = display(source.key(record, name)).trim()
						const parentId = display(source.key(record, parent)).trim() || null
						const area = cellNumber(source.key(record, size))
						const colorValue = color
							? cellNumber(source.key(record, color))
							: undefined
						return id ||
							parentId ||
							area !== undefined ||
							colorValue !== undefined
							? [{ id, parentId, size: area, color: colorValue }]
							: []
					}),
				)
			} catch (error) {
				treemapError =
					error instanceof Error
						? error.message
						: 'Check the treemap hierarchy.'
			}
		}
	}
	let orgLayout: ReturnType<typeof workbookOrgLayout> | undefined
	let orgError = ''
	if (chart.kind === 'org') {
		const [name, manager, notes] = source.fields
		if (name && manager) {
			try {
				orgLayout = workbookOrgLayout(
					source.records.flatMap((record) => {
						const id = display(source.key(record, name)).trim()
						const parentId = display(source.key(record, manager)).trim() || null
						const note = notes ? display(source.key(record, notes)).trim() : ''
						return id || parentId || note ? [{ id, parentId, note }] : []
					}),
				)
			} catch (error) {
				orgError =
					error instanceof Error
						? error.message
						: 'Check the reporting relationships.'
			}
		}
	}
	const table =
		chart.kind === 'table'
			? workbookTableChartData(
					source.fields.map((id) => ({
						id,
						label:
							(source.header && display(source.key(source.header, id))) ||
							fieldLabel(id),
					})),
					source.records.map((id) => ({
						id,
						cells: source.fields.map((field) => {
							const key = source.key(id, field)
							return { display: display(key), number: cellNumber(key) }
						}),
					})),
				)
			: undefined
	const timelineSeries: Array<{
		id: string
		label: string
		color: string
		notes: Array<string>
	}> = []
	const [dateField, ...timelineFields] = source.fields
	if (chart.kind === 'annotated-timeline') {
		for (const field of timelineFields) {
			if (
				source.records.some((record) =>
					Number.isFinite(cellNumber(source.key(record, field))),
				)
			) {
				timelineSeries.push({
					id: field,
					label:
						(source.header && display(source.key(source.header, field))) ||
						fieldLabel(field),
					color:
						chart.markColors?.[field] ??
						palette[timelineSeries.length % palette.length]!,
					notes: [],
				})
			} else {
				const notes = timelineSeries.at(-1)?.notes
				if (notes && notes.length < 2) notes.push(field)
			}
		}
	}
	const timelinePoints: Array<ScatterPoint> =
		dateField && timelineSeries.length
			? source.records.flatMap((record) => {
					const dateKey = source.key(record, dateField)
					const x = workbookTimelineDate(cellNumber(dateKey), display(dateKey))
					if (x === undefined) return []
					return timelineSeries.flatMap(({ id, label, color, notes }) => {
						const y = cellNumber(source.key(record, id))
						if (y === undefined || !Number.isFinite(y)) return []
						return [
							{
								id: record + ':' + id,
								x,
								y,
								series: label,
								seriesId: id,
								color,
								annotation:
									notes
										.map((field) => display(source.key(record, field)).trim())
										.filter(Boolean)
										.join(' · ') || undefined,
							},
						]
					})
				})
			: []
	const legend =
		chart.hideLegend ||
		chart.kind === 'scorecard' ||
		chart.kind === 'stock' ||
		chart.kind === 'gauge' ||
		chart.kind === 'treemap' ||
		chart.kind === 'org' ||
		chart.kind === 'table'
			? []
			: chart.kind === 'annotated-timeline'
				? timelineSeries.length > 1
					? timelineSeries
					: []
				: showShares
					? slices
							.filter(({ value }) => value > 0)
							.map(({ id, label, color, value }) => ({
								id,
								label,
								color,
								value:
									formatSliceValue(value) +
									' · ' +
									formatPercentShare(value / sliceTotal),
							}))
					: chart.kind === 'bubble'
						? bubbleGroups.size > 1
							? Array.from(bubbleGroups, ([label, color]) => ({
									id: label,
									label,
									color,
								}))
							: []
						: chart.kind === 'waterfall'
							? [
									{
										id: 'increase',
										label: 'Increase',
										color: waterfallColors.increase,
									},
									{
										id: 'decrease',
										label: 'Decrease',
										color: waterfallColors.decrease,
									},
									...(!chart.hideWaterfallTotal ||
									waterfallValues.some(({ subtotal }) => subtotal)
										? [
												{
													id: 'total',
													label: 'Total',
													color: waterfallColors.total,
												},
											]
										: []),
								]
							: series.length > 1 || chart.kind === 'scatter'
								? series.map(({ label, color }, index) => ({
										id: fields[index],
										label,
										color,
									}))
								: []
	const xField = chart.kind === 'bubble' ? fields[0] : labelField
	const xLabel = xField
		? (source.header ? display(source.key(source.header, xField)) : '') ||
			fieldLabel(xField)
		: 'X'
	const chartProps = {
		id: embeddedHeight ? 'embedded-' + chart.id : chart.id,
		xLabels: data.map((row) => row.label),
		xAxisTitle: chart.xAxisTitle,
		yAxisTitle:
			chart.yAxisTitle ??
			(chart.kind === 'bubble' ? series[1]?.label : undefined),
		valueAxisRange: chart.valueAxisRange,
		hideGridlines: chart.hideGridlines,
		reverseDomain: chart.reverseDomain,
		showDataLabels: chart.showDataLabels,
		height: embeddedHeight ?? 300,
		ariaLabel: title,
	}

	return {
		timelinePoints,
		timelineSeries,
		orgLayout,
		orgError,
		table,
		treemapNodes,
		treemapError,
		stockPoints,
		gaugeValues:
			chart.kind === 'gauge' && fields[0]
				? data.flatMap(({ id, label, values }) => {
						const value = values[0]
						return value === undefined || !Number.isFinite(value)
							? []
							: [
									{
										id,
										label,
										value,
										display: display(source.key(id, fields[0]!)),
									},
								]
					})
				: [],
		distributions: [...distributions.values()],
		waterfallValues,
		scorecard,
		baseline,
		title,
		invalidShares,
		histogram,
		histogramError,
		points,
		omittedLogPoints,
		showShares,
		validSlices,
		data,
		slices,
		legend,
		series,
		chartProps,
		horizontal,
		normalized,
		xLabel,
	}
}

function timelineDateInput(day: number) {
	return new Date(workbookDateEpoch + day * workbookMillisecondsPerDay)
		.toISOString()
		.slice(0, 10)
}

function WorkbookAnnotatedTimeline({
	model,
	chart,
}: {
	model: ReturnType<typeof workbookChartPresentation>
	chart: WorkbookChart
}) {
	const [zoom, setZoom] = useState<[number, number]>()
	const { chartProps, timelinePoints } = model
	if (!timelinePoints.length)
		return <p>Include a date and a numeric value on the same row.</p>
	let firstDay = Infinity
	let lastDay = -Infinity
	for (const { x } of timelinePoints) {
		const day = Math.floor(x)
		firstDay = Math.min(day, firstDay)
		lastDay = Math.max(day, lastDay)
	}
	const start = Math.min(lastDay, Math.max(firstDay, zoom?.[0] ?? firstDay))
	const end = Math.max(start, Math.min(lastDay, zoom?.[1] ?? lastDay))
	const axisRange: [number, number] | undefined =
		start === firstDay && end === lastDay ? undefined : [start, end + 1]
	const annotations = timelinePoints
		.filter(({ x, annotation }) => annotation && x >= start && x < end + 1)
		.sort((a, b) => a.x - b.x)
	return (
		<>
			<ScatterChart
				{...chartProps}
				points={model.timelinePoints}
				xAxisRange={axisRange}
				xLabel={chart.xAxisTitle || 'Date'}
				formatX={formatTimelineDate}
				scatterStyle="straight-with-markers"
			/>
			{firstDay < lastDay && (
				<div
					role="group"
					aria-label="Timeline date range"
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--flex-wrap': 'wrap',
						'--gap': spacing.sm,
						'--padding': `${spacing.xs} calc(${spacing.xs} * 12 / 4) ${spacing.sm}`,
					})}
				>
					<div
						role="group"
						aria-label="Zoom presets"
						{...css({ '--display': 'flex', '--gap': '2px' })}
					>
						{[1, 5, 30, 90, 365]
							.filter((days) => days <= lastDay - firstDay)
							.map((days) => {
								const presetStart = lastDay - days + 1
								return (
									<Button
										variant="ghost"
										key={days}
										type="button"
										aria-label={
											days === 1 ? 'Latest day' : 'Last ' + days + ' days'
										}
										aria-pressed={start === presetStart && end === lastDay}
										{...css({
											'--pressed_background': colors.primarySoft,
										})}
										onClick={() => setZoom([presetStart, lastDay])}
									>
										{days}d
									</Button>
								)
							})}
					</div>
					{(['From', 'To'] as const).map((label, index) => (
						<label
							key={label}
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': `calc(${spacing.xs} * 6 / 4)`,
								'--font-size': '12px',
							})}
						>
							{label}
							<Input
								type="date"
								aria-label={
									label === 'From' ? 'Timeline start date' : 'Timeline end date'
								}
								{...css({
									'--height': '28px',
									'--padding': `0 calc(${spacing.xs} * 6 / 4)`,
									'--width': 'auto',
								})}
								value={timelineDateInput(index === 0 ? start : end)}
								min={timelineDateInput(index === 0 ? firstDay : start)}
								max={timelineDateInput(index === 0 ? end : lastDay)}
								onChange={(event) => {
									const day = workbookTimelineDate(
										undefined,
										event.currentTarget.value,
									)
									if (day === undefined) return
									if (index === 0)
										setZoom([Math.max(firstDay, Math.min(day, end)), end])
									else setZoom([start, Math.min(lastDay, Math.max(day, start))])
								}}
							/>
						</label>
					))}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={!axisRange}
						onClick={() => setZoom(undefined)}
					>
						Reset zoom
					</Button>
				</div>
			)}
			{annotations.length > 0 && (
				<ul
					aria-label="Timeline annotations"
					{...css({
						'--max-height': '112px',
						'--overflow-y': 'auto',
						'--list-style': 'none',
						'--margin': 0,
						'--padding': `${spacing.sm} calc(${spacing.xs} * 12 / 4)`,
						'--border-top': `1px solid ${colors.borderSubtle}`,
						'--font-size': '12px',
					})}
				>
					{annotations.map(({ id, x, annotation, series }) => (
						<li
							key={id}
							{...css({
								'--padding-block': `calc(${spacing.xs} * 3 / 4)`,
								'--overflow-wrap': 'anywhere',
							})}
						>
							<strong>{formatTimelineDate(x)}</strong>{' '}
							{model.timelineSeries.length > 1 && <>{series} · </>}
							{annotation}
						</li>
					))}
				</ul>
			)}
		</>
	)
}

function WorkbookChartGraphic({
	chart,
	model,
}: {
	chart: WorkbookChart
	model: ReturnType<typeof workbookChartPresentation>
}) {
	const {
		scorecard,
		baseline,
		title,
		invalidShares,
		histogram,
		histogramError,
		points,
		omittedLogPoints,
		validSlices,
		data,
		slices,
		legend,
		series,
		chartProps,
		horizontal,
		normalized,
		xLabel,
	} = model
	if (chart.kind === 'scorecard') {
		if (scorecard === undefined)
			return <p>The chart’s source range has no numeric data.</p>
		const value = formatSliceValue(scorecard)
		const difference = scorecard - (baseline ?? scorecard)
		const comparison =
			baseline === undefined
				? undefined
				: chart.scorecardPercent
					? baseline === 0
						? 'Percentage unavailable for a zero baseline'
						: new Intl.NumberFormat('en-US', {
								style: 'percent',
								maximumFractionDigits: 2,
								signDisplay: 'exceptZero',
							}).format(difference / Math.abs(baseline)) +
							' vs ' +
							formatSliceValue(baseline)
					: (difference > 0 ? '+' : '') +
						formatSliceValue(difference) +
						' vs ' +
						formatSliceValue(baseline)
		return (
			<svg
				viewBox="0 0 440 154"
				role="img"
				aria-label={[title, value, comparison].filter(Boolean).join(', ')}
				{...mergeProps(
					{ className: 'ts-chart' },
					css({
						'--display': 'block',
						'--width': '100%',
						'--max-height': `${chartProps.height}px`,
					}),
				)}
			>
				<text
					x="20"
					y="85"
					fill="currentColor"
					fontWeight="600"
					fontSize={Math.min(68, 560 / value.length)}
				>
					{value}
				</text>
				{comparison && (
					<text x="20" y="122" fill="currentColor" fontSize="16">
						{comparison}
					</text>
				)}
			</svg>
		)
	}

	const plot = (
		<>
			{invalidShares ? (
				<p>
					Choose at least two series with nonnegative values and at least one
					positive value.
				</p>
			) : chart.kind === 'histogram' ? (
				histogram?.buckets.length ? (
					<StackedBarChart
						{...chartProps}
						xLabels={histogram.buckets.map(
							({ from, to }) =>
								Number(from.toPrecision(10)) +
								' to ' +
								Number(to.toPrecision(10)),
						)}
						series={series.map(({ label, color }, index) => ({
							label,
							color,
							values: histogram!.counts[index]!,
						}))}
					/>
				) : (
					<p>
						{histogramError || 'The chart’s source range has no numeric data.'}
					</p>
				)
			) : usesNumericAxes(chart.kind) ? (
				points.length ? (
					<>
						<ScatterChart
							points={points}
							xLabel={chart.xAxisTitle ?? xLabel}
							yAxisTitle={chartProps.yAxisTitle}
							valueAxisRange={
								!chart.logScatterY || (chart.valueAxisRange?.[0] ?? 0) > 0
									? chart.valueAxisRange
									: undefined
							}
							xAxisRange={
								!chart.logScatterX || (chart.xAxisRange?.[0] ?? 0) > 0
									? chart.xAxisRange
									: undefined
							}
							logX={chart.logScatterX}
							logY={chart.logScatterY}
							scatterStyle={chart.scatterStyle}
							hideGridlines={chart.hideGridlines}
							reverseDomain={chart.reverseDomain}
							showTrendline={chart.showTrendline}
							movingAveragePeriod={chart.movingAveragePeriod}
							trendlineModel={chart.trendlineModel}
							polynomialDegree={chart.polynomialDegree}
							showDataLabels={chart.showDataLabels}
							ariaLabel={title}
							height={chartProps.height}
						/>
						{omittedLogPoints > 0 && (
							<p>Only positive values appear on a logarithmic axis.</p>
						)}
					</>
				) : (
					<p>
						{omittedLogPoints
							? 'Only positive values appear on a logarithmic axis.'
							: 'Choose X and Y series with numeric values for the same points.'}
					</p>
				)
			) : chart.kind === 'annotated-timeline' ? (
				<WorkbookAnnotatedTimeline key={chart.id} model={model} chart={chart} />
			) : chart.kind === 'table' ? (
				model.table && (
					<WorkbookTableChart
						key={[
							chart.firstRow,
							chart.lastRow,
							chart.firstColumn,
							chart.lastColumn,
							chart.transpose,
							chart.header,
							chart.tablePageSize,
							model.table.rows.length,
						].join(':')}
						{...model.table}
						ariaLabel={title}
						height={chartProps.height}
						pageSize={chart.tablePageSize ?? 10}
					/>
				)
			) : chart.kind === 'org' ? (
				model.orgLayout ? (
					<OrganizationChart
						layout={model.orgLayout}
						height={chartProps.height}
						ariaLabel={title}
					/>
				) : (
					<p>{model.orgError || 'Choose a name and manager column.'}</p>
				)
			) : chart.kind === 'treemap' ? (
				model.treemapNodes ? (
					<TreemapChart
						nodes={model.treemapNodes}
						height={chartProps.height}
						ariaLabel={title}
					/>
				) : (
					<p>
						{model.treemapError || 'Choose a name, parent, and size column.'}
					</p>
				)
			) : chart.kind === 'radar' ? (
				chartProps.xLabels.length >= 3 &&
				data.some(({ values }) =>
					values.some((value) => value !== undefined),
				) ? (
					<RadarChart
						{...chartProps}
						categories={chartProps.xLabels}
						series={series}
					/>
				) : (
					<p>Choose at least three categories and one numeric series.</p>
				)
			) : chart.kind === 'gauge' ? (
				model.gaugeValues.length ? (
					<GaugeChart
						values={model.gaugeValues}
						range={chart.valueAxisRange}
						thresholds={chart.gaugeThresholds}
						ariaLabel={title}
						height={chartProps.height}
					/>
				) : (
					<p>The chart’s source range has no numeric data.</p>
				)
			) : chart.kind === 'box-whisker' ? (
				model.distributions.length ? (
					<BoxWhiskerChart
						{...chartProps}
						distributions={model.distributions}
					/>
				) : (
					<p>The chart’s source range has no numeric observations.</p>
				)
			) : chart.kind === 'stock' ? (
				model.stockPoints.length ? (
					<StockChart {...chartProps} points={model.stockPoints} />
				) : (
					<p>Choose rows with valid high, low, and closing values.</p>
				)
			) : chart.kind === 'waterfall' ? (
				model.waterfallValues.length ? (
					<WaterfallChart
						{...chartProps}
						values={model.waterfallValues}
						hideTotal={chart.hideWaterfallTotal}
					/>
				) : (
					<p>The chart’s source range has no numeric data.</p>
				)
			) : chart.kind === 'doughnut' || chart.kind === 'pie' ? (
				validSlices ? (
					<DonutChart
						slices={slices}
						centerLabel="Total"
						filled={chart.kind === 'pie'}
						formatValue={formatSliceValue}
						ariaLabel={title}
						size={Math.min(250, chartProps.height)}
						showLegend={false}
						sliceLabel={chart.sliceLabel}
					/>
				) : (
					<p>
						Choose one value series with nonnegative numbers and at least one
						positive value.
					</p>
				)
			) : data.some(({ values }) =>
					values.some((value) => value !== undefined),
			  ) ? (
				chart.kind === 'column' ||
				chart.kind === 'grouped-column' ||
				horizontal ||
				normalized ? (
					<>
						<StackedBarChart
							{...chartProps}
							orientation={horizontal ? 'horizontal' : 'vertical'}
							normalized={normalized}
							grouped={chart.kind === 'grouped-column' || chart.kind === 'bar'}
							showTrendline={
								canShowTrendline(chart.kind) && chart.showTrendline
							}
							movingAveragePeriod={chart.movingAveragePeriod}
							trendlineModel={chart.trendlineModel}
							polynomialDegree={chart.polynomialDegree}
							series={series}
						/>
					</>
				) : (
					<>
						<AreaChart
							{...chartProps}
							smoothLines={chart.kind === 'line' && chart.smoothLines}
							showTrendline={chart.showTrendline}
							movingAveragePeriod={chart.movingAveragePeriod}
							trendlineModel={chart.trendlineModel}
							polynomialDegree={chart.polynomialDegree}
							pointRadius={
								canSetChartPointSize(chart.kind) ? chart.pointRadius : undefined
							}
							connectMissingValues={
								canConnectMissingValues(chart.kind)
									? Boolean(chart.connectMissingValues)
									: undefined
							}
							series={series}
							variant={
								chart.kind === 'line' ||
								chart.kind === 'combo' ||
								chart.kind === 'stacked-area' ||
								chart.kind === 'percent-area'
									? chart.kind
									: 'area'
							}
						/>
					</>
				)
			) : (
				<p>The chart’s source range has no numeric data.</p>
			)}
		</>
	)
	const hasData =
		!invalidShares &&
		(chart.kind === 'histogram'
			? Boolean(histogram?.buckets.length)
			: chart.kind === 'annotated-timeline'
				? model.timelinePoints.length > 0
				: chart.kind === 'org'
					? Boolean(model.orgLayout)
					: chart.kind === 'treemap'
						? Boolean(model.treemapNodes)
						: chart.kind === 'stock'
							? model.stockPoints.length > 0
							: usesNumericAxes(chart.kind)
								? points.length > 0
								: chart.kind === 'pie' || chart.kind === 'doughnut'
									? validSlices
									: data.some(({ values }) =>
											values.some((value) => value !== undefined),
										))
	if (!hasData || !legend.length) return plot
	const position = workbookLegendPosition(chart)
	const vertical = position === 'left' || position === 'right'
	return (
		<div
			{...css({
				'--display': 'flex',
				'--gap': `calc(${spacing.xs} * 12 / 4)`,
				'--flex-direction': vertical ? 'row' : 'column',
			})}
		>
			<div {...css({ '--min-width': '0', '--flex': vertical ? 1 : undefined })}>
				{plot}
			</div>
			<div
				{...css({
					'--order': position === 'left' || position === 'top' ? -1 : 0,
					'--max-width': vertical ? '40%' : undefined,
					'--overflow': 'auto',
					'--max-height': vertical ? `${chartProps.height}px` : undefined,
					'--align-self': vertical ? 'center' : undefined,
				})}
			>
				<ChartLegend items={legend} vertical={vertical} />
			</div>
		</div>
	)
}

export function WorkbookEmbeddedChart(
	props: WorkbookChartDataProps & { height: number },
) {
	return (
		<WorkbookChartGraphic
			chart={props.chart}
			model={workbookChartPresentation(props, props.height)}
		/>
	)
}

export function WorkbookChartView(props: {
	sheet: Sheet
	chart: WorkbookChart
	display: (key: string) => string
	cellNumber: (key: string) => number | undefined
	onClose: () => void
	onRemove?: () => void
	placementAction?: { label: string; run: () => void }
	onUnpin?: () => void
	onEdit?: (chart: WorkbookChart) => void
}) {
	const { sheet, chart, display, cellNumber } = props
	const [settings, setSettings] = useState<{
		title: string
		xAxisTitle: string
		yAxisTitle: string
		header: boolean
		transpose: boolean
		firstFieldAsLabels: boolean
		baselineAddress: string
		scorecardPercent?: true
		aggregation?: WorkbookChart['aggregation']
		lineSeries?: Array<string>
		markColors?: WorkbookChart['markColors']
		hideLegend?: true
		legendPosition?: WorkbookChart['legendPosition']
		showTrendline?: true
		trendlineType:
			| 'linear'
			| 'moving-average'
			| NonNullable<WorkbookChart['trendlineModel']>
		movingAveragePeriod: string
		polynomialDegree: number
		connectMissingValues?: true
		smoothLines?: true
		pointRadius?: WorkbookChart['pointRadius']
		showDataLabels?: true
		hideWaterfallTotal?: true
		tablePageSize: NonNullable<WorkbookChart['tablePageSize']>
		waterfallSubtotals: Array<{
			address: string
			label: string
			useCellValue?: true
		}>
		sliceLabel?: WorkbookChart['sliceLabel']
		hideGridlines?: true
		reverseDomain?: true
		valueMin: string
		valueMax: string
		gaugeLower: string
		gaugeUpper: string
		xMin: string
		xMax: string
		logScatterX?: true
		logScatterY?: true
		scatterStyle?: WorkbookChart['scatterStyle']
		kind: WorkbookChart['kind']
		range: string
		bucketSize: string
	}>()
	const [colorMark, setColorMark] = useState('')
	const chartSurface = useRef<HTMLDivElement>(null)
	const [exportError, setExportError] = useState('')
	const [exporting, setExporting] = useState(false)
	const [copied, setCopied] = useState(false)
	useResourceLifetime(() => {
		if (!copied) return () => {}
		const timer = window.setTimeout(() => setCopied(false), 2200)
		return () => window.clearTimeout(timer)
	}, [copied])

	const [error, setError] = useState('')

	const editedRange = settings
		? resolveWorkbookAddress(sheet, settings.range)
		: undefined
	const editedSource =
		settings && editedRange
			? workbookChartSource(sheet, editedRange, {
					header: settings.header,
					transpose: settings.transpose ? true : undefined,
				})
			: undefined
	const canAggregate = Boolean(
		settings &&
		editedSource &&
		workbookChartCanAggregate(settings, editedSource.fields.length),
	)

	const editedFields =
		editedSource?.fields.slice(
			settings &&
				workbookChartUsesFirstField(settings, editedSource.fields.length)
				? 1
				: 0,
		) ?? []
	const editedLineFields = settings?.lineSeries ?? editedFields.slice(-1)

	const editSlices = settings?.kind === 'pie' || settings?.kind === 'doughnut'
	const editedLabelField =
		settings &&
		editedSource &&
		workbookChartUsesFirstField(settings, editedSource.fields.length)
			? editedSource.fields[0]
			: undefined
	const seenLabels = new Set<string>()
	const editedRecords = editedSource?.records.filter((record) => {
		if (
			!editSlices ||
			!settings?.aggregation ||
			!canAggregate ||
			!editedLabelField
		)
			return true
		if (
			!editedFields.some(
				(field) => cellNumber(editedSource.key(record, field)) !== undefined,
			)
		)
			return false
		const label = display(editedSource.key(record, editedLabelField))
		if (seenLabels.has(label)) return false
		seenLabels.add(label)
		return true
	})

	const markChoices =
		editedSource && settings
			? (editSlices ? (editedRecords ?? []) : editedFields).map((id) => {
					const key = editSlices
						? editedLabelField
							? editedSource.key(id, editedLabelField)
							: undefined
						: editedSource.header
							? editedSource.key(editedSource.header, id)
							: undefined
					const isRow = editSlices ? !settings.transpose : settings.transpose
					const label =
						(key && display(key)) ||
						(isRow
							? 'Row ' + (sheet.rows.indexOf(id) + 1)
							: 'Column ' + workbookColumnLabel(sheet.columns.indexOf(id)))
					return { id, label }
				})
			: []
	const activeMark =
		markChoices.find(({ id }) => id === colorMark) ?? markChoices[0]

	const model = workbookChartPresentation({ sheet, chart, display, cellNumber })
	const {
		title,
		invalidShares,
		histogram,
		points,
		showShares,
		validSlices,
		data,
	} = model

	const canDownload =
		chart.kind !== 'table' &&
		!invalidShares &&
		(chart.kind === 'scorecard'
			? model.scorecard !== undefined
			: chart.kind === 'annotated-timeline'
				? model.timelinePoints.length > 0
				: chart.kind === 'org'
					? Boolean(model.orgLayout)
					: chart.kind === 'treemap'
						? Boolean(model.treemapNodes)
						: chart.kind === 'stock'
							? model.stockPoints.length > 0
							: chart.kind === 'histogram'
								? Boolean(histogram?.buckets.length)
								: usesNumericAxes(chart.kind)
									? points.length > 0
									: showShares
										? validSlices
										: data.some(({ values }) =>
												values.some((value) => value !== undefined),
											))
	async function exportImage(action: 'svg' | 'png' | 'copy') {
		setExportError('')
		setExporting(true)
		if (action === 'copy') setCopied(false)
		try {
			const svg =
				chartSurface.current?.querySelector<SVGSVGElement>('svg.ts-chart')
			if (!svg) throw new Error('The chart is still loading.')
			if (action === 'copy') {
				await copyWorkbookChartImage(
					svg,
					title,
					model.legend,
					workbookLegendPosition(chart),
				)
				setCopied(true)
			} else {
				await downloadWorkbookChart(
					svg,
					title,
					model.legend,
					action,
					workbookLegendPosition(chart),
				)
			}
		} catch (error) {
			setExportError(
				error instanceof Error
					? error.message
					: action === 'copy'
						? 'Could not copy the chart image.'
						: 'Could not download the chart.',
			)
		} finally {
			setExporting(false)
		}
	}

	return (
		<ModalDialog label={title} onClose={props.onClose} width={720}>
			<div
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--justify-content': 'space-between',
					'--gap': spacing.sm,
				})}
			>
				<h2 {...css({ '--font-size': '1rem', '--margin': 0 })}>{title}</h2>
				<div {...css({ '--display': 'flex', '--gap': spacing.xs })}>
					{canDownload && (
						<ControlTooltip
							forceOpen={copied}
							trigger={
								<Button
									type="button"
									aria-label="Copy chart image"
									disabled={exporting}
									variant="ghost"
									size="sm"
									onClick={() => void exportImage('copy')}
								>
									{renderIcon(copied ? 'check' : 'copy')}
								</Button>
							}
						>
							{copied ? 'Chart image copied' : 'Copy chart image'}
						</ControlTooltip>
					)}
					<span role="status" {...css(visuallyHiddenCss)}>
						{copied ? 'Chart image copied' : ''}
					</span>
					{canDownload && (
						<Menu modal={false}>
							<ControlTooltip
								trigger={
									<MenuTrigger
										aria-label="Download chart"
										disabled={exporting}
										{...getButtonCss({ variant: 'ghost', size: 'sm' })}
									>
										<ShareIcon kind="download" />
									</MenuTrigger>
								}
							>
								Download chart
							</ControlTooltip>
							<MenuContent
								scopeHotkeys
								align="end"
								sideOffset={4}
								aria-label="Download chart"
							>
								<MenuItem onClick={() => void exportImage('png')}>
									PNG image
								</MenuItem>
								<MenuItem onClick={() => void exportImage('svg')}>
									SVG image
								</MenuItem>
							</MenuContent>
						</Menu>
					)}
					{props.onEdit && !settings && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => {
								setError('')
								setColorMark('')
								setSettings({
									title: chart.title ?? '',
									xAxisTitle: chart.xAxisTitle ?? '',
									yAxisTitle: chart.yAxisTitle ?? '',
									header: chart.header,
									transpose: chart.transpose ?? false,
									firstFieldAsLabels: chart.firstFieldAsLabels ?? true,
									baselineAddress: scorecardBaselineAddress(
										sheet,
										chart.scorecardBaseline,
									),
									scorecardPercent: chart.scorecardPercent,
									aggregation: chart.aggregation,
									lineSeries: chart.lineSeries,
									markColors: chart.markColors,
									hideLegend: chart.hideLegend,
									legendPosition: chart.legendPosition,
									showTrendline: chart.showTrendline,
									trendlineType:
										chart.movingAveragePeriod !== undefined
											? 'moving-average'
											: (chart.trendlineModel ?? 'linear'),
									movingAveragePeriod: String(chart.movingAveragePeriod ?? 2),
									polynomialDegree: chart.polynomialDegree ?? 2,
									connectMissingValues: chart.connectMissingValues,
									smoothLines: chart.smoothLines,
									pointRadius: chart.pointRadius,
									showDataLabels: chart.showDataLabels,
									hideWaterfallTotal: chart.hideWaterfallTotal,
									tablePageSize: chart.tablePageSize ?? 10,
									waterfallSubtotals: (chart.waterfallSubtotals ?? []).map(
										(subtotal) => ({
											address: scorecardBaselineAddress(sheet, subtotal),
											label: subtotal.label ?? '',
											useCellValue: subtotal.useCellValue,
										}),
									),
									sliceLabel: chart.sliceLabel,
									hideGridlines: chart.hideGridlines,
									reverseDomain: chart.reverseDomain,
									valueMin: chart.valueAxisRange?.[0].toString() ?? '',
									valueMax: chart.valueAxisRange?.[1].toString() ?? '',
									gaugeLower: chart.gaugeThresholds?.[0].toString() ?? '',
									gaugeUpper: chart.gaugeThresholds?.[1].toString() ?? '',
									xMin: chart.xAxisRange?.[0].toString() ?? '',
									xMax: chart.xAxisRange?.[1].toString() ?? '',
									logScatterX: chart.logScatterX,
									logScatterY: chart.logScatterY,
									scatterStyle: chart.scatterStyle,
									kind: chart.kind,
									range: chartRange(sheet, chart),
									bucketSize: chart.bucketSize?.toString() ?? '',
								})
							}}
						>
							Chart settings
						</Button>
					)}
					{props.placementAction && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={props.placementAction.run}
						>
							{props.placementAction.label}
						</Button>
					)}
					{props.onUnpin && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={props.onUnpin}
						>
							Remove from sheet
						</Button>
					)}
					{props.onRemove && (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={props.onRemove}
						>
							Remove chart
						</Button>
					)}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={props.onClose}
					>
						Close
					</Button>
				</div>
			</div>
			{settings && props.onEdit && (
				<form
					{...css({
						'--display': 'grid',
						'--gap': spacing.sm,
						'--margin-block': `calc(${spacing.xs} * 12 / 4)`,
					})}
					onSubmit={(event) => {
						event.preventDefault()
						try {
							const range = resolveWorkbookAddress(sheet, settings.range)
							if (!range) throw new Error('Choose a range on this sheet.')
							const layout = {
								...settings,
								transpose: settings.transpose ? (true as const) : undefined,
							}
							validateWorkbookChartShape(layout, range)
							const waterfallSubtotals =
								settings.kind === 'waterfall' &&
								settings.waterfallSubtotals.length
									? settings.waterfallSubtotals.map((subtotal) => {
											const point = resolveWorkbookAddress(
												sheet,
												subtotal.address,
											)
											if (
												!point ||
												point.top !== point.bottom ||
												point.left !== point.right
											)
												throw new Error(
													'Enter one cell address for each subtotal.',
												)
											return {
												row: point.bounds.firstRow,
												column: point.bounds.firstColumn,
												label: subtotal.label.trim() || undefined,
												useCellValue: subtotal.useCellValue,
											}
										})
									: undefined
							const bucketSize =
								settings.kind === 'histogram' && settings.bucketSize.trim()
									? Number(settings.bucketSize)
									: undefined
							if (
								bucketSize !== undefined &&
								(!Number.isFinite(bucketSize) || bucketSize <= 0)
							)
								throw new Error('Enter a positive number for the bucket size.')
							if (settings.kind === 'histogram' && bucketSize !== undefined) {
								const candidate = workbookChartSource(sheet, range, layout)
								workbookHistogram(
									candidate.fields.map((field) =>
										candidate.records.map((record) =>
											cellNumber(candidate.key(record, field)),
										),
									),
									bucketSize,
								)
							}
							const valueAxisRange = parseChartAxisBounds(
								settings.valueMin,
								settings.valueMax,
								'Value axis',
							)
							const gaugeThresholds =
								settings.kind === 'gauge'
									? parseChartAxisBounds(
											settings.gaugeLower,
											settings.gaugeUpper,
											'Gauge thresholds',
										)
									: undefined
							if (gaugeThresholds) {
								const [minimum, maximum] = valueAxisRange ?? [0, 100]
								if (
									gaugeThresholds[0] <= minimum ||
									gaugeThresholds[1] >= maximum
								)
									throw new Error('Set both thresholds inside the gauge range.')
							}
							const xAxisRange = usesNumericAxes(settings.kind)
								? parseChartAxisBounds(settings.xMin, settings.xMax, 'X axis')
								: undefined
							const logScatterX = usesNumericAxes(settings.kind)
								? settings.logScatterX
								: undefined
							const logScatterY = usesNumericAxes(settings.kind)
								? settings.logScatterY
								: undefined
							if (
								(logScatterX && xAxisRange && xAxisRange[0] <= 0) ||
								(logScatterY && valueAxisRange && valueAxisRange[0] <= 0)
							)
								throw new Error(
									'Logarithmic axis bounds must be greater than zero.',
								)
							const baselineAddress =
								settings.kind === 'scorecard'
									? settings.baselineAddress.trim()
									: ''
							const baseline = baselineAddress
								? resolveWorkbookAddress(sheet, baselineAddress)
								: undefined
							if (baselineAddress && !baseline)
								throw new Error('Choose a baseline range on this sheet.')

							const movingAveragePeriod =
								canShowTrendline(settings.kind) &&
								settings.showTrendline &&
								settings.trendlineType === 'moving-average'
									? Number(settings.movingAveragePeriod)
									: undefined
							if (
								movingAveragePeriod !== undefined &&
								(!Number.isInteger(movingAveragePeriod) ||
									movingAveragePeriod < 2 ||
									movingAveragePeriod > 1000)
							)
								throw new Error(
									'Enter a moving average period from 2 to 1,000.',
								)
							props.onEdit?.({
								...chart,
								kind: settings.kind,
								...range.bounds,
								title: settings.title.trim() || undefined,
								xAxisTitle: settings.xAxisTitle.trim() || undefined,
								yAxisTitle: settings.yAxisTitle.trim() || undefined,
								header: settings.header,
								transpose: layout.transpose,
								firstFieldAsLabels: settings.firstFieldAsLabels
									? undefined
									: false,
								aggregation:
									canAggregate || settings.kind === 'scorecard'
										? settings.aggregation
										: undefined,
								scorecardBaseline: baseline
									? {
											row: baseline.bounds.firstRow,
											column: baseline.bounds.firstColumn,
											lastRow: baseline.bounds.lastRow,
											lastColumn: baseline.bounds.lastColumn,
										}
									: undefined,
								scorecardPercent: baseline
									? settings.scorecardPercent
									: undefined,
								lineSeries:
									settings.kind === 'combo' && settings.lineSeries
										? editedLineFields.filter((id) => editedFields.includes(id))
										: undefined,
								bucketSize,
								markColors: settings.markColors,
								hideLegend: settings.hideLegend,
								legendPosition: settings.legendPosition,
								showTrendline: canShowTrendline(settings.kind)
									? settings.showTrendline
									: undefined,
								polynomialDegree:
									canShowTrendline(settings.kind) &&
									settings.showTrendline &&
									settings.trendlineType === 'polynomial'
										? settings.polynomialDegree
										: undefined,
								movingAveragePeriod,
								trendlineModel:
									canShowTrendline(settings.kind) &&
									settings.showTrendline &&
									settings.trendlineType !== 'moving-average' &&
									settings.trendlineType !== 'linear'
										? settings.trendlineType
										: undefined,
								smoothLines:
									settings.kind === 'line' ? settings.smoothLines : undefined,
								pointRadius: canSetChartPointSize(settings.kind)
									? settings.pointRadius
									: undefined,
								connectMissingValues: canConnectMissingValues(settings.kind)
									? settings.connectMissingValues
									: undefined,
								showDataLabels: settings.showDataLabels,
								hideWaterfallTotal:
									settings.kind === 'waterfall'
										? settings.hideWaterfallTotal
										: undefined,
								waterfallSubtotals,
								tablePageSize:
									settings.kind === 'table'
										? settings.tablePageSize
										: undefined,
								sliceLabel: settings.sliceLabel,
								hideGridlines: settings.hideGridlines,
								reverseDomain: settings.reverseDomain,
								valueAxisRange,
								gaugeThresholds,
								xAxisRange,
								logScatterX,
								logScatterY,
								scatterStyle:
									settings.kind === 'scatter'
										? settings.scatterStyle
										: undefined,
							})
							setSettings(undefined)
							setError('')
						} catch (error) {
							setError(
								error instanceof Error
									? error.message
									: 'Could not save chart settings.',
							)
						}
					}}
				>
					<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						Chart title
						<Input
							value={settings.title}
							maxLength={120}
							onChange={(event) =>
								setSettings({ ...settings, title: event.currentTarget.value })
							}
						/>
					</label>
					{settings.kind !== 'scorecard' &&
						settings.kind !== 'pie' &&
						settings.kind !== 'gauge' &&
						settings.kind !== 'radar' &&
						settings.kind !== 'treemap' &&
						settings.kind !== 'org' &&
						settings.kind !== 'table' &&
						settings.kind !== 'doughnut' && (
							<div
								{...css({
									'--display': 'grid',
									'--grid-template-columns':
										'repeat(auto-fit, minmax(180px, 1fr))',
									'--gap': spacing.sm,
								})}
							>
								{(
									[
										['xAxisTitle', 'Horizontal axis title'],
										['yAxisTitle', 'Vertical axis title'],
									] as const
								).map(([key, label]) => (
									<label
										key={key}
										{...css({ '--display': 'grid', '--gap': spacing.xs })}
									>
										{label}
										<Input
											value={settings[key]}
											maxLength={120}
											onChange={(event) =>
												setSettings({
													...settings,
													[key]: event.currentTarget.value,
												})
											}
										/>
									</label>
								))}
							</div>
						)}
					{!editSlices &&
						settings.kind !== 'scorecard' &&
						settings.kind !== 'org' &&
						settings.kind !== 'table' &&
						settings.kind !== 'treemap' && (
							<>
								{!['percent-bar', 'percent-column', 'percent-area'].includes(
									settings.kind,
								) && (
									<div
										{...css({
											'--display': 'grid',
											'--grid-template-columns': 'repeat(2, minmax(0, 1fr))',
											'--gap': spacing.sm,
										})}
									>
										{(
											[
												[
													'valueMin',
													settings.kind === 'gauge'
														? 'Gauge minimum'
														: 'Value axis minimum',
												],
												[
													'valueMax',
													settings.kind === 'gauge'
														? 'Gauge maximum'
														: 'Value axis maximum',
												],
												...(settings.kind === 'gauge'
													? ([
															['gaugeLower', 'Lower threshold'],
															['gaugeUpper', 'Upper threshold'],
														] as const)
													: []),
												...(usesNumericAxes(settings.kind)
													? ([
															['xMin', 'X-axis minimum'],
															['xMax', 'X-axis maximum'],
														] as const)
													: []),
											] as const
										).map(([key, label]) => (
											<label
												key={key}
												{...css({ '--display': 'grid', '--gap': spacing.xs })}
											>
												{label}
												<Input
													type="number"
													step="any"
													placeholder={
														settings.kind === 'gauge'
															? key === 'valueMin'
																? '0'
																: key === 'valueMax'
																	? '100'
																	: 'Optional'
															: 'Automatic'
													}
													value={settings[key]}
													onChange={(event) =>
														setSettings({
															...settings,
															[key]: event.currentTarget.value,
														})
													}
												/>
											</label>
										))}
									</div>
								)}
								{usesNumericAxes(settings.kind) &&
									(
										[
											['logScatterX', 'Logarithmic X axis'],
											['logScatterY', 'Logarithmic Y axis'],
										] as const
									).map(([key, label]) => (
										<label
											key={key}
											{...css({
												'--display': 'flex',
												'--align-items': 'center',
												'--gap': spacing.sm,
											})}
										>
											<Checkbox
												checked={Boolean(settings[key])}
												onChange={(event) =>
													setSettings({
														...settings,
														[key]: event.currentTarget.checked
															? true
															: undefined,
													})
												}
											/>
											{label}
										</label>
									))}
								{settings.kind !== 'gauge' && (
									<>
										<label
											{...css({
												'--display': 'flex',
												'--align-items': 'center',
												'--gap': spacing.sm,
											})}
										>
											<Checkbox
												checked={Boolean(settings.reverseDomain)}
												onChange={(event) =>
													setSettings({
														...settings,
														reverseDomain: event.currentTarget.checked
															? true
															: undefined,
													})
												}
											/>
											{settings.kind === 'scatter'
												? 'Reverse X-axis order'
												: 'Reverse category order'}
										</label>
										<label
											{...css({
												'--display': 'flex',
												'--align-items': 'center',
												'--gap': spacing.sm,
											})}
										>
											<Checkbox
												checked={!settings.hideGridlines}
												onChange={(event) =>
													setSettings({
														...settings,
														hideGridlines: event.currentTarget.checked
															? undefined
															: true,
													})
												}
											/>
											Show gridlines
										</label>
									</>
								)}
							</>
						)}
					<Combobox
						id={chart.id + '-type'}
						label="Chart type"
						selectOnly
						options={chartTypes}
						value={settings.kind}
						onChange={(kind) => {
							if (Object.hasOwn(chartLabels, kind))
								setSettings({
									...settings,
									kind: kind as WorkbookChart['kind'],
								})
						}}
					/>
					<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
						Data range
						<Input
							value={settings.range}
							onChange={(event) =>
								setSettings({ ...settings, range: event.currentTarget.value })
							}
						/>
					</label>
					<label
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.sm,
						})}
					>
						<Checkbox
							checked={settings.header}
							onChange={(event) =>
								setSettings({
									...settings,
									header: event.currentTarget.checked,
								})
							}
						/>
						{settings.transpose
							? 'Use first column as headers'
							: 'Use first row as headers'}
					</label>
					<label
						{...css({
							'--display': 'flex',
							'--align-items': 'center',
							'--gap': spacing.sm,
						})}
					>
						<Checkbox
							checked={settings.transpose}
							onChange={(event) =>
								setSettings({
									...settings,
									transpose: event.currentTarget.checked,
									lineSeries: undefined,
								})
							}
						/>
						Switch rows and columns
					</label>
					{settings.kind !== 'scorecard' &&
						settings.kind !== 'histogram' &&
						settings.kind !== 'stock' &&
						settings.kind !== 'treemap' &&
						settings.kind !== 'org' &&
						settings.kind !== 'table' &&
						!usesNumericAxes(settings.kind) && (
							<label
								{...css({
									'--display': 'flex',
									'--align-items': 'center',
									'--gap': spacing.sm,
								})}
							>
								<Checkbox
									checked={settings.firstFieldAsLabels}
									onChange={(event) =>
										setSettings({
											...settings,
											firstFieldAsLabels: event.currentTarget.checked,
										})
									}
								/>
								{settings.transpose
									? 'Use first row as labels'
									: 'Use first column as labels'}
							</label>
						)}
					{settings.kind === 'scorecard' && (
						<div {...css({ '--display': 'grid', '--gap': spacing.sm })}>
							<Combobox
								id={chart.id + '-scorecard-aggregation'}
								label="Summarize values by"
								selectOnly
								options={Object.entries(workbookChartAggregations).map(
									([id, label]) => ({ id, label }),
								)}
								value={settings.aggregation ?? 'sum'}
								onChange={(value) => {
									if (Object.hasOwn(workbookChartAggregations, value))
										setSettings({
											...settings,
											aggregation:
												value as keyof typeof workbookChartAggregations,
										})
								}}
							/>
							<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
								Baseline range
								<Input
									placeholder="Optional, e.g. C1:C4"
									value={settings.baselineAddress}
									onChange={(event) =>
										setSettings({
											...settings,
											baselineAddress: event.currentTarget.value,
										})
									}
								/>
							</label>
							{settings.baselineAddress.trim() && (
								<label
									{...css({
										'--display': 'flex',
										'--align-items': 'center',
										'--gap': spacing.sm,
									})}
								>
									<Checkbox
										checked={Boolean(settings.scorecardPercent)}
										onChange={(event) =>
											setSettings({
												...settings,
												scorecardPercent: event.currentTarget.checked
													? true
													: undefined,
											})
										}
									/>
									Show comparison as a percentage
								</label>
							)}
						</div>
					)}

					{canAggregate && (
						<Combobox
							id={chart.id + '-aggregation'}
							label="Combine duplicate labels"
							selectOnly
							options={[
								{ id: 'none', label: 'None' },
								...Object.entries(workbookChartAggregations).map(
									([id, label]) => ({ id, label }),
								),
							]}
							value={settings.aggregation ?? 'none'}
							onChange={(value) =>
								setSettings({
									...settings,
									aggregation: Object.hasOwn(workbookChartAggregations, value)
										? (value as keyof typeof workbookChartAggregations)
										: undefined,
								})
							}
						/>
					)}

					{settings.kind !== 'scorecard' &&
						settings.kind !== 'stock' &&
						settings.kind !== 'treemap' &&
						settings.kind !== 'org' &&
						settings.kind !== 'table' &&
						settings.kind !== 'gauge' && (
							<label
								{...css({
									'--display': 'flex',
									'--align-items': 'center',
									'--gap': spacing.sm,
								})}
							>
								<Checkbox
									checked={!settings.hideLegend}
									onChange={(event) =>
										setSettings({
											...settings,
											hideLegend: event.currentTarget.checked
												? undefined
												: true,
										})
									}
								/>
								Show legend
							</label>
						)}
					{settings.kind !== 'scorecard' &&
						settings.kind !== 'stock' &&
						settings.kind !== 'gauge' &&
						settings.kind !== 'treemap' &&
						settings.kind !== 'org' &&
						settings.kind !== 'table' &&
						!settings.hideLegend && (
							<Combobox
								id={chart.id + '-legend-position'}
								label="Legend position"
								selectOnly
								options={legendPositions.map((position) => ({ ...position }))}
								value={workbookLegendPosition({
									...chart,
									kind: settings.kind,
									legendPosition: settings.legendPosition,
								})}
								onChange={(value) => {
									const position = legendPositions.find(
										({ id }) => id === value,
									)
									if (position)
										setSettings({ ...settings, legendPosition: position.id })
								}}
							/>
						)}
					{settings.kind !== 'scorecard' &&
						settings.kind !== 'bubble' &&
						settings.kind !== 'waterfall' &&
						settings.kind !== 'stock' &&
						settings.kind !== 'gauge' &&
						settings.kind !== 'treemap' &&
						settings.kind !== 'org' &&
						settings.kind !== 'table' &&
						activeMark && (
							<div
								{...css({
									'--display': 'grid',
									'--grid-template-columns': 'minmax(0, 1fr) auto',
									'--align-items': 'end',
									'--gap': spacing.sm,
								})}
							>
								<Combobox
									id={'chart-color-' + chart.id}
									label={editSlices ? 'Slice' : 'Series'}
									options={markChoices}
									value={activeMark.id}
									onChange={setColorMark}
								/>
								<WorkbookColorMenu
									kind="fill"
									label={editSlices ? 'Slice color' : 'Series color'}
									value={settings.markColors?.[activeMark.id]}
									buttonCss={getButtonCss({ variant: 'ghost', size: 'md' })}
									onChange={(color) => {
										const markColors = { ...settings.markColors }
										if (color) markColors[activeMark.id] = color
										else delete markColors[activeMark.id]
										setSettings({
											...settings,
											markColors: Object.keys(markColors).length
												? markColors
												: undefined,
										})
									}}
								/>
							</div>
						)}
					{settings.kind === 'combo' &&
						editedFields.length > 0 &&
						editedSource && (
							<fieldset
								{...css({
									'--display': 'grid',
									'--gap': spacing.xs,
									'--max-height': '180px',
									'--overflow': 'auto',
								})}
							>
								<legend>Show as line</legend>
								{editedFields.map((field) => (
									<label
										key={field}
										{...css({
											'--display': 'flex',
											'--align-items': 'center',
											'--gap': spacing.sm,
										})}
									>
										<Checkbox
											checked={editedLineFields.includes(field)}
											onChange={(event) => {
												const next = new Set(editedLineFields)
												if (event.currentTarget.checked) next.add(field)
												else next.delete(field)
												setSettings({ ...settings, lineSeries: [...next] })
											}}
										/>
										{(editedSource.header &&
											display(editedSource.key(editedSource.header, field))) ||
											(settings.transpose
												? 'Row ' + (sheet.rows.indexOf(field) + 1)
												: 'Column ' +
													workbookColumnLabel(sheet.columns.indexOf(field)))}
									</label>
								))}
							</fieldset>
						)}
					{(
						[
							'area',
							'line',
							'scatter',
							'bubble',
							'radar',
							'waterfall',
							'column',
							'grouped-column',
							'bar',
							'stacked-bar',
							'percent-bar',
							'percent-column',
							'histogram',
						] as const
					).some((kind) => kind === settings.kind) && (
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<Checkbox
								checked={Boolean(settings.showDataLabels)}
								onChange={(event) =>
									setSettings({
										...settings,
										showDataLabels: event.currentTarget.checked
											? true
											: undefined,
									})
								}
							/>
							Show data labels
						</label>
					)}
					{settings.kind === 'waterfall' && (
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<Checkbox
								checked={!settings.hideWaterfallTotal}
								onChange={(event) =>
									setSettings({
										...settings,
										hideWaterfallTotal: event.currentTarget.checked
											? undefined
											: true,
									})
								}
							/>
							Show final total
						</label>
					)}
					{settings.kind === 'waterfall' && (
						<fieldset
							{...css({
								'--display': 'grid',
								'--gap': spacing.sm,
								'--margin': 0,
							})}
						>
							<legend>Subtotals</legend>
							{settings.waterfallSubtotals.map((subtotal, index) => {
								const update = (change: Partial<typeof subtotal>) =>
									setSettings({
										...settings,
										waterfallSubtotals: settings.waterfallSubtotals.map(
											(item, position) =>
												position === index ? { ...item, ...change } : item,
										),
									})
								return (
									<div
										key={index}
										{...css({ '--display': 'grid', '--gap': spacing.sm })}
									>
										<div
											{...css({
												'--display': 'grid',
												'--grid-template-columns':
													'minmax(70px, 1fr) minmax(100px, 2fr) auto',
												'--gap': spacing.sm,
												'--align-items': 'end',
											})}
										>
											<label
												{...css({ '--display': 'grid', '--gap': spacing.xs })}
											>
												Value cell
												<Input
													value={subtotal.address}
													onChange={(event) =>
														update({ address: event.currentTarget.value })
													}
												/>
											</label>
											<label
												{...css({ '--display': 'grid', '--gap': spacing.xs })}
											>
												Subtotal label
												<Input
													value={subtotal.label}
													maxLength={120}
													onChange={(event) =>
														update({ label: event.currentTarget.value })
													}
												/>
											</label>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												aria-label="Remove subtotal"
												onClick={() =>
													setSettings({
														...settings,
														waterfallSubtotals:
															settings.waterfallSubtotals.filter(
																(_, position) => position !== index,
															),
													})
												}
											>
												{renderIcon('close', { size: '16px' })}
											</Button>
										</div>
										<label
											{...css({
												'--display': 'flex',
												'--gap': spacing.sm,
												'--align-items': 'center',
											})}
										>
											<Checkbox
												checked={Boolean(subtotal.useCellValue)}
												onChange={(event) =>
													update({
														useCellValue: event.currentTarget.checked
															? true
															: undefined,
													})
												}
											/>
											Use cell value as subtotal
										</label>
									</div>
								)
							})}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={settings.waterfallSubtotals.length >= 100}
								onClick={() =>
									setSettings({
										...settings,
										waterfallSubtotals: [
											...settings.waterfallSubtotals,
											{ address: '', label: '' },
										],
									})
								}
							>
								Add subtotal
							</Button>
						</fieldset>
					)}
					{settings.kind === 'table' && (
						<Combobox
							id={chart.id + '-table-page-size'}
							label="Default rows per page"
							selectOnly
							options={[10, 25, 50, 100].map((size) => ({
								id: String(size),
								label: String(size),
							}))}
							value={String(settings.tablePageSize)}
							onChange={(value) => {
								const size = ([10, 25, 50, 100] as const).find(
									(size) => String(size) === value,
								)
								if (size) setSettings({ ...settings, tablePageSize: size })
							}}
						/>
					)}
					{editSlices && (
						<Combobox
							id={chart.id + '-slice-label'}
							label="Slice labels"
							selectOnly
							options={[
								{ id: 'none', label: 'None' },
								{ id: 'value', label: 'Value' },
								{ id: 'percentage', label: 'Percentage' },
							]}
							value={settings.sliceLabel ?? 'none'}
							onChange={(value) =>
								setSettings({
									...settings,
									sliceLabel:
										value === 'value' || value === 'percentage'
											? value
											: undefined,
								})
							}
						/>
					)}
					{canSetChartPointSize(settings.kind) && (
						<Combobox
							id={chart.id + '-point-size'}
							label="Point size"
							selectOnly
							options={chartPointSizes.map(({ id, label }) => ({ id, label }))}
							value={settings.pointRadius?.toString() ?? 'auto'}
							onChange={(value) => {
								const size = chartPointSizes.find(({ id }) => id === value)
								if (size) setSettings({ ...settings, pointRadius: size.radius })
							}}
						/>
					)}
					{settings.kind === 'line' && (
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<Checkbox
								checked={Boolean(settings.smoothLines)}
								onChange={(event) =>
									setSettings({
										...settings,
										smoothLines: event.currentTarget.checked ? true : undefined,
									})
								}
							/>
							Smooth lines
						</label>
					)}
					{canConnectMissingValues(settings.kind) && (
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<Checkbox
								checked={Boolean(settings.connectMissingValues)}
								onChange={(event) =>
									setSettings({
										...settings,
										connectMissingValues: event.currentTarget.checked
											? true
											: undefined,
									})
								}
							/>
							Connect across blank cells
						</label>
					)}
					{settings.kind === 'scatter' && (
						<Combobox
							id={chart.id + '-scatter-style'}
							label="Scatter style"
							selectOnly
							options={scatterStyles.map((style) => ({ ...style }))}
							value={settings.scatterStyle ?? 'markers'}
							onChange={(value) => {
								const style = scatterStyles.find(({ id }) => id === value)
								if (style)
									setSettings({
										...settings,
										scatterStyle: style.id === 'markers' ? undefined : style.id,
									})
							}}
						/>
					)}
					{canShowTrendline(settings.kind) && (
						<label
							{...css({
								'--display': 'flex',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<Checkbox
								checked={Boolean(settings.showTrendline)}
								onChange={(event) =>
									setSettings({
										...settings,
										showTrendline: event.currentTarget.checked
											? true
											: undefined,
									})
								}
							/>
							Show trendline
						</label>
					)}
					{canShowTrendline(settings.kind) && settings.showTrendline && (
						<>
							<Combobox
								id={chart.id + '-trendline-type'}
								label="Trendline type"
								selectOnly
								options={[
									{ id: 'linear', label: 'Linear' },
									{ id: 'exponential', label: 'Exponential' },
									{ id: 'logarithmic', label: 'Logarithmic' },
									{ id: 'power', label: 'Power' },
									{ id: 'polynomial', label: 'Polynomial' },
									{ id: 'moving-average', label: 'Moving average' },
								]}
								value={settings.trendlineType}
								onChange={(value) => {
									if (
										value === 'linear' ||
										value === 'exponential' ||
										value === 'logarithmic' ||
										value === 'power' ||
										value === 'polynomial' ||
										value === 'moving-average'
									)
										setSettings({ ...settings, trendlineType: value })
								}}
							/>
							{settings.trendlineType === 'polynomial' && (
								<Combobox
									id={chart.id + '-polynomial-degree'}
									label="Polynomial degree"
									selectOnly
									options={['2', '3', '4', '5', '6'].map((id) => ({
										id,
										label: id,
									}))}
									value={String(settings.polynomialDegree)}
									onChange={(value) =>
										setSettings({
											...settings,
											polynomialDegree: Number(value),
										})
									}
								/>
							)}
							{settings.trendlineType === 'moving-average' && (
								<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
									Moving average period
									<Input
										type="number"
										min={2}
										max={1000}
										value={settings.movingAveragePeriod}
										onChange={(event) =>
											setSettings({
												...settings,
												movingAveragePeriod: event.currentTarget.value,
											})
										}
									/>
								</label>
							)}
						</>
					)}
					{settings.kind === 'histogram' && (
						<label {...css({ '--display': 'grid', '--gap': spacing.xs })}>
							Bucket size
							<Input
								type="number"
								step="any"
								placeholder="Automatic"
								value={settings.bucketSize}
								onChange={(event) =>
									setSettings({
										...settings,
										bucketSize: event.currentTarget.value,
									})
								}
							/>
						</label>
					)}
					{error && <div role="alert">{error}</div>}
					<div
						{...css({
							'--display': 'flex',
							'--justify-content': 'flex-end',
							'--gap': spacing.xs,
						})}
					>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							onClick={() => setSettings(undefined)}
						>
							Cancel
						</Button>
						<Button type="submit" variant="primary" size="sm">
							Save chart settings
						</Button>
					</div>
				</form>
			)}
			{exportError && <p role="alert">{exportError}</p>}
			<div ref={chartSurface}>
				<WorkbookChartGraphic model={model} chart={chart} />
			</div>
		</ModalDialog>
	)
}
