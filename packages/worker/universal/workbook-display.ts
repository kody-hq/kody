import {
	isWorkbookDateFormat,
	workbookDateEpoch,
	workbookMillisecondsPerDay,
	type WorkbookCellFormat,
} from './workspace-workbook.ts'

export function workbookColumnLabel(index: number): string {
	return (
		(index >= 26 ? workbookColumnLabel(Math.floor(index / 26) - 1) : '') +
		String.fromCharCode(65 + (index % 26))
	)
}

export const workbookFormatCodes = {
	number: '#,##0.00',
	currency: '"$"#,##0.00',
	percent: '0.00%',
	scientific: '0.00E+00',
	text: '@',
	date: 'yyyy-mm-dd',
	time: 'hh:mm',
	datetime: 'yyyy-mm-dd hh:mm',
	duration: '[h]:mm:ss',
} satisfies Record<WorkbookCellFormat, string>

function workbookFinancialFormat(decimals: number) {
	const number = '#,##0' + (decimals ? '.' + '0'.repeat(decimals) : '')
	return number + '_);(' + number + ');"-"_);@'
}

export const workbookNumberPresets = [
	{ value: 'financial', label: 'Financial', code: workbookFinancialFormat(2) },
	{ value: 'fraction', label: 'Fraction', code: '# ?/?' },
	{ value: 'rounded-currency', label: 'Currency (rounded)', code: '"$"#,##0' },
] as const

export function workbookNumberPreset(code: string | undefined) {
	if (!code) return
	const financial = /^#,##0(?:\.(0+))?_\);/.exec(code)
	if (financial && code === workbookFinancialFormat(financial[1]?.length ?? 0))
		return workbookNumberPresets[0]
	return workbookNumberPresets.find((preset) => preset.code === code)
}

export function workbookCurrencyFormatCode(currency: string) {
	const formatter = new Intl.NumberFormat('en-US', {
		style: 'currency',
		currency,
	})
	const { minimumFractionDigits = 0 } = formatter.resolvedOptions()
	const symbol = formatter
		.formatToParts(0)
		.find(({ type }) => type === 'currency')!.value
	const prefix = /^[A-Z]+$/.test(symbol) ? symbol + ' ' : symbol
	return (
		'"' +
		prefix +
		'"#,##0' +
		(minimumFractionDigits ? '.' + '0'.repeat(minimumFractionDigits) : '')
	)
}

