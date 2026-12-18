import { loadWorkbookFormulas } from '#universal/workbook-engine.ts'
import {
	decodeWorkbookSpillReferences,
	encodeWorkbookSpillReferences,
} from './workbook-spill-references.ts'
import {
	workbookColumnLabel,
	workbookFormatCodes,
	workbookNumberToExcel,
} from './workbook-display.ts'
import {
	readXlsxSheetMetadata,
	writeXlsxSheetMetadata,
	isXlsxCondition,
	type XlsxCondition,
	type XlsxDropdown,
	type XlsxCellLayout,
	type XlsxSparkline,
} from './workbook-xlsx-sheet-metadata.ts'
import type { CellObject, WorkSheet } from 'xlsx'
import { workbookSheetFromRows } from './workbook-csv.ts'
import {
	loadWorkbookExcelFormulaRewriter,
	loadWorkbookSheetReferenceRewriter,
} from '#universal/workbook-sheet-references.ts'
import {
	workbookCellBoolean,
	workbookNoteMaxLength,
	workbookLinkSchema,
	workbookColumnWidth,
	workbookRowHeight,
	workbookCellNumber,
	workbookLineGroups,
	workbookDropdowns,
	workbookDropdownSchema,
	workbookValidationRangeSchema,
	workbookMinimumDate,
	workbookMaximumDate,
	workbookValidationNeedsUpper,
	type WorkbookDropdown,
	compareWorkbookConditionalRules,
	conditionalFormatSchema,
	workbookConditionalKinds,
	resolveWorkbookMerges,
	workbookHiddenLineIndexes,
	workbookRowBandFills,
	type WorkbookLineGroup,
	isWorkbookDateFormat,
	resolveWorkbookNamedRange,
	workbookRangeNameSchema,
	type WorkbookNamedRange,
	type WorkbookCellFormat,
	type WorkspaceWorkbook,
} from './workspace-workbook.ts'

const xlsxDropdownSheetProperty = 'KodyDropdownOptionsSheet'
const xlsxDropdownNamePrefix = '_KodyDropdownOptions_'

// SpreadsheetML stores these cached errors using the standard cell error codes.
const excelErrorCodes: Readonly<Record<string, number>> = {
	'#NULL!': 0x00,
	'#DIV/0!': 0x07,
	'#VALUE!': 0x0f,
	'#REF!': 0x17,
	'#NAME?': 0x1d,
	'#NUM!': 0x24,
	'#N/A': 0x2a,
	'#GETTING_DATA': 0x2b,
}

const excelErrorNames = new Map(
	Object.entries(excelErrorCodes).map(([name, code]) => [code, name]),
)

// SpreadsheetML future functions include scalar calls and nested calls.
// https://learn.microsoft.com/en-us/openspecs/office_standards/ms-xlsx/5d1b6d44-6fc1-4ecd-8fef-0b27406cc2bf
const excelFutureFunctions = new Set([
	'ANCHORARRAY',
	'ACOT',
	'ACOTH',
	'AGGREGATE',
	'ARABIC',
	'BASE',
	'BETA.DIST',
	'BETA.INV',
	'BINOM.DIST',
	'BINOM.DIST.RANGE',
	'BINOM.INV',
	'BITAND',
	'BITLSHIFT',
	'BITOR',
	'BITRSHIFT',
	'BITXOR',
	'BYCOL',
	'BYROW',
	'CEILING.MATH',
	'CEILING.PRECISE',
	'CHISQ.DIST',
	'CHISQ.DIST.RT',
	'CHISQ.INV',
	'CHISQ.INV.RT',
	'CHISQ.TEST',
	'CHOOSECOLS',
	'CHOOSEROWS',
	'COMBINA',
	'CONCAT',
	'CONFIDENCE.NORM',
	'CONFIDENCE.T',
	'COT',
	'COTH',
	'COVARIANCE.P',
	'COVARIANCE.S',
	'CSC',
	'CSCH',
	'DAYS',
	'DECIMAL',
	'DROP',
	'ERF.PRECISE',
	'ERFC.PRECISE',
	'EXPAND',
	'EXPON.DIST',
	'F.DIST',
	'F.DIST.RT',
	'F.INV',
	'F.INV.RT',
	'F.TEST',
	'FIELDVALUE',
	'FILTERXML',
	'FLOOR.MATH',
	'FLOOR.PRECISE',
	'FORECAST.ETS',
	'FORECAST.ETS.CONFINT',
	'FORECAST.ETS.SEASONALITY',
	'FORECAST.ETS.STAT',
	'FORECAST.LINEAR',
	'FORMULATEXT',
	'GAMMA',
	'GAMMA.DIST',
	'GAMMA.INV',
	'GAMMALN.PRECISE',
	'GAUSS',
	'HSTACK',
	'HYPGEOM.DIST',
	'IFNA',
	'IFS',
	'IMCOSH',
	'IMCOT',
	'IMCSC',
	'IMCSCH',
	'IMSEC',
	'IMSECH',
	'IMSINH',
	'IMTAN',
	'ISFORMULA',
	'ISOMITTED',
	'ISOWEEKNUM',
	'LAMBDA',
	'LET',
	'LOGNORM.DIST',
	'LOGNORM.INV',
	'MAKEARRAY',
	'MAP',
	'MAXIFS',
	'MINIFS',
	'MODE.MULT',
	'MODE.SNGL',
	'MUNIT',
	'NEGBINOM.DIST',
	'NORM.DIST',
	'NORM.INV',
	'NORM.S.DIST',
	'NORM.S.INV',
	'NUMBERVALUE',
	'PDURATION',
	'PERCENTILE.EXC',
	'PERCENTILE.INC',
	'PERCENTRANK.EXC',
	'PERCENTRANK.INC',
	'PERMUTATIONA',
	'PHI',
	'POISSON.DIST',
	'PQSOURCE',
	'PYTHON_STR',
	'PYTHON_TYPE',
	'PYTHON_TYPENAME',
	'QUARTILE.EXC',
	'QUARTILE.INC',
	'QUERYSTRING',
	'RANDARRAY',
	'RANK.AVG',
	'RANK.EQ',
	'REDUCE',
	'REGEXREPLACE',
	'REGEXTEST',
	'RRI',
	'SCAN',
	'SEC',
	'SECH',
	'SEQUENCE',
	'SHEET',
	'SHEETS',
	'SKEW.P',
	'SORTBY',
	'STDEV.P',
	'STDEV.S',
	'SWITCH',
	'T.DIST',
	'T.DIST.2T',
	'T.DIST.RT',
	'T.INV',
	'T.INV.2T',
	'T.TEST',
	'TAKE',
	'TEXTAFTER',
	'TEXTBEFORE',
	'TEXTJOIN',
	'TEXTSPLIT',
	'TOCOL',
	'TOROW',
	'UNICHAR',
	'UNICODE',
	'UNIQUE',
	'VAR.P',
	'VAR.S',
	'VSTACK',
	'WEBSERVICE',
	'WEIBULL.DIST',
	'WRAPCOLS',
	'WRAPROWS',
	'XLOOKUP',
	'XMATCH',
	'XOR',
	'Z.TEST',
])

const excelWorksheetFutureFunctions = new Set(['FILTER', 'PY', 'SORT'])

