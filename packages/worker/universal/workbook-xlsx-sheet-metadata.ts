import type JSZip from 'jszip'
import {
	workbookBorderSides,
	workbookFontSizeSchema,
	workbookFontFamilySchema,
	parseWorkbookFilterDate,
	workbookDatePeriods,
	workbookValidationNeedsUpper,
	type WorkbookValidationOperator,
	type WorkbookBorderSide,
	type WorkbookCellAlignment,
	type WorkbookCellVerticalAlignment,
	type WorkbookConditionalFormat,
	type WorkbookScaleBoundTypes,
	type WorkbookTextRotation,
} from './workspace-workbook.ts'

export type XlsxCellLayout = {
	alignment?: WorkbookCellAlignment
	verticalAlignment?: WorkbookCellVerticalAlignment
	fontSize?: number
	fontFamily?: string
	wrap?: true
	rotation?: WorkbookTextRotation
	bold?: true
	italic?: true
	underline?: true
	strikethrough?: true
	textColor?: string
	fillColor?: string
	borders?: Array<WorkbookBorderSide>
}
export type XlsxSparkline = {
	source: string
	target: string
	kind: 'line' | 'column' | 'winloss'
	options: Record<string, string | number | boolean>
}
export type XlsxDropdown = {
	range: string
	formula: string
	validationType?: 'date' | 'decimal' | 'whole' | 'textLength' | 'custom'
	validationOperator?: WorkbookValidationOperator
	upperFormula?: string
	allowInvalid?: true
}
const xlsxNumericOperators = {
	greater: 'greaterThan',
	greaterOrEqual: 'greaterThanOrEqual',
	less: 'lessThan',
	lessOrEqual: 'lessThanOrEqual',
	equal: 'equal',
	notEqual: 'notEqual',
	between: 'between',
	notBetween: 'notBetween',
} as const
const xlsxTextTypes = {
	contains: 'containsText',
	notContains: 'notContainsText',
	startsWith: 'beginsWith',
	endsWith: 'endsWith',
	blank: 'containsBlanks',
	notBlank: 'notContainsBlanks',
} as const
const xlsxDateComparisons = {
	dateIs: '=',
	dateBefore: '<',
	dateAfter: '>',
	dateOnOrBefore: '<=',
	dateOnOrAfter: '>=',
} as const
export function isXlsxCondition(kind: string): kind is XlsxCondition['kind'] {
	return (
		Object.hasOwn(xlsxNumericOperators, kind) ||
		Object.hasOwn(xlsxTextTypes, kind) ||
		Object.hasOwn(xlsxDateComparisons, kind) ||
		kind === 'textEquals' ||
		kind === 'formula' ||
		kind === 'datePeriod' ||
		kind === 'scale'
	)
}
const conditionalFills = {
	green: 'c6efce',
	amber: 'ffeb9c',
	red: 'ffc7ce',
} as const
function conditionalHex(color: WorkbookConditionalFormat['color']) {
	return (
		conditionalFills[color as keyof typeof conditionalFills] ?? color.slice(1)
	).toUpperCase()
}

function conditionalColor(hex: string | undefined) {
	if (!hex) return undefined
	const preset = (
		Object.keys(conditionalFills) as Array<keyof typeof conditionalFills>
	).find((key) => conditionalFills[key] === hex)
	return preset ?? '#' + hex
}

export type XlsxCondition = {
	range: string
	kind:
		| keyof typeof xlsxNumericOperators
		| keyof typeof xlsxTextTypes
		| keyof typeof xlsxDateComparisons
		| 'textEquals'
		| 'formula'
		| 'datePeriod'
		| 'scale'
	value: string
	wildcards?: true
	upper?: string
	upperColor?: WorkbookConditionalFormat['color']
	midpoint?: string
	midpointColor?: WorkbookConditionalFormat['color']
	scaleTypes?: WorkbookScaleBoundTypes
	color: WorkbookConditionalFormat['color']
	hideFill?: true
	textColor?: string
	bold?: true
	italic?: true
	underline?: true
	strikethrough?: true
	priority: number
}

function automaticMidpoint(
	range: string,
	minimum: string,
	maximum: string,
	types?: WorkbookScaleBoundTypes,
) {
	const absoluteRange = range.replace(/([A-Z]+)(\d+)/gi, '$$$1$$$2')
	const low = `MIN(${absoluteRange})`
	const high = `MAX(${absoluteRange})`
	function expression(
		input: string,
		type: 'percent' | 'percentile' | undefined,
		fallback: string,
	) {
		if (!input) return fallback
		if (type === 'percentile')
			return `PERCENTILE(${absoluteRange},${input}/100)`
		if (type === 'percent') return `${low}+(${high}-${low})*${input}/100`
		return input
	}
	return `AVERAGE(${expression(minimum, types?.minimum, low)},${expression(maximum, types?.maximum, high)})`
}

type ResolveXlsxColor = (
	color: ReturnType<typeof attributes>,
) => string | undefined

function readColorScale(
	body: string,
	range: string,
	priority: number,
	resolveColor: ResolveXlsxColor,
): XlsxCondition | undefined {
	const stops = Array.from(
		body.matchAll(/<(?:[\w.-]+:)?cfvo\b[^>]*>/g),
		([tag]) => attributes(tag),
	)
	const colors = Array.from(
		body.matchAll(/<(?:[\w.-]+:)?color\b[^>]*>/g),
		([tag]) => {
			const hex = resolveColor(attributes(tag))?.slice(1)
			const standard = {
				f8696b: 'red',
				ffeb84: 'amber',
				'63be7b': 'green',
			} as const
			return standard[hex as keyof typeof standard] ?? conditionalColor(hex)
		},
	)
	if (
		(stops.length !== 2 && stops.length !== 3) ||
		stops.length !== colors.length ||
		colors.some((color) => !color)
	)
		return
	function relativeType(stop: ReturnType<typeof attributes>) {
		return stop.type === 'percent' || stop.type === 'percentile'
			? stop.type
			: undefined
	}
	const minimumType = relativeType(stops[0]!)
	const maximumType = relativeType(stops.at(-1)!)
	function bound(stop: ReturnType<typeof attributes>, automatic?: string) {
		if (automatic && stop.type === automatic) return ''
		if (
			(stop.type === 'num' || relativeType(stop)) &&
			stop.val?.trim() &&
			Number.isFinite(Number(stop.val))
		)
			return stop.val
	}
	const value = bound(stops[0]!, 'min')
	const upper = bound(stops.at(-1)!, 'max')
	if (value === undefined || upper === undefined) return
	let midpoint: string | undefined
	let midpointType: WorkbookScaleBoundTypes['midpoint']
	if (stops.length === 3) {
		const stop = stops[1]!
		if (
			(stop.type === 'percent' &&
				Number(stop.val) === 50 &&
				!value &&
				!upper) ||
			(stop.type === 'formula' &&
				stop.val?.toUpperCase() ===
					automaticMidpoint(range, value, upper, {
						minimum: minimumType,
						maximum: maximumType,
					}).toUpperCase())
		)
			midpoint = ''
		else {
			midpoint = bound(stop)
			midpointType = relativeType(stop)
		}
		if (midpoint === undefined) return
	}
	return {
		range,
		kind: 'scale',
		value,
		upper,
		midpoint,
		color: colors[0]!,
		upperColor: colors.at(-1)!,
		midpointColor: stops.length === 3 ? colors[1] : undefined,
		scaleTypes:
			minimumType || midpointType || maximumType
				? { minimum: minimumType, midpoint: midpointType, maximum: maximumType }
				: undefined,
		priority,
	}
}

