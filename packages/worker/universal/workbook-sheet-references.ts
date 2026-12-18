import { workbookColumnLabel } from './workbook-display.ts'
import {
	decodeWorkbookSpillReferences,
	encodeWorkbookSpillReferences,
} from './workbook-spill-references.ts'

declare const __KODY_ORIGIN_ENGINE_LOADER__: boolean | undefined

async function loadFormulaEngine() {
	if (
		typeof __KODY_ORIGIN_ENGINE_LOADER__ !== 'undefined' &&
		__KODY_ORIGIN_ENGINE_LOADER__
	) {
		throw new Error(
			'Workbook formula reference rewriting runs in the browser or workbook-engine isolate.',
		)
	}
	return import('@univerjs/engine-formula')
}

export async function loadWorkbookFormulaOffsetter() {
	const { LexerTreeBuilder } = await loadFormulaEngine()
	const lexer = new LexerTreeBuilder()
	return (input: string, x: number, y: number) => {
		if (!x && !y) return input
		const source = encodeWorkbookSpillReferences(input)
		const moved = lexer.moveFormulaRefOffset(source, x, y)
		return source === input ? moved : decodeWorkbookSpillReferences(moved)
	}
}

export async function loadWorkbookSheetReferenceRewriter() {
	const { LexerTreeBuilder, sequenceNodeType } = await loadFormulaEngine()
	const lexer = new LexerTreeBuilder()
	return function rewriteSheetReferences(
		input: string,
		renamedSheets: ReadonlyMap<string, string | null>,
	) {
		const source = encodeWorkbookSpillReferences(input)
		const nodes = lexer.sequenceNodesBuilder(source)
		if (!nodes) return input
		let result = source
		for (const node of nodes.slice().reverse()) {
			if (
				typeof node === 'string' ||
				node.nodeType !== sequenceNodeType.REFERENCE
			)
				continue
			const separator = node.token.lastIndexOf('!')
			if (
				separator < 0 ||
				result.slice(node.startIndex + 1, node.endIndex + 2) !== node.token
			)
				continue
			const qualifier = node.token.slice(0, separator)
			const name =
				qualifier.startsWith("'") && qualifier.endsWith("'")
					? qualifier.slice(1, -1).replaceAll("''", "'")
					: qualifier
			const next = renamedSheets.get(name.toLowerCase())
			if (next !== undefined) {
				const qualified =
					next === null
						? '#REF!'
						: "'" +
							next.replaceAll("'", "''") +
							"'" +
							node.token.slice(separator)
				result =
					result.slice(0, node.startIndex + 1) +
					qualified +
					result.slice(node.endIndex + 2)
			}
		}
		return source === input ? result : decodeWorkbookSpillReferences(result)
	}
}

type WorkbookRangeMove = {
	from: {
		sheet: string
		top: number
		bottom: number
		left: number
		right: number
	}
	to: { sheet: string; row: number; column: number }
}