type TextValidation = Extract<
	NonNullable<WorkbookDropdown['validation']>,
	{ kind: 'text' }
>
const xlsxTextOperators = ['contains', 'notContains', 'equal'] as const

function xlsxTextValidationFormula(
	{ operator, value }: TextValidation,
	cell: string,
) {
	if (
		!value ||
		!/^[\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]+$/u.test(
			value,
		)
	)
		return undefined
	const operand = 'LOWER("' + value.replaceAll('"', '""') + '")'
	const input = 'LOWER(' + cell + '&"")'
	const contains = 'ISNUMBER(FIND(' + operand + ',' + input + '))'
	switch (operator) {
		case 'contains':
			return contains
		case 'notContains':
			return 'NOT(' + contains + ')'
		case 'equal':
			return 'EXACT(' + input + ',' + operand + ')'
	}
}

function readXlsxTextValidation(
	formula: string,
	cell: string,
): TextValidation | undefined {
	const expression = formula.trim().replace(/^=/, '')
	const literal = expression.match(/LOWER\("((?:[^"]|"")*)"\)/)?.[1]
	if (literal === undefined) return undefined
	const value = literal.replaceAll('""', '"')
	if (!value || value !== value.trim() || value.length > 250) return undefined
	for (const operator of xlsxTextOperators) {
		const rule = { kind: 'text', operator, value } as const
		if (xlsxTextValidationFormula(rule, cell) === expression) return rule
	}
}

function rewriteExcelFunctionNames(
	formula: string,
	rewrite: (name: string) => string,
) {
	return formula.replace(
		/"(?:[^"]|"")*"|'(?:[^']|'')*'|[A-Z_][A-Z0-9_.]*(?=\s*\()/gi,
		(token) =>
			token.startsWith('"') || token.startsWith("'") ? token : rewrite(token),
	)
}

function readExcelFormula(formula: string) {
	return decodeWorkbookSpillReferences(
		rewriteExcelFunctionNames(formula, (name) =>
			name.replace(/^_xlfn\.(?:_xlws\.)?/i, ''),
		).replace(
			/"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]|\b_xlpm\.(?=[a-z_])/gi,
			(token) => (token.toLowerCase() === '_xlpm.' ? '' : token),
		),
	)
}

function prefixExcelLambdaParameters(formula: string) {
	if (!/\bLAMBDA\s*\(/i.test(formula)) return formula
	const tokens =
		formula.match(
			/"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[\p{L}_\\][\p{L}\p{N}_.\\]*|\s+|./giu,
		) ?? []
	// Keep whitespace and quoted references intact while tracking argument boundaries.
	const significant = tokens.flatMap((text, index) =>
		/\S/.test(text) ? [{ text, index }] : [],
	)
	const calls: Array<{ name: string; start: number; commas: Array<number> }> =
		[]
	const bindings: Array<{
		name: string
		declaration: number
		start: number
		end: number
		lambda: boolean
	}> = []
	const declarations = new Map<number, boolean>()
	const namePattern = /^[\p{L}_\\][\p{L}\p{N}_.\\]*$/u
	for (const [index, token] of significant.entries()) {
		if (token.text === '(' || token.text === '{') {
			const name =
				token.text === '('
					? (significant[index - 1]?.text.toUpperCase() ?? '')
					: ''
			calls.push({ name, start: index, commas: [] })
		} else if (token.text === ',') {
			calls.at(-1)?.commas.push(index)
		} else if (token.text === ')' || token.text === '}') {
			const call = calls.pop()
			if (call?.name !== 'LAMBDA' && call?.name !== 'LET') continue
			const lambda = call.name === 'LAMBDA'
			const separators = [call.start, ...call.commas, index]
			const body = separators.at(-2)! + 1
			for (
				let argument = 0;
				argument < separators.length - (lambda ? 2 : 3);
				argument += lambda ? 1 : 2
			) {
				const declaration = separators[argument]! + 1
				const name = significant[declaration]!.text
				if (
					separators[argument + 1] !== declaration + 1 ||
					!namePattern.test(name)
				)
					continue
				declarations.set(declaration, lambda)
				bindings.push({
					name: name.toUpperCase(),
					declaration,
					// A LET name shadows a parameter only after its value is bound.
					start: lambda ? body : separators[argument + 2]! + 1,
					end: index,
					lambda,
				})
			}
		}
	}
	bindings.sort((first, second) => second.declaration - first.declaration)
	for (const [position, { text, index }] of significant.entries()) {
		if (!namePattern.test(text)) continue
		const previous = significant[position - 1]?.text
		const next = significant[position + 1]?.text
		if (previous === '!' || next === '!' || next?.startsWith('[')) continue
		const lambda =
			declarations.get(position) ??
			bindings.find(
				(binding) =>
					position >= binding.start &&
					position < binding.end &&
					text.toUpperCase() === binding.name,
			)?.lambda
		if (lambda) tokens[index] = '_xlpm.' + text
	}
	return tokens.join('')
}

function prefixExcelFunctions(formula: string) {
	return rewriteExcelFunctionNames(
		prefixExcelLambdaParameters(formula),
		(name) => {
			const canonical = name.toUpperCase()
			if (excelWorksheetFutureFunctions.has(canonical))
				return '_xlfn._xlws.' + canonical
			return excelFutureFunctions.has(canonical) ? '_xlfn.' + canonical : name
		},
	)
}

const maxXlsxOutlineLevel = 7

function readXlsxOutline(
	axis: WorkbookLineGroup['axis'],
	ids: Array<string>,
	properties: Array<{ level?: number; hidden?: boolean }> | undefined,
) {
	const groups: Array<WorkbookLineGroup> = []
	const collapsed = new Set<number>()
	const intervals = new Set<string>()
	const levels = ids.map((_, index) => properties?.[index]?.level ?? 0)
	for (let level = 1; level <= maxXlsxOutlineLevel; level++) {
		for (let start = 0; start < ids.length;) {
			if (levels[start]! < level) {
				start++
				continue
			}
			let end = start + 1
			while (end < ids.length && levels[end]! >= level) end++
			// OOXML records depth per line. Repeated intervals represent the same group.
			const key = start + ':' + end
			if (!intervals.has(key)) {
				intervals.add(key)
				// A hidden parent already accounts for its descendants' visibility.
				const members = ids.slice(start, end)
				const hidden = members.every(
					(_, offset) => properties?.[start + offset]?.hidden,
				)
				const independentlyHidden = hidden && !collapsed.has(start)
				groups.push({
					id: crypto.randomUUID(),
					axis,
					first: ids[start]!,
					last: ids[end - 1]!,
					...(independentlyHidden && { collapsed: true }),
				})
				if (independentlyHidden)
					for (let index = start; index < end; index++) collapsed.add(index)
			}
			start = end
		}
	}
	const hidden = ids.filter(
		(_, index) => properties?.[index]?.hidden && !collapsed.has(index),
	)
	return { groups, hidden: hidden.length ? hidden : undefined }
}

function xlsxOutlineLevels(
	sheet: WorkspaceWorkbook['sheets'][number],
	axis: WorkbookLineGroup['axis'],
) {
	const levels = new Map<number, number>()
	for (const { start, end } of workbookLineGroups(sheet, axis)) {
		for (let i = start; i <= end; i++)
			levels.set(i, Math.min(maxXlsxOutlineLevel, (levels.get(i) ?? 0) + 1))
	}
	return levels
}

const xlsxSparklineSource =
	/^(?:(?:'((?:[^']|'')+)'|([\p{L}\p{N}_.]+))!)?(\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?)$/iu
