import { z } from 'zod'
import type { RE2JS } from 're2js'
import {
	BooleanNumber,
	CellValueType,
	LifecycleService,
	LifecycleStages,
	LocaleType,
	ObjectMatrix,
	numfmt,
	Univer,
	type ICellData,
	type IRange,
} from '@univerjs/core'
import { FUniver } from '@univerjs/core/facade'
import {
	ArrayValueObject,
	BaseFunction,
	BaseReferenceObject,
	ErrorType,
	ErrorValueObject,
	FormulaDataModel,
	FormulaCalculationSessionService,
	FUNCTION_NAMES_STATISTICAL,
	FUNCTION_NAMES_MATH,
	FUNCTION_NAMES_LOOKUP,
	BooleanValueObject,
	NullValueObject,
	IFunctionService,
	ISheetRowFilteredService,
	NumberValueObject,
	RegisterOtherFormulaService,
	OtherFormulaBizType,
	StringValueObject,
	type BaseValueObject,
	UniverFormulaEnginePlugin,
} from '@univerjs/engine-formula'
import { UniverSheetsPlugin } from '@univerjs/sheets'
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula'
import '@univerjs/engine-formula/facade'
import '@univerjs/sheets/facade'
import '@univerjs/sheets-formula/facade'
import {
	workbookCellNumber,
	workbookLinkSchema,
	compareWorkbookValues,
	resolveWorkbookNamedRange,
	workbookCellBoolean,
	workbookHiddenLineIndexes,
	type WorkspaceWorkbook,
	type WorkbookCellFormat,
} from './workspace-workbook.ts'

import {
	formatWorkbookValue,
	workbookColumnLabel,
	workbookFormatCodes,
} from './workbook-display.ts'

import { encodeWorkbookSpillReferences } from './workbook-spill-references.ts'

import type { WorkbookSparkline } from './workbook-sparkline.ts'
import { runWorkbookQuery } from './workbook-query.ts'

class SparklineFormula extends BaseFunction {
	override minParams = 1
	override maxParams = 2

	private readonly remember: (
		sheetId: string,
		row: number,
		column: number,
		chart: WorkbookSparkline,
	) => void

	constructor(remember: SparklineFormula['remember']) {
		super('SPARKLINE')
		this.remember = remember
	}

	override calculate(data: BaseValueObject, settings?: BaseValueObject) {
		if (data.isError()) return data
		if (settings?.isError()) return settings
		const options: WorkbookSparkline['options'] = Object.create(null)
		if (settings && !settings.isNull()) {
			if (
				!(settings instanceof ArrayValueObject) ||
				settings.getColumnCount() !== 2
			)
				return ErrorValueObject.create(ErrorType.VALUE)
			for (let row = 0; row < settings.getRowCount(); row++) {
				const key = settings.get(row, 0)?.getValue()
				const value = settings.get(row, 1)
				if (value?.isError()) return value
				const option = value?.isBoolean()
					? Boolean(value.getValue())
					: value?.getValue()
				if (
					typeof key === 'string' &&
					(typeof option === 'string' ||
						typeof option === 'number' ||
						typeof option === 'boolean')
				)
					options[key.toLowerCase()] = option
			}
		}
		const kind = String(options.charttype ?? 'line').toLowerCase()
		if (
			kind !== 'line' &&
			kind !== 'bar' &&
			kind !== 'column' &&
			kind !== 'winloss'
		)
			return ErrorValueObject.create(ErrorType.VALUE)
		const values: WorkbookSparkline['values'] = []
		const height = data instanceof ArrayValueObject ? data.getRowCount() : 1
		const width = data instanceof ArrayValueObject ? data.getColumnCount() : 1
		if (height * width > 10_000) return ErrorValueObject.create(ErrorType.NUM)
		for (let row = 0; row < height; row++) {
			for (let column = 0; column < width; column++) {
				const cell =
					data instanceof ArrayValueObject ? data.get(row, column) : data
				if (cell?.isError()) return cell
				if (
					!cell ||
					cell.isNull() ||
					(cell.isString() && cell.getValue() === '')
				) {
					if (options.empty === 'zero') values.push(0)
					else if (
						kind !== 'bar' &&
						(options.empty === 'gap' || options.empty === 'span')
					)
						values.push(null)
				} else if (cell.isNumber()) {
					const value = Number(cell.getValue())
					if (Number.isFinite(value)) values.push(value)
				} else if (options.nan === 'convert') {
					const value = Number(cell.getValue())
					if (Number.isFinite(value)) values.push(value)
				}
			}
		}
		if (!values.some((value) => value !== null))
			return ErrorValueObject.create(ErrorType.NA)
		if (this.subUnitId)
			this.remember(this.subUnitId, this.row, this.column, {
				kind,
				values,
				options,
			})
		return StringValueObject.create('')
	}
}

class BoundedArrayGenerator extends BaseFunction {
	override needsSheetRowColumnCount = true

	private readonly native: BaseFunction

	constructor(native: BaseFunction) {
		super(native.name)
		this.native = native
		this.minParams = native.minParams
		this.maxParams = native.maxParams
	}

	override calculate(...args: Array<BaseValueObject>) {
		// A SUM or INDEX can consume an array even when it would not fit at the output cell.
		// Keep allocations bounded by the sheet and let the engine check the final spill.
		this.native.setSheetRowColumnCount(
			this._rowCount + this.native.row,
			this._columnCount + this.native.column,
		)
		return this.native.calculate(...args)
	}
}

class AnchorArray extends BaseFunction {
	override minParams = 1
	override maxParams = 1
	override needsReferenceObject = true

	override calculate(reference: BaseValueObject | BaseReferenceObject) {
		if (reference instanceof ErrorValueObject) return reference
		if (!(reference instanceof BaseReferenceObject) || !reference.isCell())
			return ErrorValueObject.create(ErrorType.REF)
		const { startRow, startColumn } = reference.getRangePosition()
		const range =
			reference.getCurrentRuntimeActiveArrayFormulaRange()?.[startRow]?.[
				startColumn
			] ??
			reference.getCurrentActiveArrayFormulaRange()?.[startRow]?.[startColumn]
		if (!range) return ErrorValueObject.create(ErrorType.REF)
		const rowCount = range.endRow - range.startRow + 1
		const columnCount = range.endColumn - range.startColumn + 1
		return ArrayValueObject.create({
			calculateValueList: Array.from({ length: rowCount }, (_, row) =>
				Array.from({ length: columnCount }, (_, column) =>
					reference.getCellByPosition(
						range.startRow + row,
						range.startColumn + column,
					),
				),
			),
			rowCount,
			columnCount,
			unitId: reference.getUnitId(),
			sheetId: reference.getSheetId(),
			row: range.startRow,
			column: range.startColumn,
		})
	}
}

// Univer already spills array expressions. Preserve the evaluated result
// when a Sheets formula explicitly wraps one in ARRAYFORMULA.
class ArrayFormula extends BaseFunction {
	override minParams = 1
	override maxParams = 1