function writeColorScale({
	range,
	value,
	upper,
	color,
	upperColor,
	midpoint,
	midpointColor,
	scaleTypes,
	priority,
}: XlsxCondition) {
	const stop = (type: string, value: string) =>
		`<cfvo type="${type}" val="${xmlText(value)}"/>`
	const middle = midpointColor
		? midpoint
			? stop(scaleTypes?.midpoint ?? 'num', midpoint)
			: value || upper
				? stop(
						'formula',
						automaticMidpoint(range, value, upper ?? '', scaleTypes),
					)
				: stop('percent', '50')
		: ''
	const stops =
		stop(value ? (scaleTypes?.minimum ?? 'num') : 'min', value || '0') +
		middle +
		stop(upper ? (scaleTypes?.maximum ?? 'num') : 'max', upper || '0')
	const colors = [
		color,
		...(midpointColor ? [midpointColor] : []),
		upperColor ?? 'green',
	]
		.map((color) => `<color rgb="FF${conditionalHex(color)}"/>`)
		.join('')
	return `<conditionalFormatting sqref="${range}"><cfRule type="colorScale" priority="${priority}"><colorScale>${stops}${colors}</colorScale></cfRule></conditionalFormatting>`
}

function datePeriodFormula(cell: string, key: string) {
	if (!Object.hasOwn(workbookDatePeriods, key)) return ''
	const period = workbookDatePeriods[key as keyof typeof workbookDatePeriods]
	let lower: string
	let upper: string
	if ('start' in period) {
		lower = period.start === 0 ? 'TODAY()' : `TODAY()+(${period.start})`
		upper = period.end === 0 ? 'TODAY()' : `TODAY()+(${period.end})`
	} else if (period.calendar === 'week') {
		lower = `TODAY()-WEEKDAY(TODAY())+1+(${period.offset * 7})`
		upper = `(${lower})+6`
	} else {
		lower = `EOMONTH(TODAY(),${period.offset - 1})+1`
		upper = `EOMONTH(TODAY(),${period.offset})`
	}
	return `AND(ISNUMBER(${cell}),INT(${cell})>=${lower},INT(${cell})<=${upper})`
}

const xlsxDatePeriods = {
	today: 'today',
	yesterday: 'yesterday',
	tomorrow: 'tomorrow',
	last7Days: 'last7',
	lastWeek: 'lastWeek',
	thisWeek: 'thisWeek',
	nextWeek: 'nextWeek',
	lastMonth: 'lastMonth',
	thisMonth: 'thisMonth',
	nextMonth: 'nextMonth',
} as const

