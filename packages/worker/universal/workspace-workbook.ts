import {
	loadWorkbookFormulaOffsetter,
	type loadWorkbookSheetReferenceRewriter,
	type loadWorkbookLineInsertionRewriter,
	type loadWorkbookLineReferenceRewriter,
} from './workbook-sheet-references.ts'
import { z } from 'zod'

export const workspaceWorkbookMediaType = 'application/vnd.kody.workbook+json'

const lineId = z.string().uuid()
export const workbookRangeLinkSchema = z
	.string()
	.length(184)
	.refine((value) => {
		const parts = value.split(':')
		return (
			parts.length === 5 &&
			parts.every((part) => lineId.safeParse(part).success)
		)
	})

const cellKey = z.string().refine((key) => {
	const [row, column, extra] = key.split(':')
	return (
		extra === undefined &&
		lineId.safeParse(row).success &&
		lineId.safeParse(column).success
	)
})
export const workbookNoteMaxLength = 10000
export const workbookLinkSchema = z
	.string()
	.trim()
	.max(2048)
	.refine((value) => {
		if (!/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return false
		const url = URL.parse(value)
		return Boolean(url?.hostname && !url.username && !url.password)
	}, 'Enter a valid HTTP or HTTPS address.')
const cellNote = z.string().max(workbookNoteMaxLength)
const cellAlignment = z.enum(['left', 'center', 'right'])
const cellVerticalAlignment = z.enum(['top', 'center', 'bottom'])
export const workbookFontSizeSchema = z.number().min(1).max(409)
export const workbookFontFamilySchema = z
	.string()
	.trim()
	.min(1)
	.max(100)
	.regex(/^[\p{L}\p{M}\p{N} ._-]+$/u)

export const workbookFontFamilies = [
	'Arial',
	'Calibri',
	'Cambria',
	'Courier New',
	'Georgia',
	'Tahoma',
	'Times New Roman',
	'Trebuchet MS',
	'Verdana',
] as const

export function workbookFontFamilyCss(fontFamily: string) {
	const fallback =
		fontFamily === 'Courier New'
			? 'monospace'
			: ['Cambria', 'Georgia', 'Times New Roman'].includes(fontFamily)
				? 'serif'
				: 'sans-serif'
	return '"' + fontFamily + '", ' + fallback
}
export const workbookColorSchema = z
	.string()
	.regex(/^#[0-9a-f]{6}$/i)
	.toLowerCase()
export const workbookBorderSides = ['top', 'right', 'bottom', 'left'] as const
const transposedBorderSide = {
	top: 'left',
	right: 'bottom',
	bottom: 'right',
	left: 'top',
} as const
const cellBorders = z
	.array(z.enum(workbookBorderSides))
	.max(workbookBorderSides.length)
export type WorkbookBorderSide = (typeof workbookBorderSides)[number]

const workbookNumberFormatCode = z.string().min(1).max(255)

export const workbookTextRotationSchema = z.union([
	z.number().int().min(-90).max(90),
	z.literal('stacked'),
])
export type WorkbookTextRotation = z.infer<typeof workbookTextRotationSchema>

const cell = z.object({
	input: z.string(),
	format: z
		.enum([
			'number',
			'currency',
			'percent',
			'scientific',
			'text',
			'date',
			'time',
			'datetime',
			'duration',
		])
		.optional(),
	numberFormatCode: workbookNumberFormatCode.optional(),
	alignment: cellAlignment.optional(),
	verticalAlignment: cellVerticalAlignment.optional(),
	fontSize: workbookFontSizeSchema.optional(),
	fontFamily: workbookFontFamilySchema.optional(),
	wrap: z.literal(true).optional(),
	overflow: z.literal(true).optional(),
	rotation: workbookTextRotationSchema.optional(),
	textColor: workbookColorSchema.optional(),
	fillColor: workbookColorSchema.optional(),
	borders: cellBorders.optional(),
	note: cellNote.optional(),
	link: workbookLinkSchema.optional(),
	bold: z.literal(true).optional(),
	italic: z.literal(true).optional(),
	underline: z.literal(true).optional(),
	strikethrough: z.literal(true).optional(),
	checkbox: z.literal(true).optional(),
})
export function parseWorkbookAddress(value: string) {
	const match = /^([a-z]+)([1-9]\d*)(?::([a-z]+)([1-9]\d*))?$/i.exec(
		value.trim(),
	)
	if (!match) return undefined
	function position(letters: string, row: string): [number, number] {
		const column = Array.from(letters.toUpperCase()).reduce(
			(index, letter) => index * 26 + letter.charCodeAt(0) - 64,
			0,
		)
		return [Number(row) - 1, column - 1]
	}
	const anchor = position(match[1]!, match[2]!)
	const end = match[3] ? position(match[3], match[4]!) : anchor
	return { anchor, end }
}

export function resolveWorkbookAddress(
	sheet: { rows: ReadonlyArray<string>; columns: ReadonlyArray<string> },
	value: string,
) {
	const range = parseWorkbookAddress(value)
	if (!range) return undefined
	const top = Math.min(range.anchor[0], range.end[0])
	const bottom = Math.max(range.anchor[0], range.end[0])
	const left = Math.min(range.anchor[1], range.end[1])
	const right = Math.max(range.anchor[1], range.end[1])
	const firstRow = sheet.rows[top]
	const lastRow = sheet.rows[bottom]
	const firstColumn = sheet.columns[left]
	const lastColumn = sheet.columns[right]
	if (!firstRow || !lastRow || !firstColumn || !lastColumn) return undefined
	return {
		top,
		bottom,
		left,
		right,
		bounds: { firstRow, lastRow, firstColumn, lastColumn },
	}
}

export const workbookChartSize = {
	width: { min: 260, max: 960, default: 400 },
	height: { min: 180, max: 680, default: 220 },
} as const

export const workbookChartAggregations = {
	sum: 'Sum',
	average: 'Average',
	count: 'Count numbers',
	minimum: 'Minimum',
	maximum: 'Maximum',
} as const

const workbookChartAxisRange = z
	.tuple([z.number(), z.number()])
	.refine(([min, max]) => min < max && Number.isFinite(max - min))
	.optional()

const workbookChartSchema = z.object({
	id: lineId,
	kind: z.enum([
		'column',
		'grouped-column',
		'bar',
		'stacked-bar',
		'percent-bar',
		'percent-column',
		'area',
		'stacked-area',
		'percent-area',
		'line',
		'combo',
		'doughnut',
		'pie',
		'scatter',
		'bubble',
		'waterfall',
		'annotated-timeline',
		'stock',
		'box-whisker',
		'gauge',
		'radar',
		'treemap',
		'org',
		'table',
		'histogram',
		'scorecard',
	]),
	title: z.string().trim().min(1).max(120).optional(),
	xAxisTitle: z.string().trim().min(1).max(120).optional(),
	yAxisTitle: z.string().trim().min(1).max(120).optional(),
	firstRow: lineId,
	lastRow: lineId,
	firstColumn: lineId,
	lastColumn: lineId,
	header: z.boolean(),
	transpose: z.literal(true).optional(),
	firstFieldAsLabels: z.boolean().optional(),
	aggregation: z
		.enum(['sum', 'average', 'count', 'minimum', 'maximum'])
		.optional(),
	lineSeries: z.array(lineId).max(1000).optional(),
	markColors: z.record(lineId, workbookColorSchema).optional(),
	hideLegend: z.literal(true).optional(),
	legendPosition: z.enum(['top', 'bottom', 'left', 'right']).optional(),
	showTrendline: z.literal(true).optional(),
	trendlineModel: z
		.enum(['exponential', 'logarithmic', 'power', 'polynomial'])
		.optional(),
	polynomialDegree: z.number().int().min(2).max(6).optional(),
	movingAveragePeriod: z.number().int().min(2).max(1000).optional(),
	connectMissingValues: z.literal(true).optional(),
	smoothLines: z.literal(true).optional(),
	pointRadius: z
		.union([z.literal(0), z.literal(2), z.literal(4), z.literal(6)])
		.optional(),
	showDataLabels: z.literal(true).optional(),
	hideWaterfallTotal: z.literal(true).optional(),
	gaugeThresholds: workbookChartAxisRange,
	tablePageSize: z
		.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)])
		.optional(),
	waterfallSubtotals: z
		.array(
			z.object({
				row: lineId,
				column: lineId,
				label: z.string().trim().min(1).max(120).optional(),
				useCellValue: z.literal(true).optional(),
			}),
		)
		.max(100)
		.optional(),
	sliceLabel: z.enum(['value', 'percentage']).optional(),
	hideGridlines: z.literal(true).optional(),
	reverseDomain: z.literal(true).optional(),
	valueAxisRange: workbookChartAxisRange,
	xAxisRange: workbookChartAxisRange,
	logScatterX: z.literal(true).optional(),
	logScatterY: z.literal(true).optional(),
	scatterStyle: z
		.enum([
			'straight',
			'straight-with-markers',
			'smooth',
			'smooth-with-markers',
		])
		.optional(),
	bucketSize: z.number().positive().optional(),
	scorecardBaseline: z
		.object({
			row: lineId,
			column: lineId,
			lastRow: lineId.optional(),
			lastColumn: lineId.optional(),
		})
		.optional(),
	scorecardPercent: z.literal(true).optional(),
	placement: z
		.object({
			row: lineId,
			column: lineId,
			width: z
				.number()
				.int()
				.min(workbookChartSize.width.min)
				.max(workbookChartSize.width.max)
				.optional(),
			height: z
				.number()
				.int()
				.min(workbookChartSize.height.min)
				.max(workbookChartSize.height.max)
				.optional(),
		})
		.optional(),
})
export type WorkbookChart = z.infer<typeof workbookChartSchema>

const workbookChartChangeSchema = z
	.object({
		sheet_id: lineId,
		chart_id: lineId,
		chart: workbookChartSchema.nullable(),
	})
	.refine(
		({ chart_id, chart }) => !chart || chart.id === chart_id,
		'The chart ID must match the change.',
	)

export function workbookChartUsesFirstField(
	chart: Pick<WorkbookChart, 'kind' | 'firstFieldAsLabels'>,
	fieldCount: number,
) {
	return (
		fieldCount > 1 &&
		chart.kind !== 'histogram' &&
		chart.kind !== 'scorecard' &&
		chart.kind !== 'table' &&
		(chart.kind === 'scatter' ||
			chart.kind === 'bubble' ||
			chart.kind === 'stock' ||
			chart.firstFieldAsLabels !== false)
	)
}

export function workbookChartCanAggregate(
	chart: Pick<WorkbookChart, 'kind' | 'firstFieldAsLabels'>,
	fieldCount: number,
) {
	return (
		chart.kind !== 'scatter' &&
		chart.kind !== 'bubble' &&
		chart.kind !== 'waterfall' &&
		chart.kind !== 'annotated-timeline' &&
		chart.kind !== 'stock' &&
		chart.kind !== 'box-whisker' &&
		chart.kind !== 'gauge' &&
		chart.kind !== 'treemap' &&
		chart.kind !== 'org' &&
		workbookChartUsesFirstField(chart, fieldCount)
	)
}

export function summarizeWorkbookChartValues(
	values: Array<number>,
	aggregation: NonNullable<WorkbookChart['aggregation']>,
) {
	if (aggregation === 'count') return values.length
	if (!values.length) return undefined
	if (aggregation === 'minimum')
		return values.reduce((minimum, value) => Math.min(minimum, value))
	if (aggregation === 'maximum')
		return values.reduce((maximum, value) => Math.max(maximum, value))
	const sum = values.reduce((total, value) => total + value, 0)
	const result = aggregation === 'average' ? sum / values.length : sum
	return Number.isFinite(result) ? result : undefined
}

export function aggregateWorkbookChartRecords(
	records: Array<{
		id: string
		label: string
		values: Array<number | undefined>
	}>,
	aggregation: NonNullable<WorkbookChart['aggregation']>,
) {
	const groups = new Map<
		string,
		{ id: string; buckets: Array<Array<number>> }
	>()
	for (const { id, label, values } of records) {
		let group = groups.get(label)
		if (!group) {
			group = { id, buckets: values.map(() => []) }
			groups.set(label, group)
		}
		for (const [index, value] of values.entries())
			if (value !== undefined && Number.isFinite(value))
				group.buckets[index]?.push(value)
	}
	return Array.from(groups, ([label, { id, buckets }]) => ({
		id,
		label,
		values: buckets.map((values) =>
			summarizeWorkbookChartValues(values, aggregation),
		),
	}))
}

export function validateWorkbookChartShape(
	chart: Pick<
		WorkbookChart,
		'kind' | 'header' | 'transpose' | 'firstFieldAsLabels'
	>,
	range: { top: number; bottom: number; left: number; right: number },
) {
	const rows = range.bottom - range.top + 1
	const columns = range.right - range.left + 1
	const records = chart.transpose ? columns : rows
	const fields = chart.transpose ? rows : columns
	const field = chart.transpose ? 'row' : 'column'
	if (chart.header && records < 2)
		throw new Error(
			`Include at least one ${chart.transpose ? 'column' : 'row'} after the headers.`,
		)
	if (chart.kind === 'radar' && records - Number(chart.header) < 3)
		throw new Error('Include at least three categories for a radar chart.')
	if (chart.kind === 'treemap' && fields !== 3 && fields !== 4)
		throw new Error(
			`Use three or four ${field}s for a treemap: name, parent, size, and optional color.`,
		)
	if (chart.kind === 'org' && fields !== 2 && fields !== 3)
		throw new Error(
			`Use two or three ${field}s for an organization chart: name, manager, and optional notes.`,
		)
	if (chart.kind === 'annotated-timeline' && fields < 2)
		throw new Error(
			`Start with a date ${field} and at least one value ${field}.`,
		)
	if (chart.kind === 'scatter' && fields < 2)
		throw new Error(`A scatter chart needs at least two ${field}s.`)
	if (chart.kind === 'bubble' && fields !== 4 && fields !== 5)
		throw new Error(
			`Use four or five ${field}s for a bubble chart: label, X, Y, optional group, and size.`,
		)
	if (chart.kind === 'stock' && fields !== 4 && fields !== 5)
		throw new Error(
			`Use four or five ${field}s for a stock chart: label, optional open, high, low, and close.`,
		)
	if (
		(chart.kind === 'pie' ||
			chart.kind === 'doughnut' ||
			chart.kind === 'gauge') &&
		fields - Number(workbookChartUsesFirstField(chart, fields)) > 1
	)
		throw new Error(
			`Choose one value ${field} and, optionally, one label ${field}.`,
		)
}

export function workbookStockValues(values: Array<number | undefined>) {
	if (values.length !== 3 && values.length !== 4) return
	const [high, low, close] = values.slice(-3)
	const open = values.length === 4 ? values[0] : undefined
	if (
		high === undefined ||
		low === undefined ||
		close === undefined ||
		![high, low, close].every(Number.isFinite) ||
		close < low ||
		close > high ||
		(values.length === 4 &&
			(open === undefined ||
				!Number.isFinite(open) ||
				open < low ||
				open > high))
	)
		return
	return { open, high, low, close }
}

export function workbookChartSource(
	sheet: WorkspaceWorkbook['sheets'][number],
	range: { top: number; bottom: number; left: number; right: number },
	chart: Pick<WorkbookChart, 'header' | 'transpose'>,
) {
	const rows =
		range.top >= 0 ? sheet.rows.slice(range.top, range.bottom + 1) : []
	const columns =
		range.left >= 0 ? sheet.columns.slice(range.left, range.right + 1) : []
	const records = chart.transpose ? columns : rows
	return {
		header: chart.header ? records[0] : undefined,
		records: chart.header ? records.slice(1) : records,
		fields: chart.transpose ? rows : columns,
		key: (record: string, field: string) =>
			chart.transpose ? field + ':' + record : record + ':' + field,
	}
}

