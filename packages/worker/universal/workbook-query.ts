import type { RE2JS } from 're2js'
import { workbookColumnLabel } from './workbook-display.ts'
import {
	parseWorkbookFilterDate,
	workbookCellNumber,
	workbookDateEpoch,
	workbookMillisecondsPerDay,
} from './workspace-workbook.ts'

type Value = string | number | boolean | null
type Row = Array<Value>
type Aggregate = 'sum' | 'avg' | 'count' | 'min' | 'max'
type Expression =
	| { kind: 'column'; column: number }
	| { kind: 'aggregate'; column: number; aggregate: Aggregate }
	| { kind: 'literal'; value: Value }
	| { kind: 'scalar'; fn: Scalar; argument: Expression }
	| {
			kind: 'arithmetic'
			operator: keyof typeof arithmetic
			left: Expression
			right: Expression
	  }

const dateScalars = {
	year: (date: Date) => date.getUTCFullYear(),
	month: (date: Date) => date.getUTCMonth(),
	day: (date: Date) => date.getUTCDate(),
	quarter: (date: Date) => Math.floor(date.getUTCMonth() / 3) + 1,
	dayofweek: (date: Date) => date.getUTCDay() + 1,
	hour: (date: Date) => date.getUTCHours(),
	minute: (date: Date) => date.getUTCMinutes(),
	second: (date: Date) => date.getUTCSeconds(),
	millisecond: (date: Date) => date.getUTCMilliseconds(),
} as const
type Scalar = 'upper' | 'lower' | keyof typeof dateScalars

function isScalar(value: string | undefined): value is Scalar {
	return (
		value === 'upper' ||
		value === 'lower' ||
		Boolean(value && Object.hasOwn(dateScalars, value))
	)
}

function scalar(fn: Scalar, value: Value): Value {
	if (value === null) return null
	if (fn === 'upper' || fn === 'lower') {
		if (typeof value !== 'string') return null
		return fn === 'upper' ? value.toUpperCase() : value.toLowerCase()
	}
	if (typeof value !== 'number') return null
	const date = new Date(
		workbookDateEpoch + Math.round(value * workbookMillisecondsPerDay),
	)
	return Number.isFinite(date.getTime()) ? dateScalars[fn](date) : null
}
type Predicate = (row: Row) => boolean | null
type RegexEngine = typeof RE2JS