function readConditions(
	xml: string,
	styles: string,
	resolveColor: ResolveXlsxColor,
) {
	const formats = Array.from(
		(
			styles.match(
				/<(?:[\w.-]+:)?dxfs\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?dxfs>/,
			)?.[1] ?? ''
		).matchAll(
			/<(?:[\w.-]+:)?dxf\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?dxf>)/g,
		),
		([dxf]) => dxf,
	)
	const rules: Array<XlsxCondition> = []
	for (const [, tag, body] of xml.matchAll(
		/<((?:[\w.-]+:)?conditionalFormatting\b[^>]*?)>([\s\S]*?)<\/(?:[\w.-]+:)?conditionalFormatting>/g,
	)) {
		const { sqref } = attributes(tag!)
		if (!sqref) continue
		for (const [, ruleTag, ruleBody] of body!.matchAll(
			/<((?:[\w.-]+:)?cfRule\b[^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?cfRule>)/g,
		)) {
			const { type, operator, dxfId, priority, text, timePeriod } = attributes(
				ruleTag!,
			)
			if (type === 'colorScale') {
				for (const range of sqref.trim().split(/\s+/)) {
					const rule = readColorScale(
						ruleBody ?? '',
						range,
						Number(priority) || 1,
						resolveColor,
					)
					if (rule) rules.push(rule)
				}
				continue
			}
			const [formula, upper] = Array.from(
				(ruleBody ?? '').matchAll(
					/<(?:[\w.-]+:)?formula\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?formula>/g,
				),
				([, text]) => readXmlText(text!).trim(),
			)
			let kind: XlsxCondition['kind'] | undefined
			let value = ''
			if (
				type === 'timePeriod' &&
				timePeriod &&
				Object.hasOwn(xlsxDatePeriods, timePeriod)
			) {
				kind = 'datePeriod'
				value = xlsxDatePeriods[timePeriod as keyof typeof xlsxDatePeriods]
			} else if (type === 'expression' && formula) {
				const firstCell = sqref.split(':')[0]?.toUpperCase()
				const period =
					/TODAY\(/i.test(formula) &&
					firstCell &&
					Object.keys(workbookDatePeriods).find(
						(key) =>
							datePeriodFormula(firstCell, key) === formula.toUpperCase(),
					)
				const absoluteDate =
					/^AND\(ISNUMBER\(([A-Z]+\d+)\),INT\(\1\)(<=|>=|=|<|>)DATE\((\d{4}),(\d{1,2}),(\d{1,2})\)\)$/i.exec(
						formula,
					)
				if (period) {
					kind = 'datePeriod'
					value = period
				} else if (
					absoluteDate &&
					absoluteDate[1]?.toUpperCase() === firstCell
				) {
					kind = (
						Object.keys(xlsxDateComparisons) as Array<
							keyof typeof xlsxDateComparisons
						>
					).find((key) => xlsxDateComparisons[key] === absoluteDate[2])
					value = [
						absoluteDate[3],
						absoluteDate[4]?.padStart(2, '0'),
						absoluteDate[5]?.padStart(2, '0'),
					].join('-')
					if (parseWorkbookFilterDate(value) === undefined) continue
				} else {
					kind = 'formula'
					value = '=' + formula
				}
			} else if (
				type === 'cellIs' &&
				operator === 'equal' &&
				/^"(?:[^"]|"")*"$/.test(formula ?? '')
			) {
				kind = 'textEquals'
				value = formula!.slice(1, -1).replaceAll('""', '"')
			} else if (
				type === 'cellIs' &&
				formula &&
				Number.isFinite(Number(formula))
			) {
				kind = (
					Object.keys(xlsxNumericOperators) as Array<
						keyof typeof xlsxNumericOperators
					>
				).find((key) => xlsxNumericOperators[key] === operator)
				value = formula
			} else {
				kind = (
					Object.keys(xlsxTextTypes) as Array<keyof typeof xlsxTextTypes>
				).find((key) => xlsxTextTypes[key] === type)
				value = text ?? ''
			}
			if (!kind || (!value && kind !== 'blank' && kind !== 'notBlank')) continue
			if (
				(kind === 'between' || kind === 'notBetween') &&
				(!upper ||
					!Number.isFinite(Number(upper)) ||
					Number(value) > Number(upper))
			)
				continue
			const format = formats[Number(dxfId)]
			if (!format) continue
			const fill = format.match(
				/<(?:[\w.-]+:)?fill\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?fill>/,
			)?.[1]
			const foreground = fill?.match(/<(?:[\w.-]+:)?fgColor\b[^>]*>/)?.[0]
			const background = fill?.match(/<(?:[\w.-]+:)?bgColor\b[^>]*>/)?.[0]
			const fillColor =
				(foreground && resolveColor(attributes(foreground))) ||
				(background && resolveColor(attributes(background)))
			const color = conditionalColor(fillColor?.slice(1))
			const bold = hasFontMark(format, 'b')
			const italic = hasFontMark(format, 'i')
			const underline = hasFontMark(format, 'u')
			const strikethrough = hasFontMark(format, 'strike')
			const font = format.match(
				/<(?:[\w.-]+:)?font\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?font>/,
			)?.[1]
			const fontColor = font?.match(/<(?:[\w.-]+:)?color\b[^>]*>/)?.[0]
			const textColor = fontColor
				? resolveColor(attributes(fontColor))
				: undefined
			if (
				!color &&
				!bold &&
				!italic &&
				!underline &&
				!strikethrough &&
				!textColor
			)
				continue
			const searchText = formula
				?.match(/\bSEARCH\(\s*"((?:[^"]|"")*)"/i)?.[1]
				?.replaceAll('""', '"')
			const wildcards =
				(kind === 'contains' || kind === 'notContains') &&
				/[~*?]/.test(value) &&
				searchText === value
					? true
					: undefined
			for (const range of sqref.trim().split(/\s+/)) {
				rules.push({
					range,
					kind,
					value,
					wildcards,
					upper,
					color: color ?? 'green',
					hideFill: color ? undefined : true,
					textColor,
					bold,
					italic,
					underline,
					strikethrough,
					priority: Number(priority) || 1,
				})
			}
		}
	}
	return rules.sort((a, b) => a.priority - b.priority)
}

function xmlText(text: string) {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
}

function conditionFormula(
	kind: Exclude<XlsxCondition['kind'], 'scale'>,
	range: string,
	value: string,
	wildcards?: true,
) {
	const cell = range.split(':')[0]!
	const quoted = '"' + value.replaceAll('"', '""') + '"'
	if (kind === 'formula') {
		return { attributes: 'type="expression"', formula: value.slice(1) }
	}
	if (kind === 'datePeriod') {
		const timePeriod = Object.entries(xlsxDatePeriods).find(
			([, period]) => period === value,
		)?.[0]
		return {
			attributes: timePeriod
				? `type="timePeriod" timePeriod="${timePeriod}"`
				: 'type="expression"',
			formula: datePeriodFormula(cell, value),
		}
	}
	if (kind in xlsxDateComparisons) {
		const operator =
			xlsxDateComparisons[kind as keyof typeof xlsxDateComparisons]
		const date = value.split('-').map(Number).join(',')
		return {
			attributes: 'type="expression"',
			formula: `AND(ISNUMBER(${cell}),INT(${cell})${operator}DATE(${date}))`,
		}
	}
	if (kind === 'textEquals')
		return { attributes: 'type="cellIs" operator="equal"', formula: quoted }
	if (kind in xlsxNumericOperators) {
		const operator =
			xlsxNumericOperators[kind as keyof typeof xlsxNumericOperators]
		return {
			attributes: `type="cellIs" operator="${operator}"`,
			formula: value,
		}
	}
	if (kind === 'blank' || kind === 'notBlank') {
		return {
			attributes: `type="${xlsxTextTypes[kind]}"`,
			formula: kind === 'blank' ? `ISBLANK(${cell})` : `NOT(ISBLANK(${cell}))`,
		}
	}
	const textKind = kind as
		| 'contains'
		| 'notContains'
		| 'startsWith'
		| 'endsWith'
	const attributes = `type="${xlsxTextTypes[textKind]}" text="${xmlText(value).replaceAll('"', '&quot;')}"`
	if (textKind === 'startsWith' || textKind === 'endsWith') {
		const trim = textKind === 'startsWith' ? 'LEFT' : 'RIGHT'
		return { attributes, formula: `${trim}(${cell},LEN(${quoted}))=${quoted}` }
	}
	const literal = wildcards ? quoted : quoted.replace(/[~*?]/g, '~$&')
	const contains = `ISNUMBER(SEARCH(${literal},${cell}))`
	return {
		attributes,
		formula: textKind === 'contains' ? contains : `NOT(${contains})`,
	}
}