export function setWorkbookChart(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	chartId: string,
	input: WorkbookChart | null,
) {
	const { chart } = workbookChartChangeSchema.parse({
		sheet_id: sheetId,
		chart_id: chartId,
		chart: input,
	})
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const previous = sheet.charts
	const current = previous?.find(({ id }) => id === chartId)
	if (!chart && !current) return false
	if (chart && JSON.stringify(current) === JSON.stringify(chart)) return false
	if (chart) {
		const top = sheet.rows.indexOf(chart.firstRow)
		const bottom = sheet.rows.indexOf(chart.lastRow)
		const left = sheet.columns.indexOf(chart.firstColumn)
		const right = sheet.columns.indexOf(chart.lastColumn)
		if (top < 0 || left < 0 || bottom < top || right < left)
			throw new Error('Choose a range on this sheet.')
		validateWorkbookChartShape(chart, { top, bottom, left, right })
		if (chart.kind === 'gauge' && chart.gaugeThresholds) {
			const [minimum, maximum] = chart.valueAxisRange ?? [0, 100]
			const [lower, upper] = chart.gaugeThresholds
			if (lower <= minimum || upper >= maximum)
				throw new Error('Set both thresholds inside the gauge range.')
		}
		if (chart.kind === 'waterfall' && chart.waterfallSubtotals?.length) {
			const source = workbookChartSource(
				sheet,
				{ top, bottom, left, right },
				chart,
			)
			const fields = new Set(
				source.fields.slice(
					Number(workbookChartUsesFirstField(chart, source.fields.length)),
				),
			)
			const records = new Set(source.records)
			const seen = new Set<string>()
			for (const { row, column } of chart.waterfallSubtotals) {
				const [record, field] = chart.transpose ? [column, row] : [row, column]
				if (!records.has(record) || !fields.has(field))
					throw new Error('Choose subtotal cells in the chart’s value range.')
				const key = row + ':' + column
				if (seen.has(key))
					throw new Error('Choose a different cell for each subtotal.')
				seen.add(key)
			}
		}
		if (chart.scorecardBaseline) {
			const {
				row,
				column,
				lastRow = row,
				lastColumn = column,
			} = chart.scorecardBaseline
			const top = sheet.rows.indexOf(row)
			const left = sheet.columns.indexOf(column)
			if (
				top < 0 ||
				left < 0 ||
				sheet.rows.indexOf(lastRow) < top ||
				sheet.columns.indexOf(lastColumn) < left
			)
				throw new Error('Choose a baseline range on this sheet.')
		}
		if (chart.placement) {
			const { row, column } = chart.placement
			if (!sheet.rows.includes(row) || !sheet.columns.includes(column))
				throw new Error('Choose a chart location on this sheet.')
			if (
				previous?.some(
					(other) =>
						other.id !== chart.id &&
						other.placement?.row === row &&
						other.placement.column === column,
				)
			)
				throw new Error('A chart is already placed at this cell.')
		}
	}
	const charts = (previous ?? []).filter(({ id }) => id !== chartId)
	if (chart) charts.push(chart)
	sheet.charts = charts.length ? charts : undefined
	if (
		chart &&
		(charts.length > 50 ||
			new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
	) {
		sheet.charts = previous
		throw new Error('Adding this chart would exceed the workbook size limit.')
	}
	return true
}

export function workbookHistogram(
	series: Array<Array<number | undefined>>,
	bucketSize?: number,
) {
	const values = series
		.flat()
		.filter(
			(value): value is number => value !== undefined && Number.isFinite(value),
		)
	if (!values.length) return { buckets: [], counts: [] }
	const min = Math.min(...values)
	const max = Math.max(...values)
	const span = max - min
	const target = span / Math.min(20, Math.ceil(Math.sqrt(values.length)))
	const magnitude = 10 ** Math.floor(Math.log10(target))
	const size =
		bucketSize ??
		(target > 0 && Number.isFinite(target) && magnitude > 0
			? ([1, 2, 5, 10].find((step) => step * magnitude >= target) ?? 10) *
				magnitude
			: 1)
	const start = Math.floor(min / size) * size
	const length = Math.floor((max - start) / size) + 1
	if (!Number.isFinite(length) || length > 100 || length < 1)
		throw new Error(
			'Choose a larger bucket size. A histogram can show up to 100 buckets.',
		)
	const buckets = Array.from({ length }, (_, index) => ({
		from: start + index * size,
		to: start + (index + 1) * size,
	}))
	const counts = series.map((entries) => {
		const counts = Array<number>(length).fill(0)
		for (const value of entries) {
			if (value === undefined || !Number.isFinite(value)) continue
			const index = Math.max(
				0,
				Math.min(length - 1, Math.floor((value - start) / size)),
			)
			counts[index] = counts[index]! + 1
		}
		return counts
	})
	return { buckets, counts }
}

export const workbookConditionalKinds = {
	bandedRows: { label: 'Alternating colors', operand: 'none' },
	scale: { label: 'Color scale', operand: 'scale' },
	formula: { label: 'Custom formula is', operand: 'formula' },
	blank: { label: 'Is empty', operand: 'none' },
	notBlank: { label: 'Is not empty', operand: 'none' },
	contains: { label: 'Text contains', operand: 'text' },
	notContains: { label: 'Text does not contain', operand: 'text' },
	startsWith: { label: 'Text starts with', operand: 'text' },
	endsWith: { label: 'Text ends with', operand: 'text' },
	textEquals: { label: 'Text is exactly', operand: 'text' },
	dateIs: { label: 'Date is', operand: 'date' },
	datePeriod: { label: 'Date is in period', operand: 'datePeriod' },
	dateBefore: { label: 'Date is before', operand: 'date' },
	dateAfter: { label: 'Date is after', operand: 'date' },
	dateOnOrBefore: { label: 'Date is on or before', operand: 'date' },
	dateOnOrAfter: { label: 'Date is on or after', operand: 'date' },
	greater: { label: 'Greater than', operand: 'number' },
	greaterOrEqual: { label: 'Greater than or equal to', operand: 'number' },
	less: { label: 'Less than', operand: 'number' },
	lessOrEqual: { label: 'Less than or equal to', operand: 'number' },
	equal: { label: 'Is equal to', operand: 'number' },
	notEqual: { label: 'Is not equal to', operand: 'number' },
	between: { label: 'Is between', operand: 'range' },
	notBetween: { label: 'Is not between', operand: 'range' },
} as const
export type WorkbookConditionalKind = keyof typeof workbookConditionalKinds

const workbookConditionalColor = z.union([
	z.enum(['green', 'amber', 'red']),
	workbookColorSchema,
])

const workbookScaleBoundType = z.enum(['percent', 'percentile'])
const workbookScaleBoundTypes = z.object({
	minimum: workbookScaleBoundType.optional(),
	midpoint: workbookScaleBoundType.optional(),
	maximum: workbookScaleBoundType.optional(),
})
export type WorkbookScaleBoundTypes = z.infer<typeof workbookScaleBoundTypes>

export const conditionalFormatSchema = z
	.object({
		id: lineId,
		firstRow: lineId,
		lastRow: lineId,
		firstColumn: lineId,
		lastColumn: lineId,
		kind: z.enum(
			Object.keys(workbookConditionalKinds) as Array<WorkbookConditionalKind>,
		),
		value: z.string().trim().max(250),
		upper: z.string().trim().max(250).optional(),
		wildcards: z.literal(true).optional(),
		color: workbookConditionalColor,
		hideFill: z.literal(true).optional(),
		textColor: workbookColorSchema.optional(),
		bandColors: z
			.object({
				first: workbookColorSchema,
				second: workbookColorSchema,
				header: workbookColorSchema.optional(),
				footer: workbookColorSchema.optional(),
			})
			.optional(),
		priority: z.number().int().optional(),
		bold: z.literal(true).optional(),
		italic: z.literal(true).optional(),
		underline: z.literal(true).optional(),
		strikethrough: z.literal(true).optional(),
		upperColor: workbookConditionalColor.optional(),
		midpoint: z.string().trim().max(250).optional(),
		midpointColor: workbookConditionalColor.optional(),
		scaleTypes: workbookScaleBoundTypes.optional(),
		createdAt: z.iso.datetime(),
	})
	.refine(({ kind, value, upper, midpoint, midpointColor, scaleTypes }) => {
		const { operand } = workbookConditionalKinds[kind]
		if (operand === 'scale')
			return validWorkbookScaleBounds(
				value,
				upper,
				midpointColor ? midpoint : undefined,
				scaleTypes,
			)
		if (operand === 'none') return true
		if (operand === 'formula')
			return value.startsWith('=') && Boolean(value.slice(1).trim())
		if (operand === 'date') return parseWorkbookFilterDate(value) !== undefined
		if (operand === 'datePeriod')
			return Object.hasOwn(workbookDatePeriods, value)
		if (operand === 'range')
			return Boolean(
				value &&
				upper &&
				Number.isFinite(Number(value)) &&
				Number.isFinite(Number(upper)) &&
				Number(value) <= Number(upper),
			)
		return Boolean(value)
	}, 'Enter a condition value or a valid range.')
	.refine(
		({
			kind,
			hideFill,
			bold,
			italic,
			underline,
			strikethrough,
			textColor,
			bandColors,
		}) =>
			kind === 'bandedRows'
				? Boolean(bandColors)
				: kind === 'scale'
					? !hideFill &&
						!bold &&
						!italic &&
						!underline &&
						!strikethrough &&
						!textColor
					: !hideFill ||
						bold ||
						italic ||
						underline ||
						strikethrough ||
						textColor,
		'Choose at least one style for this rule.',
	)
export type WorkbookConditionalFormat = z.infer<typeof conditionalFormatSchema>

function workbookRowBandColor(
	colors: NonNullable<WorkbookConditionalFormat['bandColors']>,
	offset: number,
	lastOffset: number,
) {
	if (offset < 0 || offset > lastOffset) return undefined
	if (offset === 0 && colors.header) return colors.header
	if (offset === lastOffset && colors.footer) return colors.footer
	return (offset - Number(Boolean(colors.header))) % 2 === 0
		? colors.first
		: colors.second
}

export function workbookRowBandFills(
	sheet: WorkspaceWorkbook['sheets'][number],
) {
	const bands = (sheet.conditionalFormats ?? [])
		.filter(({ kind }) => kind === 'bandedRows')
		.sort(compareWorkbookConditionalRules)
		.flatMap((rule) => {
			const top = sheet.rows.indexOf(rule.firstRow)
			const bottom = sheet.rows.indexOf(rule.lastRow)
			const left = sheet.columns.indexOf(rule.firstColumn)
			const right = sheet.columns.indexOf(rule.lastColumn)
			return rule.bandColors &&
				top >= 0 &&
				bottom >= top &&
				left >= 0 &&
				right >= left
				? [{ top, bottom, left, right, colors: rule.bandColors }]
				: []
		})
	return (row: number, column: number) => {
		for (const { top, bottom, left, right, colors } of bands) {
			if (column < left || column > right) continue
			const color = workbookRowBandColor(colors, row - top, bottom - top)
			if (color) return color
		}
	}
}

const workbookRulePlacement = z.enum(['current', 'top', 'bottom', 'up', 'down'])
export type WorkbookConditionalRulePlacement = z.infer<
	typeof workbookRulePlacement
>

export function compareWorkbookConditionalRules(
	a: WorkbookConditionalFormat,
	b: WorkbookConditionalFormat,
) {
	return (
		(b.priority ?? 0) - (a.priority ?? 0) ||
		b.createdAt.localeCompare(a.createdAt) ||
		a.id.localeCompare(b.id)
	)
}

export function placeWorkbookConditionalRule(
	rule: WorkbookConditionalFormat,
	rules: ReadonlyArray<WorkbookConditionalFormat>,
	placement: Exclude<WorkbookConditionalRulePlacement, 'up' | 'down'>,
): WorkbookConditionalFormat {
	if (placement === 'current') return rule
	const priorities = rules
		.filter(({ id }) => id !== rule.id)
		.map(({ priority }) => priority ?? 0)
	if (!priorities.length) return rule
	const priority =
		placement === 'top'
			? Math.max(...priorities) + 1
			: Math.min(...priorities) - 1
	if (!Number.isSafeInteger(priority))
		throw new Error('Could not change the rule’s priority.')
	return { ...rule, priority }
}

export function validWorkbookScaleBounds(
	minimum: string,
	maximum?: string,
	midpoint?: string,
	types?: WorkbookScaleBoundTypes,
) {
	const valid = (
		value: string | undefined,
		type: 'percent' | 'percentile' | undefined,
	) =>
		(!value && !type) ||
		(Boolean(value) &&
			Number.isFinite(Number(value)) &&
			(!type || (Number(value) >= 0 && Number(value) <= 100)))
	return (
		valid(minimum, types?.minimum) &&
		valid(maximum, types?.maximum) &&
		valid(midpoint, types?.midpoint) &&
		(!minimum ||
			!maximum ||
			types?.minimum !== types?.maximum ||
			Number(minimum) <= Number(maximum)) &&
		(!midpoint ||
			!minimum ||
			types?.midpoint !== types?.minimum ||
			Number(midpoint) >= Number(minimum)) &&
		(!midpoint ||
			!maximum ||
			types?.midpoint !== types?.maximum ||
			Number(midpoint) <= Number(maximum))
	)
}

function workbookSortedPercentile(
	sorted: ReadonlyArray<number>,
	fraction: number,
) {
	const index = (sorted.length - 1) * fraction
	const lower = Math.floor(index)
	const weight = index - lower
	return sorted[lower]! * (1 - weight) + sorted[Math.ceil(index)]! * weight
}

export function workbookOutlierIndexes(
	samples: ReadonlyArray<number | undefined>,
) {
	const sorted = samples
		.filter(
			(value): value is number => value !== undefined && Number.isFinite(value),
		)
		.sort((left, right) => left - right)
	if (sorted.length < 5) return []
	const lower = workbookSortedPercentile(sorted, 0.25)
	const upper = workbookSortedPercentile(sorted, 0.75)
	const spread = (upper - lower) * 1.5
	return samples.flatMap((value, index) =>
		value !== undefined &&
		Number.isFinite(value) &&
		(value < lower - spread || value > upper + spread)
			? [index]
			: [],
	)
}

export function resolveWorkbookScaleBounds(
	values: Array<number>,
	rule: Pick<
		WorkbookConditionalFormat,
		'value' | 'upper' | 'midpoint' | 'midpointColor' | 'scaleTypes'
	>,
) {
	if (!values.length) return undefined
	const { scaleTypes } = rule
	const sorted = Object.values(scaleTypes ?? {}).includes('percentile')
		? values.slice().sort((a, b) => a - b)
		: undefined
	let low = Infinity
	let high = -Infinity
	for (const value of values) {
		low = Math.min(low, value)
		high = Math.max(high, value)
	}
	const bound = (value: string, key: keyof WorkbookScaleBoundTypes) => {
		const number = Number(value)
		if (scaleTypes?.[key] === 'percent') {
			const ratio = number / 100
			return low * (1 - ratio) + high * ratio
		}
		if (scaleTypes?.[key] === 'percentile' && sorted)
			return workbookSortedPercentile(sorted, number / 100)
		return number
	}
	let minimum = rule.value ? bound(rule.value, 'minimum') : low
	let maximum = rule.upper ? bound(rule.upper, 'maximum') : high
	if (minimum > maximum) {
		if (rule.value) maximum = minimum
		else minimum = maximum
	}
	const midpoint =
		rule.midpointColor && rule.midpoint
			? bound(rule.midpoint, 'midpoint')
			: undefined
	return { minimum, maximum, midpoint }
}

export function workbookScalePosition(
	value: number,
	minimum: number,
	maximum: number,
	midpoint?: number,
): number {
	if (value < minimum) return 0
	if (value > maximum) return 100
	if (minimum === maximum) return 50
	if (midpoint !== undefined) {
		const center = Math.max(minimum, Math.min(maximum, midpoint))
		if (value === center) return 50
		if (value < center) return workbookScalePosition(value, minimum, center) / 2
		return 50 + workbookScalePosition(value, center, maximum) / 2
	}
	const span = maximum - minimum
	return Number.isFinite(span)
		? ((value - minimum) / span) * 100
		: ((value / 2 - minimum / 2) / (maximum / 2 - minimum / 2)) * 100
}

function workbookWildcardContains(text: string, pattern: string) {
	const segments: Array<string> = []
	let segment = ''
	for (let index = 0; index < pattern.length; index++) {
		let character = pattern[index]!
		const escaped = character === '~' && /[~*?]/.test(pattern[index + 1] ?? '')
		if (escaped) character = pattern[++index]!
		if (!escaped && character === '*') {
			if (segment) segments.push(segment)
			segment = ''
		} else if (!escaped && character === '?') {
			segment += '[\\s\\S]'
		} else {
			segment += character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
		}
	}
	if (segment) segments.push(segment)
	// Fixed-length segments can be matched greedily without wildcard backtracking.
	let offset = 0
	for (const source of segments) {
		const matcher = new RegExp(source, 'gu')
		matcher.lastIndex = offset
		const match = matcher.exec(text)
		if (!match) return false
		offset = matcher.lastIndex
	}
	return true
}

export function workbookConditionMatches(
	rule: Pick<
		WorkbookConditionalFormat,
		'kind' | 'value' | 'upper' | 'wildcards'
	>,
	cell: {
		blank: boolean
		text: () => string
		number: () => number | undefined
		date?: () => number | undefined
	},
	today?: number,
) {
	const { kind } = rule
	if (kind === 'datePeriod') {
		const bounds = workbookDatePeriodBounds(rule.value, today)
		const serial = cell.date?.()
		if (!bounds || serial === undefined) return false
		const day = Math.floor(serial)
		return day >= bounds[0] && day <= bounds[1]
	}
	if (kind === 'blank' || kind === 'notBlank')
		return cell.blank === (kind === 'blank')
	if (workbookConditionalKinds[kind].operand === 'text') {
		const text = cell.text().toLocaleLowerCase('en-US')
		const value = rule.value.toLocaleLowerCase('en-US')
		switch (kind) {
			case 'contains':
				return rule.wildcards
					? workbookWildcardContains(text, value)
					: text.includes(value)
			case 'notContains':
				return rule.wildcards
					? !workbookWildcardContains(text, value)
					: !text.includes(value)
			case 'startsWith':
				return text.startsWith(value)
			case 'endsWith':
				return text.endsWith(value)
			case 'textEquals':
				return text === value
		}
	}
	if (isWorkbookDateFilter(kind))
		return workbookDateMatcher(kind, rule.value)?.(cell.date?.()) ?? false
	const number = cell.number()
	const value = Number(rule.value)
	if (number === undefined || !Number.isFinite(value)) return false
	switch (kind) {
		case 'greater':
			return number > value
		case 'greaterOrEqual':
			return number >= value
		case 'less':
			return number < value
		case 'lessOrEqual':
			return number <= value
		case 'equal':
			return number === value
		case 'notEqual':
			return number !== value
		case 'between':
			return number >= value && number <= Number(rule.upper)
		case 'notBetween':
			return number < value || number > Number(rule.upper)
		default:
			return false
	}
}

export const workbookValidationOperators = {
	between: {
		number: 'Between',
		date: 'Between',
		compare: (n: number, a: number, b: number) => n >= a && n <= b,
	},
	notBetween: {
		number: 'Outside the range',
		date: 'Outside the range',
		compare: (n: number, a: number, b: number) => n < a || n > b,
	},
	greater: {
		number: 'Greater than',
		date: 'After',
		compare: (n: number, a: number) => n > a,
	},
	greaterOrEqual: {
		number: 'Greater than or equal to',
		date: 'On or after',
		compare: (n: number, a: number) => n >= a,
	},
	less: {
		number: 'Less than',
		date: 'Before',
		compare: (n: number, a: number) => n < a,
	},
	lessOrEqual: {
		number: 'Less than or equal to',
		date: 'On or before',
		compare: (n: number, a: number) => n <= a,
	},
	equal: {
		number: 'Equal to',
		date: 'On',
		compare: (n: number, a: number) => n === a,
	},
	notEqual: {
		number: 'Not equal to',
		date: 'Not on',
		compare: (n: number, a: number) => n !== a,
	},
} as const
export type WorkbookValidationOperator =
	keyof typeof workbookValidationOperators

export function workbookValidationNeedsUpper(
	operator: WorkbookValidationOperator = 'between',
) {
	return operator === 'between' || operator === 'notBetween'
}

export const workbookMinimumDate = -693593
export const workbookMaximumDate = 2958465

export const workbookValidationRangeSchema = z
	.object({
		kind: z.enum(['number', 'date', 'textLength']),
		operator: z
			.enum(
				Object.keys(
					workbookValidationOperators,
				) as Array<WorkbookValidationOperator>,
			)
			.optional(),
		wholeNumbers: z.literal(true).optional(),
		minimum: z.number(),
		maximum: z.number().optional(),
	})
	.refine(({ kind, wholeNumbers, operator, minimum, maximum }) => {
		if (
			workbookValidationNeedsUpper(operator) &&
			(maximum === undefined || minimum > maximum)
		)
			return false
		if (wholeNumbers) return kind === 'number'
		if (kind === 'textLength')
			return (
				Number.isSafeInteger(minimum) &&
				minimum >= 0 &&
				(maximum === undefined ||
					(Number.isSafeInteger(maximum) && maximum >= 0))
			)
		const validDate = (value: number) =>
			Number.isInteger(value) &&
			value >= workbookMinimumDate &&
			value <= workbookMaximumDate
		return (
			kind === 'number' ||
			(validDate(minimum) && (maximum === undefined || validDate(maximum)))
		)
	})

export type WorkbookValidationRange = z.infer<
	typeof workbookValidationRangeSchema
>

export const workbookTextValidationOperators = {
	contains: 'Contains',
	notContains: 'Does not contain',
	equal: 'Is exactly',
	email: 'Is an email address',
	url: 'Is a web URL',
} as const
export type WorkbookTextValidationOperator =
	keyof typeof workbookTextValidationOperators

export function workbookTextValidationNeedsValue(
	operator: WorkbookTextValidationOperator,
) {
	return operator !== 'email' && operator !== 'url'
}

const workbookTextValidationSchema = z
	.object({
		kind: z.literal('text'),
		operator: z.enum(
			Object.keys(
				workbookTextValidationOperators,
			) as Array<WorkbookTextValidationOperator>,
		),
		value: z.string().trim().min(1).max(250).optional(),
	})
	.refine(
		({ operator, value }) =>
			!workbookTextValidationNeedsValue(operator) || Boolean(value),
	)

const workbookValidationSchema = z.union([
	z.object({ kind: z.literal('validDate') }),
	workbookValidationRangeSchema,
	workbookTextValidationSchema,
])
type WorkbookValidation = z.infer<typeof workbookValidationSchema>
const workbookValidationEmail = z.email()

export function workbookValidationLabel(rule: WorkbookValidation) {
	if (rule.kind === 'validDate') return 'Valid date'
	if (rule.kind === 'textLength') return 'Text length'
	return rule.kind === 'text'
		? 'Text ' + workbookTextValidationOperators[rule.operator].toLowerCase()
		: (rule.kind === 'date' ? 'Date ' : 'Number ') +
				workbookValidationOperators[rule.operator ?? 'between'][
					rule.kind
				].toLowerCase()
}

export const workbookDropdownSchema = z
	.object({
		id: lineId,
		source: z
			.object({
				sheetId: lineId,
				firstRow: lineId,
				lastRow: lineId,
				firstColumn: lineId,
				lastColumn: lineId,
			})
			.optional(),
		allowInvalid: z.literal(true).optional(),
		validation: workbookValidationSchema.optional(),
		displayStyle: z.enum(['arrow', 'chip', 'plain']).optional(),
		optionColors: z
			.array(
				z.object({
					option: z.string().min(1).max(100),
					color: workbookColorSchema,
				}),
			)
			.max(100)
			.optional(),
		firstRow: lineId,
		lastRow: lineId,
		firstColumn: lineId,
		lastColumn: lineId,
		options: z
			.array(
				z
					.string()
					.trim()
					.min(1)
					.max(100)
					.refine((option) => !option.startsWith('=')),
			)
			.max(30),
		createdAt: z.iso.datetime(),
	})
	.refine(
		(rule) =>
			rule.validation
				? !rule.source && !rule.options.length
				: Boolean(rule.source || rule.options.length),
		{
			message: 'Enter dropdown options or select a source range.',
		},
	)
export type WorkbookDropdown = z.infer<typeof workbookDropdownSchema>

export const workbookPivotOperations = {
	sum: 'Sum',
	average: 'Average',
	count: 'Count nonblank',
	countNumbers: 'Count numbers',
	minimum: 'Minimum',
	maximum: 'Maximum',
	countUnique: 'Count unique',
	median: 'Median',
	product: 'Product',
	variance: 'Variance (sample)',
	variancePopulation: 'Variance (population)',
	standardDeviation: 'Standard deviation (sample)',
	standardDeviationPopulation: 'Standard deviation (population)',
} as const
const workbookPivotOperation = z.enum(
	Object.keys(workbookPivotOperations) as Array<
		keyof typeof workbookPivotOperations
	>,
)
export const workbookPivotDisplayModes = {
	raw: 'Number',
	grand: '% of grand total',
	row: '% of row total',
	column: '% of column total',
} as const

const workbookPivotValueSchema = z.object({
	valueColumn: lineId,
	operation: workbookPivotOperation,
	valueHeading: z.string().trim().min(1).max(100).optional(),
	showAs: z.enum(['grand', 'row', 'column']).optional(),
})
export type WorkbookPivotValue = z.infer<typeof workbookPivotValueSchema>

const workbookPivotConditionCell = z.object({ row: lineId, column: lineId })

const workbookPivotFilterSchema = z.object({
	column: lineId,
	condition: z
		.lazy(() =>
			workbookFilterConditionSchema.omit({ excludedValues: true }).extend({
				queryCell: workbookPivotConditionCell.optional(),
				upperQueryCell: workbookPivotConditionCell.optional(),
				queryColumn: lineId.optional(),
				upperQueryColumn: lineId.optional(),
				mode: workbookFilterConditionSchema.shape.mode.exclude([
					'fillColor',
					'textColor',
					'customFormula',
				]),
			}),
		)
		.optional(),
	values: z.array(z.string().max(65536)).max(1000).optional(),
})
export type WorkbookPivotFilter = z.infer<typeof workbookPivotFilterSchema>

export const workbookPivotRowOrder = {
	'label-asc': 'Label, A to Z',
	'label-desc': 'Label, Z to A',
	'value-asc': 'Value, low to high',
	'value-desc': 'Value, high to low',
} as const

export const workbookPivotTimeGroups = {
	hour: 'Hour',
	minute: 'Minute of hour',
	second: 'Second of minute',
	hourMinute: 'Hour and minute (24-hour)',
	hourMinuteAmPm: 'Hour and minute (12-hour)',
} as const

export const workbookPivotDateGroups = {
	day: 'Day',
	month: 'Month',
	quarter: 'Quarter',
	year: 'Year',
	weekday: 'Day of week',
	dayOfMonth: 'Day of month',
	dayOfYear: 'Day of year',
	monthDay: 'Month and day',
	monthOfYear: 'Month of year',
	quarterOfYear: 'Quarter of year',
	...workbookPivotTimeGroups,
} as const

const workbookPivotDateGroup = z.enum(
	Object.keys(workbookPivotDateGroups) as Array<
		keyof typeof workbookPivotDateGroups
	>,
)
export type WorkbookPivotDateGroup = z.infer<typeof workbookPivotDateGroup>

const workbookPivotNumberGroup = z
	.object({
		interval: z.number().positive(),
		start: z.number().optional(),
		end: z.number().optional(),
	})
	.refine(({ start, end }) => end === undefined || end > (start ?? 0), {
		message: 'End must be greater than start.',
	})
export type WorkbookPivotNumberGroup = z.infer<typeof workbookPivotNumberGroup>

const workbookPivotSchema = z.object({
	id: lineId,
	firstRow: lineId,
	lastRow: lineId,
	firstColumn: lineId,
	lastColumn: lineId,
	groupColumn: lineId,
	additionalGroupColumns: z.array(lineId).min(1).max(99).optional(),
	rowDateGroups: z
		.partialRecord(lineId, workbookPivotDateGroup)
		.describe(
			'Group dates for a pivot row field by calendar periods or recurring date parts. Keys are stable column IDs.',
		)
		.optional(),
	columnDateGroups: z
		.partialRecord(lineId, workbookPivotDateGroup)
		.describe(
			'Group dates for a pivot column field by calendar periods or recurring date parts. Keys are stable column IDs.',
		)
		.optional(),
	rowHeadings: z
		.partialRecord(lineId, z.string().trim().min(1).max(100))
		.optional(),
	rowNumberGroups: z.partialRecord(lineId, workbookPivotNumberGroup).optional(),
	columnNumberGroups: z
		.partialRecord(lineId, workbookPivotNumberGroup)
		.optional(),
	columnGroupColumns: z.array(lineId).min(1).max(100).optional(),
	showSubtotals: z.literal(true).optional(),
	compactRows: z.literal(true).optional(),
	hideRepeatedRowLabels: z.literal(true).optional(),
	hideTotalsRow: z.literal(true).optional(),
	hideTotalsColumn: z.literal(true).optional(),
	rowOrder: z
		.enum(['label-asc', 'label-desc', 'value-asc', 'value-desc'])
		.optional(),
	columnOrder: z
		.enum(['label-asc', 'label-desc', 'value-asc', 'value-desc'])
		.optional(),
	rowLimit: z.number().int().min(1).max(1000).optional(),
	columnLimit: z.number().int().min(1).max(1000).optional(),
	rowSortValue: z.number().int().min(0).max(99).optional(),
	columnSortValue: z.number().int().min(0).max(99).optional(),
	...workbookPivotValueSchema.shape,
	additionalValues: z.array(workbookPivotValueSchema).min(1).max(99).optional(),
	filters: z.array(workbookPivotFilterSchema).min(1).max(100).optional(),
})
export type WorkbookPivot = z.infer<typeof workbookPivotSchema>

const workbookPivotChangeSchema = z
	.object({
		sheet_id: lineId,
		pivot_id: lineId,
		pivot: workbookPivotSchema.nullable(),
	})
	.refine(
		({ pivot_id, pivot }) => !pivot || pivot.id === pivot_id,
		'The pivot ID must match the change.',
	)

export function setWorkbookPivot(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	pivotId: string,
	input: WorkbookPivot | null,
) {
	const { pivot } = workbookPivotChangeSchema.parse({
		sheet_id: sheetId,
		pivot_id: pivotId,
		pivot: input,
	})
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	if (pivot && !resolveWorkbookPivotSource(sheet, pivot))
		throw new Error(
			'Choose a valid pivot source range and fields on this sheet.',
		)
	const previous = sheet.pivots
	const current = previous?.find(({ id }) => id === pivotId)
	if (!pivot && !current) return false
	if (pivot && JSON.stringify(current) === JSON.stringify(pivot)) return false
	const pivots = (previous ?? []).filter(({ id }) => id !== pivotId)
	if (pivot) pivots.push(pivot)
	sheet.pivots = pivots.length ? pivots : undefined
	if (
		pivot &&
		(pivots.length > 50 ||
			new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
	) {
		sheet.pivots = previous
		throw new Error('Adding this pivot would exceed the workbook size limit.')
	}
	return true
}

export function workbookPivotRowHeadings(
	pivot: WorkbookPivot,
	label: (column: string) => string,
) {
	return [pivot.groupColumn, ...(pivot.additionalGroupColumns ?? [])].map(
		(column) => pivot.rowHeadings?.[column]?.trim() || label(column),
	)
}

type PivotRowLabels = { labels: Array<string>; subtotal?: true }

export function workbookPivotRowDisplayLabels(
	row: PivotRowLabels,
	previous?: PivotRowLabels,
	hideRepeated?: boolean,
) {
	let repeated = Boolean(
		hideRepeated && previous && !previous.subtotal && !row.subtotal,
	)
	return row.labels.map((label, index) => {
		repeated = repeated && previous?.labels[index] === label
		return repeated && index < row.labels.length - 1 ? '' : label || '(Blank)'
	})
}

export function workbookPivotRowLabel(
	row?: PivotRowLabels,
	previous?: PivotRowLabels,
	hideRepeated?: boolean,
) {
	if (!row) return 'Grand total'
	return (
		workbookPivotRowDisplayLabels(row, previous, hideRepeated)
			.filter(Boolean)
			.join(' · ') + (row.subtotal ? ' subtotal' : '')
	)
}

export function workbookPivotValueHeading(
	value: WorkbookPivotValue,
	label: (column: string) => string,
) {
	return (
		value.valueHeading?.trim() ||
		workbookPivotOperations[value.operation] + ' of ' + label(value.valueColumn)
	)
}

export function workbookPivotValues(
	pivot: WorkbookPivot,
): Array<WorkbookPivotValue> {
	return [
		{
			valueColumn: pivot.valueColumn,
			operation: pivot.operation,
			valueHeading: pivot.valueHeading,
			showAs: pivot.showAs,
		},
		...(pivot.additionalValues ?? []),
	]
}

export function workbookPivotDisplayValue(
	value: number | undefined,
	showAs: WorkbookPivotValue['showAs'],
	totals: Record<NonNullable<WorkbookPivotValue['showAs']>, number | undefined>,
) {
	if (value === undefined || !showAs) return value
	const total = totals[showAs]
	if (total === undefined || total === 0) return undefined
	const fraction = value / total
	return Number.isFinite(fraction) ? fraction : undefined
}

const workbookSheetNameSchema = z.string().trim().min(1).max(100)
export const workbookColumnWidth = { min: 56, max: 720, default: 124 }
export const workbookRowHeight = { min: 28, max: 360, default: 32 }
const rowHeightSchema = z
	.number()
	.int()
	.min(workbookRowHeight.min)
	.max(workbookRowHeight.max)
const columnWidthSchema = z
	.number()
	.int()
	.min(workbookColumnWidth.min)
	.max(workbookColumnWidth.max)
const workbookTextFilterComparisons = {
	contains: (value: string, query: string) => value.includes(query),
	notContains: (value: string, query: string) => !value.includes(query),
	exact: (value: string, query: string) => value === query,
	notExact: (value: string, query: string) => value !== query,
	startsWith: (value: string, query: string) => value.startsWith(query),
	endsWith: (value: string, query: string) => value.endsWith(query),
}
const workbookNumericFilterComparisons = {
	numberEquals: (value: number, query: number) => value === query,
	numberNotEquals: (value: number, query: number) => value !== query,
	greater: (value: number, query: number) => value > query,
	greaterOrEqual: (value: number, query: number) => value >= query,
	less: (value: number, query: number) => value < query,
	lessOrEqual: (value: number, query: number) => value <= query,
}
const workbookDateFilterComparisons = {
	dateIs: (value: number, query: number) => value === query,
	dateBefore: (value: number, query: number) => value < query,
	dateAfter: (value: number, query: number) => value > query,
	dateOnOrBefore: (value: number, query: number) => value <= query,
	dateOnOrAfter: (value: number, query: number) => value >= query,
}
export const workbookFilterModes = {
	contains: 'Contains',
	notContains: 'Does not contain',
	exact: 'Is exactly',
	notExact: 'Is not exactly',
	startsWith: 'Starts with',
	endsWith: 'Ends with',
	blank: 'Is blank',
	nonblank: 'Is not blank',
	numberEquals: 'Number equals',
	numberNotEquals: 'Number does not equal',
	greater: 'Greater than',
	greaterOrEqual: 'Greater than or equal to',
	less: 'Less than',
	lessOrEqual: 'Less than or equal to',
	between: 'Between',
	notBetween: 'Not between',
	dateIs: 'Date is',
	dateBefore: 'Date is before',
	dateAfter: 'Date is after',
	dateOnOrBefore: 'Date is on or before',
	dateOnOrAfter: 'Date is on or after',
	dateBetween: 'Date is between',
	dateNotBetween: 'Date is not between',
	datePeriod: 'Date is in period',
	fillColor: 'Fill color is',
	textColor: 'Text color is',
	customFormula: 'Custom formula is',
} as const
export const workbookDatePeriods = {
	today: { label: 'Today', start: 0, end: 0 },
	yesterday: { label: 'Yesterday', start: -1, end: -1 },
	tomorrow: { label: 'Tomorrow', start: 1, end: 1 },
	last7: { label: 'Last 7 days, including today', start: -6, end: 0 },
	last30: { label: 'Last 30 days, including today', start: -29, end: 0 },
	last365: { label: 'Last 365 days, including today', start: -364, end: 0 },
	lastWeek: { label: 'Last week', calendar: 'week', offset: -1 },
	thisWeek: { label: 'This week', calendar: 'week', offset: 0 },
	nextWeek: { label: 'Next week', calendar: 'week', offset: 1 },
	lastMonth: { label: 'Last month', calendar: 'month', offset: -1 },
	thisMonth: { label: 'This month', calendar: 'month', offset: 0 },
	nextMonth: { label: 'Next month', calendar: 'month', offset: 1 },
} as const

export function workbookCalendarDay(date = new Date()) {
	return (
		(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
			workbookDateEpoch) /
		workbookMillisecondsPerDay
	)
}

function workbookDatePeriodBounds(
	query: string,
	today = workbookCalendarDay(),
) {
	if (!Object.hasOwn(workbookDatePeriods, query)) return undefined
	const period = workbookDatePeriods[query as keyof typeof workbookDatePeriods]
	if ('start' in period)
		return [today + period.start, today + period.end] as const
	const date = new Date(workbookDateEpoch + today * workbookMillisecondsPerDay)
	if (period.calendar === 'week') {
		const start = today - date.getUTCDay() + period.offset * 7
		return [start, start + 6] as const
	}
	date.setUTCDate(1)
	date.setUTCMonth(date.getUTCMonth() + period.offset)
	const start =
		(date.getTime() - workbookDateEpoch) / workbookMillisecondsPerDay
	date.setUTCMonth(date.getUTCMonth() + 1)
	const end =
		(date.getTime() - workbookDateEpoch) / workbookMillisecondsPerDay - 1
	return [start, end] as const
}

const workbookFilterConditionSchema = z.object({
	mode: z.enum(
		Object.keys(workbookFilterModes) as Array<keyof typeof workbookFilterModes>,
	),
	query: z.string().max(65536),
	upperQuery: z.string().max(65536).optional(),
	excludedValues: z.array(z.string().max(65536)).max(1000).optional(),
})
export type WorkbookFilterCondition = z.infer<
	typeof workbookFilterConditionSchema
>

export function isWorkbookNumericFilter(
	mode: WorkbookFilterCondition['mode'],
): mode is keyof typeof workbookNumericFilterComparisons {
	return Object.hasOwn(workbookNumericFilterComparisons, mode)
}

export function isWorkbookDateFilter(
	mode: string,
): mode is keyof typeof workbookDateFilterComparisons {
	return Object.hasOwn(workbookDateFilterComparisons, mode)
}

export function workbookTimelineDate(number: number | undefined, text: string) {
	const date = number ?? parseWorkbookFilterDate(text.trim())
	return date !== undefined &&
		date >= workbookMinimumDate &&
		Math.floor(date) <= workbookMaximumDate
		? date
		: undefined
}

export function parseWorkbookFilterDate(value: string) {
	return /^\d{4}-\d{2}-\d{2}$/.test(value)
		? workbookCellNumber({ input: value, format: 'date' })
		: undefined
}

function workbookDateMatcher(
	mode: keyof typeof workbookDateFilterComparisons,
	query: string,
) {
	const threshold = parseWorkbookFilterDate(query)
	if (threshold === undefined) return undefined
	return (serial: number | undefined) =>
		serial !== undefined &&
		workbookDateFilterComparisons[mode](Math.floor(serial), threshold)
}

export function workbookFilterPredicate(
	condition: WorkbookFilterCondition,
	display: (key: string) => string,
	numberValue: (key: string) => number | undefined,
	dateValue?: (key: string) => number | undefined,
	today?: number,
	colorValue?: (
		key: string,
		kind: 'fillColor' | 'textColor',
	) => string | undefined,
	formulaMatch?: (key: string) => boolean,
): ((key: string) => boolean) | undefined {
	const { mode } = condition
	let matches: ((key: string) => boolean) | undefined
	if (mode === 'customFormula') {
		matches = formulaMatch
	} else if (mode === 'blank' || mode === 'nonblank') {
		matches = (key) => (display(key) === '') === (mode === 'blank')
	} else if (mode === 'fillColor' || mode === 'textColor') {
		if (condition.query && colorValue)
			matches = (key) => (colorValue(key, mode) ?? 'none') === condition.query
	} else if (
		mode === 'datePeriod' ||
		mode === 'dateBetween' ||
		mode === 'dateNotBetween'
	) {
		const [first, second] =
			mode === 'datePeriod'
				? (workbookDatePeriodBounds(condition.query, today) ?? [])
				: [
						parseWorkbookFilterDate(condition.query),
						parseWorkbookFilterDate(condition.upperQuery ?? ''),
					]
		if (first !== undefined && second !== undefined) {
			const low = Math.min(first, second)
			const high = Math.max(first, second)
			matches = (key) => {
				const serial = dateValue?.(key)
				if (serial === undefined) return false
				const date = Math.floor(serial)
				const inside = date >= low && date <= high
				return mode === 'dateNotBetween' ? !inside : inside
			}
		}
	} else if (isWorkbookDateFilter(mode)) {
		const testDate = workbookDateMatcher(mode, condition.query)
		if (testDate) matches = (key) => testDate(dateValue?.(key))
	} else if (mode === 'between' || mode === 'notBetween') {
		const first = workbookCellNumber({ input: condition.query })
		const second = workbookCellNumber({ input: condition.upperQuery ?? '' })
		if (first !== undefined && second !== undefined) {
			const low = Math.min(first, second)
			const high = Math.max(first, second)
			matches = (key) => {
				const value = numberValue(key)
				if (value === undefined) return false
				const inside = value >= low && value <= high
				return mode === 'between' ? inside : !inside
			}
		}
	} else if (isWorkbookNumericFilter(mode)) {
		const threshold = workbookCellNumber({ input: condition.query })
		if (threshold !== undefined)
			matches = (key) => {
				const value = numberValue(key)
				return (
					value !== undefined &&
					workbookNumericFilterComparisons[mode](value, threshold)
				)
			}
	} else if (condition.query) {
		const query = condition.query.toLocaleLowerCase()
		matches = (key) =>
			workbookTextFilterComparisons[mode](
				display(key).toLocaleLowerCase(),
				query,
			)
	}
	if (!condition.excludedValues?.length) return matches
	const excluded = new Set(condition.excludedValues)
	return (key) => !excluded.has(display(key)) && (matches?.(key) ?? true)
}

export const workbookFilterViewNameSchema = z.string().trim().min(1).max(100)
const workbookFilterViewSchema = z.object({
	id: lineId,
	name: workbookFilterViewNameSchema,
	firstRow: lineId,
	lastRow: lineId,
	firstColumn: lineId,
	lastColumn: lineId,
	header: z.boolean(),
	conditions: z.record(lineId, workbookFilterConditionSchema),
})
export type WorkbookFilterView = z.infer<typeof workbookFilterViewSchema>

const workbookLineGroupSchema = z.object({
	id: lineId,
	axis: z.enum(['row', 'column']),
	first: lineId,
	last: lineId,
	collapsed: z.literal(true).optional(),
})
export type WorkbookLineGroup = z.infer<typeof workbookLineGroupSchema>

const workbookMergeSchema = z.object({
	id: lineId,
	firstRow: lineId,
	lastRow: lineId,
	firstColumn: lineId,
	lastColumn: lineId,
})
export type WorkbookMerge = z.infer<typeof workbookMergeSchema>

const sheet = z.object({
	id: lineId,
	tabColor: workbookColorSchema.optional(),
	name: workbookSheetNameSchema,
	rows: z.array(lineId),
	columns: z.array(lineId),
	columnWidths: z.record(lineId, columnWidthSchema).optional(),
	rowHeights: z.record(lineId, rowHeightSchema).optional(),
	hiddenRows: z.array(lineId).min(1).max(1000).optional(),
	hiddenColumns: z.array(lineId).min(1).max(100).optional(),
	lineGroups: z.array(workbookLineGroupSchema).max(100).optional(),
	merges: z.array(workbookMergeSchema).max(1000).optional(),
	hidden: z.literal(true).optional(),
	hideGridlines: z.literal(true).optional(),
	frozenRow: z
		.union([z.literal(true), z.number().int().min(2).max(1000)])
		.optional(),
	frozenColumn: z
		.union([z.literal(true), z.number().int().min(2).max(100)])
		.optional(),
	charts: z.array(workbookChartSchema).max(50).optional(),
	conditionalFormats: z.array(conditionalFormatSchema).max(50).optional(),
	dropdowns: z.array(workbookDropdownSchema).max(50).optional(),
	pivots: z.array(workbookPivotSchema).max(50).optional(),
	filterViews: z.array(workbookFilterViewSchema).max(50).optional(),
	cells: z.record(cellKey, cell),
})
export const workbookRangeNameSchema = z
	.string()
	.trim()
	.min(1)
	.max(250)
	.regex(/^[a-z_][a-z_0-9]*$/i)
	.refine((name) => !/^(?:true|false|[a-z]{1,3}[1-9]\d*|r\d*c\d*)$/i.test(name))
const namedRangeSchema = z.object({
	name: workbookRangeNameSchema,
	sheetId: lineId,
	firstRow: lineId,
	lastRow: lineId,
	firstColumn: lineId,
	lastColumn: lineId,
})
export type WorkbookNamedRange = z.infer<typeof namedRangeSchema>

const workbookNamedRangeChangeSchema = z.object({
	name: workbookRangeNameSchema,
	range: namedRangeSchema.omit({ name: true }).nullable(),
})

export const workspaceWorkbookSchema = z.object({
	version: z.literal(1),
	sheets: z.array(sheet).min(1),
	namedRanges: z.array(namedRangeSchema).max(100).optional(),
})
export type WorkspaceWorkbook = z.infer<typeof workspaceWorkbookSchema>

export function resolveWorkbookNamedRange(
	workbook: WorkspaceWorkbook,
	range: Omit<WorkbookNamedRange, 'name'>,
) {
	const sheet = workbook.sheets.find((sheet) => sheet.id === range.sheetId)
	if (!sheet) return undefined
	const top = sheet.rows.indexOf(range.firstRow)
	const bottom = sheet.rows.indexOf(range.lastRow)
	const left = sheet.columns.indexOf(range.firstColumn)
	const right = sheet.columns.indexOf(range.lastColumn)
	if (top < 0 || left < 0 || bottom < top || right < left) return undefined
	return { sheet, top, bottom, left, right }
}

export function setWorkbookNamedRange(
	workbook: WorkspaceWorkbook,
	input: z.infer<typeof workbookNamedRangeChangeSchema>,
) {
	const { name, range } = workbookNamedRangeChangeSchema.parse(input)
	const key = name.toLowerCase()
	const previous = workbook.namedRanges
	const current = previous?.find((item) => item.name.toLowerCase() === key)
	if (!range && !current) return false
	const next = range ? { ...range, name: current?.name ?? name } : undefined
	if (next && !resolveWorkbookNamedRange(workbook, next))
		throw new Error('That range is no longer available.')
	if (next && JSON.stringify(next) === JSON.stringify(current)) return false
	const ranges = (previous ?? []).filter(
		(item) => item.name.toLowerCase() !== key,
	)
	if (next) ranges.push(next)
	workbook.namedRanges = ranges.length ? ranges : undefined
	if (
		next &&
		(ranges.length > 100 ||
			new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
	) {
		workbook.namedRanges = previous
		throw new Error(
			'Adding this named range would exceed the workbook size limit.',
		)
	}
	return true
}

export type WorkbookCellFormat = NonNullable<z.infer<typeof cell>['format']>
export type WorkbookCellAlignment = z.infer<typeof cellAlignment>
export type WorkbookCellVerticalAlignment = z.infer<
	typeof cellVerticalAlignment
>
export type WorkbookCellUpdate = {
	key: string
	input?: string
	format?: WorkbookCellFormat | null
	numberFormatCode?: string | null
	alignment?: WorkbookCellAlignment | null
	verticalAlignment?: WorkbookCellVerticalAlignment | null
	fontSize?: number | null
	fontFamily?: string | null
	wrap?: boolean
	overflow?: boolean
	rotation?: WorkbookTextRotation | null
	textColor?: string | null
	fillColor?: string | null
	borders?: Array<WorkbookBorderSide> | null
	note?: string | null
	link?: string | null
	bold?: boolean
	italic?: boolean
	underline?: boolean
	strikethrough?: boolean
	checkbox?: boolean
}

export function applyWorkbookCellUpdate(
	previous: z.infer<typeof cell> | undefined,
	update: Omit<WorkbookCellUpdate, 'key'>,
) {
	const input = update.input ?? previous?.input ?? ''
	const format =
		update.format === undefined
			? previous?.format
			: (update.format ?? undefined)
	const numberFormatCode =
		update.numberFormatCode === undefined && update.format === undefined
			? previous?.numberFormatCode
			: (update.numberFormatCode ?? undefined)
	const alignment =
		update.alignment === undefined
			? previous?.alignment
			: (update.alignment ?? undefined)
	const note =
		update.note === undefined ? previous?.note : update.note || undefined
	const link =
		update.link === undefined ? previous?.link : (update.link ?? undefined)
	const verticalAlignment =
		update.verticalAlignment === undefined
			? previous?.verticalAlignment
			: (update.verticalAlignment ?? undefined)
	const fontSize =
		update.fontSize === undefined
			? previous?.fontSize
			: (update.fontSize ?? undefined)
	const fontFamily =
		update.fontFamily === undefined
			? previous?.fontFamily
			: (update.fontFamily ?? undefined)
	const wrap =
		(update.wrap ?? (!update.overflow && previous?.wrap)) || undefined
	const overflow =
		(!wrap && (update.overflow ?? previous?.overflow)) || undefined
	const rotation =
		(update.rotation === undefined ? previous?.rotation : update.rotation) ||
		undefined
	const textColor =
		update.textColor === undefined
			? previous?.textColor
			: (update.textColor ?? undefined)
	const fillColor =
		update.fillColor === undefined
			? previous?.fillColor
			: (update.fillColor ?? undefined)
	const nextBorders =
		update.borders === undefined
			? previous?.borders
			: workbookBorderSides.filter((side) => update.borders?.includes(side))
	const borders = nextBorders?.length ? nextBorders : undefined
	const bold = (update.bold ?? previous?.bold) || undefined
	const italic = (update.italic ?? previous?.italic) || undefined
	const underline = (update.underline ?? previous?.underline) || undefined
	const strikethrough =
		(update.strikethrough ?? previous?.strikethrough) || undefined
	const checkbox = (update.checkbox ?? previous?.checkbox) || undefined
	if (
		!input &&
		!format &&
		!numberFormatCode &&
		!alignment &&
		!verticalAlignment &&
		!fontSize &&
		!fontFamily &&
		!wrap &&
		!overflow &&
		!rotation &&
		!textColor &&
		!fillColor &&
		!borders &&
		!note &&
		!link &&
		!bold &&
		!italic &&
		!underline &&
		!strikethrough &&
		!checkbox
	)
		return undefined
	if (
		previous &&
		input === previous.input &&
		format === previous.format &&
		numberFormatCode === previous.numberFormatCode &&
		alignment === previous.alignment &&
		verticalAlignment === previous.verticalAlignment &&
		fontSize === previous.fontSize &&
		fontFamily === previous.fontFamily &&
		wrap === previous.wrap &&
		overflow === previous.overflow &&
		rotation === previous.rotation &&
		textColor === previous.textColor &&
		fillColor === previous.fillColor &&
		borders?.join() === previous.borders?.join() &&
		note === previous.note &&
		link === previous.link &&
		bold === previous.bold &&
		italic === previous.italic &&
		underline === previous.underline &&
		strikethrough === previous.strikethrough &&
		checkbox === previous.checkbox
	)
		return previous
	return {
		input,
		format,
		numberFormatCode,
		alignment,
		verticalAlignment,
		fontSize,
		fontFamily,
		wrap,
		overflow,
		rotation,
		textColor,
		fillColor,
		borders,
		note,
		link,
		bold,
		italic,
		underline,
		strikethrough,
		checkbox,
	}
}

export function workbookCellBoolean(value: z.infer<typeof cell> | undefined) {
	if (!value || value.format === 'text') return undefined
	const input = value.input.trim().toUpperCase()
	if (input === 'TRUE') return true
	if (input === 'FALSE' || (!input && value.checkbox)) return false
	return undefined
}

export const workbookDateEpoch = Date.UTC(1899, 11, 30)
export const workbookMillisecondsPerDay = 86_400_000

export function isWorkbookDateFormat(
	format: WorkbookCellFormat | undefined,
): format is 'date' | 'time' | 'datetime' {
	return format === 'date' || format === 'time' || format === 'datetime'
}

function parseWorkbookTime(input: string) {
	const time =
		/^(\d{1,2}):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?(?:\s*([ap]m))?$/i.exec(
			input.trim(),
		)
	if (!time) return undefined
	const [, hours, minutes, seconds, period] = time
	const hour = Number(hours)
	if (period ? hour < 1 || hour > 12 : hour > 23) return undefined
	const fullHour = period
		? (hour % 12) + (period.toLowerCase() === 'pm' ? 12 : 0)
		: hour
	return (
		(fullHour * 3600 + Number(minutes) * 60 + Number(seconds ?? '0')) / 86_400
	)
}

const workbookTypedNumberPattern = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+`
const workbookTypedPercent = new RegExp(
	'^([+-]?)(' + workbookTypedNumberPattern + ')\\s*%$',
)
const workbookTypedCurrency = new RegExp(
	'^([+-]?)\\$\\s*(' + workbookTypedNumberPattern + ')$',
)

export function workbookTypedFormattedNumber(input: string) {
	const value = input.trim()
	const percent = workbookTypedPercent.exec(value)
	const accounting = value.startsWith('(') && value.endsWith(')')
	const currency = percent
		? null
		: workbookTypedCurrency.exec(accounting ? value.slice(1, -1).trim() : value)
	const match = percent ?? currency
	if (!match || (accounting && match[1])) return undefined
	const amount = Number(match[2]!.replaceAll(',', '') + (percent ? 'e-2' : ''))
	if (!Number.isFinite(amount)) return undefined
	const polarity = accounting || match[1] === '-' ? -1 : 1
	return {
		input: String(polarity * amount),
		format: percent ? ('percent' as const) : ('currency' as const),
	}
}

export function workbookTypedDateFormat(
	input: string,
): 'date' | 'time' | 'datetime' | undefined {
	const value = input.trim()
	if (parseWorkbookTime(value) !== undefined) return 'time'
	const date = /^\d{4}-\d{2}-\d{2}([T ].+)?$/.exec(value)
	if (!date) return undefined
	const format = date[1] ? 'datetime' : 'date'
	return workbookCellNumber({ input: value, format }) === undefined
		? undefined
		: format
}

export function workbookEnteredValue(
	input: string,
	previous?: Pick<z.infer<typeof cell>, 'format' | 'numberFormatCode'>,
): { input: string; format?: WorkbookCellFormat } {
	if (previous?.numberFormatCode) return { input }
	const formatted = workbookTypedFormattedNumber(input)
	if (formatted && (!previous?.format || previous.format === formatted.format))
		return formatted
	const format = previous?.format ? undefined : workbookTypedDateFormat(input)
	return format ? { input, format } : { input }
}

export function workbookCellNumber(value: z.infer<typeof cell> | undefined) {
	if (!value || value.format === 'text') return undefined
	const input = value.input.trim()
	if (!input) return undefined
	const number = Number(input)
	if (Number.isFinite(number)) return number
	if (value.format === 'time') return parseWorkbookTime(input)
	if (value.format === 'duration') {
		const parts = /^([+-]?)(\d+):([0-5]\d)(?::([0-5]\d))?$/.exec(input)
		if (!parts) return undefined
		const seconds =
			Number(parts[2]) * 3600 + Number(parts[3]) * 60 + Number(parts[4] ?? '0')
		return Number.isSafeInteger(seconds)
			? (parts[1] === '-' ? -seconds : seconds) / 86_400
			: undefined
	}
	if (value.format !== 'date' && value.format !== 'datetime') return undefined
	const parts = /^(\d{4}-\d{2}-\d{2})(?:[T ](.+))?$/.exec(input)
	if (!parts) return undefined
	const date = new Date(parts[1]! + 'T00:00:00Z')
	if (
		!Number.isFinite(date.getTime()) ||
		date.toISOString().slice(0, 10) !== parts[1]
	)
		return undefined
	const time = parts[2] ? parseWorkbookTime(parts[2]) : 0
	return time === undefined
		? undefined
		: (date.getTime() - workbookDateEpoch) / workbookMillisecondsPerDay + time
}

export function readWorkspaceWorkbook(content: string): WorkspaceWorkbook {
	return workspaceWorkbookSchema.parse(JSON.parse(content))
}

export function createBlankWorkbookSheet(
	workbook?: WorkspaceWorkbook,
	newId: () => string = () => crypto.randomUUID(),
): WorkspaceWorkbook['sheets'][number] {
	const sheets = workbook?.sheets ?? []
	const names = new Set(sheets.map(({ name }) => name.toLowerCase()))
	let number = sheets.length + 1
	while (names.has('sheet ' + number)) number++
	return {
		id: newId(),
		name: 'Sheet ' + number,
		rows: Array.from({ length: 24 }, newId),
		columns: Array.from({ length: 12 }, newId),
		cells: {},
	}
}

export function createWorkspaceWorkbook(): WorkspaceWorkbook {
	return { version: 1, sheets: [createBlankWorkbookSheet()] }
}

export function duplicateWorkbookSheet(
	sheet: WorkspaceWorkbook['sheets'][number],
	newId: () => string = () => crypto.randomUUID(),
): WorkspaceWorkbook['sheets'][number] {
	const rows = new Map(sheet.rows.map((id) => [id, newId()]))
	const columns = new Map(sheet.columns.map((id) => [id, newId()]))
	const cells: typeof sheet.cells = {}
	for (const [key, cell] of Object.entries(sheet.cells)) {
		const [row, column] = key.split(':')
		const nextRow = rows.get(row!)
		const nextColumn = columns.get(column!)
		if (nextRow && nextColumn) cells[nextRow + ':' + nextColumn] = { ...cell }
	}
	function remap<
		T extends {
			id: string
			firstRow: string
			lastRow: string
			firstColumn: string
			lastColumn: string
		},
	>(items: Array<T> | undefined) {
		return items?.flatMap((item) => {
			const firstRow = rows.get(item.firstRow)
			const lastRow = rows.get(item.lastRow)
			const firstColumn = columns.get(item.firstColumn)
			const lastColumn = columns.get(item.lastColumn)
			return firstRow && lastRow && firstColumn && lastColumn
				? [
						{
							...item,
							id: newId(),
							firstRow,
							lastRow,
							firstColumn,
							lastColumn,
						},
					]
				: []
		})
	}
	function remapSizes(
		sizes: Record<string, number> | undefined,
		ids: Map<string, string>,
	) {
		return (
			sizes &&
			Object.fromEntries(
				Object.entries(sizes).flatMap(([id, size]) => {
					const next = ids.get(id)
					return next ? [[next, size]] : []
				}),
			)
		)
	}

	const id = newId()
	return {
		...sheet,
		id,
		name: ('Copy of ' + sheet.name).slice(0, 100).trimEnd(),
		rows: [...rows.values()],
		columns: [...columns.values()],
		columnWidths: remapSizes(sheet.columnWidths, columns),
		rowHeights: remapSizes(sheet.rowHeights, rows),
		hiddenRows: sheet.hiddenRows?.flatMap((id) => rows.get(id) ?? []),
		hiddenColumns: sheet.hiddenColumns?.flatMap((id) => columns.get(id) ?? []),
		lineGroups: sheet.lineGroups?.flatMap((group) => {
			const ids = group.axis === 'row' ? rows : columns
			const first = ids.get(group.first)
			const last = ids.get(group.last)
			return first && last ? [{ ...group, id: newId(), first, last }] : []
		}),
		cells,
		charts: remap(sheet.charts)?.map((chart) => ({
			...chart,
			waterfallSubtotals: chart.waterfallSubtotals?.flatMap((subtotal) => {
				const row = rows.get(subtotal.row)
				const column = columns.get(subtotal.column)
				return row && column ? [{ ...subtotal, row, column }] : []
			}),
			scorecardBaseline:
				chart.scorecardBaseline &&
				rows.has(chart.scorecardBaseline.row) &&
				columns.has(chart.scorecardBaseline.column)
					? {
							row: rows.get(chart.scorecardBaseline.row)!,
							column: columns.get(chart.scorecardBaseline.column)!,
							lastRow: chart.scorecardBaseline.lastRow
								? rows.get(chart.scorecardBaseline.lastRow)
								: undefined,
							lastColumn: chart.scorecardBaseline.lastColumn
								? columns.get(chart.scorecardBaseline.lastColumn)
								: undefined,
						}
					: undefined,
			placement:
				chart.placement &&
				rows.has(chart.placement.row) &&
				columns.has(chart.placement.column)
					? {
							...chart.placement,
							row: rows.get(chart.placement.row)!,
							column: columns.get(chart.placement.column)!,
						}
					: undefined,
			lineSeries: chart.lineSeries?.flatMap(
				(id) => (chart.transpose ? rows : columns).get(id) ?? [],
			),
			markColors:
				chart.markColors &&
				Object.fromEntries(
					Object.entries(chart.markColors).flatMap(([id, color]) => {
						const next = rows.get(id) ?? columns.get(id)
						return next ? [[next, color]] : []
					}),
				),
		})),
		merges: remap(sheet.merges),
		conditionalFormats: remap(sheet.conditionalFormats),
		dropdowns: remap(sheet.dropdowns)?.map((rule) => {
			const source = rule.source
			if (source?.sheetId !== sheet.id) return rule
			const firstRow = rows.get(source.firstRow)
			const lastRow = rows.get(source.lastRow)
			const firstColumn = columns.get(source.firstColumn)
			const lastColumn = columns.get(source.lastColumn)
			return firstRow && lastRow && firstColumn && lastColumn
				? {
						...rule,
						source: { sheetId: id, firstRow, lastRow, firstColumn, lastColumn },
					}
				: rule
		}),
		filterViews: remap(sheet.filterViews)?.map((view) => ({
			...view,
			conditions: Object.fromEntries(
				Object.entries(view.conditions).flatMap(([column, condition]) => {
					const id = columns.get(column)
					return id ? [[id, condition]] : []
				}),
			),
		})),
		pivots: remap(sheet.pivots)?.flatMap((pivot) => {
			const remapGroups = <T>(groups: Record<string, T> | undefined) =>
				groups &&
				Object.fromEntries(
					Object.entries(groups).flatMap(([id, group]) => {
						const column = columns.get(id)
						return column ? [[column, group]] : []
					}),
				)
			const groupColumn = columns.get(pivot.groupColumn)
			const valueColumn = columns.get(pivot.valueColumn)
			const additionalGroupColumns = pivot.additionalGroupColumns?.map(
				(column) => columns.get(column),
			)
			const columnGroupColumns = pivot.columnGroupColumns?.map((column) =>
				columns.get(column),
			)
			const additionalValues = pivot.additionalValues?.flatMap((value) => {
				const valueColumn = columns.get(value.valueColumn)
				return valueColumn ? [{ ...value, valueColumn }] : []
			})
			const remapCell = (
				cell: z.infer<typeof workbookPivotConditionCell> | undefined,
			) =>
				cell && {
					row: rows.get(cell.row) ?? cell.row,
					column: columns.get(cell.column) ?? cell.column,
				}
			const filters = pivot.filters?.flatMap((filter) => {
				const column = columns.get(filter.column)
				const condition = filter.condition
				return column
					? [
							{
								...filter,
								column,
								condition: condition && {
									...condition,
									queryCell: remapCell(condition.queryCell),
									upperQueryCell: remapCell(condition.upperQueryCell),
									queryColumn:
										condition.queryColumn &&
										(columns.get(condition.queryColumn) ??
											condition.queryColumn),
									upperQueryColumn:
										condition.upperQueryColumn &&
										(columns.get(condition.upperQueryColumn) ??
											condition.upperQueryColumn),
								},
							},
						]
					: []
			})
			if (
				!groupColumn ||
				!valueColumn ||
				additionalGroupColumns?.some((column) => !column) ||
				columnGroupColumns?.some((column) => !column)
			)
				return []
			return [
				{
					...pivot,
					rowDateGroups: remapGroups(pivot.rowDateGroups),
					columnDateGroups: remapGroups(pivot.columnDateGroups),
					rowHeadings: remapGroups(pivot.rowHeadings),
					rowNumberGroups: remapGroups(pivot.rowNumberGroups),
					columnNumberGroups: remapGroups(pivot.columnNumberGroups),
					groupColumn,
					valueColumn,
					filters: filters?.length ? filters : undefined,
					columnGroupColumns: columnGroupColumns?.filter(
						(column) => column !== undefined,
					),
					additionalValues: additionalValues?.length
						? additionalValues
						: undefined,
					additionalGroupColumns: additionalGroupColumns?.filter(
						(column) => column !== undefined,
					),
				},
			]
		}),
	}
}

export async function appendCopiedWorkbookSheet(
	target: WorkspaceWorkbook,
	source: WorkspaceWorkbook,
	sourceSheetId: string,
	newId?: () => string,
) {
	const sheet = source.sheets.find(({ id }) => id === sourceSheetId)
	if (!sheet) throw new Error('The source sheet is unavailable.')
	const copy = duplicateWorkbookSheet(sheet, newId)
	copy.name = sheet.name
	const takenRanges = new Set(
		target.namedRanges?.map(({ name }) => name.toLowerCase()),
	)
	const namedRanges = (source.namedRanges ?? [])
		.filter(({ sheetId }) => sheetId === sheet.id)
		.map((range) => {
			const bounds = resolveWorkbookNamedRange(source, range)
			if (!bounds)
				throw new Error('A named range on the source sheet is unavailable.')
			const name = range.name.toLowerCase()
			if (takenRanges.has(name))
				throw new Error(
					'The destination already has a named range called ' +
						range.name +
						'.',
				)
			takenRanges.add(name)
			return {
				...range,
				sheetId: copy.id,
				firstRow: copy.rows[bounds.top]!,
				lastRow: copy.rows[bounds.bottom]!,
				firstColumn: copy.columns[bounds.left]!,
				lastColumn: copy.columns[bounds.right]!,
			}
		})
	const copyWorkbook: WorkspaceWorkbook = {
		version: target.version,
		sheets: [copy],
		namedRanges,
	}
	const name = uniqueWorkbookSheetName(
		copy.name,
		new Set(target.sheets.map(({ name }) => name.toLowerCase())),
	)
	if (name !== copy.name) {
		const { loadWorkbookSheetReferenceRewriter } =
			await import('./workbook-sheet-references.ts')
		renameWorkbookSheet(
			copyWorkbook,
			copy.id,
			name,
			await loadWorkbookSheetReferenceRewriter(),
		)
	}
	const merged = workspaceWorkbookSchema.parse({
		...target,
		sheets: [...target.sheets, ...copyWorkbook.sheets],
		namedRanges: [...(target.namedRanges ?? []), ...namedRanges],
	})
	const content = JSON.stringify(merged)
	if (new TextEncoder().encode(content).byteLength > 65_536)
		throw new Error('Copying this sheet would exceed the workbook size limit.')
	return { content, sheetId: copy.id }
}

export const workbookClipboardMimeType =
	'application/x-kody-workbook-range+json'
const workbookClipboardRuleBounds = z.object({
	top: z.number().int().min(0).max(999),
	bottom: z.number().int().min(0).max(999),
	left: z.number().int().min(0).max(99),
	right: z.number().int().min(0).max(99),
})
export const workbookClipboardSchema = z.object({
	version: z.literal(1),
	cutToken: z.uuid().optional(),
	row: z.number().int().min(0).max(1048575),
	column: z.number().int().min(0).max(16383),
	merges: z.array(workbookClipboardRuleBounds).max(1000).optional(),
	columnWidths: z
		.array(columnWidthSchema.nullable())
		.min(1)
		.max(100)
		.optional(),
	dropdowns: z
		.array(
			workbookClipboardRuleBounds.extend({
				options: workbookDropdownSchema.shape.options,
				allowInvalid: workbookDropdownSchema.shape.allowInvalid,
				validation: workbookDropdownSchema.shape.validation,
				displayStyle: workbookDropdownSchema.shape.displayStyle,
				optionColors: workbookDropdownSchema.shape.optionColors,
				source: workbookDropdownSchema.shape.source,
			}),
		)
		.max(50)
		.optional(),
	conditionalFormats: z
		.array(
			workbookClipboardRuleBounds.extend({
				rule: conditionalFormatSchema,
				formulaOrigin: z
					.object({
						row: workbookClipboardRuleBounds.shape.top,
						column: workbookClipboardRuleBounds.shape.left,
					})
					.optional(),
			}),
		)
		.max(50)
		.optional(),
	rows: z.array(z.array(cell.nullable()).min(1).max(100)).min(1).max(1000),
})

export function cycleWorkbookReference(
	input: string,
	start: number,
	end: number,
) {
	if (!input.startsWith('=')) return undefined
	// Match strings first so a cell address inside a string literal stays untouched.
	const tokens =
		/"(?:[^"]|"")*(?:"|$)|(?<![.\w$'!])((?:(?:'(?:[^']|'')+'|[\w.]+)!)?)(\$?[A-Z]{1,3}\$?[1-9]\d*)(?::(\$?[A-Z]{1,3}\$?[1-9]\d*))?(?![.\w$!(])|'(?:[^']|'')*(?:'|$)/gi
	for (const token of input.matchAll(tokens)) {
		const [full, qualifier, first, last] = token
		const from = token.index
		const to = from + full.length
		if (!first || start < from || end > to) continue
		const lockColumn = first.startsWith('$')
		const lockRow = /\$\d/.test(first)
		const nextColumn = !lockColumn
		const nextRow = lockColumn === lockRow
		const rewrite = (address: string) => {
			const [, column, row] = /^\$?([A-Z]+)\$?(\d+)$/i.exec(address)!
			return (nextColumn ? '$' : '') + column + (nextRow ? '$' : '') + row
		}
		const reference =
			qualifier + rewrite(first) + (last ? ':' + rewrite(last) : '')
		return {
			input: input.slice(0, from) + reference + input.slice(to),
			from,
			to,
			end: from + reference.length,
		}
	}
	return undefined
}

async function offsetWorkbookFormulas(
	sources: Array<{ update: WorkbookCellUpdate; x: number; y: number }>,
) {
	if (!sources.length) return
	const offset = await loadWorkbookFormulaOffsetter()
	for (const { update, x, y } of sources) {
		if (update.input) update.input = offset(update.input, x, y)
	}
}

export async function repeatWorkbookInput(
	sheet: WorkspaceWorkbook['sheets'][number],
	range: { top: number; bottom: number; left: number; right: number },
	origin: [row: number, column: number],
	input: string,
) {
	const sources: Parameters<typeof offsetWorkbookFormulas>[0] = []
	const updates: Array<WorkbookCellUpdate> = []
	for (let row = range.top; row <= range.bottom; row++) {
		for (let column = range.left; column <= range.right; column++) {
			const key = sheet.rows[row] + ':' + sheet.columns[column]
			const update = { key, input }
			updates.push(update)
			if (input.startsWith('=') && sheet.cells[key]?.format !== 'text')
				sources.push({ update, x: column - origin[1], y: row - origin[0] })
		}
	}
	await offsetWorkbookFormulas(sources)
	return updates
}

export function workbookCellFormatting(
	source: z.infer<typeof cell> | null | undefined,
) {
	return {
		format: source?.format ?? null,
		numberFormatCode: source?.numberFormatCode ?? null,
		alignment: source?.alignment ?? null,
		verticalAlignment: source?.verticalAlignment ?? null,
		fontSize: source?.fontSize ?? null,
		fontFamily: source?.fontFamily ?? null,
		wrap: source?.wrap ?? false,
		overflow: source?.overflow ?? false,
		rotation: source?.rotation ?? null,
		textColor: source?.textColor ?? null,
		fillColor: source?.fillColor ?? null,
		borders: source?.borders ?? null,
		bold: source?.bold ?? false,
		italic: source?.italic ?? false,
		underline: source?.underline ?? false,
		strikethrough: source?.strikethrough ?? false,
	}
}

function copyWorkbookCell(
	key: string,
	source: z.infer<typeof cell> | null | undefined,
) {
	return {
		key,
		...workbookCellFormatting(source),
		input: source?.input ?? '',
		note: source?.note ?? null,
		link: source?.link ?? null,
		checkbox: source?.checkbox ?? false,
	}
}

export function workbookPasteRepeats(
	source: { height: number; width: number },
	destination?: { height: number; width: number },
) {
	const repeats = (size: number, target: number | undefined) =>
		target && size > 0 && target % size === 0 ? target / size : 1
	return {
		rows: repeats(source.height, destination?.height),
		columns: repeats(source.width, destination?.width),
	}
}

export type WorkbookClipboard = z.infer<typeof workbookClipboardSchema>
export type WorkbookPasteMode =
	| 'all'
	| 'formulas'
	| 'formatting'
	| 'transposed'
	| 'except-borders'

export function workbookPasteDimensions(
	clipboard: WorkbookClipboard,
	destination: { height: number; width: number } | undefined,
	mode: WorkbookPasteMode,
) {
	const sourceHeight = clipboard.rows.length
	const sourceWidth = Math.max(...clipboard.rows.map((cells) => cells.length))
	const height = mode === 'transposed' ? sourceWidth : sourceHeight
	const width = mode === 'transposed' ? sourceHeight : sourceWidth
	return {
		height,
		width,
		repeats: workbookPasteRepeats({ height, width }, destination),
	}
}

export async function pasteWorkbookRange(
	sheet: WorkspaceWorkbook['sheets'][number],
	clipboard: WorkbookClipboard,
	row: number,
	column: number,
	destination?: { height: number; width: number },
	mode: WorkbookPasteMode = 'all',
) {
	const transposed = mode === 'transposed'
	const { height, width, repeats } = workbookPasteDimensions(
		clipboard,
		destination,
		mode,
	)
	if (
		height * repeats.rows + row > sheet.rows.length ||
		width * repeats.columns + column > sheet.columns.length
	) {
		throw new Error('The pasted cells do not fit on this sheet.')
	}
	const sources: Parameters<typeof offsetWorkbookFormulas>[0] = []
	const updates: Array<WorkbookCellUpdate> = []
	for (let tileY = 0; tileY < repeats.rows; tileY++) {
		for (let tileX = 0; tileX < repeats.columns; tileX++) {
			const top = row + tileY * height
			const left = column + tileX * width
			for (const [y, cells] of clipboard.rows.entries()) {
				for (const [x, cell] of cells.entries()) {
					const targetRow = top + (transposed ? x : y)
					const targetColumn = left + (transposed ? y : x)
					const key = sheet.rows[targetRow] + ':' + sheet.columns[targetColumn]
					const isFormula =
						!!cell && cell.format !== 'text' && cell.input.startsWith('=')
					if (mode === 'formatting') {
						const formatting = workbookCellFormatting(cell)
						const existing = sheet.cells[key]
						if (
							existing?.input.startsWith('=') &&
							(formatting.format === 'text' || existing.format === 'text')
						)
							formatting.format = existing.format ?? null
						updates.push({ key, ...formatting })
						continue
					}
					if (mode === 'formulas' && !isFormula) continue
					const update: WorkbookCellUpdate =
						mode === 'formulas'
							? {
									key,
									input: cell!.input,
									...(sheet.cells[key]?.format === 'text'
										? { format: null }
										: {}),
								}
							: copyWorkbookCell(key, cell)
					if (transposed && update.borders)
						update.borders = update.borders.map(
							(side) => transposedBorderSide[side],
						)
					if (mode === 'except-borders') delete update.borders
					updates.push(update)
					if (isFormula) {
						sources.push({
							update,
							x: targetColumn - (clipboard.column + x),
							y: targetRow - (clipboard.row + y),
						})
					}
				}
			}
		}
	}
	await offsetWorkbookFormulas(sources)
	return updates
}

export type WorkbookBorderPreset =
	| 'all'
	| 'outside'
	| 'inside'
	| 'horizontal'
	| 'vertical'
	| 'none'
	| WorkbookBorderSide

export function workbookRangeBorders(
	sheet: WorkspaceWorkbook['sheets'][number],
	range: { top: number; bottom: number; left: number; right: number },
	preset: WorkbookBorderPreset,
): Array<WorkbookCellUpdate> {
	const updates: Array<WorkbookCellUpdate> = []
	for (let row = range.top; row <= range.bottom; row++) {
		for (let column = range.left; column <= range.right; column++) {
			const key = sheet.rows[row] + ':' + sheet.columns[column]
			if (preset === 'none') {
				if (sheet.cells[key]?.borders?.length)
					updates.push({ key, borders: null })
				continue
			}
			const outside = preset === 'outside' || preset === 'all'
			const horizontal =
				preset === 'inside' || preset === 'horizontal' || preset === 'all'
			const vertical =
				preset === 'inside' || preset === 'vertical' || preset === 'all'
			const edges = [
				['top', (outside || preset === 'top') && row === range.top],
				[
					'right',
					((outside || preset === 'right') && column === range.right) ||
						(vertical && column < range.right),
				],
				[
					'bottom',
					((outside || preset === 'bottom') && row === range.bottom) ||
						(horizontal && row < range.bottom),
				],
				['left', (outside || preset === 'left') && column === range.left],
			] as const
			const borders = new Set(sheet.cells[key]?.borders)
			const before = borders.size
			for (const [side, enabled] of edges) if (enabled) borders.add(side)
			if (borders.size > before) updates.push({ key, borders: [...borders] })
		}
	}
	return updates
}

const workbookFillDirectionSchema = z.enum(['down', 'right', 'up', 'left'])
export type WorkbookFillDirection = z.infer<typeof workbookFillDirectionSchema>

export async function fillWorkbookRange(
	sheet: WorkspaceWorkbook['sheets'][number],
	range: { top: number; bottom: number; left: number; right: number },
	direction: WorkbookFillDirection,
	isSpill?: (key: string) => boolean,
) {
	const { top, bottom, left, right } = range
	assertWorkbookRangeCanRearrange(
		sheet,
		sheet.rows.slice(top, bottom + 1),
		sheet.columns.slice(left, right + 1),
		isSpill,
	)
	const rowEdge =
		direction === 'down' ? top : direction === 'up' ? bottom : undefined
	const columnEdge =
		direction === 'right' ? left : direction === 'left' ? right : undefined
	const sources: Parameters<typeof offsetWorkbookFormulas>[0] = []
	const cells: Array<WorkbookCellUpdate> = []
	for (let row = top; row <= bottom; row++) {
		for (let column = left; column <= right; column++) {
			const sourceRow = rowEdge ?? row
			const sourceColumn = columnEdge ?? column
			if (row === sourceRow && column === sourceColumn) continue
			const key = sheet.rows[row] + ':' + sheet.columns[column]
			const source =
				sheet.cells[sheet.rows[sourceRow] + ':' + sheet.columns[sourceColumn]]
			const update = copyWorkbookCell(key, source)
			cells.push(update)
			if (source && source.format !== 'text' && source.input.startsWith('=')) {
				sources.push({ update, x: column - sourceColumn, y: row - sourceRow })
			}
		}
	}
	await offsetWorkbookFormulas(sources)
	return cells
}

const workbookFillWeekdays = [
	'monday',
	'tuesday',
	'wednesday',
	'thursday',
	'friday',
	'saturday',
	'sunday',
]
const workbookFillMonths = [
	'january',
	'february',
	'march',
	'april',
	'may',
	'june',
	'july',
	'august',
	'september',
	'october',
	'november',
	'december',
]
const workbookFillTextLists = [
	workbookFillWeekdays,
	workbookFillWeekdays.map((day) => day.slice(0, 3)),
	workbookFillMonths,
	workbookFillMonths.map((month) => month.slice(0, 3)),
	[...'abcdefghijklmnopqrstuvwxyz'],
]

function workbookTextFillSeries(inputs: Array<string>) {
	if (inputs.length < 2) return
	const normalized = inputs.map((input) => input.toLowerCase())
	for (const list of workbookFillTextLists) {
		const size = list.length
		const wrap = (index: number) => ((index % size) + size) % size
		const positions = normalized.map((input) => list.indexOf(input))
		if (positions.some((position) => position < 0)) continue
		const start = positions[0]!
		const step = wrap(positions[1]! - start)
		if (
			!step ||
			!positions.every(
				(position, index) => position === wrap(start + step * index),
			)
		)
			continue
		return (index: number, example: string) => {
			const next = list[wrap(start + step * index)]!
			if (example === example.toUpperCase()) return next.toUpperCase()
			if (example[0] === example[0]?.toUpperCase())
				return next[0]!.toUpperCase() + next.slice(1)
			return next
		}
	}
	const labels = inputs.map((input) => /^([\s\S]*\D)?(\d+)(\D*)$/u.exec(input))
	const first = labels[0]
	const second = labels[1]
	if (
		!first ||
		!second ||
		labels.some((label) => (label?.[2]?.length ?? 0) > 64)
	)
		return
	const [, prefix = '', digits, suffix = ''] = first
	if (!/\p{L}/u.test(prefix + suffix)) return
	const start = BigInt(digits!)
	const step = BigInt(second[2]!) - start
	if (
		!step ||
		!labels.every(
			(label, index) =>
				label &&
				(label[1] ?? '') === prefix &&
				label[3] === suffix &&
				BigInt(label[2]!) === start + BigInt(index) * step,
		)
	)
		return
	const padding = Math.max(
		...labels.map((label) => (/^0\d/.test(label![2]!) ? label![2]!.length : 0)),
	)
	return (index: number) => {
		const value = start + BigInt(index) * step
		const magnitude = String(value < 0n ? -value : value).padStart(padding, '0')
		return prefix + (value < 0n ? '-' : '') + magnitude + suffix
	}
}

function workbookCalendarFillSeries(
	seeds: Array<z.infer<typeof cell> | undefined>,
	numbers: Array<number | undefined>,
) {
	if (
		seeds.length < 2 ||
		seeds.some((seed) => seed?.format !== 'date' && seed?.format !== 'datetime')
	)
		return
	const dates = numbers.map(
		(value) =>
			new Date(
				value === undefined
					? NaN
					: workbookDateEpoch + Math.floor(value) * workbookMillisecondsPerDay,
			),
	)
	if (dates.some((date) => !Number.isFinite(date.getTime()))) return
	const first = dates[0]!
	const monthIndex = (date: Date) =>
		date.getUTCFullYear() * 12 + date.getUTCMonth()
	const step = monthIndex(dates[1]!) - monthIndex(first)
	if (!step) return
	const daysInMonth = (date: Date) => {
		const end = new Date(date)
		end.setUTCMonth(date.getUTCMonth() + 1, 0)
		return end.getUTCDate()
	}
	const monthEnd = dates.every(
		(date) => date.getUTCDate() === daysInMonth(date),
	)
	const clock = numbers[0]! - Math.floor(numbers[0]!)
	const day = first.getUTCDate()
	function at(offset: number) {
		const date = new Date(first)
		date.setUTCMonth(first.getUTCMonth() + offset * step, 1)
		const lastDay = daysInMonth(date)
		date.setUTCDate(monthEnd ? lastDay : Math.min(day, lastDay))
		return (
			(date.getTime() - workbookDateEpoch) / workbookMillisecondsPerDay + clock
		)
	}
	return numbers.every(
		(value, index) =>
			value !== undefined &&
			Math.abs(value - at(index)) < 0.5 / workbookMillisecondsPerDay,
	)
		? at
		: undefined
}

type WorkbookFillBounds = Parameters<typeof fillWorkbookRange>[1]

export async function extendWorkbookFill(
	sheet: WorkspaceWorkbook['sheets'][number],
	source: WorkbookFillBounds,
	direction: WorkbookFillDirection,
	end: number,
	isSpill?: (key: string) => boolean,
) {
	const vertical = direction === 'down' || direction === 'up'
	const forward = direction === 'down' || direction === 'right'
	const start = vertical ? source.top : source.left
	const finish = vertical ? source.bottom : source.right
	const length = finish - start + 1
	const lines = vertical ? sheet.rows : sheet.columns
	if (!Number.isInteger(end) || end < 0 || end >= lines.length)
		throw new Error('The fill range is outside this sheet.')
	if (length < 1 || (forward ? end <= finish : end >= start)) return []

	const range = { ...source }
	if (direction === 'down') range.bottom = end
	else if (direction === 'up') range.top = end
	else if (direction === 'right') range.right = end
	else range.left = end
	assertWorkbookRangeCanRearrange(
		sheet,
		sheet.rows.slice(range.top, range.bottom + 1),
		sheet.columns.slice(range.left, range.right + 1),
		isSpill,
	)

	const otherStart = vertical ? source.left : source.top
	const otherEnd = vertical ? source.right : source.bottom
	const keyAt = (along: number, across: number) =>
		sheet.rows[vertical ? along : across] +
		':' +
		sheet.columns[vertical ? across : along]
	const updates: Array<WorkbookCellUpdate> = []
	const formulas: Parameters<typeof offsetWorkbookFormulas>[0] = []
	for (let across = otherStart; across <= otherEnd; across++) {
		const seeds = Array.from(
			{ length },
			(_, index) => sheet.cells[keyAt(start + index, across)],
		)
		const numbers = seeds.map(workbookCellNumber)
		const calendar = workbookCalendarFillSeries(seeds, numbers)
		const initial = numbers[0]
		const step =
			initial !== undefined && numbers[1] !== undefined
				? numbers[1] - initial
				: undefined
		const linear =
			initial !== undefined &&
			step !== undefined &&
			numbers.every((value, index) => {
				if (value === undefined) return false
				const expected = initial + index * step
				return (
					Math.abs(expected - value) <=
					Number.EPSILON * Math.max(1, Math.abs(value)) * 8
				)
			})
		const textSeries =
			calendar ||
			linear ||
			seeds.some(
				(seed) => seed?.format !== 'text' && seed?.input.startsWith('='),
			)
				? undefined
				: workbookTextFillSeries(seeds.map((seed) => seed?.input ?? ''))
		const first = forward ? finish + 1 : end
		const last = forward ? end : start - 1
		for (let along = first; along <= last; along++) {
			const seedIndex = (((along - start) % length) + length) % length
			const seed = seeds[seedIndex]
			const update = copyWorkbookCell(keyAt(along, across), seed)
			const number = calendar
				? calendar(along - start)
				: linear
					? initial + (along - start) * step
					: undefined
			if (number !== undefined && Number.isFinite(number)) {
				update.input = String(Number(number.toPrecision(15)))
			} else if (textSeries && seed) {
				update.input = textSeries(along - start, seed.input)
			} else if (seed?.format !== 'text' && seed?.input.startsWith('=')) {
				const offset = along - start - seedIndex
				formulas.push({
					update,
					x: vertical ? 0 : offset,
					y: vertical ? offset : 0,
				})
			}
			updates.push(update)
		}
	}
	await offsetWorkbookFormulas(formulas)
	return updates
}

const workbookSortCollator = new Intl.Collator('en-US', { sensitivity: 'base' })

export type WorkbookSortRule = {
	column: string
	direction: 'ascending' | 'descending'
}

export function compareWorkbookValues(
	a: number | string,
	b: number | string,
	direction: WorkbookSortRule['direction'],
) {
	if (a === '' || b === '') return Number(a === '') - Number(b === '')
	const order = direction === 'ascending' ? 1 : -1
	if (typeof a === 'number' && typeof b === 'number') return (a - b) * order
	if (typeof a === 'number') return -order
	if (typeof b === 'number') return order
	return workbookSortCollator.compare(a, b) * order
}

function assertWorkbookRangeCanRearrange(
	sheet: WorkspaceWorkbook['sheets'][number],
	rows: ReadonlyArray<string>,
	columns: ReadonlyArray<string>,
	isSpill?: (key: string) => boolean,
) {
	if (!sheet.merges?.length && !isSpill) return
	const merges = resolveWorkbookMerges(sheet)
	for (const row of rows) {
		for (const column of columns) {
			const key = row + ':' + column
			if (merges.has(key) || isSpill?.(key))
				throw new Error(
					'Choose a range without merged cells or array formula results.',
				)
		}
	}
}

export async function sortWorkbookRange(
	sheet: WorkspaceWorkbook['sheets'][number],
	range: { top: number; bottom: number; left: number; right: number },
	options: { rules: Array<WorkbookSortRule>; header?: boolean },
	readValue: (key: string) => number | string,
	isSpill?: (key: string) => boolean,
) {
	const columns = sheet.columns.slice(range.left, range.right + 1)
	const rules = options.rules.filter(({ column }) => columns.includes(column))
	if (!rules.length) return []
	const top = range.top + Number(Boolean(options.header))
	const rowIds = sheet.rows.slice(top, range.bottom + 1)
	assertWorkbookRangeCanRearrange(sheet, rowIds, columns, isSpill)
	const rows = rowIds.map((id, index) => ({
		id,
		index,
		values: rules.map(({ column }) => readValue(id + ':' + column)),
	}))
	rows.sort((a, b) => {
		for (const [index, rule] of rules.entries()) {
			const result = compareWorkbookValues(
				a.values[index]!,
				b.values[index]!,
				rule.direction,
			)
			if (result) return result
		}
		return 0
	})
	return replaceWorkbookRows(sheet, columns, top, rows)
}

export function clearWorkbookFormatting(
	sheet: WorkspaceWorkbook['sheets'][number],
	keys: ReadonlyArray<string>,
): Array<WorkbookCellUpdate> {
	return keys
		.filter((key) => sheet.cells[key])
		.map((key) => {
			const cell = sheet.cells[key]!
			return {
				key,
				format:
					cell.format === 'text' && cell.input.startsWith('=') ? 'text' : null,
				numberFormatCode: null,
				alignment: null,
				verticalAlignment: null,
				fontSize: null,
				fontFamily: null,
				wrap: false,
				overflow: false,
				rotation: null,
				textColor: null,
				fillColor: null,
				borders: null,
				bold: false,
				italic: false,
				underline: false,
				strikethrough: false,
			}
		})
}

export function trimWorkbookWhitespace(
	sheet: WorkspaceWorkbook['sheets'][number],
	keys: ReadonlyArray<string>,
): Array<WorkbookCellUpdate> {
	return keys.flatMap((key) => {
		const cell = sheet.cells[key]
		if (!cell?.input || (cell.format !== 'text' && cell.input.startsWith('=')))
			return []
		const input = cell.input.replace(/^ +| +$/g, '').replace(/ {2,}/g, ' ')
		if (input === cell.input) return []
		return [
			{
				key,
				input,
				...(input.startsWith('=') ? { format: 'text' as const } : {}),
			},
		]
	})
}

export function convertWorkbookNumericText(
	sheet: WorkspaceWorkbook['sheets'][number],
	keys: ReadonlyArray<string>,
): Array<WorkbookCellUpdate> {
	return keys.flatMap((key) => {
		const cell = sheet.cells[key]
		if (!cell || cell.checkbox || (cell.format && cell.format !== 'text'))
			return []
		const input = cell.input.trim()
		if (cell.format !== 'text' && !input.includes(',')) return []
		if (!/^[+-]?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/.test(input))
			return []
		const stripped = input.replaceAll(',', '')
		const significantDigits = stripped
			.replace(/[^0-9]/g, '')
			.replace(/^0+|0+$/g, '')
		const number = Number(stripped)
		if (
			significantDigits.length > 15 ||
			!Number.isFinite(number) ||
			(!number && significantDigits)
		)
			return []
		return [
			{ key, input: String(number), format: null, numberFormatCode: null },
		]
	})
}

export function workbookCapitalizationSuggestions(
	sheet: WorkspaceWorkbook['sheets'][number],
	keys: ReadonlyArray<string>,
) {
	const groups = new Map<string, Map<string, Array<string>>>()
	for (const key of keys) {
		const input = sheet.cells[key]?.input
		if (!input || input.startsWith('=') || !/\p{L}/u.test(input)) continue
		const normalized = input.toLowerCase()
		const variants = groups.get(normalized) ?? new Map<string, Array<string>>()
		const matches = variants.get(input) ?? []
		matches.push(key)
		variants.set(input, matches)
		groups.set(normalized, variants)
	}
	return [...groups.values()].flatMap((variants) => {
		if (variants.size < 2) return []
		const ordered = [...variants].sort(
			([, left], [, right]) => right.length - left.length,
		)
		const [label] = ordered[0]!
		return [
			{
				label,
				variants: ordered.slice(1).map(([input]) => input),
				updates: ordered
					.slice(1)
					.flatMap(([, keys]) =>
						keys.map((key): WorkbookCellUpdate => ({ key, input: label })),
					),
			},
		]
	})
}

export async function randomizeWorkbookRange(
	sheet: WorkspaceWorkbook['sheets'][number],
	range: { top: number; bottom: number; left: number; right: number },
	random = Math.random,
	isSpill?: (key: string) => boolean,
) {
	const columns = sheet.columns.slice(range.left, range.right + 1)
	const rowIds = sheet.rows.slice(range.top, range.bottom + 1)
	assertWorkbookRangeCanRearrange(sheet, rowIds, columns, isSpill)
	const rows = rowIds.map((id, index) => ({ id, index }))
	for (let index = rows.length - 1; index > 0; index--) {
		const other = Math.floor(random() * (index + 1))
		const current = rows[index]!
		rows[index] = rows[other]!
		rows[other] = current
	}
	return replaceWorkbookRows(sheet, columns, range.top, rows)
}

export function workbookDataRegion(
	sheet: WorkspaceWorkbook['sheets'][number],
	row: number,
	column: number,
) {
	const bounds = { top: row, bottom: row, left: column, right: column }
	const occupied = (y: number, x: number) => {
		const cell = sheet.cells[sheet.rows[y] + ':' + sheet.columns[x]]
		return Boolean(cell?.input || cell?.checkbox)
	}
	if (!occupied(row, column)) return bounds
	const hasRowData = (y: number) => {
		if (y < 0 || y >= sheet.rows.length) return false
		for (let x = bounds.left; x <= bounds.right; x++)
			if (occupied(y, x)) return true
		return false
	}
	const hasColumnData = (x: number) => {
		if (x < 0 || x >= sheet.columns.length) return false
		for (let y = bounds.top; y <= bounds.bottom; y++)
			if (occupied(y, x)) return true
		return false
	}
	while (true) {
		if (hasRowData(bounds.top - 1)) bounds.top--
		else if (hasRowData(bounds.bottom + 1)) bounds.bottom++
		else if (hasColumnData(bounds.left - 1)) bounds.left--
		else if (hasColumnData(bounds.right + 1)) bounds.right++
		else return bounds
	}
}

export function workbookDuplicateValue(value: string | number | boolean) {
	return typeof value === 'string' ? value.toLocaleLowerCase('en-US') : value
}

export async function removeWorkbookDuplicates(
	sheet: WorkspaceWorkbook['sheets'][number],
	range: { top: number; bottom: number; left: number; right: number },
	options: { columns: Array<string>; header: boolean },
	readValue: (key: string) => number | string | boolean,
	isSpill?: (key: string) => boolean,
) {
	const columns = sheet.columns.slice(range.left, range.right + 1)
	const matching = options.columns.filter((column) => columns.includes(column))
	if (!matching.length) return { removed: 0, updates: [] }
	const top = range.top + Number(options.header)
	const rows = sheet.rows.slice(top, range.bottom + 1)
	assertWorkbookRangeCanRearrange(sheet, rows, columns, isSpill)
	while (
		rows.length &&
		!columns.some((column) => {
			const cell = sheet.cells[rows.at(-1) + ':' + column]
			return cell?.input || cell?.checkbox || cell?.note || cell?.link
		})
	)
		rows.pop()
	const seen = new Set<string>()
	const remaining = rows.flatMap((id, index) => {
		const signature = JSON.stringify(
			matching.map((column) =>
				workbookDuplicateValue(readValue(id + ':' + column)),
			),
		)
		if (seen.has(signature)) return []
		seen.add(signature)
		return [{ id, index }]
	})
	const removed = rows.length - remaining.length
	const updates = await replaceWorkbookRows(
		sheet,
		columns,
		top,
		remaining,
		removed,
	)
	return { removed, updates }
}

async function replaceWorkbookRows(
	sheet: WorkspaceWorkbook['sheets'][number],
	columns: Array<string>,
	top: number,
	rows: Array<{ id: string; index: number }>,
	clearCount = 0,
) {
	const sources: Parameters<typeof offsetWorkbookFormulas>[0] = []
	const updates = rows.flatMap((row, index) => {
		if (row.index === index) return []
		return columns.map((column) => {
			const source = sheet.cells[row.id + ':' + column]
			const update = copyWorkbookCell(
				sheet.rows[top + index] + ':' + column,
				source,
			)
			if (source && source.format !== 'text' && source.input.startsWith('='))
				sources.push({ update, x: 0, y: index - row.index })
			return update
		})
	})
	for (const row of sheet.rows.slice(
		top + rows.length,
		top + rows.length + clearCount,
	))
		for (const column of columns) {
			const key = row + ':' + column
			if (sheet.cells[key]) updates.push(copyWorkbookCell(key, undefined))
		}
	await offsetWorkbookFormulas(sources)
	return updates
}

const workbookConditionalFormatChangeSchema = z.object({
	sheet_id: lineId,
	rule_id: lineId,
	rule: conditionalFormatSchema.nullable(),
	placement: workbookRulePlacement.optional(),
})

const workbookDropdownChangeSchema = z.object({
	sheet_id: lineId,
	rule_id: lineId,
	rule: workbookDropdownSchema.nullable(),
})

function assertWorkbookRuleRange(
	sheet: WorkspaceWorkbook['sheets'][number],
	id: string,
	rule: WorkbookConditionalFormat | WorkbookDropdown,
) {
	if (rule.id !== id) throw new Error('The rule ID must match the change.')
	const top = sheet.rows.indexOf(rule.firstRow)
	const bottom = sheet.rows.indexOf(rule.lastRow)
	const left = sheet.columns.indexOf(rule.firstColumn)
	const right = sheet.columns.indexOf(rule.lastColumn)
	if (top < 0 || left < 0 || bottom < top || right < left)
		throw new Error('Choose a range on this sheet.')
}

export function setWorkbookConditionalFormatRule(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	id: string,
	input: WorkbookConditionalFormat | null,
	placement: WorkbookConditionalRulePlacement = 'current',
) {
	const { rule } = workbookConditionalFormatChangeSchema.parse({
		sheet_id: sheetId,
		rule_id: id,
		rule: input,
	})
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const previous = sheet.conditionalFormats
	let rules = (previous ?? []).filter((item) => item.id !== id)
	if (!rule && rules.length === (previous?.length ?? 0)) return false
	if (rule) {
		assertWorkbookRuleRange(sheet, id, rule)
		if (placement === 'up' || placement === 'down') {
			const ordered = [...(previous ?? [])].sort(
				compareWorkbookConditionalRules,
			)
			const index = ordered.findIndex((item) => item.id === id)
			const next = index + (placement === 'up' ? -1 : 1)
			if (index >= 0 && next >= 0 && next < ordered.length) {
				ordered[index] = ordered[next]!
				ordered[next] = rule
				rules = ordered.map((item, position) => {
					const priority = ordered.length - position
					return item.priority === priority ? item : { ...item, priority }
				})
			} else rules.push(rule)
		} else rules.push(placeWorkbookConditionalRule(rule, rules, placement))
	}
	sheet.conditionalFormats = rules.length ? rules : undefined
	if (
		rule &&
		(rules.length > 50 ||
			new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
	) {
		sheet.conditionalFormats = previous
		throw new Error('Adding this rule would exceed the workbook size limit.')
	}
	return true
}

export function setWorkbookDropdownRule(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	id: string,
	input: WorkbookDropdown | null,
	validateValues = true,
) {
	const { rule } = workbookDropdownChangeSchema.parse({
		sheet_id: sheetId,
		rule_id: id,
		rule: input,
	})
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const previous = sheet.dropdowns
	const rules = (previous ?? []).filter((item) => item.id !== id)
	if (!rule && rules.length === (previous?.length ?? 0)) return false
	if (rule) {
		assertWorkbookRuleRange(sheet, id, rule)
		if (rule.source && !resolveWorkbookNamedRange(workbook, rule.source))
			throw new Error('That dropdown source range is no longer available.')
		rules.push(rule)
	}
	sheet.dropdowns = rules.length ? rules : undefined
	if (rule) {
		try {
			if (
				rules.length > 50 ||
				new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
			)
				throw new Error(
					'Adding this dropdown would exceed the workbook size limit.',
				)
			if (validateValues)
				assertWorkbookDropdownValues(
					workbook,
					sheet,
					Object.entries(sheet.cells).map(([key, cell]) => ({
						key,
						input: cell.input,
					})),
				)
		} catch (error) {
			sheet.dropdowns = previous
			throw error
		}
	}
	return true
}

export function workbookDropdowns(sheet: WorkspaceWorkbook['sheets'][number]) {
	return (sheet.dropdowns ?? [])
		.flatMap((rule) => {
			const top = sheet.rows.indexOf(rule.firstRow)
			const bottom = sheet.rows.indexOf(rule.lastRow)
			const left = sheet.columns.indexOf(rule.firstColumn)
			const right = sheet.columns.indexOf(rule.lastColumn)
			return top < 0 || left < 0 || bottom < top || right < left
				? []
				: [{ rule, top, bottom, left, right }]
		})
		.sort(
			(a, b) =>
				b.rule.createdAt.localeCompare(a.rule.createdAt) ||
				a.rule.id.localeCompare(b.rule.id),
		)
}

export function dropdownAt(
	dropdowns: ReturnType<typeof workbookDropdowns>,
	row: number,
	column: number,
) {
	return dropdowns.find(
		({ top, bottom, left, right }) =>
			row >= top && row <= bottom && column >= left && column <= right,
	)?.rule
}

export function workbookDropdownOptions(
	workbook: WorkspaceWorkbook,
	rule: WorkbookDropdown,
) {
	if (!rule.source) return rule.options
	const source = resolveWorkbookNamedRange(workbook, rule.source)
	if (!source) return []
	const options = new Set<string>()
	for (let column = source.left; column <= source.right; column++) {
		for (let row = source.top; row <= source.bottom; row++) {
			const key = source.sheet.rows[row] + ':' + source.sheet.columns[column]
			const value = source.sheet.cells[key]?.input.trim()
			if (value && value.length <= 100 && !value.startsWith('='))
				options.add(value)
		}
	}
	return [...options]
}

export function matchesWorkbookValidationRange(
	rule: WorkbookValidationRange,
	value: number | undefined,
) {
	if (value === undefined || !Number.isFinite(value)) return false
	if (rule.wholeNumbers && !Number.isInteger(value)) return false
	const comparable = rule.kind === 'date' ? Math.floor(value) : value
	return workbookValidationOperators[rule.operator ?? 'between'].compare(
		comparable,
		rule.minimum,
		rule.maximum ?? rule.minimum,
	)
}

export function matchesWorkbookValidation(
	rule: WorkbookValidation,
	text: string | undefined,
	number: number | undefined,
) {
	if (rule.kind === 'validDate')
		return (
			number !== undefined &&
			number >= workbookMinimumDate &&
			Math.floor(number) <= workbookMaximumDate
		)
	if (rule.kind === 'textLength')
		return matchesWorkbookValidationRange(rule, text?.length)
	if (rule.kind !== 'text') return matchesWorkbookValidationRange(rule, number)
	if (text === undefined) return false
	if (rule.operator === 'email')
		return workbookValidationEmail.safeParse(text).success
	if (rule.operator === 'url') return workbookLinkSchema.safeParse(text).success
	const source = text.toLowerCase()
	const value = rule.value?.toLowerCase()
	if (value === undefined) return false
	if (rule.operator === 'equal') return source === value
	return source.includes(value) === (rule.operator === 'contains')
}

export function workbookValidationMessage(rule: WorkbookValidation) {
	if (rule.kind === 'validDate')
		return 'Enter a valid date, or leave the cell blank.'
	if (rule.kind === 'text') {
		const condition =
			rule.operator === 'email'
				? 'an email address'
				: rule.operator === 'url'
					? 'an HTTP or HTTPS URL'
					: 'text that ' +
						(rule.operator === 'equal'
							? 'matches'
							: rule.operator === 'contains'
								? 'contains'
								: 'does not contain') +
						' “' +
						rule.value +
						'”'
		return 'Enter ' + condition + ', or leave the cell blank.'
	}
	const describe = (value: number) =>
		rule.kind === 'date'
			? new Date(workbookDateEpoch + value * workbookMillisecondsPerDay)
					.toISOString()
					.slice(0, 10)
			: String(value)
	const operator = rule.operator ?? 'between'
	const first = describe(rule.minimum)
	const second = describe(rule.maximum ?? rule.minimum)
	const condition =
		operator === 'between'
			? 'from ' + first + ' to ' + second
			: operator === 'notBetween'
				? 'outside ' + first + ' to ' + second
				: workbookValidationOperators[operator][
						rule.kind === 'date' ? 'date' : 'number'
					].toLowerCase() +
					' ' +
					first
	if (rule.kind === 'textLength')
		return (
			'Enter text with a length ' +
			condition +
			' characters, or leave the cell blank.'
		)
	const kind = rule.wholeNumbers ? 'whole number' : rule.kind
	return 'Enter a ' + kind + ' ' + condition + ', or leave the cell blank.'
}

export function assertWorkbookDropdownValues(
	workbook: WorkspaceWorkbook,
	sheet: WorkspaceWorkbook['sheets'][number],
	updates: Array<{ key: string; input?: string }>,
) {
	if (!sheet.dropdowns?.length) return
	const dropdowns = workbookDropdowns(sheet)
	const optionsByRule = new Map<string, Set<string>>()
	for (const { key, input } of updates) {
		if (!input) continue
		const [rowId, columnId] = key.split(':')
		const row = sheet.rows.indexOf(rowId!)
		const column = sheet.columns.indexOf(columnId!)
		const rule = dropdownAt(dropdowns, row, column)
		if (!rule || rule.allowInvalid) continue
		if (rule.validation) {
			const cell = sheet.cells[key]
			const value =
				cell?.input === input && cell.format === 'text'
					? undefined
					: workbookCellNumber(workbookEnteredValue(input))
			const text =
				input.startsWith('=') && cell?.format !== 'text' ? undefined : input
			if (!matchesWorkbookValidation(rule.validation, text, value))
				throw new Error(workbookValidationMessage(rule.validation))
			continue
		}
		let options = optionsByRule.get(rule.id)
		if (!options) {
			options = new Set(workbookDropdownOptions(workbook, rule))
			optionsByRule.set(rule.id, options)
		}
		if (!options.has(input)) {
			throw new Error(
				'Choose one of the listed values or leave the cell blank.',
			)
		}
	}
}

export function workbookCellDate(
	source: z.infer<typeof cell> | undefined,
	number: number | undefined,
	format = source?.format,
	includeTime = false,
) {
	if (
		format === 'date' ||
		format === 'datetime' ||
		(includeTime && format === 'time')
	)
		return number
	if (source && !format && /^\d{4}-\d{2}-\d{2}(?:[T ].+)?$/.test(source.input))
		return workbookCellNumber({ input: source.input, format: 'datetime' })
	return undefined
}

function pivotNumberLabel(
	value: number | undefined,
	group: WorkbookPivotNumberGroup,
) {
	if (value === undefined || !Number.isFinite(value)) return undefined
	const { interval, start = 0, end } = group
	if (group.start !== undefined && value < start) return '< ' + start
	if (end !== undefined && value >= end) return '≥ ' + end
	const quotient = (value - start) / interval
	const nearest = Math.round(quotient)
	const bucket =
		Math.abs(quotient - nearest) <= Number.EPSILON * Math.abs(quotient)
			? nearest
			: Math.floor(quotient)
	const lower = Number((start + bucket * interval).toPrecision(15))
	const upper = Number(
		Math.min(start + (bucket + 1) * interval, end ?? Infinity).toPrecision(15),
	)
	if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower >= upper)
		return undefined
	return lower + ' to < ' + upper
}

const pivotWeekdays = [
	'Sunday',
	'Monday',
	'Tuesday',
	'Wednesday',
	'Thursday',
	'Friday',
	'Saturday',
]
const pivotMonths = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
]

function comparePivotLabels(
	left: string,
	right: string,
	numeric: boolean,
	dateGroup?: WorkbookPivotDateGroup,
) {
	const order =
		dateGroup === 'weekday'
			? pivotWeekdays
			: dateGroup === 'monthOfYear'
				? pivotMonths
				: undefined
	if (order) {
		const a = order.indexOf(left)
		const b = order.indexOf(right)
		if (a !== b) return (a < 0 ? order.length : a) - (b < 0 ? order.length : b)
	}
	if (
		dateGroup === 'dayOfMonth' ||
		dateGroup === 'dayOfYear' ||
		dateGroup === 'hour' ||
		dateGroup === 'minute' ||
		dateGroup === 'second'
	) {
		const a = left ? Number(left) : NaN
		const b = right ? Number(right) : NaN
		if (Number.isFinite(a)) return Number.isFinite(b) ? a - b : -1
		if (Number.isFinite(b)) return 1
	}
	if (dateGroup === 'hourMinuteAmPm') {
		const timeRank = (label: string) => {
			const parts = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(label)
			return parts
				? ((Number(parts[1]) % 12) + (parts[3] === 'PM' ? 12 : 0)) * 60 +
						Number(parts[2])
				: Infinity
		}
		const a = timeRank(left)
		const b = timeRank(right)
		if (a !== b) return a - b
	}
	if (numeric) {
		const rank = (label: string) => {
			if (label.startsWith('< ')) return -Infinity
			const separator = label.indexOf(' to < ')
			if (separator > 0) return Number(label.slice(0, separator))
			if (label.startsWith('≥ ')) return Number(label.slice(2))
			return Infinity
		}
		const a = rank(left)
		const b = rank(right)
		if (a < b) return -1
		if (a > b) return 1
	}
	return left.localeCompare(right, 'en-US')
}

function pivotFilterMatches(
	condition: NonNullable<WorkbookPivotFilter['condition']>,
	sheet: WorkspaceWorkbook['sheets'][number],
	display: (key: string) => string,
	numberValue: (key: string) => number | undefined,
	dateValue: (key: string) => number | undefined,
) {
	const { mode, queryCell, upperQueryCell, queryColumn, upperQueryColumn } =
		condition
	const resolve = (key: string) => {
		if (
			isWorkbookNumericFilter(mode) ||
			mode === 'between' ||
			mode === 'notBetween'
		) {
			const number = numberValue(key)
			return number === undefined ? undefined : String(number)
		}
		if (
			isWorkbookDateFilter(mode) ||
			mode === 'dateBetween' ||
			mode === 'dateNotBetween'
		) {
			const serial = dateValue(key)
			if (serial === undefined) return undefined
			const date = new Date(
				workbookDateEpoch + Math.floor(serial) * workbookMillisecondsPerDay,
			)
			return Number.isFinite(date.getTime())
				? date.toISOString().split('T')[0]
				: undefined
		}
		return display(key)
	}
	const resolveCell = (
		reference: z.infer<typeof workbookPivotConditionCell>,
	) =>
		sheet.rows.includes(reference.row) &&
		sheet.columns.includes(reference.column)
			? resolve(reference.row + ':' + reference.column)
			: undefined
	const query = queryCell ? resolveCell(queryCell) : condition.query
	const upperQuery = upperQueryCell
		? resolveCell(upperQueryCell)
		: condition.upperQuery
	if (
		(queryColumn && !sheet.columns.includes(queryColumn)) ||
		(upperQueryColumn && !sheet.columns.includes(upperQueryColumn))
	)
		return () => false
	function predicate(lower: string | undefined, upper: string | undefined) {
		if (
			lower === undefined ||
			((upperQueryCell || upperQueryColumn) && upper === undefined)
		)
			return () => false
		if (
			(queryCell || queryColumn) &&
			lower === '' &&
			Object.hasOwn(workbookTextFilterComparisons, mode)
		) {
			const compare =
				workbookTextFilterComparisons[
					mode as keyof typeof workbookTextFilterComparisons
				]
			return (key: string) => compare(display(key).toLocaleLowerCase(), '')
		}
		return workbookFilterPredicate(
			{ ...condition, query: lower, upperQuery: upper },
			display,
			numberValue,
			dateValue,
		)
	}
	if (!queryColumn && !upperQueryColumn) return predicate(query, upperQuery)
	return (key: string) => {
		const row = key.split(':', 1)[0]
		const matches = predicate(
			queryColumn ? resolve(row + ':' + queryColumn) : query,
			upperQueryColumn ? resolve(row + ':' + upperQueryColumn) : upperQuery,
		)
		return matches?.(key) ?? false
	}
}

function* pivotSourceRows(
	sheet: WorkspaceWorkbook['sheets'][number],
	rows: Array<string>,
	pivot: WorkbookPivot,
	display: (key: string) => string,
	numberValue: (key: string) => number | undefined,
	dateValue: (key: string, includeTime?: boolean) => number | undefined,
) {
	const groupColumns = [
		pivot.groupColumn,
		...(pivot.additionalGroupColumns ?? []),
	]
	const columnGroups = pivot.columnGroupColumns ?? []
	const values = workbookPivotValues(pivot)
	const filters = (pivot.filters ?? []).map(
		({ column, values, condition }) => ({
			column,
			allowed: values && new Set(values),
			matches:
				condition &&
				pivotFilterMatches(condition, sheet, display, numberValue, dateValue),
		}),
	)
	for (const row of rows) {
		if (
			filters.some(({ column, allowed, matches }) => {
				const key = row + ':' + column
				return (
					(allowed && !allowed.has(display(key))) || (matches && !matches(key))
				)
			})
		)
			continue
		const label = (
			column: string,
			group: WorkbookPivotDateGroup | undefined,
			numberGroup: WorkbookPivotNumberGroup | undefined,
		) => {
			const key = row + ':' + column
			const timeGroup =
				group !== undefined && Object.hasOwn(workbookPivotTimeGroups, group)
			const serial = group === undefined ? undefined : dateValue(key, timeGroup)
			if (
				numberGroup &&
				serial === undefined &&
				dateValue(key, true) === undefined
			)
				return pivotNumberLabel(numberValue(key), numberGroup) ?? display(key)
			if (!group || typeof serial !== 'number') return display(key)
			const date = new Date(
				workbookDateEpoch + Math.floor(serial) * workbookMillisecondsPerDay,
			)
			if (!Number.isFinite(date.getTime())) return display(key)
			if (timeGroup) {
				const secondOfDay =
					Math.floor(
						Math.round(
							(serial - Math.floor(serial)) * workbookMillisecondsPerDay,
						) / 1000,
					) % 86400
				const hour = Math.floor(secondOfDay / 3600)
				const minute = Math.floor(secondOfDay / 60) % 60
				const minuteLabel = String(minute).padStart(2, '0')
				switch (group) {
					case 'hour':
						return String(hour)
					case 'minute':
						return String(minute)
					case 'second':
						return String(secondOfDay % 60)
					case 'hourMinute':
						return String(hour).padStart(2, '0') + ':' + minuteLabel
					case 'hourMinuteAmPm':
						return (
							(hour % 12 || 12) +
							':' +
							minuteLabel +
							(hour < 12 ? ' AM' : ' PM')
						)
				}
			}
			const day = date.toISOString().split('T')[0]!
			const month = day.slice(0, -3)
			const year = month.slice(0, -3)
			switch (group) {
				case 'day':
					return day
				case 'month':
					return month
				case 'quarter':
					return year + ' Q' + Math.ceil((date.getUTCMonth() + 1) / 3)
				case 'year':
					return year
				case 'weekday':
					return pivotWeekdays[date.getUTCDay()]!
				case 'dayOfMonth':
					return String(date.getUTCDate())
				case 'dayOfYear': {
					const start = new Date(date)
					start.setUTCMonth(0, 1)
					return String(
						(date.getTime() - start.getTime()) / workbookMillisecondsPerDay + 1,
					)
				}
				case 'monthDay':
					return day.slice(-5)
				case 'monthOfYear':
					return pivotMonths[date.getUTCMonth()]!
				case 'quarterOfYear':
					return 'Q' + Math.ceil((date.getUTCMonth() + 1) / 3)
			}
			return display(key)
		}
		const labels = groupColumns.map((column) =>
			label(
				column,
				pivot.rowDateGroups?.[column],
				pivot.rowNumberGroups?.[column],
			),
		)
		const headings = columnGroups.map((column) =>
			label(
				column,
				pivot.columnDateGroups?.[column],
				pivot.columnNumberGroups?.[column],
			),
		)
		const keys = values.map(({ valueColumn }) => row + ':' + valueColumn)
		const displayed = keys.map(display)
		if (
			!labels.some(Boolean) &&
			!headings.some(Boolean) &&
			!displayed.some(Boolean)
		)
			continue
		yield { row, labels, headings, keys, displayed }
	}
}

export function workbookPivotDetailRows(
	sheet: WorkspaceWorkbook['sheets'][number],
	pivot: WorkbookPivot,
	display: (key: string) => string,
	numberValue: (key: string) => number | undefined,
	rowLabels?: Array<string>,
	columnLabels?: Array<string>,
	dateValue = (key: string, includeTime?: boolean) =>
		workbookCellDate(
			sheet.cells[key],
			numberValue(key),
			undefined,
			includeTime,
		),
) {
	const top = sheet.rows.indexOf(pivot.firstRow)
	const bottom = sheet.rows.indexOf(pivot.lastRow)
	const left = sheet.columns.indexOf(pivot.firstColumn)
	const right = sheet.columns.indexOf(pivot.lastColumn)
	if (top < 0 || bottom <= top || left < 0 || right <= left) return []
	const columns = sheet.columns.slice(left, right + 1)
	const read = (row: string) =>
		columns.map((column) => {
			const key = row + ':' + column
			const format = sheet.cells[key]?.format
			const number = numberValue(key)
			if (number !== undefined) return { input: String(number), format }
			const input = display(key)
			return {
				input,
				format:
					format === 'text' ||
					input.startsWith('=') ||
					workbookCellNumber({ input }) !== undefined
						? ('text' as const)
						: undefined,
			}
		})
	const details = [read(sheet.rows[top]!)]
	for (const { row, labels, headings } of pivotSourceRows(
		sheet,
		sheet.rows.slice(top + 1, bottom + 1),
		pivot,
		display,
		numberValue,
		dateValue,
	)) {
		if (rowLabels?.some((label, index) => label !== labels[index])) continue
		if (columnLabels?.some((label, index) => label !== headings[index]))
			continue
		details.push(read(row))
	}
	return details
}

function resolveWorkbookPivotSource(
	sheet: WorkspaceWorkbook['sheets'][number],
	pivot: WorkbookPivot,
) {
	const top = sheet.rows.indexOf(pivot.firstRow)
	const bottom = sheet.rows.indexOf(pivot.lastRow)
	const left = sheet.columns.indexOf(pivot.firstColumn)
	const right = sheet.columns.indexOf(pivot.lastColumn)
	const groupColumns = [
		pivot.groupColumn,
		...(pivot.additionalGroupColumns ?? []),
	]
	const columnGroups = pivot.columnGroupColumns ?? []
	const values = workbookPivotValues(pivot)
	const outsideSource = (id: string) => {
		const column = sheet.columns.indexOf(id)
		return column < left || column > right
	}
	if (
		top < 0 ||
		bottom <= top ||
		left < 0 ||
		right <= left ||
		new Set(groupColumns).size !== groupColumns.length ||
		groupColumns.some(outsideSource) ||
		new Set(columnGroups).size !== columnGroups.length ||
		columnGroups.some(outsideSource) ||
		values.some(({ valueColumn }) => outsideSource(valueColumn)) ||
		pivot.filters?.some(({ column }) => outsideSource(column))
	)
		return undefined
	return { top, bottom, values, columnGroups }
}

export function summarizeWorkbookPivot(
	sheet: WorkspaceWorkbook['sheets'][number],
	pivot: WorkbookPivot,
	display: (key: string) => string,
	numberValue: (key: string) => number | undefined,
	dateValue = (key: string, includeTime?: boolean) =>
		workbookCellDate(
			sheet.cells[key],
			numberValue(key),
			undefined,
			includeTime,
		),
) {
	const source = resolveWorkbookPivotSource(sheet, pivot)
	if (!source) return undefined
	const { top, bottom, values, columnGroups } = source
	const hasColumnGroups = columnGroups.length > 0
	const rowByValue =
		pivot.rowOrder === 'value-asc' || pivot.rowOrder === 'value-desc'
	const columnByValue =
		pivot.columnOrder === 'value-asc' || pivot.columnOrder === 'value-desc'
	const rowDirection =
		pivot.rowOrder === 'label-desc' || pivot.rowOrder === 'value-desc' ? -1 : 1
	const columnDirection =
		pivot.columnOrder === 'label-desc' || pivot.columnOrder === 'value-desc'
			? -1
			: 1
	const rowSortIndex = values[pivot.rowSortValue ?? 0]
		? (pivot.rowSortValue ?? 0)
		: 0
	const columnSortIndex = values[pivot.columnSortValue ?? 0]
		? (pivot.columnSortValue ?? 0)
		: 0

	function compareValues(
		first: number | undefined,
		second: number | undefined,
		direction: number,
	) {
		if (first === second) return 0
		if (first === undefined) return 1
		if (second === undefined) return -1
		return (first - second) * direction
	}

	const newBucket = ({ operation }: WorkbookPivotValue) => ({
		sum: 0,
		numbers: 0,
		count: 0,
		min: Infinity,
		max: -Infinity,
		product: 1,
		mean: 0,
		squaredDeviation: 0,
		samples: operation === 'median' ? ([] as Array<number>) : undefined,
		unique:
			operation === 'countUnique' ? new Set<string | number>() : undefined,
	})
	type Bucket = ReturnType<typeof newBucket>
	type Aggregate = {
		buckets: Array<Bucket>
		splits?: Map<string, Array<Bucket>>
	}
	type Group = { children: Map<string, Group>; aggregate?: Aggregate }
	const newAggregate = (): Aggregate => ({
		buckets: values.map(newBucket),
		splits: hasColumnGroups ? new Map() : undefined,
	})
	const columnLabels = new Map<string, Array<string>>()
	const groups = new Map<string, Group>()
	const total = newAggregate()
	function add(bucket: Bucket, value: string, number: number | undefined) {
		if (value !== '') {
			bucket.count++
			bucket.unique?.add(number ?? value)
		}
		if (number === undefined) return
		bucket.sum += number
		bucket.numbers++
		bucket.samples?.push(number)
		bucket.product *= number
		// Update variance without subtracting two large sums of squares.
		const delta = number - bucket.mean
		bucket.mean += delta / bucket.numbers
		bucket.squaredDeviation += delta * (number - bucket.mean)
		bucket.min = Math.min(bucket.min, number)
		bucket.max = Math.max(bucket.max, number)
	}
	for (const { labels, headings, keys, displayed } of pivotSourceRows(
		sheet,
		sheet.rows.slice(top + 1, bottom + 1),
		pivot,
		display,
		numberValue,
		dateValue,
	)) {
		const splitKey = hasColumnGroups ? JSON.stringify(headings) : undefined
		if (splitKey !== undefined) columnLabels.set(splitKey, headings)
		let children = groups
		const levels = [total]
		for (const [index, label] of labels.entries()) {
			let group = children.get(label)
			if (!group) {
				group = {
					children: new Map(),
					aggregate:
						rowByValue || pivot.showSubtotals || index === labels.length - 1
							? newAggregate()
							: undefined,
				}
				children.set(label, group)
			}
			if (group.aggregate) levels.push(group.aggregate)
			children = group.children
		}
		const numbers = keys.map(numberValue)
		for (const level of levels) {
			let split =
				splitKey === undefined ? undefined : level.splits?.get(splitKey)
			if (!split && splitKey !== undefined && level.splits) {
				split = values.map(newBucket)
				level.splits.set(splitKey, split)
			}
			for (const [index, bucket] of level.buckets.entries()) {
				add(bucket, displayed[index]!, numbers[index])
				const splitBucket = split?.[index]
				if (splitBucket) add(splitBucket, displayed[index]!, numbers[index])
			}
		}
	}
	function metrics(buckets: Array<Bucket>) {
		return buckets.map((bucket, index) => {
			switch (values[index]!.operation) {
				case 'count':
					return bucket.count
				case 'countNumbers':
					return bucket.numbers
				case 'sum':
					return bucket.sum
				case 'average':
					return bucket.numbers ? bucket.sum / bucket.numbers : undefined
				case 'minimum':
					return bucket.numbers ? bucket.min : undefined
				case 'maximum':
					return bucket.numbers ? bucket.max : undefined
				case 'countUnique':
					return bucket.unique!.size
				case 'median': {
					if (!bucket.numbers) return undefined
					const sorted = bucket.samples!.sort((a, b) => a - b)
					const middle = Math.floor(sorted.length / 2)
					return sorted.length % 2
						? sorted[middle]
						: sorted[middle - 1]! / 2 + sorted[middle]! / 2
				}
				case 'product':
					return bucket.numbers && Number.isFinite(bucket.product)
						? bucket.product
						: undefined
				case 'variance':
				case 'variancePopulation':
				case 'standardDeviation':
				case 'standardDeviationPopulation': {
					const operation = values[index]!.operation
					const sample =
						operation === 'variance' || operation === 'standardDeviation'
					const divisor = bucket.numbers - Number(sample)
					if (divisor <= 0) return undefined
					const variance = Math.max(0, bucket.squaredDeviation / divisor)
					if (!Number.isFinite(variance)) return undefined
					return operation.startsWith('standardDeviation')
						? Math.sqrt(variance)
						: variance
				}
			}
		})
	}
	function splitMetrics(aggregate: Aggregate) {
		return new Map(
			Array.from(aggregate.splits ?? [], ([key, buckets]) => [
				key,
				metrics(buckets),
			]),
		)
	}
	const rows: Array<{
		key: string
		labels: Array<string>
		values: Array<number | undefined>
		columns?: Map<string, Array<number | undefined>>
		subtotal?: true
	}> = []
	const rowGroupColumns = [
		pivot.groupColumn,
		...(pivot.additionalGroupColumns ?? []),
	]
	function appendGroups(groups: Map<string, Group>, prefix: Array<string>) {
		const column = rowGroupColumns[prefix.length]!
		const numeric = Boolean(pivot.rowNumberGroups?.[column])
		const dateGroup = pivot.rowDateGroups?.[column]
		const entries = Array.from(groups, ([label, group]) => ({
			label,
			group,
			values: group.aggregate ? metrics(group.aggregate.buckets) : undefined,
		})).sort((a, b) => {
			const comparison = rowByValue
				? compareValues(
						a.values?.[rowSortIndex],
						b.values?.[rowSortIndex],
						rowDirection,
					)
				: 0
			return (
				comparison ||
				comparePivotLabels(a.label, b.label, numeric, dateGroup) *
					(rowByValue ? 1 : rowDirection)
			)
		})
		for (const { label, group, values } of entries) {
			const labels = [...prefix, label]
			if (group.children.size) appendGroups(group.children, labels)
			if (group.aggregate && (!group.children.size || pivot.showSubtotals))
				rows.push({
					key: JSON.stringify(labels),
					labels,
					values: values!,
					...(hasColumnGroups && { columns: splitMetrics(group.aggregate) }),
					...(group.children.size && { subtotal: true }),
				})
		}
	}
	appendGroups(groups, [])
	const columns = Array.from(columnLabels, ([key, labels]) => ({ key, labels }))
	const columnTotals = splitMetrics(total)
	columns.sort((a, b) => {
		if (columnByValue) {
			const comparison = compareValues(
				columnTotals.get(a.key)?.[columnSortIndex],
				columnTotals.get(b.key)?.[columnSortIndex],
				columnDirection,
			)
			if (comparison) return comparison
		}
		for (const [index, label] of a.labels.entries()) {
			const comparison = comparePivotLabels(
				label,
				b.labels[index]!,
				Boolean(pivot.columnNumberGroups?.[columnGroups[index]!]),
				pivot.columnDateGroups?.[columnGroups[index]!],
			)
			if (comparison) return comparison * (columnByValue ? 1 : columnDirection)
		}
		return 0
	})
	let visibleRows = rows
	if (pivot.rowLimit !== undefined) {
		const visibleAncestors = new Set<string>()
		let visibleCount = 0
		visibleRows = rows.filter((row) => {
			if (row.subtotal) return visibleAncestors.has(row.key)
			if (visibleCount >= pivot.rowLimit!) return false
			visibleCount++
			for (let depth = 1; depth < row.labels.length; depth++)
				visibleAncestors.add(JSON.stringify(row.labels.slice(0, depth)))
			return true
		})
	}
	return {
		rows: visibleRows,
		totals: metrics(total.buckets),
		...(hasColumnGroups && {
			columns:
				pivot.columnLimit === undefined
					? columns
					: columns.slice(0, pivot.columnLimit),
			columnTotals,
		}),
	}
}

export function uniqueWorkbookSheetName(
	base: string,
	taken: ReadonlySet<string>,
) {
	let name = base
	for (let number = 2; taken.has(name.toLowerCase()); number++) {
		const suffix = ' ' + number
		name = base.slice(0, 100 - suffix.length) + suffix
	}
	return name
}

function rewriteConditionalFormulas(
	rules: Array<WorkbookConditionalFormat> | undefined,
	rewrite: (input: string) => string,
) {
	return rules?.map((rule) => {
		if (rule.kind !== 'formula') return rule
		const value = rewrite(rule.value)
		return value === rule.value ? rule : { ...rule, value }
	})
}

function rewriteFilterViewFormulas(
	views: Array<WorkbookFilterView> | undefined,
	rewrite: (input: string) => string,
) {
	return views?.map((view) => ({
		...view,
		conditions: Object.fromEntries(
			Object.entries(view.conditions).map(([column, condition]) => [
				column,
				condition.mode === 'customFormula'
					? { ...condition, query: rewrite(condition.query) }
					: condition,
			]),
		),
	}))
}

export function renameWorkbookSheet(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	proposedName: string,
	rewriteReferences: Awaited<
		ReturnType<typeof loadWorkbookSheetReferenceRewriter>
	>,
) {
	const parsed = workbookSheetNameSchema.safeParse(proposedName)
	if (!parsed.success)
		throw new Error('Enter a sheet name between 1 and 100 characters.')
	const name = parsed.data
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	if (sheet.name === name) return false
	if (
		workbook.sheets.some(
			(item) =>
				item.id !== sheetId && item.name.toLowerCase() === name.toLowerCase(),
		)
	)
		throw new Error('A sheet already uses that name.')
	const renamed = new Map([[sheet.name.toLowerCase(), name]])
	sheet.name = name
	for (const item of workbook.sheets) {
		item.conditionalFormats = rewriteConditionalFormulas(
			item.conditionalFormats,
			(input) => rewriteReferences(input, renamed),
		)
		item.filterViews = rewriteFilterViewFormulas(item.filterViews, (input) =>
			rewriteReferences(input, renamed),
		)
		for (const [key, cell] of Object.entries(item.cells)) {
			if (cell.format === 'text' || !cell.input.startsWith('=')) continue
			const input = rewriteReferences(cell.input, renamed)
			if (input !== cell.input) item.cells[key] = { ...cell, input }
		}
	}
	if (new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
		throw new Error('Renaming this sheet would exceed the workbook size limit.')
	return true
}

export function deleteWorkbookSheet(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	rewriteReferences: Awaited<
		ReturnType<typeof loadWorkbookSheetReferenceRewriter>
	>,
) {
	const sheet = workbook.sheets.find(({ id }) => id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const remaining = workbook.sheets.filter(({ id }) => id !== sheetId)
	if (!remaining.some((item) => !item.hidden))
		throw new Error('Leave at least one visible sheet in the workbook.')
	const deleted = new Map([[sheet.name.toLowerCase(), null]])
	workbook.sheets = remaining.map((item) => {
		const cells = { ...item.cells }
		for (const [key, cell] of Object.entries(cells)) {
			if (cell.format === 'text' || !cell.input.startsWith('=')) continue
			const input = rewriteReferences(cell.input, deleted)
			if (input !== cell.input) cells[key] = { ...cell, input }
		}
		return {
			...item,
			cells,
			filterViews: rewriteFilterViewFormulas(item.filterViews, (input) =>
				rewriteReferences(input, deleted),
			),
			conditionalFormats: rewriteConditionalFormulas(
				item.conditionalFormats,
				(input) => rewriteReferences(input, deleted),
			),
		}
	})
	const ranges = workbook.namedRanges?.filter(
		(range) => range.sheetId !== sheetId,
	)
	workbook.namedRanges = ranges?.length ? ranges : undefined
}

const workbookSheetMoveSchema = z.object({
	sheet_id: lineId,
	anchor_sheet_id: lineId,
	position: z.enum(['before', 'after']),
})
export type WorkbookSheetMove = z.infer<typeof workbookSheetMoveSchema>

export function workbookSheetMoveIndexes(
	order: ReadonlyArray<string>,
	move: WorkbookSheetMove,
) {
	const from = order.indexOf(move.sheet_id)
	const anchor = order.indexOf(move.anchor_sheet_id)
	if (from < 0 || anchor < 0)
		throw new Error('This sheet is no longer available.')
	if (from === anchor) return { from, to: from }
	const to = anchor + Number(move.position === 'after') - Number(from < anchor)
	return { from, to }
}

export function moveWorkbookSheet(
	workbook: WorkspaceWorkbook,
	move: WorkbookSheetMove,
) {
	const { from, to } = workbookSheetMoveIndexes(
		workbook.sheets.map(({ id }) => id),
		move,
	)
	if (from === to) return false
	const [sheet] = workbook.sheets.splice(from, 1)
	workbook.sheets.splice(to, 0, sheet!)
	return true
}

export function setWorkbookSheetTabColor(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	color: string | null,
) {
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const next = color === null ? undefined : workbookColorSchema.parse(color)
	if (sheet.tabColor === next) return false
	const previous = sheet.tabColor
	sheet.tabColor = next
	if (
		next &&
		new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
	) {
		sheet.tabColor = previous
		throw new Error(
			'Setting this tab color would exceed the workbook size limit.',
		)
	}
	return true
}

export function setWorkbookSheetHidden(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	hidden: boolean,
) {
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet) throw new Error('This sheet is no longer available.')
	if (Boolean(sheet.hidden) === hidden) return false
	if (
		hidden &&
		!workbook.sheets.some((item) => item.id !== sheetId && !item.hidden)
	)
		throw new Error('Keep at least one sheet visible.')
	sheet.hidden = hidden || undefined
	if (
		hidden &&
		new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
	)
		throw new Error('Hiding this sheet would exceed the workbook size limit.')
	return true
}

const workbookColumnResizeSchema = z.object({
	sheet_id: lineId,
	column_id: lineId,
	width: columnWidthSchema.nullable(),
})
export type WorkbookColumnResize = z.infer<typeof workbookColumnResizeSchema>

const workbookRowResizeSchema = z.object({
	sheet_id: lineId,
	row_id: lineId,
	height: rowHeightSchema.nullable(),
})
export type WorkbookRowResize = z.infer<typeof workbookRowResizeSchema>

function setWorkbookLineSize(
	workbook: WorkspaceWorkbook,
	sheetId: string,
	axis: 'row' | 'column',
	id: string,
	size: number | undefined,
) {
	const sheet = workbook.sheets.find((item) => item.id === sheetId)
	if (!sheet?.[axis === 'row' ? 'rows' : 'columns'].includes(id))
		throw new Error('This ' + axis + ' is no longer available.')
	const property = axis === 'row' ? 'rowHeights' : 'columnWidths'
	if (sheet[property]?.[id] === size) return false
	const sizes = { ...sheet[property] }
	if (size === undefined) delete sizes[id]
	else sizes[id] = size
	sheet[property] = Object.keys(sizes).length ? sizes : undefined
	if (new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
		throw new Error(
			'Resizing this ' + axis + ' would exceed the workbook size limit.',
		)
	return true
}

export function resizeWorkbookColumn(
	workbook: WorkspaceWorkbook,
	change: WorkbookColumnResize,
) {
	return setWorkbookLineSize(
		workbook,
		change.sheet_id,
		'column',
		change.column_id,
		change.width === null ? undefined : columnWidthSchema.parse(change.width),
	)
}

export function resizeWorkbookRow(
	workbook: WorkspaceWorkbook,
	change: WorkbookRowResize,
) {
	return setWorkbookLineSize(
		workbook,
		change.sheet_id,
		'row',
		change.row_id,
		change.height === null ? undefined : rowHeightSchema.parse(change.height),
	)
}

const workbookFreezeSchema = z.object({
	sheet_id: lineId,
	axis: z.enum(['row', 'column']),
	count: z.number().int().min(0).max(1000),
})

export function setWorkbookFreeze(
	workbook: WorkspaceWorkbook,
	change: z.infer<typeof workbookFreezeSchema>,
) {
	const sheet = workbook.sheets.find((item) => item.id === change.sheet_id)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const rows = change.axis === 'row'
	if (
		change.count >= (rows ? sheet.rows.length : sheet.columns.length) &&
		change.count > 0
	)
		throw new Error('Leave at least one row or column unfrozen.')
	sheet[rows ? 'frozenRow' : 'frozenColumn'] =
		change.count === 0 ? undefined : change.count === 1 ? true : change.count
}

const workbookFilterViewChangeSchema = z.object({
	sheet_id: lineId,
	view_id: lineId,
	view: workbookFilterViewSchema.nullable(),
})
export function setWorkbookFilterView(
	workbook: WorkspaceWorkbook,
	change: z.infer<typeof workbookFilterViewChangeSchema>,
) {
	const sheet = workbook.sheets.find(({ id }) => id === change.sheet_id)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const view = change.view
	const views = (sheet.filterViews ?? []).filter(
		({ id }) => id !== change.view_id,
	)
	if (view) {
		const top = sheet.rows.indexOf(view.firstRow)
		const bottom = sheet.rows.indexOf(view.lastRow)
		const left = sheet.columns.indexOf(view.firstColumn)
		const right = sheet.columns.indexOf(view.lastColumn)
		if (
			view.id !== change.view_id ||
			top < 0 ||
			left < 0 ||
			bottom < top ||
			right < left ||
			Object.keys(view.conditions).some((column) => {
				const index = sheet.columns.indexOf(column)
				return index < left || index > right
			})
		)
			throw new Error('The filter view range is no longer available.')
		views.push(workbookFilterViewSchema.parse(view))
	}
	sheet.filterViews = views.length ? views : undefined
	if (
		views.length > 50 ||
		new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
	)
		throw new Error(
			'Saving this filter view would exceed the workbook size limit.',
		)
}

export function workbookLineGroups(
	sheet: WorkspaceWorkbook['sheets'][number],
	axis: WorkbookLineGroup['axis'],
) {
	const lines = axis === 'row' ? sheet.rows : sheet.columns
	return (sheet.lineGroups ?? [])
		.flatMap((group) => {
			if (group.axis !== axis) return []
			const start = lines.indexOf(group.first)
			const end = lines.indexOf(group.last)
			return start >= 0 && end >= start ? [{ group, start, end }] : []
		})
		.sort(
			(a, b) =>
				a.start - b.start ||
				b.end - a.end ||
				a.group.id.localeCompare(b.group.id),
		)
}

export function workbookHiddenLineIndexes(
	sheet: WorkspaceWorkbook['sheets'][number],
	axis: WorkbookLineGroup['axis'],
) {
	const rows = axis === 'row'
	const lines = rows ? sheet.rows : sheet.columns
	const hidden = new Set<number>()
	for (const id of (rows ? sheet.hiddenRows : sheet.hiddenColumns) ?? []) {
		const index = lines.indexOf(id)
		if (index >= 0) hidden.add(index)
	}
	for (const { group, start, end } of workbookLineGroups(sheet, axis)) {
		if (!group.collapsed) continue
		for (let index = start; index <= end; index++) hidden.add(index)
	}
	return hidden
}

const workbookLineGroupChangeSchema = z.object({
	sheet_id: lineId,
	group_id: lineId,
	group: workbookLineGroupSchema.nullable(),
})
export type WorkbookLineGroupChange = z.infer<
	typeof workbookLineGroupChangeSchema
>

export function setWorkbookLineGroup(
	workbook: WorkspaceWorkbook,
	change: WorkbookLineGroupChange,
) {
	const sheet = workbook.sheets.find(({ id }) => id === change.sheet_id)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const groups = (sheet.lineGroups ?? []).filter(
		({ id }) => id !== change.group_id,
	)
	const group = change.group
		? workbookLineGroupSchema.parse(change.group)
		: null
	if (group) {
		const lines = group.axis === 'row' ? sheet.rows : sheet.columns
		const start = lines.indexOf(group.first)
		const end = lines.indexOf(group.last)
		if (group.id !== change.group_id || start < 0 || end < start)
			throw new Error('Choose an available range of rows or columns to group.')
		if (
			workbookLineGroups({ ...sheet, lineGroups: groups }, group.axis).some(
				(existing) => {
					if (end < existing.start || start > existing.end) return false
					if (start === existing.start && end === existing.end) return true
					return !(
						(start >= existing.start && end <= existing.end) ||
						(start <= existing.start && end >= existing.end)
					)
				},
			)
		)
			throw new Error(
				'Groups may nest, but cannot duplicate or cross another group.',
			)
		groups.push(group)
		if (
			group.collapsed &&
			workbookHiddenLineIndexes({ ...sheet, lineGroups: groups }, group.axis)
				.size >= lines.length
		)
			throw new Error(
				group.axis === 'row'
					? 'Leave at least one row visible.'
					: 'Leave at least one column visible.',
			)
	}
	sheet.lineGroups = groups.length ? groups : undefined
	if (
		groups.length > 100 ||
		new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
	)
		throw new Error('Saving this group would exceed the workbook size limit.')
}

const workbookLineVisibilitySchema = z.object({
	sheet_id: lineId,
	axis: z.enum(['row', 'column']),
	ids: z.array(lineId).min(1).max(1000),
	hidden: z.boolean(),
})
export type WorkbookLineVisibility = z.infer<
	typeof workbookLineVisibilitySchema
>
export function setWorkbookLineVisibility(
	workbook: WorkspaceWorkbook,
	change: WorkbookLineVisibility,
) {
	const sheet = workbook.sheets.find(({ id }) => id === change.sheet_id)
	const rows = change.axis === 'row'
	const ids = rows ? sheet?.rows : sheet?.columns
	if (!sheet || !ids || change.ids.some((id) => !ids.includes(id)))
		throw new Error('Some of these rows or columns are no longer available.')
	const property = rows ? 'hiddenRows' : 'hiddenColumns'
	const hidden = new Set(sheet[property])
	for (const id of change.ids) {
		if (change.hidden) hidden.add(id)
		else hidden.delete(id)
	}
	const next = ids.filter((id) => hidden.has(id))
	if (
		workbookHiddenLineIndexes({ ...sheet, [property]: next }, change.axis)
			.size >= ids.length
	)
		throw new Error(
			rows
				? 'Leave at least one row visible.'
				: 'Leave at least one column visible.',
		)
	sheet[property] = next.length ? next : undefined
	if (new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536)
		throw new Error('Saving visibility would exceed the workbook size limit.')
}

export function resolveWorkbookMerges(
	sheet: WorkspaceWorkbook['sheets'][number],
) {
	const cells = new Map<
		string,
		{
			top: number
			bottom: number
			left: number
			right: number
			merge: WorkbookMerge
		}
	>()
	for (const merge of (sheet.merges ?? [])
		.slice()
		.sort((a, b) => a.id.localeCompare(b.id))) {
		const top = sheet.rows.indexOf(merge.firstRow)
		const bottom = sheet.rows.indexOf(merge.lastRow)
		const left = sheet.columns.indexOf(merge.firstColumn)
		const right = sheet.columns.indexOf(merge.lastColumn)
		if (
			top < 0 ||
			left < 0 ||
			bottom < top ||
			right < left ||
			(top === bottom && left === right)
		)
			continue
		const keys: Array<string> = []
		let valid = true
		for (let row = top; row <= bottom && valid; row++)
			for (let column = left; column <= right; column++) {
				const key = sheet.rows[row] + ':' + sheet.columns[column]
				const cell = sheet.cells[key]
				if (
					cells.has(key) ||
					(keys.length > 0 &&
						(cell?.input || cell?.checkbox || cell?.note || cell?.link))
				) {
					valid = false
					break
				}
				keys.push(key)
			}
		if (valid) {
			const resolved = { top, bottom, left, right, merge }
			for (const key of keys) cells.set(key, resolved)
		}
	}
	return cells
}

export function assertWorkbookMergeUpdates(
	sheet: WorkspaceWorkbook['sheets'][number],
	updates: Array<
		Pick<WorkbookCellUpdate, 'key' | 'input' | 'note' | 'link' | 'checkbox'>
	>,
) {
	if (
		!sheet.merges?.length ||
		!updates.some(
			(update) => update.input || update.note || update.link || update.checkbox,
		)
	)
		return
	const merges = resolveWorkbookMerges(sheet)
	for (const update of updates) {
		if (!update.input && !update.note && !update.link && !update.checkbox)
			continue
		const merged = merges.get(update.key)
		if (
			merged &&
			update.key !== merged.merge.firstRow + ':' + merged.merge.firstColumn
		)
			throw new Error(
				'Unmerge these cells before adding content inside the merged range.',
			)
	}
}

const workbookMergeChangeSchema = z.object({
	sheet_id: lineId,
	changes: z
		.array(z.object({ id: lineId, merge: workbookMergeSchema.nullable() }))
		.min(1)
		.max(1000),
})
export type WorkbookMergeChange = z.infer<typeof workbookMergeChangeSchema>

export function setWorkbookMerges(
	workbook: WorkspaceWorkbook,
	change: WorkbookMergeChange,
) {
	const sheet = workbook.sheets.find(({ id }) => id === change.sheet_id)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const changed = new Set(change.changes.map(({ id }) => id))
	const merges = (sheet.merges ?? []).filter(({ id }) => !changed.has(id))
	const added = change.changes.flatMap(({ id, merge }) => {
		if (!merge) return []
		if (id !== merge.id) throw new Error('The merge ID does not match.')
		return [workbookMergeSchema.parse(merge)]
	})
	merges.push(...added)
	const resolved = resolveWorkbookMerges({ ...sheet, merges })
	const previous = resolveWorkbookMerges(sheet)
	if (
		changed.size !== change.changes.length ||
		added.some(
			(merge) =>
				resolved.get(merge.firstRow + ':' + merge.firstColumn)?.merge.id !==
				merge.id,
		) ||
		(sheet.merges ?? []).some(
			(merge) =>
				!changed.has(merge.id) &&
				previous.get(merge.firstRow + ':' + merge.firstColumn)?.merge.id ===
					merge.id &&
				resolved.get(merge.firstRow + ':' + merge.firstColumn)?.merge.id !==
					merge.id,
		)
	)
		throw new Error(
			'Choose a range with no overlapping merges or content outside the first cell.',
		)
	sheet.merges = merges.length ? merges : undefined
	if (
		merges.length > 1000 ||
		new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
	)
		throw new Error('Saving these merges would exceed the workbook size limit.')
}

const workbookAppendLinesSchema = z.object({
	sheet_id: lineId,
	axis: z.enum(['rows', 'columns']),
	ids: z.array(lineId).min(1).max(1000),
})

function assertWorkbookLineGrowth(
	workbook: WorkspaceWorkbook,
	sheet: WorkspaceWorkbook['sheets'][number],
) {
	if (
		sheet.rows.length > 1000 ||
		sheet.columns.length > 100 ||
		sheet.rows.length * sheet.columns.length > 10000 ||
		new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
	)
		throw new Error(
			'Adding these rows or columns would exceed the workbook size limit.',
		)
}

export function appendWorkbookLines(
	workbook: WorkspaceWorkbook,
	{ sheet_id, axis, ids }: z.infer<typeof workbookAppendLinesSchema>,
) {
	const sheet = workbook.sheets.find(({ id }) => id === sheet_id)
	if (!sheet) throw new Error('This sheet is no longer available.')
	const next = [...sheet[axis], ...ids]
	if (new Set(next).size !== next.length)
		throw new Error('Use a new ID for every row or column you add.')
	const updated = { ...sheet, [axis]: next }
	assertWorkbookLineGrowth(
		{
			...workbook,
			sheets: workbook.sheets.map((item) => (item === sheet ? updated : item)),
		},
		updated,
	)
	sheet[axis] = next
}

const workbookInsertLinesSchema = workbookAppendLinesSchema.extend({
	before_id: lineId,
})

export function insertWorkbookLines(
	workbook: WorkspaceWorkbook,
	{ sheet_id, axis, ids, before_id }: z.infer<typeof workbookInsertLinesSchema>,
	rewrite: Awaited<ReturnType<typeof loadWorkbookLineInsertionRewriter>>,
) {
	const target = workbook.sheets.find(({ id }) => id === sheet_id)
	if (!target) throw new Error('This sheet is no longer available.')
	const index = target[axis].indexOf(before_id)
	if (index < 0) throw new Error('The insertion point is no longer available.')
	const lines = [
		...target[axis].slice(0, index),
		...ids,
		...target[axis].slice(index),
	]
	if (new Set(lines).size !== lines.length)
		throw new Error('Use a new ID for every row or column you add.')
	const updated = { ...target, [axis]: lines }
	const frozen = axis === 'rows' ? 'frozenRow' : 'frozenColumn'
	if (index < Number(target[frozen] ?? 0))
		updated[frozen] = Number(target[frozen]) + ids.length
	const next = {
		...workbook,
		sheets: workbook.sheets.map((sheet) => {
			const cells = { ...sheet.cells }
			for (const [key, cell] of Object.entries(cells)) {
				if (cell.format === 'text' || !cell.input.startsWith('=')) continue
				const input = rewrite(
					cell.input,
					sheet.name,
					target.name,
					axis,
					index,
					ids.length,
				)
				if (input !== cell.input) cells[key] = { ...cell, input }
			}
			const destination = sheet === target ? updated : sheet
			return {
				...destination,
				cells,
				filterViews: rewriteFilterViewFormulas(
					destination.filterViews,
					(input) =>
						rewrite(input, sheet.name, target.name, axis, index, ids.length),
				),
				conditionalFormats: rewriteConditionalFormulas(
					destination.conditionalFormats,
					(input) =>
						rewrite(input, sheet.name, target.name, axis, index, ids.length),
				),
			}
		}),
	}
	assertWorkbookLineGrowth(next, updated)
	workbook.sheets = next.sheets
}

const workbookDeleteLinesSchema = workbookAppendLinesSchema
export type WorkbookDeleteLines = z.infer<typeof workbookDeleteLinesSchema>

export function deleteWorkbookLines(
	workbook: WorkspaceWorkbook,
	{ sheet_id, axis, ids }: WorkbookDeleteLines,
	rewrite: Awaited<ReturnType<typeof loadWorkbookLineReferenceRewriter>>,
) {
	const target = workbook.sheets.find(({ id }) => id === sheet_id)
	if (!target) throw new Error('This sheet is no longer available.')
	const rows = axis === 'rows'
	const original = target[axis]
	const removed = new Set(ids)
	const deleted = new Set(ids.map((id) => original.indexOf(id)))
	if (deleted.has(-1))
		throw new Error('A selected row or column no longer exists.')
	const remaining = original.filter((id) => !removed.has(id))
	if (!remaining.length)
		throw new Error('Leave at least one row and one column.')
	const indexes = new Map(original.map((id, index) => [id, index]))
	const updated = { ...target, [axis]: remaining }
	const start = rows ? 'firstRow' : 'firstColumn'
	const end = rows ? 'lastRow' : 'lastColumn'

	function bounds(first: string, last: string) {
		const a = indexes.get(first)
		const b = indexes.get(last)
		if (a === undefined || b === undefined) return
		const survivors = original.slice(a, b + 1).filter((id) => !removed.has(id))
		return survivors.length
			? ([survivors[0]!, survivors.at(-1)!] as const)
			: undefined
	}
	function shrink<
		T extends Record<
			'firstRow' | 'lastRow' | 'firstColumn' | 'lastColumn',
			string
		>,
	>(item: T): T | undefined {
		const next = bounds(item[start], item[end])
		return next ? { ...item, [start]: next[0], [end]: next[1] } : undefined
	}
	function shrinkRanges<
		T extends Record<
			'firstRow' | 'lastRow' | 'firstColumn' | 'lastColumn',
			string
		>,
	>(items: Array<T> | undefined) {
		return items?.flatMap((item) => shrink(item) ?? [])
	}
	function filterRecord<T>(record: Record<string, T> | undefined) {
		if (!record) return undefined
		const filtered = Object.fromEntries(
			Object.entries(record).filter(([id]) => !removed.has(id)),
		)
		return Object.keys(filtered).length ? filtered : undefined
	}
	const frozen = rows ? 'frozenRow' : 'frozenColumn'
	const frozenCount = Math.min(
		remaining.length - 1,
		original
			.slice(0, Number(target[frozen] ?? 0))
			.filter((id) => !removed.has(id)).length,
	)
	updated[frozen] =
		frozenCount > 1 ? frozenCount : frozenCount === 1 ? true : undefined
	const hidden = rows ? 'hiddenRows' : 'hiddenColumns'
	const hiddenIds = target[hidden]?.filter((id) => !removed.has(id))
	updated[hidden] = hiddenIds?.length ? hiddenIds : undefined
	if (rows) updated.rowHeights = filterRecord(target.rowHeights)
	else updated.columnWidths = filterRecord(target.columnWidths)
	updated.lineGroups = target.lineGroups?.flatMap((group) => {
		if (group.axis !== (rows ? 'row' : 'column')) return [group]
		const next = bounds(group.first, group.last)
		return next && next[0] !== next[1]
			? [{ ...group, first: next[0], last: next[1] }]
			: []
	})
	if (
		workbookHiddenLineIndexes(updated, rows ? 'row' : 'column').size >=
		remaining.length
	)
		throw new Error('Leave at least one row and column visible.')
	updated.merges = shrinkRanges(target.merges)?.filter(
		(merge) =>
			merge.firstRow !== merge.lastRow ||
			merge.firstColumn !== merge.lastColumn,
	)
	function shrinkBaseline(baseline: WorkbookChart['scorecardBaseline']) {
		if (!baseline) return undefined
		const { row, column, lastRow = row, lastColumn = column } = baseline
		const range = bounds(rows ? row : column, rows ? lastRow : lastColumn)
		if (!range) return undefined
		return rows
			? { ...baseline, row: range[0], lastRow: range[1] }
			: { ...baseline, column: range[0], lastColumn: range[1] }
	}
	updated.charts = shrinkRanges(target.charts)?.map((chart) => ({
		...chart,
		waterfallSubtotals: chart.waterfallSubtotals?.filter(
			(subtotal) => !removed.has(rows ? subtotal.row : subtotal.column),
		),
		scorecardBaseline: shrinkBaseline(chart.scorecardBaseline),
		placement:
			chart.placement &&
			removed.has(rows ? chart.placement.row : chart.placement.column)
				? undefined
				: chart.placement,
		markColors: filterRecord(chart.markColors),
		lineSeries:
			Boolean(chart.transpose) === rows
				? chart.lineSeries?.filter((id) => !removed.has(id))
				: chart.lineSeries,
	}))
	updated.conditionalFormats = shrinkRanges(target.conditionalFormats)
	updated.dropdowns = shrinkRanges(target.dropdowns)
	updated.filterViews = shrinkRanges(target.filterViews)?.map((view) =>
		rows ? view : { ...view, conditions: filterRecord(view.conditions) ?? {} },
	)
	updated.pivots = shrinkRanges(target.pivots)?.flatMap((pivot) => {
		if (rows) return [pivot]
		if (removed.has(pivot.groupColumn) || removed.has(pivot.valueColumn))
			return []
		const groups = pivot.additionalGroupColumns?.filter(
			(id) => !removed.has(id),
		)
		const columns = pivot.columnGroupColumns?.filter((id) => !removed.has(id))
		const values = pivot.additionalValues?.filter(
			({ valueColumn }) => !removed.has(valueColumn),
		)
		const filters = pivot.filters?.filter(({ column }) => !removed.has(column))
		return [
			{
				...pivot,
				rowDateGroups: filterRecord(pivot.rowDateGroups),
				columnDateGroups: filterRecord(pivot.columnDateGroups),
				rowHeadings: filterRecord(pivot.rowHeadings),
				rowNumberGroups: filterRecord(pivot.rowNumberGroups),
				columnNumberGroups: filterRecord(pivot.columnNumberGroups),
				additionalGroupColumns: groups?.length ? groups : undefined,
				columnGroupColumns: columns?.length ? columns : undefined,
				additionalValues: values?.length ? values : undefined,
				filters: filters?.length ? filters : undefined,
			},
		]
	})
	const next = {
		...workbook,
		namedRanges: workbook.namedRanges?.flatMap((range) =>
			range.sheetId === sheet_id ? (shrink(range) ?? []) : range,
		),
		sheets: workbook.sheets.map((sheet) => {
			const cells: typeof sheet.cells = {}
			for (const [key, cell] of Object.entries(sheet.cells)) {
				if (sheet === target && removed.has(key.split(':')[rows ? 0 : 1]!))
					continue
				const input =
					cell.format !== 'text' && cell.input.startsWith('=')
						? rewrite(cell.input, sheet.name, target.name, axis, { deleted })
						: cell.input
				cells[key] = input === cell.input ? cell : { ...cell, input }
			}
			const destination = sheet === target ? updated : sheet
			return {
				...destination,
				cells,
				dropdowns: destination.dropdowns?.map((rule) => {
					if (rule.source?.sheetId !== sheet_id) return rule
					const source = shrink(rule.source)
					return source ? { ...rule, source } : rule
				}),
				filterViews: rewriteFilterViewFormulas(
					destination.filterViews,
					(input) => rewrite(input, sheet.name, target.name, axis, { deleted }),
				),
				conditionalFormats: rewriteConditionalFormulas(
					destination.conditionalFormats,
					(input) => rewrite(input, sheet.name, target.name, axis, { deleted }),
				),
			}
		}),
	}
	if (new TextEncoder().encode(JSON.stringify(next)).byteLength > 65536)
		throw new Error(
			'Deleting these rows or columns would exceed the workbook size limit.',
		)
	workbook.sheets = next.sheets
	workbook.namedRanges = next.namedRanges
}

const workbookSeparatorSchema = z
	.string()
	.refine(
		(separator) => [...separator].length === 1 && !/["\r\n]/.test(separator),
		'Provide one separator character.',
	)

const workbookImportTextFields = {
	text: z.string().min(1).max(65536),
	delimiter: z.enum(['auto', 'comma', 'tab', 'semicolon']).optional(),
	custom_separator: workbookSeparatorSchema.optional(),
	plain_text: z.boolean().optional(),
}

const workbookRangeEndpointsSchema = z.object({
	sheet_id: lineId,
	first_row_id: lineId,
	last_row_id: lineId,
	first_column_id: lineId,
	last_column_id: lineId,
})

const workbookReplaceOptionsSchema = z.object({
	query: z.string().min(1).max(4096),
	replacement: z.string().max(65536),
	regex: z.boolean().default(false),
	match_case: z.boolean().default(false),
	match_entire_cell: z.boolean().default(false),
	include_formulas: z.boolean().default(false),
})

const workbookReplaceSchema = z.union([
	workbookRangeEndpointsSchema
		.extend({
			...workbookReplaceOptionsSchema.shape,
			scope: z.literal('range').optional(),
		})
		.strict(),
	workbookReplaceOptionsSchema
		.extend({
			scope: z.literal('sheet'),
			sheet_id: lineId,
		})
		.strict(),
	workbookReplaceOptionsSchema
		.extend({ scope: z.literal('workbook') })
		.strict(),
])

const workbookPivotOutputSchema = z.object({
	sheet_id: lineId,
	pivot_id: lineId,
	name: workbookSheetNameSchema.optional(),
})

export const workbookPatchSchema = z
	.object({
		file_id: lineId,
		write_id: lineId,
		base_revision_id: lineId,
		cells: z
			.array(
				z.object({
					sheet_id: lineId,
					row_id: lineId,
					column_id: lineId,
					input: z.string().max(65536).optional(),
					format: cell.shape.format.nullable(),
					numberFormatCode: workbookNumberFormatCode.nullable().optional(),
					alignment: cellAlignment.nullable().optional(),
					verticalAlignment: cellVerticalAlignment.nullable().optional(),
					fontSize: workbookFontSizeSchema.nullable().optional(),
					fontFamily: workbookFontFamilySchema.nullable().optional(),
					wrap: z.boolean().optional(),
					overflow: z.boolean().optional(),
					rotation: workbookTextRotationSchema.nullable().optional(),
					textColor: workbookColorSchema.nullable().optional(),
					fillColor: workbookColorSchema.nullable().optional(),
					borders: cellBorders.nullable().optional(),
					note: cellNote.nullable().optional(),
					link: workbookLinkSchema.nullable().optional(),
					bold: z.boolean().optional(),
					italic: z.boolean().optional(),
					underline: z.boolean().optional(),
					strikethrough: z.boolean().optional(),
					checkbox: z.boolean().optional(),
				}),
			)
			.min(1)
			.max(256)
			.optional(),
		randomize_range: workbookRangeEndpointsSchema.optional(),
		replace_text: workbookReplaceSchema.optional(),
		trim_whitespace: workbookRangeEndpointsSchema.optional(),
		clear_formatting: workbookRangeEndpointsSchema.optional(),
		remove_duplicates: workbookRangeEndpointsSchema
			.extend({
				columns: z.array(lineId).min(1).max(256),
				header: z.boolean().default(false),
			})
			.optional(),
		sort_range: workbookRangeEndpointsSchema
			.extend({
				rules: z
					.array(
						z.object({
							column: lineId,
							direction: z.enum(['ascending', 'descending']),
						}),
					)
					.min(1)
					.max(100),
				header: z.boolean().default(false),
			})
			.optional(),
		split_text: workbookRangeEndpointsSchema
			.extend({
				separator: workbookSeparatorSchema.optional(),
			})
			.optional(),
		fill_range: workbookRangeEndpointsSchema
			.extend({
				direction: workbookFillDirectionSchema,
			})
			.optional(),
		add_sheet: z
			.object({
				name: workbookSheetNameSchema.optional(),
				after_sheet_id: lineId.optional(),
			})
			.strict()
			.optional(),
		pivot_snapshot: workbookPivotOutputSchema.optional(),
		pivot_details: workbookPivotOutputSchema
			.extend({
				row_labels: z.array(z.string().max(65536)).max(100).optional(),
				column_labels: z.array(z.string().max(65536)).max(100).optional(),
			})
			.optional(),
		duplicate_sheet: z
			.object({
				sheet_id: lineId,
				name: workbookSheetNameSchema.optional(),
			})
			.optional(),
		copy_sheet_from: z
			.object({
				file_id: lineId,
				revision_id: lineId,
				sheet_id: lineId,
			})
			.strict()
			.optional(),
		move_sheet: workbookSheetMoveSchema.optional(),
		append_lines: workbookAppendLinesSchema.optional(),
		insert_lines: workbookInsertLinesSchema.optional(),
		delete_lines: workbookDeleteLinesSchema.optional(),
		import_data: z
			.discriminatedUnion('placement', [
				z.object({
					...workbookImportTextFields,
					placement: z.literal('new-sheet'),
					sheet_name: workbookSheetNameSchema,
				}),
				z.object({
					...workbookImportTextFields,
					placement: z.enum(['cell', 'append', 'replace']),
					sheet_id: lineId,
					row_id: lineId.optional(),
					column_id: lineId.optional(),
				}),
			])
			.optional(),
		resize_column: workbookColumnResizeSchema.optional(),
		resize_row: workbookRowResizeSchema.optional(),
		freeze: workbookFreezeSchema.optional(),
		filter_view: workbookFilterViewChangeSchema.optional(),
		named_range: workbookNamedRangeChangeSchema.optional(),
		chart: workbookChartChangeSchema.optional(),
		pivot: workbookPivotChangeSchema.optional(),
		conditional_format: workbookConditionalFormatChangeSchema.optional(),
		dropdown: workbookDropdownChangeSchema.optional(),
		line_visibility: workbookLineVisibilitySchema.optional(),
		line_group: workbookLineGroupChangeSchema.optional(),
		merge_cells: workbookMergeChangeSchema.optional(),
		sheet_tab_color: z
			.object({ sheet_id: lineId, color: workbookColorSchema.nullable() })
			.optional(),
		sheet_visibility: z
			.object({ sheet_id: lineId, hidden: z.boolean() })
			.optional(),
		sheet_gridlines: z
			.object({ sheet_id: lineId, visible: z.boolean() })
			.optional(),
		delete_sheet: z.object({ sheet_id: lineId }).optional(),
		rename_sheet: z
			.object({ sheet_id: lineId, name: workbookSheetNameSchema })
			.optional(),
	})
	.refine(
		(patch) =>
			Boolean(
				patch.cells?.length ||
				patch.rename_sheet ||
				patch.delete_sheet ||
				patch.move_sheet ||
				patch.duplicate_sheet ||
				patch.copy_sheet_from ||
				patch.pivot_snapshot ||
				patch.pivot_details ||
				patch.add_sheet ||
				patch.randomize_range ||
				patch.trim_whitespace ||
				patch.replace_text ||
				patch.clear_formatting ||
				patch.remove_duplicates ||
				patch.sort_range ||
				patch.split_text ||
				patch.fill_range ||
				patch.append_lines ||
				patch.insert_lines ||
				patch.delete_lines ||
				patch.import_data ||
				patch.sheet_visibility ||
				patch.sheet_gridlines ||
				patch.sheet_tab_color ||
				patch.resize_column ||
				patch.resize_row ||
				patch.freeze ||
				patch.filter_view ||
				patch.chart ||
				patch.named_range ||
				patch.pivot ||
				patch.conditional_format ||
				patch.dropdown ||
				patch.line_visibility ||
				patch.line_group ||
				patch.merge_cells,
			),
		{
			message: 'Provide a workbook change.',
		},
	)

export function patchWorkspaceWorkbook(
	content: string,
	changes: NonNullable<z.infer<typeof workbookPatchSchema>['cells']>,
	dropdown?: z.infer<typeof workbookDropdownChangeSchema>,
): string {
	const workbook = readWorkspaceWorkbook(content)
	const sheets = new Map(workbook.sheets.map((sheet) => [sheet.id, sheet]))
	const changedInputs = new Map<string, Set<string>>()
	for (const change of changes) {
		const sheet = sheets.get(change.sheet_id)
		if (
			!sheet ||
			!sheet.rows.includes(change.row_id) ||
			!sheet.columns.includes(change.column_id)
		)
			throw new Error('A workbook cell no longer exists.')
		const key = change.row_id + ':' + change.column_id
		if (change.input !== undefined) {
			const keys = changedInputs.get(sheet.id) ?? new Set<string>()
			keys.add(key)
			changedInputs.set(sheet.id, keys)
		}
		assertWorkbookMergeUpdates(sheet, [{ key, ...change }])
		const next = applyWorkbookCellUpdate(sheet.cells[key], change)
		if (next) sheet.cells[key] = next
		else delete sheet.cells[key]
	}
	if (dropdown) {
		setWorkbookDropdownRule(
			workbook,
			dropdown.sheet_id,
			dropdown.rule_id,
			dropdown.rule,
		)
	}
	for (const [sheetId, keys] of changedInputs) {
		const sheet = sheets.get(sheetId)!
		assertWorkbookDropdownValues(
			workbook,
			sheet,
			[...keys].map((key) => ({
				key,
				input: sheet.cells[key]?.input,
			})),
		)
	}
	return JSON.stringify(workbook)
}