export async function loadWorkbookRangeMoveReferenceRewriter() {
	const { LexerTreeBuilder, sequenceNodeType } = await loadFormulaEngine()
	const lexer = new LexerTreeBuilder()
	return function rewriteMovedReferences(
		input: string,
		formulaSheet: string,
		{ from, to }: WorkbookRangeMove,
		nextFormulaSheet = formulaSheet,
	) {
		const source = encodeWorkbookSpillReferences(input)
		const nodes = lexer.sequenceNodesBuilder(source)
		if (!nodes) return input
		let result = source
		for (const node of nodes.slice().reverse()) {
			if (
				typeof node === 'string' ||
				node.nodeType !== sequenceNodeType.REFERENCE ||
				result.slice(node.startIndex + 1, node.endIndex + 2) !== node.token
			)
				continue
			const separator = node.token.lastIndexOf('!')
			const qualifier = node.token.slice(0, separator + 1)
			const name = separator < 0 ? formulaSheet : node.token.slice(0, separator)
			const sheet =
				name.startsWith("'") && name.endsWith("'") && separator >= 0
					? name.slice(1, -1).replaceAll("''", "'")
					: name
			const address = node.token.slice(separator + 1)
			const endpoints = address.split(':')
			if (endpoints.length > 2) continue
			const coordinates = endpoints.map((endpoint) => {
				const match = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)$/i.exec(endpoint)
				if (!match) return
				return {
					columnMarker: match[1],
					rowMarker: match[3],
					column:
						[...match[2]!.toUpperCase()].reduce(
							(value, letter) => value * 26 + letter.charCodeAt(0) - 64,
							0,
						) - 1,
					row: Number(match[4]) - 1,
				}
			})
			const wholeAxisRange =
				/^\$?[A-Z]{1,3}:\$?[A-Z]{1,3}$/i.test(address) ||
				/^\$?[1-9]\d*:\$?[1-9]\d*$/.test(address)
			if (coordinates.some((point) => !point) && !wholeAxisRange) continue
			// A partially intersecting range still refers to its original rectangle.
			const followsMove =
				sheet.toLowerCase() === from.sheet.toLowerCase() &&
				coordinates.every(
					(point) =>
						point &&
						point.row >= from.top &&
						point.row <= from.bottom &&
						point.column >= from.left &&
						point.column <= from.right,
				)
			const referenceSheet = followsMove ? to.sheet : sheet
			const nextQualifier =
				qualifier && referenceSheet.toLowerCase() === sheet.toLowerCase()
					? qualifier
					: separator < 0 &&
						  referenceSheet.toLowerCase() === nextFormulaSheet.toLowerCase()
						? ''
						: "'" + referenceSheet.replaceAll("'", "''") + "'!"
			const nextAddress = followsMove
				? coordinates
						.map(
							(point) =>
								point!.columnMarker +
								workbookColumnLabel(to.column + point!.column - from.left) +
								point!.rowMarker +
								String(to.row + point!.row - from.top + 1),
						)
						.join(':')
				: address
			const next = nextQualifier + nextAddress
			if (next !== node.token)
				result =
					result.slice(0, node.startIndex + 1) +
					next +
					result.slice(node.endIndex + 2)
		}
		return source === input ? result : decodeWorkbookSpillReferences(result)
	}
}

export async function loadWorkbookLineReferenceRewriter() {
	const { LexerTreeBuilder, sequenceNodeType } = await loadFormulaEngine()
	const lexer = new LexerTreeBuilder()
	return function rewriteLineReferences(
		input: string,
		formulaSheet: string,
		targetSheet: string,
		axis: 'rows' | 'columns',
		edit: { index: number; count: number } | { deleted: ReadonlySet<number> },
	) {
		const source = encodeWorkbookSpillReferences(input)
		const nodes = lexer.sequenceNodesBuilder(source)
		if (!nodes) return input
		let result = source
		for (const node of nodes.slice().reverse()) {
			if (
				typeof node === 'string' ||
				node.nodeType !== sequenceNodeType.REFERENCE ||
				result.slice(node.startIndex + 1, node.endIndex + 2) !== node.token
			)
				continue
			const separator = node.token.lastIndexOf('!')
			const qualifier = node.token.slice(0, separator + 1)
			const name = separator < 0 ? formulaSheet : node.token.slice(0, separator)
			const unquoted =
				name.startsWith("'") && name.endsWith("'") && separator >= 0
					? name.slice(1, -1).replaceAll("''", "'")
					: name
			if (unquoted.toLowerCase() !== targetSheet.toLowerCase()) continue
			const address = node.token.slice(separator + 1)
			const endpoints = address.split(':')
			if (endpoints.length > 2) continue
			const cell = /^(\$?)([A-Z]{1,3})(\$?)([1-9]\d*)$/i
			const wholeColumn = /^(\$?)([A-Z]{1,3})$/i
			const wholeRow = /^(\$?)([1-9]\d*)$/
			if (
				endpoints.some(
					(endpoint) =>
						!cell.test(endpoint) &&
						(endpoints.length === 1 ||
							(!wholeColumn.test(endpoint) && !wholeRow.test(endpoint))),
				)
			)
				continue
			const positions = endpoints.map((endpoint) => {
				const match = cell.exec(endpoint)
				const value = match
					? axis === 'rows'
						? match[4]
						: match[2]
					: (axis === 'rows' ? wholeRow : wholeColumn).exec(endpoint)?.[2]
				if (value === undefined) return undefined
				return axis === 'rows'
					? Number(value) - 1
					: [...value.toUpperCase()].reduce(
							(position, letter) => position * 26 + letter.charCodeAt(0) - 64,
							0,
						) - 1
			})
			let shifted: string
			if ('deleted' in edit) {
				const [first, last] = positions
				const { deleted } = edit
				// A range can shrink around deleted endpoints. A single cell cannot.
				if (
					positions.length === 1 &&
					first !== undefined &&
					deleted.has(first)
				) {
					shifted = '#REF!'
				} else {
					const reversed =
						first !== undefined && last !== undefined && first > last
					const low = reversed ? last : first
					const high = reversed ? first : last
					let start = low
					let end = high
					while (start !== undefined && deleted.has(start)) start++
					while (end !== undefined && deleted.has(end)) end--
					shifted =
						end !== undefined &&
						(end < 0 || (start !== undefined && start > end))
							? '#REF!'
							: formatPositions(
									reversed ? [end, start] : [start, end],
									(position) => {
										let removed = 0
										for (const deletedIndex of deleted)
											if (deletedIndex < position) removed++
										return position - removed
									},
								)
				}
			} else {
				shifted = formatPositions(positions, (position) =>
					position >= edit.index ? position + edit.count : position,
				)
			}

			function formatPositions(
				next: Array<number | undefined>,
				move: (position: number) => number,
			) {
				return endpoints
					.map((endpoint, index) => {
						const position = next[index]
						if (position === undefined) return endpoint
						const moved = move(position)
						if (position === positions[index] && moved === position)
							return endpoint
						const coordinate =
							axis === 'rows' ? String(moved + 1) : workbookColumnLabel(moved)
						const pattern = axis === 'rows' ? /[1-9]\d*$/ : /[A-Z]+/i
						return endpoint.replace(pattern, coordinate)
					})
					.join(':')
			}
			if (shifted !== address) {
				result =
					result.slice(0, node.startIndex + 1) +
					(shifted === '#REF!' ? shifted : qualifier + shifted) +
					result.slice(node.endIndex + 2)
			}
		}
		return source === input ? result : decodeWorkbookSpillReferences(result)
	}
}