function readXmlText(text: string) {
	return text.replace(
		/&(quot|apos|lt|gt|amp|#\d{1,7}|#x[\da-f]{1,6});/gi,
		(entity, name: string) => {
			const named = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' }
			if (name in named) return named[name as keyof typeof named]
			if (!name.startsWith('#')) return entity
			const code =
				name[1]?.toLowerCase() === 'x'
					? Number.parseInt(name.slice(2), 16)
					: Number(name.slice(1))
			return code <= 0x10ffff ? String.fromCodePoint(code) : entity
		},
	)
}
const borderSides = ['left', 'right', 'top', 'bottom'] as const
const fontMarks = {
	bold: 'b',
	italic: 'i',
	underline: 'u',
	strikethrough: 'strike',
} as const
const fontMarkEntries = Object.entries(fontMarks) as Array<
	[keyof typeof fontMarks, string]
>
function hasFontMark(font: string, name: string) {
	const tag = font.match(
		new RegExp('<(?:[\\w.-]+:)?' + name + '\\b[^>]*>'),
	)?.[0]
	return tag && !['0', 'false', 'none'].includes(attributes(tag).val ?? '')
		? true
		: undefined
}

const fontsPattern =
	/<(?:[\w.-]+:)?fonts\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?fonts>/
const fontPattern =
	/<(?:[\w.-]+:)?font\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?font>)/g
const fillsPattern =
	/<(?:[\w.-]+:)?fills\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?fills>/
const fillPattern =
	/<(?:[\w.-]+:)?fill\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?fill>)/g
const bordersPattern =
	/<(?:[\w.-]+:)?borders\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?borders>/
const borderPattern =
	/<(?:[\w.-]+:)?border\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?border>)/g
const cellXfsPattern =
	/<(?:[\w.-]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?cellXfs>/
const xfPattern =
	/<(?:[\w.-]+:)?xf\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?xf>)/g

function attributes(tag: string) {
	return Object.fromEntries(
		Array.from(
			tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
			([, name, double, single]) => [
				name!,
				readXmlText(double ?? single ?? ''),
			],
		),
	)
}

function relationships(xml: string, source: string) {
	return Array.from(
		xml.matchAll(/<(?:[\w.-]+:)?Relationship\b[^>]*>/g),
		([tag]) => attributes(tag),
	)
		.filter(({ Target, TargetMode }) => Target && TargetMode !== 'External')
		.flatMap(({ Id, Type, Target }) => {
			const url = URL.parse(Target!, 'https://xlsx.invalid/' + source)
			return url?.origin === 'https://xlsx.invalid'
				? [{ id: Id, type: Type, path: url.pathname.slice(1) }]
				: []
		})
}

function rgb(value: string | undefined) {
	return value && /^(?:[a-f\d]{2})?[a-f\d]{6}$/i.test(value)
		? value.slice(-6).toLowerCase()
		: undefined
}

// SpreadsheetML omits indexedColors when using its standard palette.
const basicIndexedColors = [
	'000000',
	'ffffff',
	'ff0000',
	'00ff00',
	'0000ff',
	'ffff00',
	'ff00ff',
	'00ffff',
]
const defaultIndexedColors = [
	...basicIndexedColors,
	...basicIndexedColors,
	'800000',
	'008000',
	'000080',
	'808000',
	'800080',
	'008080',
	'c0c0c0',
	'808080',
	'9999ff',
	'993366',
	'ffffcc',
	'ccffff',
	'660066',
	'ff8080',
	'0066cc',
	'ccccff',
	'000080',
	'ff00ff',
	'ffff00',
	'00ffff',
	'800080',
	'800000',
	'008080',
	'0000ff',
	'00ccff',
	'ccffff',
	'ccffcc',
	'ffff99',
	'99ccff',
	'ff99cc',
	'cc99ff',
	'ffcc99',
	'3366ff',
	'33cccc',
	'99cc00',
	'ffcc00',
	'ff9900',
	'ff6600',
	'666699',
	'969696',
	'003366',
	'339966',
	'003300',
	'333300',
	'993300',
	'993366',
	'333399',
	'333333',
]

function tinted(color: string, tint: number) {
	if (!Number.isFinite(tint) || !tint || Math.abs(tint) > 1) return color
	const channels = [0, 2, 4].map(
		(offset) => Number.parseInt(color.slice(offset, offset + 2), 16) / 255,
	)
	const min = Math.min(...channels)
	const max = Math.max(...channels)
	const lightness = (min + max) / 2
	const next =
		tint < 0 ? lightness * (1 + tint) : lightness + (1 - lightness) * tint
	const span = Math.min(lightness, 1 - lightness)
	const scale = span ? Math.min(next, 1 - next) / span : 0
	return channels
		.map((channel) =>
			Math.round(255 * (next + (channel - lightness) * scale))
				.toString(16)
				.padStart(2, '0'),
		)
		.join('')
}

const sparklineColors = [
	['colorSeries', 'color'],
	['colorNegative', 'negcolor', 'negative'],
	['colorAxis', 'axiscolor'],
	['colorMarkers', 'markercolor', 'markers'],
	['colorFirst', 'firstcolor', 'first'],
	['colorLast', 'lastcolor', 'last'],
	['colorHigh', 'highcolor', 'high'],
	['colorLow', 'lowcolor', 'low'],
] as const
const sparklineMetrics = [
	['manualMax', 'ymax', 'maxAxisType'],
	['manualMin', 'ymin', 'minAxisType'],
	['lineWeight', 'linewidth'],
] as const

function readSparklines(
	xml: string,
	resolveColor: ResolveXlsxColor,
): Array<XlsxSparkline> {
	const items: Array<XlsxSparkline> = []
	for (const [, tag, body] of xml.matchAll(
		/(<(?:[\w.-]+:)?sparklineGroup\b[^>]*>)([\s\S]*?)<\/(?:[\w.-]+:)?sparklineGroup>/g,
	)) {
		const group = attributes(tag!)
		const enabled = (key: string) => group[key] === '1' || group[key] === 'true'
		const kind =
			group.type === 'stacked'
				? 'winloss'
				: group.type === 'column'
					? 'column'
					: 'line'
		const options: XlsxSparkline['options'] = {}
		options.empty =
			group.displayEmptyCellsAs === 'span' ||
			group.displayEmptyCellsAs === 'gap'
				? group.displayEmptyCellsAs
				: 'zero'
		if (enabled('displayXAxis')) options.axis = true
		if (enabled('rightToLeft')) options.rtl = true
		for (const [element, key, flag] of sparklineColors) {
			if (flag && !enabled(flag)) continue
			const found = new RegExp('<(?:[\\w.-]+:)?' + element + '\\b[^>]*>').exec(
				body!,
			)?.[0]
			const color = found && resolveColor(attributes(found))
			if (color || flag) options[key] = color ?? true
		}
		for (const [attribute, key, axisType] of sparklineMetrics) {
			if (axisType && group[axisType] !== 'custom') continue
			const value = Number(group[attribute])
			if (Number.isFinite(value)) options[key] = value
		}
		for (const [, item] of body!.matchAll(
			/<(?:[\w.-]+:)?sparkline\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?sparkline>/g,
		)) {
			const source = /<(?:[\w.-]+:)?f\b[^>]*>([^<]+)<\/(?:[\w.-]+:)?f>/.exec(
				item!,
			)?.[1]
			const target =
				/<(?:[\w.-]+:)?sqref\b[^>]*>([^<]+)<\/(?:[\w.-]+:)?sqref>/.exec(
					item!,
				)?.[1]
			if (source && target)
				items.push({
					source: readXmlText(source).trim(),
					target: readXmlText(target).trim(),
					kind,
					options,
				})
		}
	}
	return items
}

