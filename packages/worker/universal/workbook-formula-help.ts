import type { IFunctionInfo } from '@univerjs/engine-formula'

const workbookFormulaArguments: Readonly<Record<string, string>> = {
	ADD: 'value1, value2',
	ARRAYFORMULA: 'array_formula',
	ARRAY_CONSTRAIN: 'input_range, num_rows, num_cols',
	AVERAGE: 'value1, [value2, …]',
	'AVERAGE.WEIGHTED': 'values, weights, [more_values, more_weights, …]',
	BYCOL: 'array_or_range, lambda',
	BYROW: 'array_or_range, lambda',
	CHOOSECOLS: 'array, col_num1, [col_num2, …]',
	CHOOSEROWS: 'array, row_num1, [row_num2, …]',
	CONCAT: 'value1, value2',
	COUNTIF: 'range, criterion',
	COUNTIFS: 'criteria_range1, criterion1, [criteria_range2, criterion2, …]',
	COUNTUNIQUE: 'value1, [value2, …]',
	COUNTUNIQUEIFS: 'range, criteria_range1, criterion1, […]',
	DATE: 'year, month, day',
	DATEDIF: 'start_date, end_date, unit',
	DATEVALUE: 'date_string',
	DAYS: 'end_date, start_date',
	DAYS360: 'start_date, end_date, [method]',
	DIVIDE: 'dividend, divisor',
	EDATE: 'start_date, months',
	EOMONTH: 'start_date, months',
	EPOCHTODATE: 'timestamp, [unit]',
	EQ: 'value1, value2',
	FILTER: 'range, condition1, [condition2, …]',
	FLATTEN: 'range1, [range2, …]',
	FORMULATEXT: 'cell',
	GT: 'value1, value2',
	GTE: 'value1, value2',
	HSTACK: 'range1, [range2, …]',
	HYPERLINK: 'url, [label]',
	IF: 'condition, value_if_true, [value_if_false]',
	IFERROR: 'value, [value_if_error]',
	ISBETWEEN: 'value, lower, upper, [include_lower], [include_upper]',
	ISDATE: 'value',
	ISEMAIL: 'value',
	'ISO.CEILING': 'number, [significance]',
	ISURL: 'value',
	JOIN: 'delimiter, value_or_array1, [value_or_array2, …]',
	LAMBDA: 'name1, [name2, …], formula_expression',
	LT: 'value1, value2',
	LTE: 'value1, value2',
	MAKEARRAY: 'rows, columns, lambda',
	MAP: 'array1, [array2, …], lambda',
	MINUS: 'minuend, subtrahend',
	MULTIPLY: 'factor1, factor2',
	NE: 'value1, value2',
	NETWORKDAYS: 'start_date, end_date, [holidays]',
	'NETWORKDAYS.INTL': 'start_date, end_date, [weekend], [holidays]',
	POW: 'base, exponent',
	QUERY: 'data, query, [headers]',
	REDUCE: 'initial_value, array_or_range, lambda',
	REGEXEXTRACT: 'text, regular_expression',
	REGEXMATCH: 'text, regular_expression',
	REGEXREPLACE: 'text, regular_expression, replacement',
	SCAN: 'initial_value, array_or_range, lambda',
	SEQUENCE: 'rows, [columns], [start], [step]',
	SORT: 'range, sort_column1, is_ascending1, […]',
	SORTN: 'range, [n], [ties_mode], [sort_column1, is_ascending1, …]',
	SPARKLINE: 'data, [options]',
	SPLIT: 'text, delimiter, [split_by_each], [remove_empty_text]',
	SUBTOTAL: 'function_code, range1, [range2, …]',
	SUM: 'value1, [value2, …]',
	SUMIF: 'range, criterion, [sum_range]',
	SUMIFS: 'sum_range, criteria_range1, criterion1, […]',
	TIME: 'hour, minute, second',
	TIMEVALUE: 'time_string',
	TOCOL: 'array, [ignore], [scan_by_column]',
	TO_DATE: 'value',
	TO_DOLLARS: 'value',
	TO_PERCENT: 'value',
	TO_PURE_NUMBER: 'value',
	TO_TEXT: 'value',
	TOROW: 'array, [ignore], [scan_by_column]',
	TRANSPOSE: 'array_or_range',
	UMINUS: 'value',
	UNARY_PERCENT: 'percentage',
	UNIQUE: 'range, [by_column], [exactly_once]',
	UPLUS: 'value',
	VSTACK: 'range1, [range2, …]',
	WEEKDAY: 'date, [type]',
	WEEKNUM: 'date, [type]',
	WORKDAY: 'start_date, days, [holidays]',
	'WORKDAY.INTL': 'start_date, days, [weekend], [holidays]',
	WRAPCOLS: 'range, wrap_count, [pad_with]',
	WRAPROWS: 'range, wrap_count, [pad_with]',
	YEARFRAC: 'start_date, end_date, [day_count_convention]',
}

export function getWorkbookFormulaArguments(
	functions: ReadonlyArray<IFunctionInfo>,
) {
	const hints: Record<string, string> = Object.create(null)
	for (const { functionName, functionParameter } of functions) {
		const labels = functionParameter.map(({ name, require, repeat }, index) => {
			const parameter = name.split('.').at(-2) ?? name
			const label = parameter
				.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
				.toLowerCase()
			const suffix =
				repeat && index === functionParameter.length - 1 ? ', …' : ''
			return require ? label + suffix : '[' + label + suffix + ']'
		})
		hints[functionName] = labels.join(', ')
	}
	return { ...hints, ...workbookFormulaArguments }
}

export function workbookFormulaAtCaret(beforeCaret: string) {
	if (!beforeCaret.startsWith('=')) return undefined
	const frames: Array<{ name?: string; argument: number }> = []
	const tokens =
		/"(?:[^"]|"")*(?:"|$)|'(?:[^']|'')*(?:'|$)|(?<![a-z0-9_.])([a-z][a-z0-9_.]*)\s*\(|[()[\]{},]/gi
	for (const [token, name] of beforeCaret.matchAll(tokens)) {
		if (/^["']/.test(token)) continue
		if (token === ')' || token === '}' || token === ']') frames.pop()
		else if (token.endsWith('(') || token === '{' || token === '[')
			frames.push({ name: name?.toUpperCase(), argument: 0 })
		else if (token === ',') {
			const frame = frames.at(-1)
			if (frame?.name) frame.argument++
		}
	}
	return frames.reverse().find((frame) => frame.name !== undefined)
}