export function adjustWorkbookDecimalPlaces(
	format: WorkbookCellFormat | undefined,
	code: string | undefined,
	value: number | undefined,
	change: 1 | -1,
) {
	if (
		format === 'text' ||
		format === 'duration' ||
		isWorkbookDateFormat(format)
	)
		return undefined
	const current = code ?? (format && workbookFormatCodes[format])
	if (current) {
		if (workbookNumberPreset(current)?.value === 'financial') {
			const decimals = /^#,##0(?:\.(0+))?/.exec(current)?.[1]?.length ?? 0
			const next = decimals + change
			return next >= 0 && next <= 20 ? workbookFinancialFormat(next) : undefined
		}
		const match =
			/^((?:"[^"]+"|\$)?(?:#,##)?0+)(?:\.([0#]+))?(%|E[+-]0+)?$/i.exec(current)
		if (!match) return undefined
		const [, integer, decimals = '', suffix = ''] = match
		const next = decimals.length + change
		if (next < 0 || next > 20) return undefined
		return integer + (next ? '.' + '0'.repeat(next) : '') + suffix
	}
	if (value === undefined || !Number.isFinite(value)) return undefined
	const [mantissa, exponent = '0'] = String(value).split('e')
	const decimals = Math.max(
		0,
		(mantissa?.split('.')[1]?.length ?? 0) - Number(exponent),
	)
	const next = Math.min(20, decimals + change)
	if (next < 0) return undefined
	return '0' + (next ? '.' + '0'.repeat(next) : '')
}

const numberFormats = {
	number: new Intl.NumberFormat('en-US', {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}),
	percent: new Intl.NumberFormat('en-US', {
		style: 'percent',
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	}),
	currency: new Intl.NumberFormat('en-US', {
		style: 'currency',
		currency: 'USD',
	}),
}

const workbookDateFormats = {
	date: new Intl.DateTimeFormat('en-US', {
		timeZone: 'UTC',
		dateStyle: 'medium',
	}),
	time: new Intl.DateTimeFormat('en-US', {
		timeZone: 'UTC',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
	}),
	datetime: new Intl.DateTimeFormat('en-US', {
		timeZone: 'UTC',
		dateStyle: 'medium',
		timeStyle: 'short',
		hourCycle: 'h23',
	}),
}

export function workbookNumberToExcel(
	value: number,
	format?: WorkbookCellFormat,
) {
	return (format === 'date' || format === 'datetime') && value < 61
		? value - 1
		: value
}

export function formatWorkbookValue(
	value: string,
	format: WorkbookCellFormat | undefined,
	number: number | undefined,
	code?: string,
	formatCode?: (code: string, value: unknown) => string,
) {
	if (code && formatCode && value !== '') {
		try {
			return formatCode(
				code,
				number === undefined ? value : workbookNumberToExcel(number, format),
			)
		} catch {
			// An imported format can use tokens the renderer does not recognize.
		}
	}
	if (!format || format === 'text' || !value.trim() || number === undefined)
		return value
	if (format === 'duration') {
		const seconds = Math.round(Math.abs(number) * 86_400)
		if (!Number.isSafeInteger(seconds)) return value
		const minutes = Math.floor(seconds / 60) % 60
		return (
			(number < 0 && seconds ? '-' : '') +
			Math.floor(seconds / 3600) +
			':' +
			String(minutes).padStart(2, '0') +
			':' +
			String(seconds % 60).padStart(2, '0')
		)
	}
	if (format === 'scientific') {
		return number
			.toExponential(2)
			.replace(
				/e([+-])(\d+)$/,
				(_, sign, exponent) => 'E' + sign + exponent.padStart(2, '0'),
			)
	}
	if (isWorkbookDateFormat(format)) {
		const date = new Date(
			workbookDateEpoch + Math.round(number * workbookMillisecondsPerDay),
		)
		return Number.isFinite(date.getTime())
			? workbookDateFormats[format].format(date)
			: value
	}
	return numberFormats[format].format(number)
}

const numberFormatColors: Readonly<Record<string, string>> = {
	black: '#000000',
	blue: '#0000ff',
	cyan: '#00ffff',
	green: '#008000',
	magenta: '#ff00ff',
	red: '#ff0000',
	white: '#ffffff',
	yellow: '#ffff00',
}

export function workbookNumberFormatColor(
	code: string | undefined,
	value: string | number,
	format: WorkbookCellFormat | undefined,
	formatColor:
		| ((code: string, value: unknown) => string | number | null)
		| undefined,
) {
	if (!code || !formatColor || value === '') return undefined
	try {
		const color = formatColor(
			code,
			typeof value === 'number' ? workbookNumberToExcel(value, format) : value,
		)
		if (typeof color !== 'string') return undefined
		if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase()
		if (/^#[0-9a-f]{3}$/i.test(color))
			return color.toLowerCase().replace(/[0-9a-f]/g, (digit) => digit + digit)
		return Object.hasOwn(numberFormatColors, color)
			? numberFormatColors[color]
			: undefined
	} catch {
		return undefined
	}
}

export function workbookContrastTextColor(fill: string) {
	const channels = [1, 3, 5].map(
		(offset) => parseInt(fill.slice(offset, offset + 2), 16) / 255,
	)
	const [red, green, blue] = channels.map((channel) =>
		channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
	)
	const luminance = 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!
	return luminance > 0.179 ? '#000000' : '#ffffff'
}