function writeSparklines(items: Array<XlsxSparkline>) {
	const groups = items.map(({ source, target, kind, options }) => {
		const enabled = (key: string) =>
			options[key] === true || String(options[key]).toLowerCase() === 'true'
		const attributes = [
			'type="' + (kind === 'winloss' ? 'stacked' : kind) + '"',
			'displayEmptyCellsAs="' +
				(options.empty === 'zero' || options.empty === 'gap'
					? options.empty
					: 'span') +
				'"',
			'displayHidden="1"',
			...(enabled('axis') ? ['displayXAxis="1"'] : []),
			...(enabled('rtl') ? ['rightToLeft="1"'] : []),
		]
		for (const [attribute, key, axisType] of sparklineMetrics) {
			if (options[key] === undefined) continue
			const value = Number(options[key])
			if (!Number.isFinite(value)) continue
			if (axisType) attributes.push(axisType + '="custom"')
			attributes.push(attribute + '="' + value + '"')
		}
		const colorTags = sparklineColors.flatMap(([element, key, flag]) => {
			const value = String(options[key] ?? '').replace(/^#/, '')
			const color = /^[0-9a-f]{3}$/i.test(value)
				? Array.from(value, (hex) => hex + hex).join('')
				: rgb(value)
			if (flag && (color || enabled(key))) attributes.push(flag + '="1"')
			if (!color) return []
			return ['<x14:' + element + ' rgb="FF' + color.toUpperCase() + '"/>']
		})
		return (
			'<x14:sparklineGroup ' +
			attributes.join(' ') +
			'>' +
			colorTags.join('') +
			'<x14:sparklines><x14:sparkline><xm:f>' +
			xmlText(source) +
			'</xm:f><xm:sqref>' +
			xmlText(target) +
			'</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup>'
		)
	})
	return (
		'<ext xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" uri="{05C60535-1F16-4FD2-B633-F4F36F0B64E0}">' +
		'<x14:sparklineGroups xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">' +
		groups.join('') +
		'</x14:sparklineGroups></ext>'
	)
}

async function readPart(archive: JSZip, path: string | undefined) {
	return path ? ((await archive.file(path)?.async('string')) ?? '') : ''
}

function freezeCount(value: string | undefined, limit: number) {
	const count = Number(value)
	return Number.isInteger(count) && count > 0 && count < limit ? count : 0
}

export async function readXlsxSheetMetadata(bytes: ArrayBuffer) {
	const signature = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength))
	if (signature[0] !== 0x50 || signature[1] !== 0x4b) return []
	const { default: JSZip } = await import('jszip')
	const archive = await JSZip.loadAsync(bytes)
	const root = relationships(await readPart(archive, '_rels/.rels'), '')
	const workbookPath =
		root.find(({ type }) => type?.endsWith('/officeDocument'))?.path ??
		'xl/workbook.xml'
	const slash = workbookPath.lastIndexOf('/') + 1
	const workbookRelationsPath =
		workbookPath.slice(0, slash) +
		'_rels/' +
		workbookPath.slice(slash) +
		'.rels'
	const [workbook, relationsXml] = await Promise.all([
		readPart(archive, workbookPath),
		readPart(archive, workbookRelationsPath),
	])
	const related = relationships(relationsXml, workbookPath)
	const [theme, styles] = await Promise.all([
		readPart(
			archive,
			related.find(({ type }) => type?.endsWith('/theme'))?.path,
		),
		readPart(
			archive,
			related.find(({ type }) => type?.endsWith('/styles'))?.path,
		),
	])
	const themeKeys = [
		'lt1',
		'dk1',
		'lt2',
		'dk2',
		'accent1',
		'accent2',
		'accent3',
		'accent4',
		'accent5',
		'accent6',
		'hlink',
		'folHlink',
	]
	const scheme =
		/<(?:[\w.-]+:)?clrScheme\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?clrScheme>/.exec(
			theme,
		)?.[1] ?? ''
	const themeColors = themeKeys.map((key) => {
		const element = new RegExp(
			'<(?:[\\w.-]+:)?' +
				key +
				'\\b[^>]*>\\s*(<(?:[\\w.-]+:)?(?:srgbClr|sysClr)\\b[^>]*>)',
		).exec(scheme)?.[1]
		if (!element) return undefined
		const { val, lastClr } = attributes(element)
		return rgb(lastClr ?? val)
	})
	const indexed =
		/<(?:[\w.-]+:)?indexedColors\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?indexedColors>/.exec(
			styles,
		)?.[1] ?? ''
	const indexedColors = Array.from(
		indexed.matchAll(/<(?:[\w.-]+:)?rgbColor\b[^>]*>/g),
		([tag]) => rgb(attributes(tag).rgb),
	)
	function resolveColor(color: ReturnType<typeof attributes>) {
		const value =
			rgb(color.rgb) ??
			themeColors[Number(color.theme)] ??
			(indexedColors.length ? indexedColors : defaultIndexedColors)[
				Number(color.indexed)
			]
		return value ? '#' + tinted(value, Number(color.tint)) : undefined
	}
	const textStyles = Array.from(
		(fontsPattern.exec(styles)?.[1] ?? '').matchAll(fontPattern),
		([font], index) => {
			const result: XlsxCellLayout = {}
			const sizeTag = font.match(/<(?:[\w.-]+:)?sz\b[^>]*>/)?.[0]
			if (index && sizeTag) {
				const size = workbookFontSizeSchema.safeParse(
					Number(attributes(sizeTag).val),
				)
				if (size.success) result.fontSize = size.data
			}
			const familyTag = font.match(/<(?:[\w.-]+:)?name\b[^>]*>/)?.[0]
			if (index && familyTag) {
				const family = workbookFontFamilySchema.safeParse(
					attributes(familyTag).val,
				)
				if (family.success) result.fontFamily = family.data
			}
			for (const [property, name] of fontMarkEntries) {
				if (hasFontMark(font, name)) result[property] = true
			}
			const colorTag = font.match(/<(?:[\w.-]+:)?color\b[^>]*>/)?.[0]
			if (colorTag) {
				const color = attributes(colorTag)
				const value = resolveColor(color)
				if (value && !(color.theme === '1' && value === '#000000'))
					result.textColor = value
			}
			return result
		},
	)
	const fillColors = Array.from(
		(fillsPattern.exec(styles)?.[1] ?? '').matchAll(fillPattern),
		([fill]) => {
			const pattern = fill.match(/<(?:[\w.-]+:)?patternFill\b[^>]*>/)?.[0]
			if (!pattern || attributes(pattern).patternType !== 'solid')
				return undefined
			const foreground = fill.match(/<(?:[\w.-]+:)?fgColor\b[^>]*>/)?.[0]
			return foreground ? resolveColor(attributes(foreground)) : undefined
		},
	)
	const borderSets = Array.from(
		(bordersPattern.exec(styles)?.[1] ?? '').matchAll(borderPattern),
		([border]) =>
			workbookBorderSides.filter((side) => {
				const tag = border.match(
					new RegExp('<(?:[\\w.-]+:)?' + side + '\\b[^>]*>'),
				)?.[0]
				const style = tag && attributes(tag).style
				return style && style !== 'none'
			}),
	)
	const layouts = Array.from(
		(cellXfsPattern.exec(styles)?.[1] ?? '').matchAll(xfPattern),
		([xf]): XlsxCellLayout | undefined => {
			const element = xf.match(/<(?:[\w.-]+:)?alignment\b[^>]*>/)?.[0]
			const { horizontal, vertical, wrapText, textRotation } = element
				? attributes(element)
				: {}
			const alignment =
				horizontal === 'left' ||
				horizontal === 'center' ||
				horizontal === 'right'
					? horizontal
					: undefined
			const verticalAlignment =
				vertical === 'top' || vertical === 'center' || vertical === 'bottom'
					? vertical
					: undefined
			const wrap = wrapText === '1' || wrapText === 'true' ? true : undefined
			const angle = Number(textRotation)
			// Excel uses 91–180 for downward angles and 255 for stacked text.
			const rotation =
				angle === 255
					? 'stacked'
					: Number.isInteger(angle) && angle > 0 && angle <= 180
						? angle <= 90
							? angle
							: 90 - angle
						: undefined
			const style = attributes(xf.split('>')[0]!)
			const font = textStyles[Number(style.fontId ?? 0)]
			const fillColor = fillColors[Number(style.fillId ?? 0)]
			const border = borderSets[Number(style.borderId ?? 0)]
			const borders = border?.length ? border : undefined
			return alignment ||
				verticalAlignment ||
				wrap ||
				rotation ||
				fillColor ||
				borders ||
				(font && Object.keys(font).length)
				? {
						...font,
						alignment,
						verticalAlignment,
						wrap,
						rotation,
						fillColor,
						borders,
					}
				: undefined
		},
	)
	return Promise.all(
		Array.from(
			workbook.matchAll(/<(?:[\w.-]+:)?sheet\b[^>]*>/g),
			async ([tag]) => {
				const relationshipId = Object.entries(attributes(tag)).find(([name]) =>
					name.endsWith(':id'),
				)?.[1]
				const path = related.find(
					({ id, type }) =>
						id === relationshipId && type?.endsWith('/worksheet'),
				)?.path
				const xml = await readPart(archive, path)
				const properties =
					/<(?:[\w.-]+:)?sheetPr\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?sheetPr>/.exec(
						xml,
					)?.[1]
				const colorTag = properties?.match(
					/<(?:[\w.-]+:)?tabColor\b[^>]*>/,
				)?.[0]
				const color = colorTag ? attributes(colorTag) : {}
				const view = xml.match(
					/<(?:[\w.-]+:)?sheetView\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:[\w.-]+:)?sheetView>)/,
				)?.[0]
				const paneTag = view?.match(/<(?:[\w.-]+:)?pane\b[^>]*>/)?.[0]
				const viewAttributes = attributes(view?.split('>')[0] ?? '')
				const pane = paneTag ? attributes(paneTag) : {}
				const frozen = pane.state === 'frozen' || pane.state === 'frozenSplit'
				const cellLayouts = new Map<string, XlsxCellLayout>()
				if (layouts.some(Boolean)) {
					for (const [tag] of xml.matchAll(/<(?:[\w.-]+:)?c\b[^>]*>/g)) {
						const { r, s } = attributes(tag)
						const layout = layouts[Number(s ?? 0)]
						if (r && layout) cellLayouts.set(r, layout)
					}
				}
				const dropdowns: Array<XlsxDropdown> = []
				for (const [, tag, body] of xml.matchAll(
					/<((?:[\w.-]+:)?dataValidation\b[^>]*?)>([\s\S]*?)<\/(?:[\w.-]+:)?dataValidation>/g,
				)) {
					const { type, sqref, operator, errorStyle, showErrorMessage } =
						attributes(tag!)
					const formula = body?.match(
						/<(?:[\w.-]+:)?formula1\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?formula1>/,
					)?.[1]
					const validationType =
						type === 'date' ||
						type === 'decimal' ||
						type === 'whole' ||
						type === 'textLength' ||
						type === 'custom'
							? type
							: undefined
					const upperFormula =
						validationType &&
						body?.match(
							/<(?:[\w.-]+:)?formula2\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?formula2>/,
						)?.[1]
					const validationOperator =
						validationType && validationType !== 'custom'
							? (
									Object.keys(
										xlsxNumericOperators,
									) as Array<WorkbookValidationOperator>
								).find(
									(key) =>
										xlsxNumericOperators[key] === (operator ?? 'between'),
								)
							: undefined
					if (
						!sqref ||
						!formula ||
						(type !== 'list' &&
							type !== 'custom' &&
							(!validationOperator ||
								(workbookValidationNeedsUpper(validationOperator) &&
									!upperFormula)))
					)
						continue
					for (const range of sqref.trim().split(/\s+/))
						dropdowns.push({
							range,
							formula: readXmlText(formula),
							validationType,
							validationOperator,
							upperFormula: upperFormula
								? readXmlText(upperFormula)
								: undefined,
							allowInvalid:
								errorStyle === 'warning' ||
								errorStyle === 'information' ||
								showErrorMessage === '0' ||
								showErrorMessage === 'false'
									? true
									: undefined,
						})
				}
				return {
					tabColor: resolveColor(color),
					hideGridlines:
						viewAttributes.showGridLines === '0' ||
						viewAttributes.showGridLines === 'false',
					frozenRows: frozen ? freezeCount(pane.ySplit, 1000) : 0,
					frozenColumns: frozen ? freezeCount(pane.xSplit, 100) : 0,
					cellLayouts,
					dropdowns,
					conditions: readConditions(xml, styles, resolveColor),
					sparklines: readSparklines(xml, resolveColor),
				}
			},
		),
	)
}