export async function loadWorkbookLineInsertionRewriter() {
	const rewrite = await loadWorkbookLineReferenceRewriter()
	return (
		input: string,
		formulaSheet: string,
		targetSheet: string,
		axis: 'rows' | 'columns',
		index: number,
		count: number,
	) => rewrite(input, formulaSheet, targetSheet, axis, { index, count })
}

const excelBinaryOperators: Readonly<Record<string, string>> = {
	ADD: '+',
	DIVIDE: '/',
	EQ: '=',
	GT: '>',
	GTE: '>=',
	LT: '<',
	LTE: '<=',
	MINUS: '-',
	MULTIPLY: '*',
	NE: '<>',
	POW: '^',
}

const excelUnaryOperators: Readonly<Record<string, string>> = {
	UMINUS: '-',
	UPLUS: '+',
	UNARY_PERCENT: '%',
}

const translatedExcelCalls = new Set([
	'AVERAGE.WEIGHTED',
	'ARRAYFORMULA',
	'ARRAY_CONSTRAIN',
	'EPOCHTODATE',
	'FILTER',
	'FLATTEN',
	'JOIN',
	'ISBETWEEN',
	'REGEXMATCH',
	'SORT',
	'TO_DATE',
	'TO_DOLLARS',
	'TO_PERCENT',
	'TO_PURE_NUMBER',
	...Object.keys(excelBinaryOperators),
	...Object.keys(excelUnaryOperators),
])
const excelTranslationPattern = new RegExp(
	'\\b(?:' +
		[...translatedExcelCalls]
			.map((name) => name.replaceAll('.', '\\.'))
			.join('|') +
		')\\s*\\(',
	'i',
)