const aggregates = new Set<string>(['sum', 'avg', 'count', 'min', 'max'])
const comparisons = new Set(['=', '!=', '<>', '<', '<=', '>', '>='])
const arithmetic = {
	'+': { precedence: 1, calculate: (a: number, b: number) => a + b },
	'-': { precedence: 1, calculate: (a: number, b: number) => a - b },
	'*': { precedence: 2, calculate: (a: number, b: number) => a * b },
	'/': { precedence: 2, calculate: (a: number, b: number) => a / b },
} as const
const predicateOperators = new Set([
	...comparisons,
	'is',
	'like',
	'matches',
	'contains',
	'starts',
	'ends',
])
const tokenPattern =
	/\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]+`|[A-Za-z_][\w]*|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|<=|>=|<>|!=|[(),*+/=<>-])/iy
const expressionKey = (expression: Expression) => JSON.stringify(expression)

function containsAggregate(expression: Expression): boolean {
	switch (expression.kind) {
		case 'aggregate':
			return true
		case 'scalar':
			return containsAggregate(expression.argument)
		case 'arithmetic':
			return (
				containsAggregate(expression.left) ||
				containsAggregate(expression.right)
			)
		default:
			return false
	}
}

function respectsGroups(expression: Expression, groups: Set<string>): boolean {
	if (groups.has(expressionKey(expression))) return true
	switch (expression.kind) {
		case 'column':
			return false
		case 'scalar':
			return respectsGroups(expression.argument, groups)
		case 'arithmetic':
			return (
				respectsGroups(expression.left, groups) &&
				respectsGroups(expression.right, groups)
			)
		default:
			return true
	}
}

function expressionValue(
	expression: Expression,
	row: Row,
	aggregateValue?: (column: number, aggregate: Aggregate) => Value,
): Value {
	switch (expression.kind) {
		case 'column':
			return row[expression.column] ?? null
		case 'literal':
			return expression.value
		case 'aggregate':
			return aggregateValue?.(expression.column, expression.aggregate) ?? null
		case 'scalar':
			return scalar(
				expression.fn,
				expressionValue(expression.argument, row, aggregateValue),
			)
		case 'arithmetic': {
			const left = expressionValue(expression.left, row, aggregateValue)
			const right = expressionValue(expression.right, row, aggregateValue)
			if (typeof left !== 'number' || typeof right !== 'number') return null
			const result = arithmetic[expression.operator].calculate(left, right)
			return Number.isFinite(result) ? result : null
		}
	}
}

function compare(left: Value, right: Value) {
	if (left === right) return 0
	if (left === null) return -1
	if (right === null) return 1
	return left < right ? -1 : 1
}

function invalid(): never {
	throw new Error('Invalid workbook query.')
}

class QueryParser {
	private readonly tokens: Array<string> = []
	private index = 0
	private readonly width: number
	private readonly startColumn: number
	private readonly regex: RegexEngine | undefined

	constructor(
		query: string,
		width: number,
		startColumn: number,
		regex?: RegexEngine,
	) {
		this.width = width
		this.startColumn = startColumn
		this.regex = regex
		const source = query.trim()
		if (source.length > 8192) invalid()
		const pattern = new RegExp(tokenPattern)
		while (pattern.lastIndex < source.length) {
			const token = pattern.exec(source)?.[1]
			if (!token || this.tokens.length >= 512) invalid()
			this.tokens.push(token)
		}
	}

	private take() {
		const token = this.tokens[this.index++]
		if (!token) invalid()
		return token
	}

	private accept(expected: string) {
		if (this.tokens[this.index]?.toLowerCase() !== expected) return false
		this.index++
		return true
	}

	private require(expected: string) {
		if (!this.accept(expected)) invalid()
	}

	private list<T>(item: () => T) {
		const items = [item()]
		while (this.accept(',')) items.push(item())
		return items
	}

	private column() {
		const name = this.take().replace(/^`(.*)`$/, '$1')
		const relative = /^Col([1-9]\d*)$/i.exec(name)
		const index = relative
			? Number(relative[1]) - 1
			: /^[a-z]{1,3}$/i.test(name)
				? [...name.toUpperCase()].reduce(
						(value, char) => value * 26 + char.charCodeAt(0) - 64,
						0,
					) -
					1 -
					this.startColumn
				: -1
		if (index < 0 || index >= this.width) invalid()
		return index
	}

	private text(token: string) {
		if (!/^['"]/.test(token)) invalid()
		return token.slice(1, -1).replace(/\\(['"\\])/g, '$1')
	}

	private expression(
		allowAggregates = true,
		minimumPrecedence = 1,
	): Expression {
		let left = this.expressionAtom(allowAggregates)
		while (true) {
			const token = this.tokens[this.index] ?? ''
			if (!Object.hasOwn(arithmetic, token)) return left
			const operator = token as keyof typeof arithmetic
			const { precedence } = arithmetic[operator]
			if (precedence < minimumPrecedence) return left
			this.take()
			const right = this.expression(allowAggregates, precedence + 1)
			left = { kind: 'arithmetic', operator, left, right }
		}
	}

	private expressionAtom(allowAggregates: boolean): Expression {
		if (this.accept('(')) {
			const value = this.expression(allowAggregates)
			this.require(')')
			return value
		}
		if (this.accept('+')) return this.expressionAtom(allowAggregates)
		if (this.accept('-')) {
			return {
				kind: 'arithmetic',
				operator: '*',
				left: { kind: 'literal', value: -1 },
				right: this.expressionAtom(allowAggregates),
			}
		}
		const token = this.tokens[this.index] ?? ''
		const fn = token.toLowerCase()
		if (this.tokens[this.index + 1] === '(') {
			if (isScalar(fn)) {
				this.take()
				this.require('(')
				const argument = this.expression(allowAggregates)
				this.require(')')
				return { kind: 'scalar', fn, argument }
			}
			if (allowAggregates && aggregates.has(fn)) {
				this.take()
				this.require('(')
				const column = this.column()
				this.require(')')
				return { kind: 'aggregate', aggregate: fn as Aggregate, column }
			}
		}
		if (/^['"]/.test(token)) {
			const value = this.text(this.take())
			return { kind: 'literal', value }
		}
		if (this.accept('date')) {
			const date = parseWorkbookFilterDate(this.text(this.take()))
			if (date === undefined) invalid()
			return { kind: 'literal', value: date }
		}
		if (this.accept('datetime') || this.accept('timestamp')) {
			const input = this.text(this.take())
			if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(input))
				invalid()
			const value = workbookCellNumber({ input, format: 'datetime' })
			if (value === undefined) invalid()
			return { kind: 'literal', value }
		}
		if (this.accept('timeofday')) {
			const input = this.text(this.take())
			if (!/^\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(input)) invalid()
			const value = workbookCellNumber({ input, format: 'time' })
			if (value === undefined) invalid()
			return { kind: 'literal', value }
		}
		if (this.accept('true')) return { kind: 'literal', value: true }
		if (this.accept('false')) return { kind: 'literal', value: false }
		if (/^[.\d]/.test(token)) {
			const number = Number(this.take())
			if (!Number.isFinite(number)) invalid()
			return { kind: 'literal', value: number }
		}
		return { kind: 'column', column: this.column() }
	}

	private operand() {
		const expression = this.expression(false)
		return (row: Row) => expressionValue(expression, row)
	}

	private patternPredicate(
		operation: 'like' | 'matches',
		left: (row: Row) => Value,
	): Predicate {
		const regex = this.regex
		if (!regex) invalid()
		const compile = (value: string) => {
			if (value.length > 1024) invalid()
			const pattern =
				operation === 'like'
					? [...value]
							.map((char) =>
								char === '%'
									? '.*'
									: char === '_'
										? '.'
										: char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
							)
							.join('')
					: value
			return regex.compile(pattern, operation === 'like' ? regex.DOTALL : 0)
		}
		const literal = this.tokens[this.index]
		const right = this.operand()
		const fixed =
			literal && /^['"]/.test(literal) ? compile(this.text(literal)) : undefined
		const cache = new Map<string, RE2JS>()
		return (row) => {
			const value = left(row)
			const pattern = right(row)
			if (value === null || pattern === null) return null
			const text = String(pattern)
			let matcher = fixed ?? cache.get(text)
			if (!matcher) {
				matcher = compile(text)
				if (cache.size >= 64) cache.clear()
				cache.set(text, matcher)
			}
			return matcher.matches(String(value))
		}
	}

	// A leading parenthesis can enclose either a predicate or a numeric operand.
	private startsPredicateGroup() {
		if (this.tokens[this.index] !== '(') return false
		let depth = 0
		for (let index = this.index; index < this.tokens.length; index++) {
			const token = this.tokens[index]
			if (token === '(') depth++
			if (token === ')' && --depth === 0) {
				const next = this.tokens[index + 1]?.toLowerCase() ?? ''
				return !Object.hasOwn(arithmetic, next) && !predicateOperators.has(next)
			}
		}
		return invalid()
	}

	private condition(): Predicate {
		if (this.accept('not')) {
			const predicate = this.condition()
			return (row) => {
				const result = predicate(row)
				return result === null ? null : !result
			}
		}
		if (this.startsPredicateGroup()) {
			this.require('(')
			const predicate = this.where()
			this.require(')')
			return predicate
		}
		const left = this.operand()
		if (this.accept('is')) {
			const negate = this.accept('not')
			this.require('null')
			return (row) => (left(row) === null) !== negate
		}
		let operation = this.take().toLowerCase()
		if (operation === 'like' || operation === 'matches')
			return this.patternPredicate(operation, left)
		if (operation === 'starts' || operation === 'ends') {
			this.require('with')
			operation += ' with'
		}
		if (
			!comparisons.has(operation) &&
			!['contains', 'starts with', 'ends with'].includes(operation)
		)
			invalid()
		const right = this.operand()
		return (row) => {
			const a = left(row)
			const b = right(row)
			if (a === null || b === null || typeof a !== typeof b) return null
			switch (operation) {
				case 'contains':
					return String(a).includes(String(b))
				case 'starts with':
					return String(a).startsWith(String(b))
				case 'ends with':
					return String(a).endsWith(String(b))
				case '=':
					return a === b
				case '!=':
				case '<>':
					return a !== b
				case '<':
					return a < b
				case '<=':
					return a <= b
				case '>':
					return a > b
				case '>=':
					return a >= b
				default:
					return false
			}
		}
	}

	private where(): Predicate {
		const and = (): Array<Predicate> => {
			const conditions = [this.condition()]
			while (this.accept('and')) conditions.push(this.condition())
			return conditions
		}
		const groups = [and()]
		while (this.accept('or')) groups.push(and())
		return (row) => {
			let unknown = false
			for (const group of groups) {
				const values = group.map((condition) => condition(row))
				if (values.every((value) => value === true)) return true
				if (!values.includes(false)) unknown = true
			}
			return unknown ? null : false
		}
	}

	private unsigned() {
		const token = this.take()
		const value = Number(token)
		if (!/^\d+$/.test(token) || !Number.isSafeInteger(value)) invalid()
		return value
	}

	parse() {
		const all: Array<Expression> = Array.from(
			{ length: this.width },
			(_, column) => ({ kind: 'column', column }),
		)
		const select =
			this.accept('select') && !this.accept('*')
				? this.list(() => this.expression())
				: all
		const where = this.accept('where') ? this.where() : undefined
		const groups = this.accept('group')
			? (this.require('by'), this.list(() => this.expression()))
			: []
		const pivot = this.accept('pivot') ? this.list(() => this.expression()) : []
		const order = this.accept('order')
			? (this.require('by'),
				this.list(() => {
					const expression = this.expression()
					const desc = this.accept('desc')
					if (!desc) this.accept('asc')
					return { expression, desc }
				}))
			: []
		const limit = this.accept('limit') ? this.unsigned() : Infinity
		const offset = this.accept('offset') ? this.unsigned() : 0
		const readPatterns = (clause: string) =>
			new Map(
				this.accept(clause)
					? this.list(
							() =>
								[
									expressionKey(this.expression()),
									this.text(this.take()),
								] as const,
						)
					: [],
			)
		const labels = readPatterns('label')
		const formats = readPatterns('format')
		if (
			[...formats.values()].some(
				(pattern) =>
					!pattern || pattern.length > 128 || /[\u0000-\u001f]/.test(pattern),
			)
		)
			invalid()
		if (this.index !== this.tokens.length) invalid()
		return {
			select,
			where,
			groups,
			pivot,
			order,
			limit,
			offset,
			labels,
			formats,
		}
	}
}

function groupRows(rows: Array<Row>, columns: Array<Expression>) {
	const buckets = new Map<string, Array<Row>>()
	for (const row of rows) {
		const key = JSON.stringify(
			columns.map((column) => expressionValue(column, row)),
		)
		const bucket = buckets.get(key)
		if (bucket) bucket.push(row)
		else buckets.set(key, [row])
	}
	return buckets
}

function compareColumns(a: Row, b: Row, columns: Array<Expression>) {
	for (const column of columns) {
		const difference = compare(
			expressionValue(column, a),
			expressionValue(column, b),
		)
		if (difference) return difference
	}
	return 0
}

export function runWorkbookQuery(
	rows: Array<Row>,
	query: string,
	headerCount: number | undefined,
	startColumn: number,
	regex?: RegexEngine,
) {
	const width = rows[0]?.length ?? 0
	if (!width || rows.length * width > 10_000) invalid()
	const headers =
		headerCount !== undefined && headerCount !== -1
			? headerCount
			: rows.length > 1 &&
				  rows[0]!.every(
						(value) => value === null || typeof value === 'string',
				  ) &&
				  rows[0]!.some((value) => typeof value === 'string')
				? 1
				: 0
	if (!Number.isInteger(headers) || headers < 0 || headers > rows.length)
		invalid()
	const {
		select,
		where,
		groups,
		pivot,
		order,
		limit,
		offset,
		labels,
		formats,
	} = new QueryParser(query, width, startColumn, regex).parse()
	const data = rows.slice(headers)
	// Sheets treats minority types in a column as null.
	const types = Array.from({ length: width }, (_, column) => {
		const counts = new Map<string, number>()
		for (const row of data) {
			const value = row[column]
			if (value !== null && value !== undefined)
				counts.set(typeof value, (counts.get(typeof value) ?? 0) + 1)
		}
		return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
	})
	const filtered = data
		.map((row) =>
			row.map((value, column) =>
				typeof value === types[column] ? value : null,
			),
		)
		.filter((row) => !where || where(row))
	const expressions = [...select, ...order.map(({ expression }) => expression)]
	const grouped =
		groups.length > 0 || pivot.length > 0 || expressions.some(containsAggregate)
	const groupKeys = new Set(groups.map(expressionKey))
	const pivotKeys = new Set(pivot.map(expressionKey))
	if ([...groups, ...pivot].some(containsAggregate)) invalid()
	if (
		grouped &&
		expressions.some((expression) => !respectsGroups(expression, groupKeys))
	)
		invalid()
	if (
		pivot.length &&
		(groups.some((expression) => pivotKeys.has(expressionKey(expression))) ||
			expressions.some((expression) =>
				pivotKeys.has(expressionKey(expression)),
			) ||
			order.some(({ expression }) => containsAggregate(expression)))
	)
		invalid()
	const records = groups.length
		? [...groupRows(filtered, groups).values()]
		: grouped
			? [filtered]
			: filtered.map((row) => [row])
	const aggregateRows = (
		record: Array<Row>,
		column: number,
		aggregate: Aggregate,
	): Value => {
		const values = record.flatMap((row) =>
			row[column] == null ? [] : [row[column]!],
		)
		if (aggregate === 'count') return values.length
		if (!values.length) return null
		if (aggregate === 'min' || aggregate === 'max')
			return values.reduce((best, value) =>
				compare(value, best) * (aggregate === 'min' ? 1 : -1) < 0
					? value
					: best,
			)
		if (types[column] !== 'number') invalid()
		const sum = values.reduce<number>(
			(total, value) => total + Number(value),
			0,
		)
		return aggregate === 'avg' ? sum / values.length : sum
	}
	const evaluate = (record: Array<Row>, expression: Expression) =>
		expressionValue(expression, record[0] ?? [], (column, aggregate) =>
			aggregateRows(record, column, aggregate),
		)
	const ordered = records.map((record) => ({
		record,
		sort: order.map(({ expression }) => evaluate(record, expression)),
	}))
	if (order.length || groups.length)
		ordered.sort((a, b) => {
			for (const [index, { desc }] of order.entries()) {
				const difference = compare(a.sort[index]!, b.sort[index]!)
				if (difference) return desc ? -difference : difference
			}
			return groups.length
				? compareColumns(a.record[0]!, b.record[0]!, groups)
				: 0
		})
	const pivotGroups = pivot.length
		? Array.from(groupRows(filtered, pivot), ([key, bucket]) => ({
				key,
				row: bucket[0]!,
			})).sort((a, b) => compareColumns(a.row, b.row, pivot))
		: []
	const aggregateCount = select.filter(containsAggregate).length
	const columnCount =
		select.length +
		(pivot.length ? aggregateCount * (pivotGroups.length - 1) : 0)
	const page = ordered.slice(offset, offset + limit)
	if (!page.length || !columnCount || (pivot.length && !pivotGroups.length))
		return { rows: [], formats: [] }
	const showHeaders = Boolean(headers || labels.size || aggregateCount)
	if ((page.length + Number(showHeaders)) * columnCount > 10_000) invalid()
	const columns = select.flatMap<{
		expression: Expression
		pivotKey?: string
		pivotLabel?: string
	}>((expression) =>
		pivot.length && containsAggregate(expression)
			? pivotGroups.map(({ key, row }) => ({
					expression,
					pivotKey: key,
					pivotLabel: pivot
						.map((column) => expressionValue(column, row) ?? '')
						.join(','),
				}))
			: [{ expression, pivotKey: undefined, pivotLabel: undefined }],
	)
	const output = page.map(({ record }) => {
		const partitions = pivot.length ? groupRows(record, pivot) : undefined
		return columns.map(({ expression, pivotKey }) => {
			const bucket = pivotKey === undefined ? record : partitions?.get(pivotKey)
			return bucket ? evaluate(bucket, expression) : null
		})
	})
	const columnLabel = (column: number) =>
		rows
			.slice(0, headers)
			.map((row) => row[column])
			.filter((value) => value != null && value !== '')
			.join(' ')
	const referenceLabel = (column: number) =>
		columnLabel(column) || workbookColumnLabel(startColumn + column)
	const describe = (expression: Expression): string => {
		switch (expression.kind) {
			case 'column':
				return referenceLabel(expression.column)
			case 'aggregate':
				return (
					expression.aggregate + '(' + referenceLabel(expression.column) + ')'
				)
			case 'literal':
				return String(expression.value)
			case 'scalar':
				return expression.fn + '(' + describe(expression.argument) + ')'
			case 'arithmetic':
				return (
					'(' +
					describe(expression.left) +
					' ' +
					expression.operator +
					' ' +
					describe(expression.right) +
					')'
				)
		}
	}
	if (showHeaders)
		output.unshift(
			columns.map(({ expression, pivotLabel }) => {
				const custom = labels.get(expressionKey(expression))
				const defaultLabel =
					expression.kind === 'column'
						? columnLabel(expression.column)
						: expression.kind === 'aggregate'
							? expression.aggregate + ' ' + referenceLabel(expression.column)
							: describe(expression)
				if (pivotLabel === undefined) return custom ?? defaultLabel
				const suffix = custom ?? (aggregateCount > 1 ? defaultLabel : '')
				return [pivotLabel, suffix].filter(Boolean).join(' ')
			}),
		)
	return {
		rows: output,
		formats: columns.map(({ expression }) =>
			formats.get(expressionKey(expression)),
		),
	}
}