export async function writeXlsxSheetMetadata(
	bytes: ArrayBuffer,
	sheets: Array<{
		tabColor?: string
		hideGridlines?: true
		frozenRows: number
		frozenColumns: number
		topLeftCell: string
		cellLayouts: Map<string, XlsxCellLayout>
		dropdowns: Array<XlsxDropdown>
		conditions: Array<XlsxCondition>
		sparklines?: Array<XlsxSparkline>
	}>,
) {
	if (
		!sheets.some(
			({
				tabColor,
				hideGridlines,
				frozenRows,
				frozenColumns,
				cellLayouts,
				dropdowns,
				conditions,
				sparklines,
			}) =>
				tabColor ||
				hideGridlines ||
				frozenRows ||
				frozenColumns ||
				cellLayouts.size ||
				dropdowns.length ||
				conditions.length ||
				sparklines?.length,
		)
	)
		return bytes
	const { default: JSZip } = await import('jszip')
	const archive = await JSZip.loadAsync(bytes)
	const stylesPath = 'xl/styles.xml'
	const styles = sheets.some(
		({ cellLayouts, conditions }) => cellLayouts.size || conditions.length,
	)
		? await readPart(archive, stylesPath)
		: ''
	const formats = Array.from(
		(cellXfsPattern.exec(styles)?.[1] ?? '').matchAll(xfPattern),
		([xf]) => xf,
	)
	const fonts = Array.from(
		(fontsPattern.exec(styles)?.[1] ?? '').matchAll(fontPattern),
		([font]) => font,
	)
	const fills = Array.from(
		(fillsPattern.exec(styles)?.[1] ?? '').matchAll(fillPattern),
		([fill]) => fill,
	)
	const borders = Array.from(
		(bordersPattern.exec(styles)?.[1] ?? '').matchAll(borderPattern),
		([border]) => border,
	)
	const fontIds = new Map<string, number>()
	const fillIds = new Map<string, number>()
	const borderIds = new Map<string, number>()
	const layoutStyles = new Map<string, number>()
	const differentialStyles = new Map<string, number>()
	await Promise.all(
		sheets.map(
			async (
				{
					tabColor,
					hideGridlines,
					frozenRows,
					frozenColumns,
					topLeftCell,
					cellLayouts,
					dropdowns,
					conditions,
					sparklines,
				},
				index,
			) => {
				const value = rgb(tabColor?.slice(1))
				if (
					!value &&
					!hideGridlines &&
					!frozenRows &&
					!frozenColumns &&
					!cellLayouts.size &&
					!dropdowns.length &&
					!conditions.length &&
					!sparklines?.length
				)
					return
				// SheetJS writes worksheet parts in workbook order.
				const path = 'xl/worksheets/sheet' + (index + 1) + '.xml'
				const xml = await readPart(archive, path)
				let next = xml
				if (value) {
					const tab = '<tabColor rgb="FF' + value.toUpperCase() + '"/>'
					next = /<sheetPr\b[^>]*\/>/.test(xml)
						? xml.replace(
								/<sheetPr\b([^>]*)\/>/,
								'<sheetPr$1>' + tab + '</sheetPr>',
							)
						: /<sheetPr\b[^>]*>/.test(xml)
							? xml.replace(/<sheetPr\b[^>]*>/, '$&' + tab)
							: xml.replace(
									/<worksheet\b[^>]*>/,
									'$&<sheetPr>' + tab + '</sheetPr>',
								)
				}
				if (hideGridlines)
					next = next.replace(/<sheetView\b/, '<sheetView showGridLines="0"')
				if (frozenRows || frozenColumns) {
					const activePane = frozenRows
						? frozenColumns
							? 'bottomRight'
							: 'bottomLeft'
						: 'topRight'
					const x = frozenColumns ? ` xSplit="${frozenColumns}"` : ''
					const y = frozenRows ? ` ySplit="${frozenRows}"` : ''
					next = next.replace(
						/<sheetView\b([^>]*)\/>/,
						`<sheetView$1><pane${x}${y} topLeftCell="${topLeftCell}" activePane="${activePane}" state="frozen"/><selection pane="${activePane}" activeCell="${topLeftCell}" sqref="${topLeftCell}"/></sheetView>`,
					)
				}
				if (cellLayouts.size) {
					next = next.replace(/<c\b[^>]*>/g, (tag) => {
						const { r, s } = attributes(tag)
						const layout = r && cellLayouts.get(r)
						const base = formats[Number(s ?? 0)]
						if (!layout || !base) return tag
						const {
							alignment,
							verticalAlignment,
							fontSize,
							fontFamily,
							wrap,
							rotation,
						} = layout
						const textColor = rgb(layout.textColor?.slice(1))
						const fillColor = rgb(layout.fillColor?.slice(1))
						const edges = borderSides.filter((side) =>
							layout.borders?.includes(side),
						)
						const borderKey = edges.join(',')
						const marks = fontMarkEntries
							.filter(([property]) => layout[property])
							.map(([, name]) => `<${name}/>`)
							.join('')
						const key = [
							s ?? 0,
							alignment,
							verticalAlignment,
							fontSize,
							fontFamily,
							wrap,
							rotation,
							marks,
							textColor,
							fillColor,
							borderKey,
						].join(':')
						let style = layoutStyles.get(key)
						if (style === undefined) {
							const horizontal = alignment ? ` horizontal="${alignment}"` : ''
							const vertical = verticalAlignment
								? ` vertical="${verticalAlignment}"`
								: ''
							const wrapText = wrap ? ' wrapText="1"' : ''
							const angle =
								rotation === 'stacked'
									? 255
									: rotation && rotation < 0
										? 90 - rotation
										: rotation
							const textRotation = angle ? ` textRotation="${angle}"` : ''
							let format = base
							const defaultFont = Number(attributes(base).fontId ?? 0)
							const originalFont = fonts[defaultFont]
							if (
								(marks || textColor || fontSize || fontFamily) &&
								originalFont
							) {
								const fontKey = [
									defaultFont,
									marks,
									textColor,
									fontSize,
									fontFamily,
								].join(':')
								let fontId = fontIds.get(fontKey)
								if (fontId === undefined) {
									fontId = fonts.length
									fontIds.set(fontKey, fontId)
									const font = textColor
										? originalFont.replace(
												/<color\b[^>]*\/>/,
												`<color rgb="FF${textColor.toUpperCase()}"/>`,
											)
										: originalFont
									const sizedFont = fontSize
										? font.replace(/<sz\b[^>]*\/>/, `<sz val="${fontSize}"/>`)
										: font
									const selectedFont = fontFamily
										? sizedFont
												.replace(/<scheme\b[^>]*\/>/, '')
												.replace(
													/<name\b[^>]*\/>/,
													() => `<name val="${xmlText(fontFamily)}"/>`,
												)
										: sizedFont
									fonts.push(selectedFont.replace('</font>', marks + '</font>'))
								}
								format = format.replace(
									/fontId="\d+"/,
									`fontId="${fontId}" applyFont="1"`,
								)
							}
							if (fillColor) {
								let fillId = fillIds.get(fillColor)
								if (fillId === undefined) {
									fillId = fills.length
									fillIds.set(fillColor, fillId)
									fills.push(
										`<fill><patternFill patternType="solid"><fgColor rgb="FF${fillColor.toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`,
									)
								}
								format = format.replace(
									/fillId="\d+"/,
									`fillId="${fillId}" applyFill="1"`,
								)
							}
							if (borderKey) {
								let borderId = borderIds.get(borderKey)
								if (borderId === undefined) {
									borderId = borders.length
									borderIds.set(borderKey, borderId)
									const sides = borderSides
										.map((side) =>
											edges.includes(side)
												? `<${side} style="thin"><color auto="1"/></${side}>`
												: `<${side}/>`,
										)
										.join('')
									borders.push(`<border>${sides}<diagonal/></border>`)
								}
								format = format.replace(
									/borderId="\d+"/,
									`borderId="${borderId}" applyBorder="1"`,
								)
							}
							style = formats.length
							layoutStyles.set(key, style)
							formats.push(
								alignment || verticalAlignment || wrap || rotation
									? format.replace(
											/\/>$/,
											` applyAlignment="1"><alignment${horizontal}${vertical}${wrapText}${textRotation}/></xf>`,
										)
									: format,
							)
						}
						return s
							? tag.replace(/\bs="\d+"/, `s="${style}"`)
							: tag.replace(/^<c\b/, `<c s="${style}"`)
					})
				}
				if (conditions.length) {
					const rules = conditions
						.map((condition) => {
							if (condition.kind === 'scale') return writeColorScale(condition)
							const {
								range,
								kind,
								value,
								wildcards,
								upper,
								color,
								hideFill,
								textColor,
								bold,
								italic,
								underline,
								strikethrough,
								priority,
							} = condition
							const font =
								bold || italic || underline || strikethrough || textColor
									? `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}${strikethrough ? '<strike/>' : ''}${underline ? '<u/>' : ''}${textColor ? `<color rgb="FF${textColor.slice(1).toUpperCase()}"/>` : ''}</font>`
									: ''
							const fill = hideFill
								? ''
								: `<fill><patternFill><bgColor rgb="FF${conditionalHex(color)}"/></patternFill></fill>`
							const style = `<dxf>${font}${fill}</dxf>`
							if (!differentialStyles.has(style))
								differentialStyles.set(style, differentialStyles.size)
							const upperFormula =
								upper === undefined
									? ''
									: `<formula>${xmlText(upper)}</formula>`
							const predicate = conditionFormula(kind, range, value, wildcards)
							return `<conditionalFormatting sqref="${range}"><cfRule ${predicate.attributes} dxfId="${differentialStyles.get(style)}" priority="${priority}" stopIfTrue="1"><formula>${xmlText(predicate.formula)}</formula>${upperFormula}</cfRule></conditionalFormatting>`
						})
						.join('')
					next = next.replace(
						/<hyperlinks\b|<pageMargins\b|<ignoredErrors\b|<legacyDrawing\b|<\/worksheet>/,
						(tag) => rules + tag,
					)
				}
				if (dropdowns.length) {
					const rules = dropdowns
						.map(
							({
								range,
								formula,
								allowInvalid,
								validationType,
								validationOperator,
								upperFormula,
							}) =>
								`<dataValidation type="${validationType ?? 'list'}"${validationType && validationType !== 'custom' ? ` operator="${xlsxNumericOperators[validationOperator ?? 'between']}"` : ''} allowBlank="1" showErrorMessage="1"${allowInvalid ? ' errorStyle="warning"' : ''} sqref="${range}"><formula1>${xmlText(formula)}</formula1>${upperFormula ? `<formula2>${xmlText(upperFormula)}</formula2>` : ''}</dataValidation>`,
						)
						.join('')
					next = next.replace(
						/<hyperlinks\b|<pageMargins\b|<ignoredErrors\b|<legacyDrawing\b|<\/worksheet>/,
						(tag) =>
							`<dataValidations count="${dropdowns.length}">${rules}</dataValidations>` +
							tag,
					)
				}
				if (sparklines?.length) {
					const extension = writeSparklines(sparklines)
					next = next.includes('</extLst>')
						? next.replace('</extLst>', () => extension + '</extLst>')
						: next.replace(
								'</worksheet>',
								() => '<extLst>' + extension + '</extLst></worksheet>',
							)
				}
				if (next !== xml) archive.file(path, next)
			},
		),
	)
	if (layoutStyles.size || differentialStyles.size)
		archive.file(
			stylesPath,
			styles
				.replace(
					fontsPattern,
					`<fonts count="${fonts.length}">${fonts.join('')}</fonts>`,
				)
				.replace(
					fillsPattern,
					`<fills count="${fills.length}">${fills.join('')}</fills>`,
				)
				.replace(
					bordersPattern,
					`<borders count="${borders.length}">${borders.join('')}</borders>`,
				)
				.replace(
					cellXfsPattern,
					`<cellXfs count="${formats.length}">${formats.join('')}</cellXfs>`,
				)
				.replace(/<dxfs\b[^>]*\/>/, (tag) =>
					differentialStyles.size
						? `<dxfs count="${differentialStyles.size}">${[...differentialStyles.keys()].join('')}</dxfs>`
						: tag,
				),
		)
	return archive.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
}