const xlsxSparklineCall =
	/^=\s*SPARKLINE\s*\(\s*((?:'(?:[^']|'')+'!|[\p{L}\p{N}_.]+!)?\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?)(?:\s*,\s*\{\s*([^{}]+)\s*\})?\s*\)\s*$/iu
const xlsxSparklineColorOptions = new Set([
	'color',
	'negcolor',
	'axiscolor',
	'markercolor',
	'firstcolor',
	'lastcolor',
	'highcolor',
	'lowcolor',
])
const xlsxSparklineOptions =
	/^(?:"[a-z][a-z0-9]*"\s*,\s*(?:"[#a-z0-9]+"|true|false|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*)(?:;\s*"[a-z][a-z0-9]*"\s*,\s*(?:"[#a-z0-9]+"|true|false|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*)*$/i

function importedSparklineFormula(
	item: XlsxSparkline,
	sheets: ReadonlySet<string>,
) {
	const match = xlsxSparklineSource.exec(item.source)
	if (!match) return undefined
	const name = match[1]?.replaceAll("''", "'") ?? match[2]
	if (name && !sheets.has(name.toLowerCase())) return undefined
	const reference =
		(name ? "'" + name.replaceAll("'", "''") + "'!" : '') + match[3]
	const options = { charttype: item.kind, ...item.options }
	const pairs = Object.entries(options).map(
		([key, value]) =>
			'"' +
			key +
			'",' +
			(typeof value === 'string'
				? '"' + value.replaceAll('"', '""') + '"'
				: String(value)),
	)
	return '=SPARKLINE(' + reference + ',{' + pairs.join(';') + '})'
}

export async function workbookFromXlsx(
	bytes: ArrayBuffer,
): Promise<WorkspaceWorkbook> {
	const [{ read, utils, SSF }, metadata] = await Promise.all([
		import('xlsx'),
		readXlsxSheetMetadata(bytes).catch(() => []),
	])
	const workbook = read(bytes, {
		type: 'array',
		cellDates: false,
		cellFormula: true,
		xlfn: true,
		cellNF: true,
		sheetStubs: true,
		cellStyles: true,
	})
	const cellRange =
		/^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?$/i
	function dropdownReference(formula: string, ownSheet: string) {
		const value = formula.trim().replace(/^=/, '')
		const scope = workbook.SheetNames.indexOf(ownSheet)
		const definitions = workbook.Workbook?.Names?.filter(
			(item) => item.Name.toLowerCase() === value.toLowerCase(),
		)
		const named =
			definitions?.find((item) => item.Sheet === scope) ??
			definitions?.find((item) => item.Sheet === undefined)
		const reference = named?.Ref ?? value
		const split = reference.lastIndexOf('!')
		const requested =
			split < 0
				? ownSheet
				: reference.slice(0, split).replace(/^'|'$/g, '').replaceAll("''", "'")
		const name = workbook.SheetNames.find(
			(candidate) => candidate.toLowerCase() === requested.toLowerCase(),
		)
		const address = reference.slice(split + 1)
		if (!name || !cellRange.test(address)) return
		const { s, e } = utils.decode_range(address.toUpperCase())
		if (s.r <= e.r && s.c <= e.c) return { name, s, e }
	}
	function dropdownOptions(formula: string, ownSheet: string) {
		const value = formula.trim().replace(/^=/, '')
		if (value.startsWith('"') && value.endsWith('"'))
			return value.slice(1, -1).replaceAll('""', '"').split(',')
		const range = dropdownReference(formula, ownSheet)
		if (!range) return []
		const { name, s, e } = range
		const source = workbook.Sheets[name]!
		if ((e.r - s.r + 1) * (e.c - s.c + 1) > 1000) return []
		const options: Array<string> = []
		for (let row = s.r; row <= e.r; row++)
			for (let column = s.c; column <= e.c; column++) {
				const cell: CellObject | undefined =
					source[utils.encode_cell({ r: row, c: column })]
				if (cell && cell.t !== 'e' && cell.v !== undefined && cell.v !== '')
					options.push(
						typeof cell.v === 'string' ? cell.v : (cell.w ?? String(cell.v)),
					)
			}
		return options
	}
	function dateFormat(code: CellObject['z']) {
		if (
			typeof code !== 'string' ||
			!code ||
			/\[[hms]+\]/i.test(code) ||
			!SSF.is_date(code)
		)
			return undefined
		const tokens = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
		const date = /[yd]/i.test(tokens)
		const time = /[hs]/i.test(tokens)
		return time ? (date ? 'datetime' : 'time') : 'date'
	}
	function cellFormat(code: CellObject['z']): WorkbookCellFormat | undefined {
		const exact = (
			Object.keys(workbookFormatCodes) as Array<WorkbookCellFormat>
		).find((format) => workbookFormatCodes[format] === code)
		if (exact || typeof code !== 'string' || !code) return exact
		if (/\[[hms]+\]/i.test(code)) return 'duration'
		const date = dateFormat(code)
		if (date) return date
		const tokens = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
		if (tokens.includes('%')) return 'percent'
		if (/^[0#.,]+E[+-]0+$/i.test(tokens)) return 'scientific'
		// This workbook's currency formatter displays US dollars.
		if (/\[\$\$-[^\]]+\]|"\$"|\\\$/.test(code) || tokens.includes('$'))
			return 'currency'
		if (/^[#,0]+\.00$/.test(tokens)) return 'number'
		return undefined
	}

	const definitions = (workbook.Workbook?.Names ?? []).flatMap((definition) => {
		if (
			definition.Sheet !== undefined ||
			!workbookRangeNameSchema.safeParse(definition.Name).success
		)
			return []
		const match =
			/^(?:'((?:[^']|'')+)'|([^'!]+))!(\$?[A-Z]{1,3}\$?[1-9]\d{0,6})(?::(\$?[A-Z]{1,3}\$?[1-9]\d{0,6}))?$/i.exec(
				definition.Ref,
			)
		if (!match) return []
		const sheetName = match[1]?.replaceAll("''", "'") ?? match[2]
		const first = utils.decode_cell(match[3]!.toUpperCase())
		const last = utils.decode_cell((match[4] ?? match[3]!).toUpperCase())
		if (first.r > last.r || first.c > last.c) return []
		return [{ name: definition.Name, sheetName, first, last }]
	})
	const optionsSheet = (
		workbook.Custprops as Record<string, unknown> | undefined
	)?.[xlsxDropdownSheetProperty]
	const optionsIndex =
		typeof optionsSheet === 'string'
			? workbook.SheetNames.indexOf(optionsSheet)
			: -1
	const optionsDefinitions = definitions.filter(
		({ sheetName }) => sheetName === optionsSheet,
	)
	const usedLists = new Set(
		metadata.flatMap(({ dropdowns }) =>
			dropdowns
				.filter(({ validationType }) => !validationType)
				.map(({ formula }) => formula.replace(/^=/, '').trim().toLowerCase()),
		),
	)
	const optionsSheetIsInternal =
		optionsIndex >= 0 &&
		workbook.Workbook?.Sheets?.[optionsIndex]?.Hidden === 2 &&
		optionsDefinitions.length > 0 &&
		optionsDefinitions.every(
			({ name, first, last }) =>
				name.startsWith(xlsxDropdownNamePrefix) &&
				usedLists.has(name.toLowerCase()) &&
				first.c === 0 &&
				last.c === 0,
		) &&
		workbook.SheetNames.every((name, index) =>
			Object.entries(workbook.Sheets[name]!).every(([address, cell]) => {
				if (address.startsWith('!')) return true
				if (index !== optionsIndex) {
					const formula = typeof cell.f === 'string' ? cell.f.toLowerCase() : ''
					return (
						!optionsDefinitions.some((definition) =>
							formula.includes(definition.name.toLowerCase()),
						) && !formula.includes(String(optionsSheet).toLowerCase())
					)
				}
				const { r, c } = utils.decode_cell(address)
				return (
					c === 0 &&
					cell.t === 's' &&
					!cell.f &&
					!cell.c &&
					!cell.l &&
					optionsDefinitions.some(
						({ first, last }) => r >= first.r && r <= last.r,
					)
				)
			}),
		)
	const namedRanges: Array<WorkbookNamedRange> = []
	const importedAt = Date.now()
	const inputSheetNames = new Set(
		workbook.SheetNames.map((name) => name.toLowerCase()),
	)
	const dropdownsBySheet = workbook.SheetNames.map((name, index) =>
		(metadata[index]?.dropdowns ?? [])
			.flatMap(
				({
					range,
					formula,
					allowInvalid,
					validationType,
					validationOperator,
					upperFormula,
				}) => {
					if (!cellRange.test(range)) return []
					const { s, e } = utils.decode_range(range.toUpperCase())
					if (s.r > e.r || s.c > e.c || e.r >= 1000 || e.c >= 100) return []
					if (validationType === 'custom') {
						const validation = readXlsxTextValidation(
							formula,
							utils.encode_cell(s),
						)
						return validation
							? [
									{
										s,
										e,
										source: undefined,
										options: [],
										allowInvalid,
										validation,
									},
								]
							: []
					}
					if (validationType && validationOperator) {
						const fromSerial = (text: string) => {
							const value = text.trim() ? Number(text) : NaN
							if (validationType !== 'date') return value
							return (
								value +
								(workbook.Workbook?.WBProps?.date1904
									? 1462
									: value < 60
										? 1
										: 0)
							)
						}
						const validation = workbookValidationRangeSchema.safeParse({
							kind:
								validationType === 'date' || validationType === 'textLength'
									? validationType
									: 'number',
							wholeNumbers: validationType === 'whole' ? true : undefined,
							minimum: fromSerial(formula),
							operator:
								validationOperator === 'between'
									? undefined
									: validationOperator,
							maximum:
								upperFormula && workbookValidationNeedsUpper(validationOperator)
									? fromSerial(upperFormula)
									: undefined,
						})
						return validation.success
							? [
									{
										s,
										e,
										source: undefined,
										options: [],
										allowInvalid,
										validation:
											validation.data.kind === 'date' &&
											!validation.data.operator &&
											validation.data.minimum === workbookMinimumDate &&
											validation.data.maximum === workbookMaximumDate
												? { kind: 'validDate' as const }
												: validation.data,
									},
								]
							: []
					}
					const reference = dropdownReference(formula, name)
					const source =
						reference &&
						reference.e.r < 1000 &&
						reference.e.c < 100 &&
						!(optionsSheetIsInternal && reference.name === optionsSheet)
							? reference
							: undefined
					const options = source
						? []
						: [
								...new Set(
									dropdownOptions(formula, name)
										.map((option) => option.trim())
										.filter(Boolean),
								),
							]
					return source || options.length
						? [
								{
									s,
									e,
									source,
									options,
									allowInvalid,
									validation: undefined as WorkbookDropdown['validation'],
								},
							]
						: []
				},
			)
			.slice(0, 50),
	)
	const dropdownSources = new Map<
		string,
		{ rowCount: number; columnCount: number }
	>()
	for (const rules of dropdownsBySheet)
		for (const { source } of rules) {
			if (!source) continue
			const existing = dropdownSources.get(source.name)
			dropdownSources.set(source.name, {
				rowCount: Math.max(existing?.rowCount ?? 0, source.e.r + 1),
				columnCount: Math.max(existing?.columnCount ?? 0, source.e.c + 1),
			})
		}
	const sheets = workbook.SheetNames.flatMap((name, index) => {
		if (optionsSheetIsInternal && index === optionsIndex) return []
		const source = workbook.Sheets[name]!
		const settings = metadata[index]
		const conditionRanges = (settings?.conditions ?? [])
			.flatMap((condition) => {
				if (!cellRange.test(condition.range)) return []
				const { s, e } = utils.decode_range(condition.range.toUpperCase())
				return s.r <= e.r && s.c <= e.c && e.r < 1000 && e.c < 100
					? [{ s, e, condition }]
					: []
			})
			.slice(0, 50)
		const dropdownRanges = dropdownsBySheet[index] ?? []
		const sparklines = new Map(
			(settings?.sparklines ?? []).flatMap((item) => {
				if (!/^\$?[A-Z]{1,3}\$?[1-9]\d{0,6}$/i.test(item.target)) return []
				const cell = utils.decode_cell(item.target.toUpperCase())
				const formula = importedSparklineFormula(item, inputSheetNames)
				return formula && cell.r < 1000 && cell.c < 100
					? [[utils.encode_cell(cell), { formula, ...cell }] as const]
					: []
			}),
		)
		const range = source['!ref'] ? utils.decode_range(source['!ref']) : null
		const sheetDefinitions = definitions.filter(
			(definition) => definition.sheetName === name,
		)
		const mergedRanges = source['!merges'] ?? []
		const rowCount = Math.max(
			range ? range.e.r + 1 : 0,
			...mergedRanges.map(({ e }) => e.r + 1),
			...sheetDefinitions.map(({ last }) => last.r + 1),
			settings?.frozenRows ? settings.frozenRows + 1 : 0,
			...dropdownRanges.map(({ e }) => e.r + 1),
			dropdownSources.get(name)?.rowCount ?? 0,
			...conditionRanges.map(({ e }) => e.r + 1),
			...Array.from(sparklines.values(), ({ r }) => r + 1),
		)
		const columnCount = Math.max(
			range ? range.e.c + 1 : 0,
			...mergedRanges.map(({ e }) => e.c + 1),
			...sheetDefinitions.map(({ last }) => last.c + 1),
			settings?.frozenColumns ? settings.frozenColumns + 1 : 0,
			...dropdownRanges.map(({ e }) => e.c + 1),
			dropdownSources.get(name)?.columnCount ?? 0,
			...conditionRanges.map(({ e }) => e.c + 1),
			...Array.from(sparklines.values(), ({ c }) => c + 1),
		)
		if (rowCount > 1000 || columnCount > 100 || rowCount * columnCount > 10000)
			throw new Error('This sheet is too large for the workbook editor.')
		const dynamicArrays = new Set<string>()
		for (const [address, cell] of Object.entries(source)) {
			if (address.startsWith('!')) continue
			if (
				cell.D &&
				cell.f &&
				cell.F &&
				utils.encode_cell(utils.decode_range(cell.F).s) === address
			)
				dynamicArrays.add(cell.F)
		}
		const isSpillCache = (cell: CellObject | undefined) =>
			Boolean(cell?.F && !cell.f && dynamicArrays.has(cell.F))

		const rows = Array.from({ length: rowCount }, (_, r) =>
			Array.from({ length: columnCount }, (_, c) => {
				const cell: CellObject | undefined = source[utils.encode_cell({ r, c })]
				const value = isSpillCache(cell) ? undefined : cell?.v
				if (cell?.t === 'e' && typeof value === 'number')
					return excelErrorNames.get(value) ?? cell.w ?? ''
				if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
				const format = dateFormat(cell?.z)
				if (
					typeof value === 'number' &&
					(format === 'date' || format === 'datetime')
				) {
					const offset = workbook.Workbook?.WBProps?.date1904
						? 1462
						: value < 60
							? 1
							: 0
					return String(value + offset)
				}
				return String(value ?? '')
			}),
		)
		const sheet = workbookSheetFromRows(rows, name, { formulaLikeText: true })
		const conditions = conditionRanges.flatMap(({ s, e, condition }, index) => {
			const result = conditionalFormatSchema.safeParse({
				...condition,
				value:
					condition.kind === 'formula'
						? readExcelFormula(condition.value)
						: condition.value,
				id: crypto.randomUUID(),
				firstRow: sheet.rows[s.r],
				lastRow: sheet.rows[e.r],
				firstColumn: sheet.columns[s.c],
				lastColumn: sheet.columns[e.c],
				priority: 0 - index,
				createdAt: new Date(importedAt).toISOString(),
			})
			return result.success ? [result.data] : []
		})
		if (conditions.length) sheet.conditionalFormats = conditions
		if (settings?.tabColor) sheet.tabColor = settings.tabColor
		if (settings?.hideGridlines) sheet.hideGridlines = true
		if (settings?.frozenRows)
			sheet.frozenRow = settings.frozenRows === 1 ? true : settings.frozenRows
		if (settings?.frozenColumns)
			sheet.frozenColumn =
				settings.frozenColumns === 1 ? true : settings.frozenColumns
		if (mergedRanges.length > 1000)
			throw new Error(
				'This sheet has too many merged ranges for the workbook editor.',
			)
		if (mergedRanges.length)
			sheet.merges = mergedRanges.flatMap(({ s, e }) => {
				const firstRow = sheet.rows[s.r]
				const lastRow = sheet.rows[e.r]
				const firstColumn = sheet.columns[s.c]
				const lastColumn = sheet.columns[e.c]
				return firstRow && lastRow && firstColumn && lastColumn
					? [
							{
								id: crypto.randomUUID(),
								firstRow,
								lastRow,
								firstColumn,
								lastColumn,
							},
						]
					: []
			})
		if (workbook.Workbook?.Sheets?.[index]?.Hidden) sheet.hidden = true
		for (const [index, column] of sheet.columns.entries()) {
			const info = source['!cols']?.[index]
			const width = info?.wpx
			if (width && Number.isFinite(width)) {
				sheet.columnWidths ??= {}
				sheet.columnWidths[column] = Math.max(
					workbookColumnWidth.min,
					Math.min(workbookColumnWidth.max, Math.round(width)),
				)
			}
		}
		for (const [index, row] of sheet.rows.entries()) {
			const info = source['!rows']?.[index]
			const height = info?.hpt !== undefined ? info.hpt * (4 / 3) : info?.hpx
			if (height && Number.isFinite(height)) {
				sheet.rowHeights ??= {}
				sheet.rowHeights[row] = Math.max(
					workbookRowHeight.min,
					Math.min(workbookRowHeight.max, Math.round(height)),
				)
			}
		}
		const rowOutline = readXlsxOutline('row', sheet.rows, source['!rows'])
		const columnOutline = readXlsxOutline(
			'column',
			sheet.columns,
			source['!cols'],
		)
		const groups = [...rowOutline.groups, ...columnOutline.groups]
		if (groups.length > 100)
			throw new Error(
				'This sheet has too many outline groups for the workbook editor.',
			)
		sheet.lineGroups = groups.length ? groups : undefined
		sheet.hiddenRows = rowOutline.hidden
		sheet.hiddenColumns = columnOutline.hidden
		if (sheet.hiddenRows?.length === sheet.rows.length)
			sheet.hiddenRows =
				sheet.rows.length > 1 ? sheet.hiddenRows.slice(1) : undefined
		if (sheet.hiddenColumns?.length === sheet.columns.length)
			sheet.hiddenColumns =
				sheet.columns.length > 1 ? sheet.hiddenColumns.slice(1) : undefined
		for (let r = 0; r < rowCount; r++)
			for (let c = 0; c < columnCount; c++) {
				const address = utils.encode_cell({ r, c })
				const cell: CellObject | undefined = source[address]
				const layout = settings?.cellLayouts.get(address)
				const sparklineFormula =
					!cell?.f && (cell?.v === undefined || cell.v === '')
						? sparklines.get(address)?.formula
						: undefined
				const error =
					!isSpillCache(cell) && cell?.t === 'e' && typeof cell.v === 'number'
						? excelErrorNames.get(cell.v)
						: undefined
				const typedText =
					!isSpillCache(cell) &&
					!cell?.f &&
					cell?.t === 's' &&
					typeof cell.v === 'string' &&
					(workbookCellBoolean({ input: cell.v }) !== undefined ||
						workbookCellNumber({ input: cell.v }) !== undefined)
				const format = typedText ? 'text' : cellFormat(cell?.z)
				const code = cell?.z
				const numberFormatCode =
					!typedText &&
					typeof code === 'string' &&
					code.length <= 255 &&
					code.toLowerCase() !== 'general' &&
					code !== workbookFormatCodes[format ?? 'text']
						? code || undefined
						: undefined
				const note = cell?.c
					?.filter((entry) => !entry.T)
					.map(({ t }) => t)
					.join('\n\n')
				if (note && note.length > workbookNoteMaxLength)
					throw new Error(
						'An Excel note exceeds the workbook note length limit.',
					)
				const link = workbookLinkSchema.safeParse(cell?.l?.Target)
				if (
					cell?.f ||
					sparklineFormula ||
					error ||
					format ||
					numberFormatCode ||
					note ||
					link.success ||
					layout
				) {
					const key = sheet.rows[r] + ':' + sheet.columns[c]
					sheet.cells[key] = {
						input: cell?.f
							? '=' + readExcelFormula(cell.f)
							: (sparklineFormula ??
								(error ? '=' + error : (sheet.cells[key]?.input ?? ''))),
						format:
							cell?.f || sparklineFormula || error
								? format === 'text'
									? undefined
									: format
								: (format ?? sheet.cells[key]?.format),
						...(numberFormatCode ? { numberFormatCode } : {}),
						...(note ? { note } : {}),
						...(link.success ? { link: link.data } : {}),
						...layout,
					}
				}
			}
		for (const { name, first, last } of sheetDefinitions)
			if (
				!(
					name.startsWith(xlsxDropdownNamePrefix) &&
					usedLists.has(name.toLowerCase())
				)
			)
				namedRanges.push({
					name,
					sheetId: sheet.id,
					firstRow: sheet.rows[first.r]!,
					lastRow: sheet.rows[last.r]!,
					firstColumn: sheet.columns[first.c]!,
					lastColumn: sheet.columns[last.c]!,
				})
		return [sheet]
	})
	const importedSheets = new Map(sheets.map((sheet) => [sheet.name, sheet]))
	for (const [sheetIndex, name] of workbook.SheetNames.entries()) {
		const sheet = importedSheets.get(name)
		if (!sheet) continue
		const rules = (dropdownsBySheet[sheetIndex] ?? []).flatMap(
			({ s, e, source, options, allowInvalid, validation }, index) => {
				const destination = source && importedSheets.get(source.name)
				const parsed = workbookDropdownSchema.safeParse({
					id: crypto.randomUUID(),
					firstRow: sheet.rows[s.r],
					lastRow: sheet.rows[e.r],
					firstColumn: sheet.columns[s.c],
					lastColumn: sheet.columns[e.c],
					source:
						source && destination
							? {
									sheetId: destination.id,
									firstRow: destination.rows[source.s.r],
									lastRow: destination.rows[source.e.r],
									firstColumn: destination.columns[source.s.c],
									lastColumn: destination.columns[source.e.c],
								}
							: undefined,
					options,
					allowInvalid,
					validation,
					createdAt: new Date(importedAt - index).toISOString(),
				})
				return parsed.success ? [parsed.data] : []
			},
		)
		if (rules.length) sheet.dropdowns = rules
	}
	if (sheets[0] && sheets.every((sheet) => sheet.hidden))
		delete sheets[0].hidden
	return { version: 1, sheets, namedRanges }
}

export async function workbookToXlsx(
	workbook: WorkspaceWorkbook,
	title?: string,
) {
	const hasFormulas = workbook.sheets.some(
		(sheet) =>
			sheet.conditionalFormats?.some((rule) => rule.kind === 'formula') ||
			Object.values(sheet.cells).some(
				(cell) => cell.input.startsWith('=') && cell.format !== 'text',
			),
	)
	const [{ utils, write }, calculated] = await Promise.all([
		import('xlsx'),
		hasFormulas
			? loadWorkbookFormulas()
					.then(({ calculateWorkbook }) => calculateWorkbook(workbook))
					.catch(() => undefined)
			: undefined,
	])
	const output = utils.book_new()
	if (title) output.Props = { Title: title }
	const names = new Set<string>()
	const sheetNames = new Map<string, string>()
	for (const sheet of workbook.sheets) {
		const base =
			sheet.name
				.replace(/[\\/?*:[\]]/g, '_')
				.replace(/^'+|'+$/g, '')
				.slice(0, 31) || 'Sheet'
		let name = base.toLowerCase() === 'history' ? base + '_' : base
		for (let suffix = 2; names.has(name.toLowerCase()); suffix++) {
			const tail = ' ' + suffix
			name = base.slice(0, 31 - tail.length) + tail
		}
		names.add(name.toLowerCase())
		sheetNames.set(sheet.id, name)
	}
	const renamedSheets = new Map(
		workbook.sheets.flatMap((sheet) => {
			const name = sheetNames.get(sheet.id)!
			return name === sheet.name
				? []
				: [[sheet.name.toLowerCase(), name] as const]
		}),
	)
	const [rewriteReferences, rewriteFormula] = await Promise.all([
		renamedSheets.size && hasFormulas
			? loadWorkbookSheetReferenceRewriter()
			: undefined,
		hasFormulas ? loadWorkbookExcelFormulaRewriter() : undefined,
	])
	const layouts = new Map<string, Map<string, XlsxCellLayout>>()
	const sparklineLayouts = new Map<string, Array<XlsxSparkline>>()
	for (const sheet of workbook.sheets) {
		const worksheet: WorkSheet = {}
		const cellLayouts = new Map<string, XlsxCellLayout>()
		const bandFill = workbookRowBandFills(sheet)
		layouts.set(sheet.id, cellLayouts)
		const nativeSparklines: Array<XlsxSparkline> = []
		sparklineLayouts.set(sheet.id, nativeSparklines)
		const spillRanges: Array<{
			address: string
			endRow: number
			endColumn: number
		}> = []
		let lastRow = 0
		let lastColumn = 0
		for (const [r, row] of sheet.rows.entries()) {
			for (const [c, column] of sheet.columns.entries()) {
				const band = bandFill(r, c)
				const cell: (typeof sheet.cells)[string] | undefined =
					sheet.cells[row + ':' + column] ?? (band ? { input: '' } : undefined)
				if (!cell) continue
				const {
					alignment,
					verticalAlignment,
					fontSize,
					fontFamily,
					wrap,
					rotation,
					bold,
					italic,
					underline,
					strikethrough,
					textColor,
					fillColor = band,
					borders,
				} = cell
				const styled =
					alignment ||
					verticalAlignment ||
					fontSize ||
					fontFamily ||
					wrap ||
					rotation ||
					bold ||
					italic ||
					underline ||
					strikethrough ||
					textColor ||
					fillColor ||
					borders?.length
				if (
					!(
						cell.input ||
						cell.format ||
						cell.numberFormatCode ||
						cell.checkbox ||
						cell.note ||
						cell.link ||
						styled
					)
				)
					continue
				const target = utils.encode_cell({ r, c })
				if (styled)
					cellLayouts.set(target, {
						alignment,
						verticalAlignment,
						fontSize,
						fontFamily,
						wrap,
						rotation,
						bold,
						italic,
						underline,
						strikethrough,
						textColor,
						fillColor,
						borders,
					})
				lastRow = Math.max(r, lastRow)
				lastColumn = Math.max(c, lastColumn)
				const format =
					cell.format ?? calculated?.format(sheet.id, row + ':' + column)
				const numberFormatCode =
					cell.numberFormatCode ?? (format && workbookFormatCodes[format])
				const boolean = workbookCellBoolean(cell)
				const serialValue =
					isWorkbookDateFormat(cell.format) || cell.format === 'duration'
						? workbookCellNumber(cell)
						: undefined
				if (cell.input.startsWith('=') && cell.format !== 'text') {
					const renamed =
						rewriteReferences?.(cell.input, renamedSheets) ?? cell.input
					const chart = calculated?.sparkline(sheet.id, row + ':' + column)
					const call = chart && xlsxSparklineCall.exec(renamed)
					const reference = call && xlsxSparklineSource.exec(call[1]!)
					const sourceRange = reference
						? utils.decode_range(reference[3]!)
						: undefined
					if (
						chart &&
						chart.kind !== 'bar' &&
						call &&
						(!call[2] || xlsxSparklineOptions.test(call[2].trim())) &&
						reference &&
						sourceRange &&
						(sourceRange.s.r === sourceRange.e.r ||
							sourceRange.s.c === sourceRange.e.c) &&
						Object.entries(chart.options).every(([key, value]) => {
							if (xlsxSparklineColorOptions.has(key))
								return (
									(typeof value === 'string' &&
										/^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(value)) ||
									(typeof value === 'boolean' &&
										key !== 'color' &&
										key !== 'axiscolor')
								)
							if (key === 'linewidth')
								return typeof value === 'number' && value >= 0 && value <= 6
							if (key === 'ymin' || key === 'ymax')
								return typeof value === 'number' && Number.isFinite(value)
							if (key === 'axis' || key === 'rtl')
								return typeof value === 'boolean'
							return (
								key === 'charttype' ||
								(key === 'empty' &&
									['zero', 'ignore', 'gap', 'span'].includes(String(value)))
							)
						})
					) {
						const sourceName =
							reference[1]?.replaceAll("''", "'") ??
							reference[2] ??
							sheetNames.get(sheet.id)!
						nativeSparklines.push({
							kind: chart.kind,
							options: {
								...chart.options,
								color: chart.options.color ?? cell.textColor ?? '#111827',
							},
							source:
								"'" + sourceName.replaceAll("'", "''") + "'!" + reference[3],
							target,
						})
						worksheet[target] = { t: 's', v: '' }
					} else {
						const encoded = encodeWorkbookSpillReferences(renamed)
						const formula = prefixExcelFunctions(
							(rewriteFormula?.(encoded) ?? encoded).slice(1),
						)
						const result = calculated?.result(sheet.id, row + ':' + column)
						const error = calculated?.error(sheet.id, row + ':' + column)
						const errorCode =
							error === undefined ? undefined : excelErrorCodes[error]
						if (errorCode !== undefined)
							worksheet[target] = { t: 'e', f: formula, v: errorCode }
						else if (typeof result === 'boolean')
							worksheet[target] = { t: 'b', f: formula, v: result }
						else if (typeof result === 'string' && result.length <= 32767)
							worksheet[target] = { t: 's', f: formula, v: result }
						else {
							worksheet[target] = {
								t: 'n',
								f: formula,
								v:
									typeof result === 'number'
										? workbookNumberToExcel(result, format)
										: undefined,
							}
						}
						const spill = calculated?.spillRange(sheet.id, row + ':' + column)
						if (spill)
							spillRanges.push({
								address: target,
								endRow: spill.endRow,
								endColumn: spill.endColumn,
							})
					}
				} else if (boolean !== undefined)
					worksheet[target] = { t: 'b', v: boolean }
				else if (serialValue !== undefined)
					worksheet[target] = {
						t: 'n',
						v: workbookNumberToExcel(serialValue, cell.format),
					}
				else if (
					cell.format !== 'text' &&
					/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cell.input) &&
					Number.isFinite(Number(cell.input))
				)
					worksheet[target] = { t: 'n', v: Number(cell.input) }
				else if (!cell.input && numberFormatCode && !cell.link)
					worksheet[target] = { t: 'z' }
				else worksheet[target] = { t: 's', v: cell.input }
				if (numberFormatCode) worksheet[target].z = numberFormatCode
				const link = cell.link ?? calculated?.link(sheet.id, row + ':' + column)
				if (link) worksheet[target].l = { Target: link }
				if (cell.note) {
					const notes = [{ a: 'Kody', t: cell.note }]
					worksheet[target].c = Object.assign(notes, { hidden: true })
				}
			}
		}
		for (const { address, endRow, endColumn } of spillRanges) {
			const start = utils.decode_cell(address)
			const range = utils.encode_range({
				s: start,
				e: { r: endRow, c: endColumn },
			})
			const anchor: CellObject = worksheet[address]
			anchor.F = range
			anchor.D = true
			lastRow = Math.max(lastRow, endRow)
			lastColumn = Math.max(lastColumn, endColumn)
			for (let r = start.r; r <= endRow; r++) {
				for (let c = start.c; c <= endColumn; c++) {
					if (r === start.r && c === start.c) continue
					const target = utils.encode_cell({ r, c })
					const key = sheet.rows[r] + ':' + sheet.columns[c]
					const value = calculated?.result(sheet.id, key)
					const cell: CellObject = worksheet[target] ?? { t: 'z' }
					cell.F = range
					const format =
						sheet.cells[key]?.format ?? calculated?.format(sheet.id, key)
					const code =
						sheet.cells[key]?.numberFormatCode ??
						(format && workbookFormatCodes[format])
					if (code) cell.z = code
					const error = calculated?.error(sheet.id, key)
					const errorCode =
						error === undefined ? undefined : excelErrorCodes[error]
					if (errorCode !== undefined) {
						cell.t = 'e'
						cell.v = errorCode
					} else if (value !== undefined) {
						cell.t =
							typeof value === 'number'
								? 'n'
								: typeof value === 'boolean'
									? 'b'
									: 's'
						cell.v =
							typeof value === 'number'
								? workbookNumberToExcel(value, format)
								: value
					}
					worksheet[target] = cell
				}
			}
		}
		const columnLevels = xlsxOutlineLevels(sheet, 'column')
		const rowLevels = xlsxOutlineLevels(sheet, 'row')
		if (sheet.columnWidths || sheet.hiddenColumns || columnLevels.size) {
			const hidden = workbookHiddenLineIndexes(sheet, 'column')
			worksheet['!cols'] = []
			for (const [index, column] of sheet.columns.entries()) {
				const width = sheet.columnWidths?.[column]
				const level = columnLevels.get(index)
				if (width === undefined && !hidden.has(index) && level === undefined)
					continue
				worksheet['!cols'][index] = {
					wpx: width,
					level,
					...(hidden.has(index) && { hidden: true }),
				}
				lastColumn = Math.max(lastColumn, index)
			}
		}
		if (sheet.rowHeights || sheet.hiddenRows || rowLevels.size) {
			const hidden = workbookHiddenLineIndexes(sheet, 'row')
			worksheet['!rows'] = []
			for (const [index, row] of sheet.rows.entries()) {
				const height = sheet.rowHeights?.[row]
				const level = rowLevels.get(index)
				if (height === undefined && !hidden.has(index) && level === undefined)
					continue
				worksheet['!rows'][index] = {
					hpt: height === undefined ? undefined : height * (3 / 4),
					level,
					...(hidden.has(index) && { hidden: true }),
				}
				lastRow = Math.max(lastRow, index)
			}
		}
		for (const { top, bottom, left, right } of new Set(
			resolveWorkbookMerges(sheet).values(),
		)) {
			;(worksheet['!merges'] ??= []).push({
				s: { r: top, c: left },
				e: { r: bottom, c: right },
			})
			lastRow = Math.max(lastRow, bottom)
			lastColumn = Math.max(lastColumn, right)
		}
		worksheet['!ref'] = utils.encode_range({
			s: { r: 0, c: 0 },
			e: { r: lastRow, c: lastColumn },
		})
		utils.book_append_sheet(output, worksheet, sheetNames.get(sheet.id)!)
	}
	const definitions = (workbook.namedRanges ?? []).flatMap((range) => {
		const source = resolveWorkbookNamedRange(workbook, range)
		if (!source) return []
		const name = sheetNames.get(source.sheet.id)!.replaceAll("'", "''")
		const first =
			'$' + workbookColumnLabel(source.left) + '$' + (source.top + 1)
		const last =
			'$' + workbookColumnLabel(source.right) + '$' + (source.bottom + 1)
		return [{ Name: range.name, Ref: `'${name}'!${first}:${last}` }]
	})
	const definitionNames = new Set(
		definitions.map(({ Name }) => Name.toLowerCase()),
	)
	const optionRows: Array<Array<string>> = []
	let listSheetName = 'Kody Dropdown Options'
	for (let suffix = 2; names.has(listSheetName.toLowerCase()); suffix++)
		listSheetName = 'Kody Dropdown Options ' + suffix
	let nextList = 1
	const sheetMetadata = workbook.sheets.map((sheet) => {
		const frozenRows = Math.min(
			Number(sheet.frozenRow ?? 0),
			sheet.rows.length - 1,
		)
		const frozenColumns = Math.min(
			Number(sheet.frozenColumn ?? 0),
			sheet.columns.length - 1,
		)
		const dropdowns = workbookDropdowns(sheet).flatMap<XlsxDropdown>(
			({ rule, top, left, bottom, right }) => {
				if (rule.validation?.kind === 'text') {
					const start = { r: top, c: left }
					const formula = xlsxTextValidationFormula(
						rule.validation,
						utils.encode_cell(start),
					)
					return formula
						? [
								{
									range: utils.encode_range({
										s: start,
										e: { r: bottom, c: right },
									}),
									formula,
									validationType: 'custom',
									allowInvalid: rule.allowInvalid,
								},
							]
						: []
				}
				if (rule.validation) {
					const { kind, wholeNumbers, operator, minimum, maximum } =
						rule.validation.kind === 'validDate'
							? {
									kind: 'date' as const,
									wholeNumbers: undefined,
									operator: undefined,
									minimum: workbookMinimumDate,
									maximum: workbookMaximumDate,
								}
							: rule.validation
					const toSerial = (value: number) =>
						kind === 'date' ? workbookNumberToExcel(value, 'date') : value
					return [
						{
							range: utils.encode_range({
								s: { r: top, c: left },
								e: { r: bottom, c: right },
							}),
							validationType:
								kind === 'number' ? (wholeNumbers ? 'whole' : 'decimal') : kind,
							validationOperator: operator,
							formula: String(toSerial(minimum)),
							upperFormula:
								maximum !== undefined && workbookValidationNeedsUpper(operator)
									? String(toSerial(maximum))
									: undefined,
							allowInvalid: rule.allowInvalid,
						},
					]
				}
				const source =
					rule.source && resolveWorkbookNamedRange(workbook, rule.source)
				if (rule.source && !source) return []
				const list = rule.options.join(',')
				let formula = '"' + list + '"'
				if (
					source ||
					list.length > 255 ||
					rule.options.some((option) => /[,"\r\n]/.test(option))
				) {
					do {
						formula = xlsxDropdownNamePrefix + nextList++
					} while (definitionNames.has(formula.toLowerCase()))
					definitionNames.add(formula.toLowerCase())
					if (source) {
						const name = sheetNames.get(source.sheet.id)!.replaceAll("'", "''")
						const first =
							'$' + workbookColumnLabel(source.left) + '$' + (source.top + 1)
						const last =
							'$' +
							workbookColumnLabel(source.right) +
							'$' +
							(source.bottom + 1)
						definitions.push({
							Name: formula,
							Ref: `'${name}'!${first}:${last}`,
						})
					} else {
						const first = optionRows.length + 1
						optionRows.push(...rule.options.map((option) => [option]))
						definitions.push({
							Name: formula,
							Ref: `'${listSheetName}'!$A$${first}:$A$${optionRows.length}`,
						})
					}
				}
				return [
					{
						range: utils.encode_range({
							s: { r: top, c: left },
							e: { r: bottom, c: right },
						}),
						formula,
						allowInvalid: rule.allowInvalid,
					},
				]
			},
		)
		const conditions = [...(sheet.conditionalFormats ?? [])]
			.sort(compareWorkbookConditionalRules)
			.flatMap((rule, index): Array<XlsxCondition> => {
				if (!isXlsxCondition(rule.kind)) return []
				const operand = workbookConditionalKinds[rule.kind].operand
				const numeric = operand === 'number' || operand === 'range'
				if (numeric && !Number.isFinite(Number(rule.value))) return []
				if (operand === 'date' && rule.value < '1900-01-01') return []
				const top = sheet.rows.indexOf(rule.firstRow)
				const bottom = sheet.rows.indexOf(rule.lastRow)
				const left = sheet.columns.indexOf(rule.firstColumn)
				const right = sheet.columns.indexOf(rule.lastColumn)
				if (top < 0 || left < 0 || bottom < top || right < left) return []
				const {
					kind,
					value,
					upper,
					wildcards,
					color,
					hideFill,
					textColor,
					bold,
					italic,
					underline,
					strikethrough,
					upperColor,
					midpoint,
					midpointColor,
					scaleTypes,
				} = rule
				return [
					{
						kind,
						value:
							kind === 'formula'
								? '=' +
									prefixExcelFunctions(
										(
											rewriteFormula?.(
												rewriteReferences?.(value, renamedSheets) ?? value,
											) ?? value
										).slice(1),
									)
								: numeric
									? String(Number(value))
									: value,
						upper:
							kind === 'scale'
								? upper
								: kind === 'between' || kind === 'notBetween'
									? String(Number(upper))
									: undefined,
						wildcards,
						color,
						upperColor,
						midpoint,
						midpointColor,
						scaleTypes,
						hideFill,
						textColor,
						bold,
						italic,
						underline,
						strikethrough,
						priority: index + 1,
						range: utils.encode_range({
							s: { r: top, c: left },
							e: { r: bottom, c: right },
						}),
					},
				]
			})
		return {
			tabColor: sheet.tabColor,
			hideGridlines: sheet.hideGridlines,
			frozenRows,
			frozenColumns,
			topLeftCell: utils.encode_cell({ r: frozenRows, c: frozenColumns }),
			cellLayouts: layouts.get(sheet.id)!,
			dropdowns,
			conditions,
			sparklines: sparklineLayouts.get(sheet.id),
		}
	})
	if (optionRows.length) {
		utils.book_append_sheet(
			output,
			utils.aoa_to_sheet(optionRows),
			listSheetName,
		)
		output.Custprops = { [xlsxDropdownSheetProperty]: listSheetName }
	}
	if (optionRows.length || workbook.sheets.some((sheet) => sheet.hidden)) {
		const allHidden = workbook.sheets.every((sheet) => sheet.hidden)
		output.Workbook = {
			...output.Workbook,
			Sheets: workbook.sheets.map((sheet, index) => ({
				Hidden: sheet.hidden && (!allHidden || index > 0) ? 1 : 0,
			})),
		}
		if (optionRows.length) output.Workbook.Sheets!.push({ Hidden: 2 })
	}
	if (definitions.length)
		output.Workbook = { ...output.Workbook, Names: definitions }
	const bytes = write(output, {
		type: 'array',
		bookType: 'xlsx',
		compression: true,
	}) as ArrayBuffer
	return writeXlsxSheetMetadata(bytes, sheetMetadata)
}