	override calculate(value: BaseValueObject) {
		return value
	}
}

class IsoCeiling extends BaseFunction {
	override minParams = 1
	override maxParams = 2

	private readonly ceilingPrecise: BaseFunction

	constructor(ceilingPrecise: BaseFunction) {
		super('ISO.CEILING')
		this.ceilingPrecise = ceilingPrecise
	}

	override calculate(number: BaseValueObject, significance?: BaseValueObject) {
		return significance === undefined
			? this.ceilingPrecise.calculate(number)
			: this.ceilingPrecise.calculate(number, significance)
	}
}

const formulaErrorTypes = new Set<string>(Object.values(ErrorType))

const binaryOperators = {
	ADD: 'plus',
	DIVIDE: 'divided',
	EQ: 'isEqual',
	NE: 'isNotEqual',
	GT: 'isGreaterThan',
	GTE: 'isGreaterThanOrEqual',
	LT: 'isLessThan',
	LTE: 'isLessThanOrEqual',
	POW: 'pow',
} as const

class BinaryOperator extends BaseFunction {
	override minParams = 2
	override maxParams = 2

	constructor(name: keyof typeof binaryOperators) {
		super(name)
		this.operator = binaryOperators[name]
	}

	private readonly operator: (typeof binaryOperators)[keyof typeof binaryOperators]

	override calculate(left: BaseValueObject, right: BaseValueObject) {
		left = operatorScalar(left)
		right = operatorScalar(right)
		if (left.isError()) return left
		if (right.isError()) return right
		return left[this.operator](right)
	}
}

function operatorScalar(value: BaseValueObject) {
	if (!(value instanceof ArrayValueObject)) return value
	if (value.getRowCount() === 1 && value.getColumnCount() === 1) {
		const first = value.get(0, 0)
		if (first) return first
	}
	return ErrorValueObject.create(ErrorType.VALUE)
}

const emailAddress = z.email()
const urlProtocols = new Set([
	'http:',
	'https:',
	'ftp:',
	'gopher:',
	'mailto:',
	'news:',
	'telnet:',
	'aim:',
])