export async function loadWorkbookExcelFormulaRewriter() {
	const { LexerTreeBuilder, sequenceNodeType } = await loadFormulaEngine()
	const lexer = new LexerTreeBuilder()
	const excelFilter = '_xlfn._xlws.FILTER'
	return function rewriteFormula(input: string) {
		if (!excelTranslationPattern.test(input)) return input
		const nodes = lexer.sequenceNodesBuilder(input)
		if (!nodes) return input

		// LET evaluates each argument once and lets Excel distinguish an array
		// condition from its own scalar if_empty argument at calculation time.
		let prefix = '_kody_filter'
		const lowercaseInput = input.toLowerCase()
		while (lowercaseInput.includes(prefix)) prefix += '_'
		const [data, mask, third] = ['data', 'mask', 'third'].map(
			(name) => prefix + '_' + name,
		)
		function rewriteSort(args: Array<string>) {
			const excelSort = '_xlfn._xlws.SORT'
			const directives = args.slice(1)
			const native = excelSort + '(' + args.join(',') + ')'
			if (directives.length < 2 || directives.length % 2) return native
			const firstOrder = directives[1]!.trim()
			if (
				directives.length === 2 &&
				(!firstOrder || /^[+-]?\d+(?:\.\d+)?$/.test(firstOrder))
			)
				return native

			const bindings = [data!, args[0]!]
			const sortBy = [data!]
			for (let index = 0; index < directives.length; index += 2) {
				const key = prefix + '_key_' + index
				const order = prefix + '_order_' + index
				const keyInput = directives[index]!
				bindings.push(key, keyInput, order, directives[index + 1]!)
				const keyArray = /^\s*\d+\s*$/.test(keyInput)
					? `INDEX(${data},0,${key})`
					: /^\s*(?:(?:'[^']*(?:''[^']*)*'|[\w.]+)!)?\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+\s*$/i.test(
								keyInput,
						  )
						? key
						: `IF(ROWS(${key})*COLUMNS(${key})>1,${key},INDEX(${data},0,${key}))`
				sortBy.push(keyArray, `IF(${order},1,-1)`)
			}
			const sorted = '_xlfn.SORTBY(' + sortBy.join(',') + ')'
			const result =
				directives.length === 2 && !/^(TRUE|FALSE)(\(\))?$/i.test(firstOrder)
					? `IF(ISLOGICAL(${prefix}_order_0),${sorted},${excelSort}(${data},${prefix}_key_0,${prefix}_order_0))`
					: sorted
			return '_xlfn.LET(' + [...bindings, result].join(',') + ')'
		}

		function excelLet(bindings: Array<string>, expression: string) {
			// LET accepts at most 126 name/value bindings.
			for (let end = bindings.length; end > 0; end -= 252)
				expression =
					'_xlfn.LET(' +
					bindings.slice(Math.max(0, end - 252), end).join(',') +
					',' +
					expression +
					')'
			return expression
		}

		function rewriteArrayConstrain(args: Array<string>) {
			if (args.length !== 3 || args.some((arg) => !arg.trim())) return 'NA()'
			const [array, rows, columns, height, width] = [
				'array',
				'rows',
				'columns',
				'height',
				'width',
			].map((name) => prefix + '_constrain_' + name)
			return excelLet(
				[array!, args[0]!, rows!, args[1]!, columns!, args[2]!],
				`IF(OR(ROWS(${rows})*COLUMNS(${rows})>1,ROWS(${columns})*COLUMNS(${columns})>1),#VALUE!,` +
					excelLet(
						[height!, `INT(${rows})`, width!, `INT(${columns})`],
						`IF(OR(${height}<0,${width}<0),#NUM!,IF(OR(${height}=0,${width}=0),#REF!,_xlfn.TAKE(IF(ISBLANK(${array}),"",${array}),MIN(ROWS(${array}),${height}),MIN(COLUMNS(${array}),${width}))))`,
					) +
					')',
			)
		}

		function rewriteEpochToDate(args: Array<string>) {
			if (!args[0]?.trim() || args.length > 2) return 'NA()'
			const timestamp = prefix + '_timestamp'
			const unit = prefix + '_timestamp_unit'
			const scale = prefix + '_timestamp_scale'
			return excelLet(
				[
					timestamp,
					args[0],
					unit,
					args[1] === undefined ? '1' : args[1].trim() || '0',
				],
				`IF(OR(ROWS(${timestamp})*COLUMNS(${timestamp})>1,ROWS(${unit})*COLUMNS(${unit})>1),#VALUE!,` +
					`IF(ISERROR(${timestamp}),${timestamp},IF(NOT(ISNUMBER(${timestamp})),#VALUE!,` +
					excelLet(
						[scale, `INT(${unit})`],
						`IF(OR(${timestamp}<0,${scale}<1,${scale}>3),#NUM!,DATE(1970,1,1)+TRUNC(${timestamp}*CHOOSE(${scale},1000,1,0.001))/86400000)`,
					) +
					')))',
			)
		}

		function rewriteIsBetween(args: Array<string>) {
			if (args.length < 3 || args.length > 5) return 'NA()'
			const names = [
				'value',
				'lower',
				'upper',
				'include_lower',
				'include_upper',
			].map((part) => prefix + '_between_' + part)
			const [value, lower, upper, includeLower, includeUpper] = names
			const bindings = names.flatMap((name, index) => [
				name,
				args[index] === undefined ? 'TRUE' : args[index].trim() || '0',
			])
			const nonScalar = names.map((name) => `ROWS(${name})*COLUMNS(${name})>1`)
			return excelLet(
				bindings,
				`IF(OR(${nonScalar.join(',')},ISTEXT(${includeLower}),ISTEXT(${includeUpper})),#VALUE!,` +
					`IF(${lower}>${upper},#NUM!,AND(IF(${includeLower},${value}>=${lower},${value}>${lower}),IF(${includeUpper},${value}<=${upper},${value}<${upper}))))`,
			)
		}

		function rewriteJoin(args: Array<string>) {
			if (args.length < 2) return 'NA()'
			const names = args.map((_, index) => prefix + '_join_' + index)
			const [delimiter, ...values] = names
			const bindings = names.flatMap((name, index) => [
				name,
				args[index]?.trim() || '""',
			])
			const invalid = [
				`ROWS(${delimiter})*COLUMNS(${delimiter})>1`,
				...values.map((name) => `AND(ROWS(${name})>1,COLUMNS(${name})>1)`),
			]
			// Combine batches without dropping the delimiter between them.
			const groups: Array<string> = []
			for (let index = 0; index < values.length; index += 252)
				groups.push(
					`_xlfn.TEXTJOIN(${delimiter},FALSE,${values.slice(index, index + 252).join(',')})`,
				)
			const joined =
				groups.length === 1
					? groups[0]
					: `_xlfn.TEXTJOIN(${delimiter},FALSE,${groups.join(',')})`
			const validShape =
				invalid.length <= 255
					? `OR(${invalid.join(',')})`
					: `OR(OR(${invalid.slice(0, 255).join(',')}),${invalid.slice(255).join(',')})`
			return excelLet(bindings, `IF(${validShape},#VALUE!,${joined})`)
		}

		function rewriteWeightedAverage(args: Array<string>) {
			if (args.length < 2 || args.length % 2 || args.some((arg) => !arg.trim()))
				return 'AVERAGE.WEIGHTED(' + args.join(',') + ')'
			const bindings: Array<string> = []
			const products: Array<string> = []
			const weights: Array<string> = []
			const invalid: Array<string> = []
			for (let index = 0; index < args.length; index += 2) {
				const value = prefix + '_value_' + index
				const weight = prefix + '_weight_' + index
				bindings.push(value, args[index]!, weight, args[index + 1]!)
				products.push(`SUMPRODUCT(${value},${weight})`)
				weights.push(weight)
				invalid.push(
					`OR(ROWS(${value})<>ROWS(${weight}),COLUMNS(${value})<>COLUMNS(${weight}),MIN(${weight})<0,SUMPRODUCT(--(ISNUMBER(${value})<>ISNUMBER(${weight})))>0)`,
				)
			}
			return excelLet(
				bindings,
				`IF(OR(${invalid.join(',')}),#VALUE!,SUM(${products.join(',')})/SUM(${weights.join(',')}))`,
			)
		}

		const stack: Array<{ name: string; args: Array<string> }> = [
			{ name: '', args: [''] },
		]
		function append(value: string) {
			const args = stack.at(-1)!.args
			args[args.length - 1] += value
		}
		for (const [index, node] of nodes.entries()) {
			if (node === '(') {
				const previous = nodes[index - 1]
				const token =
					typeof previous === 'object' &&
					previous.nodeType === sequenceNodeType.FUNCTION
						? previous.token
						: ''
				const name = token.trim().toUpperCase()
				const translated = translatedExcelCalls.has(name)
				if (translated) {
					const args = stack.at(-1)!.args
					args[args.length - 1] = args.at(-1)!.slice(0, -token.length)
				}
				stack.push({ name: translated ? name : '', args: [''] })
			} else if (node === ',' && stack.length > 1) {
				stack.at(-1)!.args.push('')
			} else if (node === ')' && stack.length > 1) {
				const { name: functionName, args } = stack.pop()!
				if (Object.hasOwn(excelBinaryOperators, functionName)) {
					const operator = excelBinaryOperators[functionName]
					append(
						args.length === 2 && args.every((argument) => argument.trim())
							? '((' + args[0] + ')' + operator + '(' + args[1] + '))'
							: functionName + '(' + args.join(',') + ')',
					)
					continue
				}
				if (Object.hasOwn(excelUnaryOperators, functionName)) {
					const operator = excelUnaryOperators[functionName]
					if (args.length !== 1 || !args[0]?.trim())
						append(functionName + '(' + args.join(',') + ')')
					else if (operator === '%') append('((' + args[0] + ')%)')
					else append('(' + operator + '(' + args[0] + '))')
					continue
				}
				if (functionName === 'ARRAYFORMULA') {
					// Excel spills the expression itself. Keep the parentheses so
					// the wrapped expression has the same operator precedence.
					append(
						(args.length === 1 ? '' : functionName) +
							'(' +
							args.join(',') +
							')',
					)
					continue
				}
				if (functionName === 'ARRAY_CONSTRAIN') {
					append(rewriteArrayConstrain(args))
					continue
				}
				if (functionName === 'AVERAGE.WEIGHTED') {
					append(rewriteWeightedAverage(args))
					continue
				}
				if (functionName === 'FLATTEN') {
					const value = prefix + '_flatten_value'
					const columns = args.map((arg) =>
						excelLet(
							[value, arg.trim() || '""'],
							`_xlfn.TOCOL(IF(ISBLANK(${value}),"",${value}),0,FALSE)`,
						),
					)
					// Nest the first pair if all 255 Sheets arguments are used.
					if (columns.length > 254)
						columns.splice(0, 2, `_xlfn.VSTACK(${columns[0]},${columns[1]})`)
					append(
						columns.length === 1
							? columns[0]!
							: `_xlfn.VSTACK(${columns.join(',')})`,
					)
					continue
				}
				if (functionName === 'EPOCHTODATE') {
					append(rewriteEpochToDate(args))
					continue
				}
				if (functionName === 'ISBETWEEN') {
					append(rewriteIsBetween(args))
					continue
				}
				if (functionName === 'JOIN') {
					append(rewriteJoin(args))
					continue
				}
				if (
					functionName === 'TO_DATE' ||
					functionName === 'TO_DOLLARS' ||
					functionName === 'TO_PERCENT' ||
					functionName === 'TO_PURE_NUMBER'
				) {
					// XLSX stores the output format separately from the formula.
					const value = prefix + '_format_value'
					append(
						args.length === 1 && args[0]?.trim()
							? excelLet(
									[value, args[0]],
									`IF(AND(ROWS(${value})=1,COLUMNS(${value})=1),IF(ISBLANK(${value}),"",${value}),#VALUE!)`,
								)
							: functionName + '(' + args.join(',') + ')',
					)
					continue
				}
				if (functionName === 'REGEXMATCH') {
					append('_xlfn.REGEXTEST(' + args.join(',') + ')')
					continue
				}
				if (functionName === 'SORT') {
					append(rewriteSort(args))
					continue
				}
				const name = functionName === 'FILTER' ? excelFilter : ''
				if (!name || args.length < 2) append(name + '(' + args.join(',') + ')')
				else if (args.length === 2)
					append(name + '(' + args.join(',') + ',NA())')
				else if (args.length > 3) {
					const conditions = args
						.slice(1)
						.map((value) => '(' + value + ')')
						.join('*')
					append(name + '(' + args[0] + ',' + conditions + ',NA())')
				} else {
					const fallback = args[2]!.trim()
					if (
						/^"(?:[^"]|"")*"$/.test(fallback) ||
						/^-?\d+(?:\.\d+)?$/.test(fallback)
					) {
						append(name + '(' + args.join(',') + ')')
					} else {
						const isCondition = `OR(ROWS(${third})*COLUMNS(${third})>1,AND(ROWS(${mask})*COLUMNS(${mask})=1,ISLOGICAL(${third})))`
						append(
							`_xlfn.LET(${data},${args[0]},${mask},${args[1]},${third},${args[2]},IF(${isCondition},${name}(${data},${mask}*${third},NA()),${name}(${data},${mask},${third})))`,
						)
					}
				}
			} else {
				append(typeof node === 'string' ? node : node.token)
			}
		}
		return stack.length === 1 ? '=' + stack[0]!.args[0] : input
	}
}