function isSpreadsheetUrl(text: string) {
	if (!text || /[\s\\]/u.test(text)) return false
	const qualified = URL.parse(text)
	if (qualified && urlProtocols.has(qualified.protocol)) {
		if (qualified.protocol === 'mailto:')
			return emailAddress.safeParse(qualified.pathname).success
		return Boolean(qualified.hostname || qualified.pathname)
	}

	// Parse a bare address only if it starts with a domain, including when
	// a port makes the URL parser interpret the domain as a scheme.
	if (!/^[^/?#:@]+\.[^/?#:@]+(?=[:/?#]|$)/u.test(text)) return false
	const url = URL.parse('https://' + text)
	return Boolean(
		url &&
		!url.username &&
		!url.password &&
		/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)\.?$/iu.test(
			url.hostname,
		),
	)
}

const textChecks = {
	ISEMAIL: (value: string) => emailAddress.safeParse(value).success,
	ISURL: isSpreadsheetUrl,
}

class TextCheck extends BaseFunction {
	override minParams = 1
	override maxParams = 1

	private readonly check: keyof typeof textChecks

	constructor(check: keyof typeof textChecks) {
		super(check)
		this.check = check
	}

	override calculate(argument: BaseValueObject) {
		const value = operatorScalar(argument)
		if (value.isError()) return value
		return BooleanValueObject.create(
			value.isString() && textChecks[this.check](String(value.getValue())),
		)
	}
}

const unaryOperators = [
	'UPLUS',
	'UMINUS',
	'UNARY_PERCENT',
	'TO_PURE_NUMBER',
] as const

class UnaryOperator extends BaseFunction {
	override minParams = 1
	override maxParams = 1

	private readonly operator: (typeof unaryOperators)[number]

	constructor(operator: (typeof unaryOperators)[number]) {
		super(operator)
		this.operator = operator
	}

	override calculate(argument: BaseValueObject) {
		const scalar = operatorScalar(argument)
		if (scalar.isError()) return scalar
		if (this.operator === 'TO_PURE_NUMBER') {
			const value = scalar.getValue()
			return scalar.isNumber() && typeof value === 'number'
				? NumberValueObject.create(value)
				: scalar
		}
		const number = scalar.convertToNumberObjectValue()
		if (number.isError()) return number
		if (this.operator === 'UMINUS') return number.getNegative()
		if (this.operator === 'UNARY_PERCENT')
			return number.divided(NumberValueObject.create(100))
		return number
	}
}

const conversionFormats = {
	TO_DATE: 'date',
	TO_DOLLARS: 'currency',
	TO_PERCENT: 'percent',
} as const

function calculatedWorkbookFormat(
	pattern: string | undefined,
): WorkbookCellFormat | undefined {
	if (!pattern) return undefined
	const converted = Object.values(conversionFormats).find(
		(format) => workbookFormatCodes[format] === pattern,
	)
	if (converted) return converted
	if (/\[[hms]+\]/i.test(pattern)) return 'duration'
	const tokens = pattern.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
	const date = /[yd]/i.test(tokens)
	const time = /[hs]/i.test(tokens)
	return date ? (time ? 'datetime' : 'date') : time ? 'time' : undefined
}

class FormatConversion extends BaseFunction {
	override minParams = 1
	override maxParams = 1

	private readonly conversion: keyof typeof conversionFormats

	constructor(conversion: keyof typeof conversionFormats) {
		super(conversion)
		this.conversion = conversion
	}

	override calculate(argument: BaseValueObject) {
		const value = operatorScalar(argument)
		if (!value.isNumber()) return value
		return NumberValueObject.create(
			Number(value.getValue()),
			workbookFormatCodes[conversionFormats[this.conversion]],
		)
	}
}

const directFormulaTextCall =
	/(?<![\p{L}\p{N}_.!])FORMULATEXT\s*\(\s*(?:('(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?\$?([A-Z]{1,3})\$?([1-9]\d*)(?:\s*:\s*\$?([A-Z]{1,3})\$?([1-9]\d*))?\s*\)|"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]/giu

function resolveDirectFormulaText(
	input: string,
	currentSheet: WorkspaceWorkbook['sheets'][number],
	sheetsByName: ReadonlyMap<string, WorkspaceWorkbook['sheets'][number]>,
) {
	if (!/\bFORMULATEXT\s*\(/i.test(input)) return input
	const columnNumber = (letters: string) =>
		Array.from(letters.toUpperCase()).reduce(
			(number, letter) => number * 26 + letter.charCodeAt(0) - 64,
			0,
		)
	// Direct references only need the saved formula, so they have no value dependency.
	return input.replace(
		directFormulaTextCall,
		(
			token,
			qualifier: string | undefined,
			firstColumn: string | undefined,
			firstRow: string | undefined,
			lastColumn: string | undefined,
			lastRow: string | undefined,
		) => {
			if (!firstColumn || !firstRow) return token
			const sheet = qualifier
				? sheetsByName.get(
						(qualifier.startsWith("'")
							? qualifier.slice(1, -1).replaceAll("''", "'")
							: qualifier
						).toLowerCase(),
					)
				: currentSheet
			const row = Math.min(Number(firstRow), Number(lastRow ?? firstRow)) - 1
			const column =
				Math.min(
					columnNumber(firstColumn),
					columnNumber(lastColumn ?? firstColumn),
				) - 1
			const cell = sheet?.cells[sheet.rows[row] + ':' + sheet.columns[column]]
			if (cell?.format === 'text' || !cell?.input.startsWith('=')) return 'NA()'
			return '"' + cell.input.replaceAll('"', '""') + '"'
		},
	)
}

class FormulaText extends BaseFunction {
	override minParams = 1
	override maxParams = 1
	override needsReferenceObject = true
	private readonly sheets: Map<string, WorkspaceWorkbook['sheets'][number]>

	constructor(sheets: WorkspaceWorkbook['sheets']) {
		super('FORMULATEXT')
		this.sheets = new Map(sheets.map((sheet) => [sheet.id, sheet]))
	}

	override calculate(reference: BaseValueObject | BaseReferenceObject) {
		if (!(reference instanceof BaseReferenceObject))
			return ErrorValueObject.create(ErrorType.NA)
		const sheet = this.sheets.get(reference.getSheetId())
		if (!sheet) return ErrorValueObject.create(ErrorType.NA)
		const { startRow, startColumn } = reference.getRangePosition()
		const key = sheet.rows[startRow] + ':' + sheet.columns[startColumn]
		const cell = sheet.cells[key]
		return cell?.format !== 'text' && cell?.input.startsWith('=')
			? StringValueObject.create(cell.input)
			: ErrorValueObject.create(ErrorType.NA)
	}
}

class ToText extends BaseFunction {
	override minParams = 1
	override maxParams = 1
	override needsReferenceObject = true
	private readonly sheets: Map<string, WorkspaceWorkbook['sheets'][number]>

	constructor(sheets: WorkspaceWorkbook['sheets']) {
		super('TO_TEXT')
		this.sheets = new Map(sheets.map((sheet) => [sheet.id, sheet]))
	}

	override calculate(argument: BaseValueObject | BaseReferenceObject) {
		let cell: WorkspaceWorkbook['sheets'][number]['cells'][string] | undefined
		if (argument instanceof BaseReferenceObject) {
			const sheet = this.sheets.get(argument.getSheetId())
			const { startRow, startColumn } = argument.getRangePosition()
			if (sheet)
				cell =
					sheet.cells[sheet.rows[startRow] + ':' + sheet.columns[startColumn]]
			argument = argument.toArrayValueObject()
		}
		const value = operatorScalar(argument)
		if (value.isNull()) return StringValueObject.create('')
		if (!value.isNumber()) return value
		const number = Number(value.getValue())
		return StringValueObject.create(
			formatWorkbookValue(
				String(number),
				cell?.format ?? calculatedWorkbookFormat(value.getPattern()),
				number,
				cell?.numberFormatCode,
				numfmt.format,
			),
		)
	}
}

const regexFormulaNames = [
	'REGEXMATCH',
	'REGEXEXTRACT',
	'REGEXREPLACE',
] as const

function regexFormulaText(value: BaseValueObject) {
	if (value.isNull()) return ''
	if (value.isBoolean()) return value.getValue() ? 'TRUE' : 'FALSE'
	return String(value.getValue())
}

class RegexFormula extends BaseFunction {
	override minParams: number
	override maxParams: number
	private readonly operation: (typeof regexFormulaNames)[number]
	private readonly engine: typeof RE2JS
	private readonly patterns = new Map<string, RE2JS | null>()

	constructor(
		operation: (typeof regexFormulaNames)[number],
		engine: typeof RE2JS,
	) {
		super(operation)
		this.operation = operation
		this.engine = engine
		this.minParams = this.maxParams = operation === 'REGEXREPLACE' ? 3 : 2
	}

	private pattern(source: string) {
		const cached = this.patterns.get(source)
		if (cached !== undefined) return cached
		let pattern: RE2JS | null
		try {
			pattern = this.engine.compile(source, this.engine.DISABLE_UNICODE_GROUPS)
		} catch {
			pattern = null
		}
		if (this.patterns.size < 64) this.patterns.set(source, pattern)
		return pattern
	}

	override calculate(...args: Array<BaseValueObject>) {
		const values = args.map(operatorScalar)
		const error = values.find((value) => value.isError())
		if (error) return error
		const [text, expression, replacement] = values.map(regexFormulaText)
		const pattern = this.pattern(expression!)
		if (!pattern) return ErrorValueObject.create(ErrorType.VALUE)
		if (this.operation === 'REGEXMATCH')
			return BooleanValueObject.create(pattern.test(text!))

		const matcher = pattern.matcher(text!)
		if (this.operation === 'REGEXREPLACE') {
			try {
				return StringValueObject.create(matcher.replaceAll(replacement!, true))
			} catch {
				return ErrorValueObject.create(ErrorType.VALUE)
			}
		}
		if (!matcher.find()) return ErrorValueObject.create(ErrorType.NA)
		const groups = matcher.groupCount()
		if (groups <= 1)
			return StringValueObject.create(matcher.group(groups) ?? '')
		return ArrayValueObject.create({
			calculateValueList: [
				Array.from({ length: groups }, (_, index) =>
					StringValueObject.create(matcher.group(index + 1) ?? ''),
				),
			],
			rowCount: 1,
			columnCount: groups,
			unitId: this.unitId ?? '',
			sheetId: this.subUnitId ?? '',
			row: this.row,
			column: this.column,
		})
	}
}

class CountUnique extends BaseFunction {
	override calculate(...values: Array<BaseValueObject>) {
		if (values.length === 0) return ErrorValueObject.create(ErrorType.NA)

		const unique = new Set<string | number | boolean>()
		for (const argument of values) {
			const rows =
				argument instanceof ArrayValueObject
					? argument.getArrayValue()
					: [[argument]]
			for (const row of rows) {
				for (const value of row) {
					if (!value || value.isNull()) continue
					if (value.isError()) return value
					unique.add(value.getValue())
				}
			}
		}
		return NumberValueObject.create(unique.size)
	}
}

// COUNTIFS takes references. This adapter supplies one cell from a range
// that the formula engine has already resolved for COUNTUNIQUEIFS.
class CriterionCellReference extends BaseReferenceObject {
	private readonly cell: BaseValueObject

	constructor(cell: BaseValueObject) {
		super('')
		this.cell = cell
	}

	override toArrayValueObject() {
		return ArrayValueObject.create({
			calculateValueList: [[this.cell]],
			rowCount: 1,
			columnCount: 1,
			unitId: '',
			sheetId: '',
			row: 0,
			column: 0,
		})
	}
}

class CountUniqueIfs extends BaseFunction {
	override minParams = 3
	override maxParams = 255
	override needsReferenceObject = true

	private readonly countIfs: BaseFunction

	constructor(countIfs: BaseFunction) {
		super('COUNTUNIQUEIFS')
		this.countIfs = countIfs
	}

	override calculate(
		source: BaseValueObject | BaseReferenceObject,
		...pairs: Array<BaseValueObject | BaseReferenceObject>
	) {
		if (pairs.length % 2 || !(source instanceof BaseReferenceObject))
			return ErrorValueObject.create(ErrorType.VALUE)
		const values = source.toArrayValueObject()
		const conditions: Array<{
			range: ArrayValueObject
			criterion: BaseValueObject
		}> = []
		for (let index = 0; index < pairs.length; index += 2) {
			const reference = pairs[index]
			const input = pairs[index + 1]!
			if (!(reference instanceof BaseReferenceObject))
				return ErrorValueObject.create(ErrorType.VALUE)
			const range = reference.toArrayValueObject()
			if (
				range.getRowCount() !== values.getRowCount() ||
				range.getColumnCount() !== values.getColumnCount()
			)
				return ErrorValueObject.create(ErrorType.VALUE)
			const criterion = operatorScalar(
				input instanceof BaseReferenceObject
					? input.toArrayValueObject()
					: input,
			)
			if (criterion.isError()) return criterion
			conditions.push({ range, criterion })
		}

		const unique = new Set<string | number | boolean>()
		for (const [row, entries] of values.getArrayValue().entries()) {
			for (const [column, value] of entries.entries()) {
				if (!value || value.isNull()) continue
				const args = conditions.flatMap(({ range, criterion }) => [
					new CriterionCellReference(
						range.get(row, column) ?? NullValueObject.create(),
					),
					criterion,
				])
				// Univer's BaseFunction type omits references even though COUNTIFS requires them.
				const calculate = this.countIfs.calculate as (
					...values: Array<BaseValueObject | BaseReferenceObject>
				) => BaseValueObject
				const matches = calculate.call(this.countIfs, ...args)
				if (matches.isError()) return matches
				if (matches.getValue() !== 1) continue
				if (value.isError()) return value
				unique.add(value.getValue())
			}
		}
		return NumberValueObject.create(unique.size)
	}
}

class Filter extends BaseFunction {
	override minParams = 2
	override maxParams = 255

	private readonly nativeFilter: BaseFunction

	constructor(nativeFilter: BaseFunction) {
		super('FILTER')
		this.nativeFilter = nativeFilter
	}

	override calculate(
		source: BaseValueObject,
		first: BaseValueObject,
		...remaining: Array<BaseValueObject>
	) {
		if (source.isError()) return source
		if (first.isError()) return first
		const noMatch = ErrorValueObject.create(ErrorType.NA)
		// Imported Excel formulas can supply a scalar value for an empty result.
		if (
			remaining.length === 1 &&
			!(remaining[0] instanceof ArrayValueObject) &&
			(!remaining[0]?.isBoolean() || first instanceof ArrayValueObject)
		) {
			return this.nativeFilter.calculate(source, first, remaining[0]!)
		}
		if (!remaining.length)
			return this.nativeFilter.calculate(source, first, noMatch)

		const masks = [first, ...remaining]
		const shape =
			first instanceof ArrayValueObject
				? [first.getRowCount(), first.getColumnCount()]
				: [1, 1]
		const [rows, columns] = shape as [number, number]
		const combined = Array.from({ length: rows }, () =>
			Array<boolean>(columns).fill(true),
		)
		for (const mask of masks) {
			if (mask.isError()) return mask
			const values =
				mask instanceof ArrayValueObject ? mask.getArrayValue() : [[mask]]
			if (values.length !== rows || values[0]?.length !== columns)
				return ErrorValueObject.create(ErrorType.VALUE)
			for (const [row, entries] of values.entries()) {
				for (const [column, entry] of entries.entries()) {
					if (entry?.isError()) return entry
					const value = entry?.isString()
						? entry.convertToNumberObjectValue()
						: entry
					if (value?.isError()) return value
					combined[row]![column] &&= Boolean(Number(value?.getValue()))
				}
			}
		}
		const include = ArrayValueObject.create({
			calculateValueList: combined.map((row) =>
				row.map((value) => BooleanValueObject.create(value)),
			),
			rowCount: rows,
			columnCount: columns,
			unitId: this.unitId ?? '',
			sheetId: this.subUnitId ?? '',
			row: this.row,
			column: this.column,
		})
		return this.nativeFilter.calculate(source, include, noMatch)
	}
}

class SortRows extends BaseFunction {
	protected sortRows(
		source: BaseValueObject,
		sortBy: Array<BaseValueObject>,
		count = Infinity,
		mode = 0,
	) {
		if (source.isError()) return source
		if (sortBy.length % 2) return ErrorValueObject.create(ErrorType.VALUE)
		const rows =
			source instanceof ArrayValueObject ? source.getArrayValue() : [[source]]
		const width = rows[0]?.length ?? 0
		if (!width) return ErrorValueObject.create(ErrorType.NA)

		const rules: Array<{ values: Array<string | number>; ascending: boolean }> =
			[]
		const sortValue = (value?: BaseValueObject | null | void) => {
			if (!value || value.isNull()) return ''
			const raw = value.getValue()
			return typeof raw === 'boolean' ? String(raw).toUpperCase() : raw
		}
		for (let index = 0; index < sortBy.length; index += 2) {
			const key = sortBy[index]!
			const order = operatorScalar(sortBy[index + 1]!)
			if (key.isError()) return key
			if (order.isError()) return order
			const ascending = order.getValue()
			if (typeof ascending !== 'boolean')
				return ErrorValueObject.create(ErrorType.VALUE)
			if (key instanceof ArrayValueObject) {
				if (key.getColumnCount() !== 1 || key.getRowCount() !== rows.length)
					return ErrorValueObject.create(ErrorType.VALUE)
				rules.push({
					values: key.getArrayValue().map((row) => sortValue(row[0])),
					ascending,
				})
			} else {
				const column = Number(key.getValue()) - 1
				if (!Number.isInteger(column) || column < 0 || column >= width)
					return ErrorValueObject.create(ErrorType.VALUE)
				rules.push({
					values: rows.map((row) => sortValue(row[column])),
					ascending,
				})
			}
		}
		if (!rules.length) {
			for (let column = 0; column < width; column++)
				rules.push({
					values: rows.map((row) => sortValue(row[column])),
					ascending: true,
				})
		}

		const compare = (left: number, right: number) => {
			for (const rule of rules) {
				const order = compareWorkbookValues(
					rule.values[left]!,
					rule.values[right]!,
					rule.ascending ? 'ascending' : 'descending',
				)
				if (order) return order
			}
			return 0
		}
		const sorted = rows.map((_, index) => index).sort(compare)
		const result: typeof rows = []
		let groups = 0
		for (const [position, index] of sorted.entries()) {
			const isTie =
				mode !== 0 &&
				position > 0 &&
				compare(sorted[position - 1]!, index) === 0
			if (!isTie) groups++
			if (mode === 0 && position >= count) break
			if (mode === 1 && position >= count && !isTie) break
			if (mode >= 2 && groups > count) break
			if (mode === 2 && isTie) continue
			result.push(rows[index]!)
		}

		return ArrayValueObject.create({
			calculateValueList: result,
			rowCount: result.length,
			columnCount: width,
			unitId: this.unitId ?? '',
			sheetId: this.subUnitId ?? '',
			row: this.row,
			column: this.column,
		})
	}
}

class SortN extends SortRows {
	override minParams = 1
	override maxParams = 255

	override calculate(
		source: BaseValueObject,
		limit?: BaseValueObject,
		ties?: BaseValueObject,
		...sortBy: Array<BaseValueObject>
	) {
		if (source.isError()) return source
		const count =
			limit && !limit.isNull() ? Number(operatorScalar(limit).getValue()) : 1
		const mode =
			ties && !ties.isNull() ? Number(operatorScalar(ties).getValue()) : 0
		if (!Number.isInteger(count) || count < 1 || ![0, 1, 2, 3].includes(mode))
			return ErrorValueObject.create(ErrorType.VALUE)

		return this.sortRows(source, sortBy, count, mode)
	}
}

class Sort extends SortRows {
	override minParams = 1
	override maxParams = 255

	private readonly excelSort: BaseFunction

	constructor(excelSort: BaseFunction) {
		super('SORT')
		this.excelSort = excelSort
	}

	override calculate(
		source: BaseValueObject,
		...sortBy: Array<BaseValueObject>
	) {
		const order = sortBy[1]
		if (sortBy.length <= 3 && (!order || !operatorScalar(order).isBoolean()))
			return this.excelSort.calculate(source, ...sortBy)
		return this.sortRows(source, sortBy)
	}
}

class Hyperlink extends BaseFunction {
	override minParams = 1
	override maxParams = 2

	override calculate(address: BaseValueObject, label?: BaseValueObject) {
		const url = operatorScalar(address)
		const title = label && operatorScalar(label)
		if (url.isError()) return url
		if (title?.isError()) return title
		const raw = url.isNull() ? '' : String(url.getValue())
		const text =
			!title || title.isNull()
				? raw
				: title.isBoolean()
					? String(title.getValue()).toUpperCase()
					: String(title.getValue())
		const candidate = raw.trim()
		const parsed = workbookLinkSchema.safeParse(
			candidate && !/^[a-z][a-z0-9+.-]*:/i.test(candidate)
				? 'http://' + candidate
				: candidate,
		)
		const result = new StringValueObject(text)
		return parsed.success
			? result.withCustomData({ workbookLink: parsed.data })
			: result
	}
}

class Join extends BaseFunction {
	override calculate(
		delimiter?: BaseValueObject,
		...values: Array<BaseValueObject>
	) {
		if (!delimiter || values.length === 0)
			return ErrorValueObject.create(ErrorType.NA)
		if (delimiter instanceof ArrayValueObject) {
			const [[first] = []] = delimiter.getArrayValue()
			if (
				delimiter.getRowCount() !== 1 ||
				delimiter.getColumnCount() !== 1 ||
				!first
			)
				return ErrorValueObject.create(ErrorType.VALUE)
			delimiter = first
		}
		if (delimiter.isError()) return delimiter

		const parts: Array<string> = []
		for (const argument of values) {
			let entries
			if (argument instanceof ArrayValueObject) {
				if (argument.getRowCount() > 1 && argument.getColumnCount() > 1)
					return ErrorValueObject.create(ErrorType.VALUE)
				entries = argument.getArrayValue().flat()
			} else {
				entries = [argument]
			}
			for (const value of entries) {
				if (value?.isError()) return value
				parts.push(value ? this.text(value) : '')
			}
		}
		return StringValueObject.create(parts.join(this.text(delimiter)))
	}

	private text(value: BaseValueObject) {
		if (value.isNull()) return ''
		const raw = value.getValue()
		return typeof raw === 'boolean' ? String(raw).toUpperCase() : String(raw)
	}
}

class Split extends BaseFunction {
	override minParams = 2
	override maxParams = 4

	override calculate(
		text: BaseValueObject,
		delimiter: BaseValueObject,
		splitByEach?: BaseValueObject,
		removeEmpty?: BaseValueObject,
	) {
		const separator = operatorScalar(delimiter)
		const splitEach = splitByEach && operatorScalar(splitByEach)
		const skipEmpty = removeEmpty && operatorScalar(removeEmpty)
		for (const option of [separator, splitEach, skipEmpty])
			if (option?.isError()) return option
		const separatorText = separator.isNull() ? '' : String(separator.getValue())
		if (!separatorText) return ErrorValueObject.create(ErrorType.VALUE)
		const splitPattern =
			splitEach?.getValue() !== false &&
			splitEach?.getValue() !== 0 &&
			[...separatorText].length > 1
				? new RegExp(
						[...new Set(separatorText)]
							.map((character) =>
								character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
							)
							.join('|'),
						'u',
					)
				: separatorText
		const input =
			text instanceof ArrayValueObject
				? text.getArrayValue().map((row) => row[0] ?? NullValueObject.create())
				: [text]
		const rows = input.map((value) => {
			if (value.isError()) return [value]
			if (value.isNull() || value.getValue() === '')
				return [ErrorValueObject.create(ErrorType.VALUE)]
			const fragments = String(value.getValue()).split(splitPattern)
			const values =
				skipEmpty?.getValue() === false || skipEmpty?.getValue() === 0
					? fragments
					: fragments.filter(Boolean)
			if (!values.length) return [ErrorValueObject.create(ErrorType.VALUE)]
			return values.map((input) => {
				const number = workbookCellNumber({ input })
				return number === undefined
					? StringValueObject.create(input)
					: NumberValueObject.create(number)
			})
		})
		const width = Math.max(1, ...rows.map((row) => row.length))
		if (rows.length === 1 && width === 1) return rows[0]![0]!
		return ArrayValueObject.create({
			calculateValueList: rows.map((row) =>
				Array.from(
					{ length: width },
					(_, column) => row[column] ?? NullValueObject.create(),
				),
			),
			rowCount: rows.length,
			columnCount: width,
			unitId: this.unitId ?? '',
			sheetId: this.subUnitId ?? '',
			row: this.row,
			column: this.column,
		})
	}
}

class QueryFormula extends BaseFunction {
	override minParams = 2
	override maxParams = 3
	override needsReferenceObject = true

	private readonly regex: typeof RE2JS

	constructor(regex: typeof RE2JS) {
		super('QUERY')
		this.regex = regex
	}

	override calculate(
		source: BaseValueObject | BaseReferenceObject,
		query: BaseValueObject | BaseReferenceObject,
		headers?: BaseValueObject | BaseReferenceObject,
	) {
		const array = (value: BaseValueObject | BaseReferenceObject) =>
			value instanceof BaseReferenceObject ? value.toArrayValueObject() : value
		const input = array(source)
		const text = operatorScalar(array(query))
		const header = headers && operatorScalar(array(headers))
		if (input.isError()) return input
		if (text.isError()) return text
		if (header?.isError()) return header
		if (!text.isString() || (header && !header.isNull() && !header.isNumber()))
			return ErrorValueObject.create(ErrorType.VALUE)
		const startColumn =
			source instanceof BaseReferenceObject
				? source.getRangePosition().startColumn
				: 0
		const entries =
			input instanceof ArrayValueObject ? input.getArrayValue() : [[input]]
		try {
			const { rows, formats } = runWorkbookQuery(
				entries.map((row) =>
					row.map((value) => {
						if (!value || value.isNull() || value.isError()) return null
						if (value.isBoolean()) return Boolean(value.getValue())
						const scalar = value.getValue()
						return (typeof scalar === 'number' || typeof scalar === 'string') &&
							scalar !== ''
							? scalar
							: null
					}),
				),
				String(text.getValue()),
				header && !header.isNull() ? Number(header.getValue()) : undefined,
				startColumn,
				this.regex,
			)
			if (!rows.length) return ErrorValueObject.create(ErrorType.NA)
			const calculateValueList = rows.map((row) =>
				row.map((value, column) =>
					value === null
						? NullValueObject.create()
						: typeof value === 'boolean'
							? BooleanValueObject.create(value)
							: typeof value === 'number'
								? NumberValueObject.create(value, formats[column])
								: StringValueObject.create(String(value)),
				),
			)
			if (rows.length === 1 && rows[0]!.length === 1)
				return calculateValueList[0]![0]!
			return ArrayValueObject.create({
				calculateValueList,
				rowCount: rows.length,
				columnCount: rows[0]!.length,
				unitId: this.unitId ?? '',
				sheetId: this.subUnitId ?? '',
				row: this.row,
				column: this.column,
			})
		} catch {
			return ErrorValueObject.create(ErrorType.VALUE)
		}
	}
}

export const workbookExtraFormulaNames = [
	'ARRAYFORMULA',
	'COUNTUNIQUE',
	'COUNTUNIQUEIFS',
	'ISO.CEILING',
	...Object.keys(textChecks),
	'JOIN',
	'QUERY',
	'MINUS',
	'MULTIPLY',
	'SORTN',
	'SPLIT',
	'TO_TEXT',
	...Object.keys(binaryOperators),
	...unaryOperators,
	...Object.keys(conversionFormats),
]

export async function calculateWorkbook(
	workbook: WorkspaceWorkbook,
	filteredRows?: ReadonlyMap<string, ReadonlySet<number>>,
) {
	const univer = new Univer({
		locale: LocaleType.EN_US,
		locales: { [LocaleType.EN_US]: {} },
	})
	try {
		univer.registerPlugin(UniverFormulaEnginePlugin)
		univer.registerPlugin(UniverSheetsPlugin)
		univer.registerPlugin(UniverSheetsFormulaPlugin)
		const api = FUniver.newAPI(univer)
		const positions: Array<{
			sheetId: string
			key: string
			row: number
			column: number
		}> = []
		const sheetsByName = new Map<string, WorkspaceWorkbook['sheets'][number]>()
		const engineNames = new Map(
			workbook.sheets.map((sheet) => {
				let name = sheet.name
				for (let suffix = 2; sheetsByName.has(name.toLowerCase()); suffix++)
					name = sheet.name + ' ' + suffix
				sheetsByName.set(name.toLowerCase(), sheet)
				return [sheet.id, name]
			}),
		)
		const sheets = Object.fromEntries(
			workbook.sheets.map((sheet) => {
				const name = engineNames.get(sheet.id)!
				const cellData: Record<number, Record<number, ICellData>> = {}
				const rows = new Map(sheet.rows.map((id, index) => [id, index]))
				const columns = new Map(sheet.columns.map((id, index) => [id, index]))
				for (const [key, cell] of Object.entries(sheet.cells)) {
					const [rowId, columnId] = key.split(':')
					const row = rows.get(rowId!)
					const column = columns.get(columnId!)
					if (
						row === undefined ||
						column === undefined ||
						(!cell.input && !cell.checkbox)
					)
						continue
					const data = (cellData[row] ??= {})
					if (cell.format !== 'text' && cell.input.startsWith('=')) {
						data[column] = {
							f: encodeWorkbookSpillReferences(
								resolveDirectFormulaText(cell.input, sheet, sheetsByName),
							),
						}
						positions.push({ sheetId: sheet.id, key, row, column })
					} else {
						const boolean = workbookCellBoolean(cell)
						const number = workbookCellNumber(cell)
						data[column] =
							boolean !== undefined
								? { t: CellValueType.BOOLEAN, v: boolean ? 1 : 0 }
								: number !== undefined
									? { t: CellValueType.NUMBER, v: number }
									: {
											t: formulaErrorTypes.has(cell.input)
												? CellValueType.FORCE_STRING
												: CellValueType.STRING,
											v: cell.input,
										}
					}
					if (cell.format && cell.format !== 'text')
						data[column]!.s = {
							n: { pattern: workbookFormatCodes[cell.format] },
						}
				}
				const hiddenRows = workbookHiddenLineIndexes(sheet, 'row')
				if (hiddenRows.size === sheet.rows.length) hiddenRows.delete(0)
				const rowData = Object.fromEntries(
					[...hiddenRows].map((row) => [row, { hd: BooleanNumber.TRUE }]),
				)
				return [
					sheet.id,
					{
						id: sheet.id,
						name,
						rowCount: Math.max(1, sheet.rows.length),
						columnCount: Math.max(1, sheet.columns.length),
						cellData,
						rowData,
					},
				]
			}),
		)
		const source = new Map(
			workbook.sheets.map((sheet) => [sheet.id, sheet.cells]),
		)
		const computed = new Map<string, string>()
		const formulaIssues = new Map<string, string>()
		const errors = new Map<string, string>()
		const computedFormats = new Map<string, WorkbookCellFormat>()
		const computedNumberFormats = new Map<string, string>()
		const calculatedSparklines = new Map<string, WorkbookSparkline>()
		const sparklines = new Map<string, WorkbookSparkline>()
		const computedLinks = new Map<string, string>()
		const spillRanges = new Map<string, IRange>()
		const spillOrigins = new Map<string, { row: number; column: number }>()
		const results = new Map<string, number | string | boolean>()
		const conditionalMatches = new Map<string, Set<string>>()
		const conditionalFormulas = workbook.sheets.flatMap((sheet) =>
			(sheet.conditionalFormats ?? []).flatMap((rule) => {
				if (rule.kind !== 'formula') return []
				const range = {
					startRow: sheet.rows.indexOf(rule.firstRow),
					endRow: sheet.rows.indexOf(rule.lastRow),
					startColumn: sheet.columns.indexOf(rule.firstColumn),
					endColumn: sheet.columns.indexOf(rule.lastColumn),
				}
				if (
					range.startRow < 0 ||
					range.startColumn < 0 ||
					range.endRow < range.startRow ||
					range.endColumn < range.startColumn
				)
					return []
				return [{ sheet, rule, range }]
			}),
		)
		if (positions.length || conditionalFormulas.length) {
			const book = api.createWorkbook({
				id: 'kody-workbook',
				name: 'Workbook',
				sheetOrder: Object.keys(sheets),
				sheets,
			})
			// In the browser the formula plugin starts its trigger at Rendered.
			// This headless workbook has no editor to advance that lifecycle.
			const injector = univer.__getInjector()
			if (filteredRows?.size)
				injector
					.get(ISheetRowFilteredService)
					.register(
						(unitId, sheetId, row) =>
							unitId === book.getId() &&
							(filteredRows.get(sheetId)?.has(row) ?? false),
					)
			const lifecycle = injector.get(LifecycleService)
			if (lifecycle.stage < LifecycleStages.Rendered)
				lifecycle.stage = LifecycleStages.Rendered
			for (const range of workbook.namedRanges ?? []) {
				const source = resolveWorkbookNamedRange(workbook, range)
				if (!source) continue
				const name = sheets[source.sheet.id]!.name.replaceAll("'", "''")
				const first =
					'$' + workbookColumnLabel(source.left) + '$' + (source.top + 1)
				const last =
					'$' + workbookColumnLabel(source.right) + '$' + (source.bottom + 1)
				book.insertDefinedName(range.name, `'${name}'!${first}:${last}`)
			}
			const functions = injector.get(IFunctionService)
			for (const name of [
				FUNCTION_NAMES_MATH.SEQUENCE,
				FUNCTION_NAMES_MATH.RANDARRAY,
			]) {
				const generator = functions.getExecutor(name)
				if (generator)
					functions.registerExecutors(new BoundedArrayGenerator(generator))
			}
			const ceilingPrecise = functions.getExecutor(
				FUNCTION_NAMES_MATH.CEILING_PRECISE,
			)
			if (ceilingPrecise)
				functions.registerExecutors(new IsoCeiling(ceilingPrecise))
			const countIfs = functions.getExecutor(
				FUNCTION_NAMES_STATISTICAL.COUNTIFS,
			)
			if (countIfs) functions.registerExecutors(new CountUniqueIfs(countIfs))
			const filter = functions.getExecutor(FUNCTION_NAMES_LOOKUP.FILTER)
			if (filter) functions.registerExecutors(new Filter(filter))
			const sort = functions.getExecutor(FUNCTION_NAMES_LOOKUP.SORT)
			if (sort) functions.registerExecutors(new Sort(sort))
			functions.registerExecutors(
				new ArrayFormula('ARRAYFORMULA'),
				new AnchorArray('ANCHORARRAY'),
				new SparklineFormula((sheetId, row, column, chart) => {
					const target = workbook.sheets.find(({ id }) => id === sheetId)
					const key = target?.rows[row] + ':' + target?.columns[column]
					if (/^=\s*SPARKLINE\s*\(/i.test(target?.cells[key]?.input ?? ''))
						calculatedSparklines.set(sheetId + ':' + key, chart)
				}),
				new CountUnique('COUNTUNIQUE'),
				...Object.keys(textChecks).map(
					(name) => new TextCheck(name as keyof typeof textChecks),
				),
				new Join('JOIN'),
				new Hyperlink('HYPERLINK'),
				new SortN('SORTN'),
				new Split('SPLIT'),
				new ToText(workbook.sheets),
				new FormulaText(workbook.sheets),
				...Object.keys(conversionFormats).map(
					(name) =>
						new FormatConversion(name as keyof typeof conversionFormats),
				),
				...unaryOperators.map((name) => new UnaryOperator(name)),
				...Object.keys(binaryOperators).map(
					(name) => new BinaryOperator(name as keyof typeof binaryOperators),
				),
			)
			const usesTextPatterns = [
				...conditionalFormulas.map(({ rule }) => rule.value),
				...positions.map(
					({ sheetId, key }) => source.get(sheetId)?.[key]?.input ?? '',
				),
			].some((value) =>
				/\b(?:REGEX(?:MATCH|TEST|REPLACE|EXTRACT)|QUERY)\s*\(/i.test(value),
			)
			if (usesTextPatterns) {
				const { RE2JS } = await import('re2js')
				functions.registerExecutors(
					new QueryFormula(RE2JS),
					...regexFormulaNames.map((name) => new RegexFormula(name, RE2JS)),
				)
			}
			const otherFormulas = injector.get(RegisterOtherFormulaService)
			const registeredConditions = conditionalFormulas.map(
				({ sheet, rule, range }) => ({
					sheet,
					rule,
					range,
					id: otherFormulas.registerFormulaWithRange(
						book.getId(),
						sheet.id,
						encodeWorkbookSpillReferences(rule.value),
						[range],
						undefined,
						OtherFormulaBizType.CONDITIONAL_FORMATTING,
						rule.id,
					),
				}),
			)
			const formula = api.getFormula()

			const targets = positions.map((position) => ({
				...position,
				range: book
					.getSheetBySheetId(position.sheetId)
					?.getRange(position.row, position.column),
			}))
			// The facade dispatches result callbacks in browser idle time.
			const session = injector.get(FormulaCalculationSessionService)
			const subscription = session.resultApplied$.subscribe(({ unitData }) => {
				for (const sheet of workbook.sheets) {
					const data = unitData[book.getId()]?.[sheet.id]
					if (!data) continue
					new ObjectMatrix(data).forValue((row, column, cell) => {
						const pattern =
							typeof cell?.s === 'object' ? cell.s?.n?.pattern : undefined
						const format = calculatedWorkbookFormat(pattern)
						const key =
							sheet.id + ':' + sheet.rows[row] + ':' + sheet.columns[column]
						if (format) computedFormats.set(key, format)
						else computedFormats.delete(key)
						if (pattern) computedNumberFormats.set(key, pattern)
						else computedNumberFormats.delete(key)
						const candidate: unknown = cell?.custom?.workbookLink
						const link =
							typeof candidate === 'string'
								? workbookLinkSchema.safeParse(candidate)
								: undefined
						if (link?.success) computedLinks.set(key, link.data)
						else computedLinks.delete(key)
					})
				}
			})
			try {
				const applied = formula.onCalculationResultApplied(5000)
				formula.executeCalculation()
				await applied
			} finally {
				subscription.unsubscribe()
			}
			for (const { sheet, rule, range, id } of registeredConditions) {
				const result = otherFormulas.getFormulaValueSync(
					book.getId(),
					sheet.id,
					id,
				)?.result
				if (!result) continue
				const matches = new Set<string>()
				new ObjectMatrix(result).forValue((row, column, value) => {
					const cell = value?.[0]?.[0]
					if (
						(cell?.t === CellValueType.BOOLEAN ||
							cell?.t === CellValueType.NUMBER) &&
						Boolean(cell.v)
					)
						matches.add(
							sheet.rows[range.startRow + row] +
								':' +
								sheet.columns[range.startColumn + column],
						)
				})
				conditionalMatches.set(sheet.id + ':' + rule.id, matches)
			}
			await formula.getAllDependencyTrees(5000)
			const cycleRanges = book
				.getCircularReferences()
				.map(({ sheetId, row, column }) => ({
					unitId: book.getId(),
					sheetId,
					range: {
						startRow: row,
						endRow: row,
						startColumn: column,
						endColumn: column,
					},
				}))
			const cycles = new Set(
				cycleRanges.map(
					({ sheetId, range }) =>
						sheetId + ':' + range.startRow + ':' + range.startColumn,
				),
			)
			if (cycleRanges.length) {
				const dependents = await formula.getRangeDependents(cycleRanges, 5000)
				for (const { subUnitId, row, column } of dependents)
					cycles.add(subUnitId + ':' + row + ':' + column)
			}
			const storeResult = (
				sheetId: string,
				key: string,
				cell: ICellData | null | undefined,
			) => {
				const pattern =
					typeof cell?.s === 'object' ? cell.s?.n?.pattern : undefined
				const format = calculatedWorkbookFormat(pattern)
				if (pattern) computedNumberFormats.set(sheetId + ':' + key, pattern)
				if (format) computedFormats.set(sheetId + ':' + key, format)
				const value = cell?.v
				const sparkline =
					value === ''
						? calculatedSparklines.get(sheetId + ':' + key)
						: undefined
				if (sparkline) {
					sparklines.set(sheetId + ':' + key, sparkline)
					computed.set(sheetId + ':' + key, '')
					return
				}
				if (
					cell?.t === CellValueType.NUMBER &&
					typeof value === 'number' &&
					Number.isFinite(value)
				) {
					results.set(sheetId + ':' + key, value)
				} else if (cell?.t === CellValueType.BOOLEAN && value != null) {
					results.set(sheetId + ':' + key, Boolean(value))
				} else if (
					(cell?.t === CellValueType.STRING ||
						cell?.t === CellValueType.FORCE_STRING) &&
					typeof value === 'string'
				) {
					results.set(sheetId + ':' + key, value)
					if (cell.t === CellValueType.STRING && formulaErrorTypes.has(value))
						errors.set(sheetId + ':' + key, value)
				}
				computed.set(
					sheetId + ':' + key,
					cell?.t === CellValueType.BOOLEAN
						? value
							? 'TRUE'
							: 'FALSE'
						: String(value ?? ''),
				)
			}
			for (const { sheetId, key, row, column, range } of targets) {
				if (cycles.has(sheetId + ':' + row + ':' + column)) {
					computed.set(sheetId + ':' + key, '#CYCLE!')
					formulaIssues.set(
						sheetId + ':' + key,
						'This formula depends on a circular reference.',
					)
					continue
				}
				storeResult(sheetId, key, range?.getCellData())
			}
			const formulaData = injector.get(FormulaDataModel)
			const arrayCells = formulaData.getArrayFormulaCellData()[book.getId()]
			const arrayRanges = formulaData.getArrayFormulaRange()[book.getId()]
			for (const sheet of workbook.sheets) {
				const ranges = arrayRanges?.[sheet.id]
				if (ranges)
					new ObjectMatrix(ranges).forValue((row, column, range) => {
						const key =
							sheet.id + ':' + sheet.rows[row] + ':' + sheet.columns[column]
						const display = computed.get(key)
						if (display === '#SPILL!' || display === '#REF!') {
							if (
								range.endRow >= sheet.rows.length ||
								range.endColumn >= sheet.columns.length
							) {
								formulaIssues.set(
									key,
									'The result extends past the edge of the sheet.',
								)
							} else {
								let blocker: string | undefined
								for (let r = row; r <= range.endRow && !blocker; r++) {
									for (let c = column; c <= range.endColumn; c++) {
										if (r === row && c === column) continue
										const cell =
											sheet.cells[sheet.rows[r] + ':' + sheet.columns[c]]
										if (cell?.input || cell?.checkbox) {
											blocker = workbookColumnLabel(c) + (r + 1)
											break
										}
									}
								}
								formulaIssues.set(
									key,
									blocker
										? 'Clear ' + blocker + ' to make room for this result.'
										: 'The result needs an empty range to expand.',
								)
							}
							return
						}
						if (
							display !== '#CYCLE!' &&
							range.endRow < sheet.rows.length &&
							range.endColumn < sheet.columns.length &&
							(range.endRow > row || range.endColumn > column)
						) {
							spillRanges.set(key, range)
							const origin = { row, column }
							for (let r = row; r <= range.endRow; r++)
								for (let c = column; c <= range.endColumn; c++) {
									if (r === row && c === column) continue
									spillOrigins.set(
										sheet.id + ':' + sheet.rows[r] + ':' + sheet.columns[c],
										origin,
									)
								}
						}
					})
				const cells = arrayCells?.[sheet.id]
				if (!cells) continue
				new ObjectMatrix(cells).forValue((rowIndex, columnIndex, cell) => {
					const row = sheet.rows[rowIndex]
					const column = sheet.columns[columnIndex]
					if (!row || !column || cell?.v == null) return
					const key = row + ':' + column
					if (computed.has(sheet.id + ':' + key)) return
					storeResult(sheet.id, key, cell)
				})
			}
		}
		return Object.assign(
			(sheetId: string, key: string) =>
				computed.get(sheetId + ':' + key) ??
				source.get(sheetId)?.[key]?.input ??
				'',
			{
				conditionalMatch: (sheetId: string, ruleId: string, key: string) =>
					conditionalMatches.get(sheetId + ':' + ruleId)?.has(key) ?? false,
				issue: (sheetId: string, key: string) =>
					formulaIssues.get(sheetId + ':' + key),
				error: (sheetId: string, key: string) =>
					errors.get(sheetId + ':' + key),
				link: (sheetId: string, key: string) =>
					computedLinks.get(sheetId + ':' + key),
				format: (sheetId: string, key: string) =>
					computedFormats.get(sheetId + ':' + key),
				numberFormat: (sheetId: string, key: string) =>
					computedNumberFormats.get(sheetId + ':' + key),
				formatCode: numfmt.format,
				spillOrigin: (sheetId: string, key: string) =>
					spillOrigins.get(sheetId + ':' + key),
				spillRange: (sheetId: string, key: string) =>
					spillRanges.get(sheetId + ':' + key),
				sparkline: (sheetId: string, key: string) =>
					sparklines.get(sheetId + ':' + key),
				result: (sheetId: string, key: string) =>
					results.get(sheetId + ':' + key),
				number: (sheetId: string, key: string) => {
					const result = results.get(sheetId + ':' + key)
					return typeof result === 'number'
						? result
						: workbookCellNumber(source.get(sheetId)?.[key])
				},
			},
		)
	} finally {
		univer.dispose()
	}
}
