// effect-edge: DatabaseDriver SDK methods require Promises
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import {
	getTableName,
	getTablePrimaryKey,
	type DataManipulationRequest,
	type DataManipulationResult,
	type DataManipulationOperation,
	type DatabaseCapabilities,
	type DatabaseDriver,
	type SqlStatement,
	type TableRef,
	type TransactionOptions,
	type TransactionToken,
} from 'remix/data-table'
import { compileOrderByDirection } from 'remix/data-table/sql-helpers'

type SqliteCompileContext = {
	values: Array<unknown>
}

type D1Meta = {
	changes?: number
	last_row_id?: number
}

type D1StatementResult = {
	results?: Array<Record<string, unknown>>
	meta?: D1Meta
}

type D1PreparedQuery = {
	all<T = Record<string, unknown>>(): Promise<{
		results?: Array<T>
		meta?: D1Meta
	}>
	run<T = Record<string, unknown>>(): Promise<{
		results?: Array<T>
		meta?: D1Meta
	}>
}

const defaultD1Capabilities = Object.freeze({
	returning: true,
	savepoints: false,
	upsert: true,
	transactionalDdl: false,
	migrationLock: false,
})

/**
 * `DatabaseDriver` implementation for Cloudflare D1.
 *
 * This driver intentionally mirrors SQLite SQL generation because D1 uses
 * SQLite semantics. Remix does not ship a D1 factory, so Kody owns this
 * integration and passes it to `new Database(driver)`.
 */
export class D1DatabaseDriver implements DatabaseDriver<'sqlite'> {
	#database: D1Database
	#capabilities: DatabaseCapabilities
	#transactions = new Set<string>()
	#transactionCounter = 0

	constructor(
		database: D1Database,
		options?: {
			capabilities?: Partial<DatabaseCapabilities>
		},
	) {
		this.#database = database
		this.#capabilities = Object.freeze({
			returning:
				options?.capabilities?.returning ?? defaultD1Capabilities.returning,
			savepoints:
				options?.capabilities?.savepoints ?? defaultD1Capabilities.savepoints,
			upsert: options?.capabilities?.upsert ?? defaultD1Capabilities.upsert,
			transactionalDdl:
				options?.capabilities?.transactionalDdl ??
				defaultD1Capabilities.transactionalDdl,
			migrationLock:
				options?.capabilities?.migrationLock ??
				defaultD1Capabilities.migrationLock,
		})
	}

	get dialect(): 'sqlite' {
		return 'sqlite'
	}

	get capabilities(): DatabaseCapabilities {
		return this.#capabilities
	}

	compileSql(operation: DataManipulationOperation): Array<SqlStatement> {
		return [compileSqliteStatement(operation)]
	}

	execute(request: DataManipulationRequest): Promise<DataManipulationResult> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				if (
					request.operation.kind === 'insertMany' &&
					request.operation.values.length === 0
				) {
					return {
						affectedRows: 0,
						insertId: undefined,
						rows: request.operation.returning ? [] : undefined,
					}
				}

				const statement = compileSqliteStatement(request.operation)
				const prepared = this.#database
					.prepare(statement.text)
					.bind(...statement.values) as unknown as D1PreparedQuery

				const shouldReadRows = shouldReadOperation(request.operation, statement)

				if (shouldReadRows) {
					const result = (yield* outbound(
						'd1Driver.execute.all',
						() => prepared.all(),
						{ timeout: Duration.infinity },
					)) as D1StatementResult
					let rows = normalizeRows(result.results ?? [])
					if (
						request.operation.kind === 'count' ||
						request.operation.kind === 'exists'
					) {
						rows = normalizeCountRows(rows)
					}
					return {
						rows,
						affectedRows: normalizeAffectedRowsForReader(
							request.operation.kind,
							rows,
							result.meta,
						),
						insertId: normalizeInsertIdForReader(
							request.operation.kind,
							request.operation,
							rows,
							result.meta,
						),
					}
				}

				const result = (yield* outbound(
					'd1Driver.execute.run',
					() => prepared.run(),
					{ timeout: Duration.infinity },
				)) as D1StatementResult
				return {
					affectedRows: normalizeAffectedRowsForRun(
						request.operation.kind,
						result,
					),
					insertId: normalizeInsertIdForRun(
						request.operation.kind,
						request.operation,
						result,
					),
				}
			}),
		)
	}

	executeScript(sql: string, transaction?: TransactionToken): Promise<void> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				if (transaction) this.#assertTransaction(transaction)
				yield* outbound(
					'd1Driver.executeScript.exec',
					() => this.#database.exec(sql),
					{ timeout: Duration.infinity },
				)
			}),
		)
	}

	hasTable(table: TableRef): Promise<boolean> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const result = yield* outbound(
					'd1Driver.hasTable.all',
					() =>
						this.#database
							.prepare(
								"select 1 from sqlite_master where type = 'table' and name = ? limit 1",
							)
							.bind(table.name)
							.all(),
					{ timeout: Duration.infinity },
				)
				return Boolean(result.results?.length)
			}),
		)
	}

	hasColumn(table: TableRef, column: string): Promise<boolean> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const result = yield* outbound(
					'd1Driver.hasColumn.all',
					() =>
						this.#database
							.prepare('pragma table_info(' + quotePath(table.name) + ')')
							.all<{ name?: unknown }>(),
					{ timeout: Duration.infinity },
				)
				return (result.results ?? []).some((row) => row.name === column)
			}),
		)
	}

	beginTransaction(options?: TransactionOptions): Promise<TransactionToken> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				if (options?.isolationLevel === 'read uncommitted') {
					yield* outbound(
						'd1Driver.beginTransaction.exec',
						() => this.#database.exec('PRAGMA read_uncommitted = true'),
						{ timeout: Duration.infinity },
					)
				}

				yield* outbound(
					'd1Driver.beginTransaction.exec',
					() => this.#database.exec('BEGIN'),
					{ timeout: Duration.infinity },
				)
				this.#transactionCounter += 1
				const token = { id: 'tx_' + String(this.#transactionCounter) }
				this.#transactions.add(token.id)
				return token
			}),
		)
	}

	commitTransaction(token: TransactionToken): Promise<void> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.#assertTransaction(token)
				yield* outbound(
					'd1Driver.commitTransaction.exec',
					() => this.#database.exec('COMMIT'),
					{ timeout: Duration.infinity },
				)
				this.#transactions.delete(token.id)
			}),
		)
	}

	rollbackTransaction(token: TransactionToken): Promise<void> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				this.#assertTransaction(token)
				yield* outbound(
					'd1Driver.rollbackTransaction.exec',
					() => this.#database.exec('ROLLBACK'),
					{ timeout: Duration.infinity },
				)
				this.#transactions.delete(token.id)
			}),
		)
	}

	createSavepoint(_token: TransactionToken, _name: string): Promise<void> {
		return runEdge(
			Effect.fail(new Error('D1DatabaseDriver savepoints are not supported')),
		)
	}

	rollbackToSavepoint(_token: TransactionToken, _name: string): Promise<void> {
		return runEdge(
			Effect.fail(new Error('D1DatabaseDriver savepoints are not supported')),
		)
	}

	releaseSavepoint(_token: TransactionToken, _name: string): Promise<void> {
		return runEdge(
			Effect.fail(new Error('D1DatabaseDriver savepoints are not supported')),
		)
	}

	wipe(): Promise<void> {
		return runEdge(
			Effect.gen({ self: this }, function* () {
				const result = yield* outbound(
					'd1Driver.wipe.all',
					() =>
						this.#database
							.prepare(
								"select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%'",
							)
							.all<{ name?: unknown }>(),
					{ timeout: Duration.infinity },
				)
				const tableNames = (result.results ?? []).flatMap((row) =>
					typeof row.name === 'string' && row.name.length > 0 ? [row.name] : [],
				)
				if (tableNames.length === 0) return
				yield* outbound(
					'd1Driver.wipe.batch',
					() =>
						this.#database.batch([
							this.#database.prepare('PRAGMA defer_foreign_keys = ON'),
							...tableNames.map((name) =>
								this.#database.prepare(
									`drop table if exists ${quotePath(name)}`,
								),
							),
						]),
					{ timeout: Duration.infinity },
				)
			}),
		)
	}

	close(): void {
		// D1 bindings are isolate-owned; there is no client handle to release.
	}

	#assertTransaction(token: TransactionToken) {
		if (!this.#transactions.has(token.id)) {
			throw new Error('Unknown transaction token: ' + token.id)
		}
	}
}

export function createD1DatabaseDriver(
	database: D1Database,
	options?: {
		capabilities?: Partial<DatabaseCapabilities>
	},
) {
	return new D1DatabaseDriver(database, options)
}

function hasReturningClause(statement: DataManipulationOperation) {
	return (
		(statement.kind === 'insert' ||
			statement.kind === 'insertMany' ||
			statement.kind === 'update' ||
			statement.kind === 'delete' ||
			statement.kind === 'upsert') &&
		Boolean(statement.returning)
	)
}

function shouldReadOperation(
	operation: DataManipulationOperation,
	statement: SqlStatement,
) {
	if (
		operation.kind === 'select' ||
		operation.kind === 'count' ||
		operation.kind === 'exists'
	) {
		return true
	}
	if (operation.kind !== 'raw') {
		return hasReturningClause(operation)
	}
	// D1 prepared statements do not expose column metadata, so raw readers are
	// detected from SQL text. Official sqlite inspects `columnNames` instead.
	return isRawReaderSql(statement.text)
}

function isRawReaderSql(sql: string) {
	const keyword = sql
		.trimStart()
		.match(/^([A-Za-z]+)/)?.[1]
		?.toLowerCase()
	if (
		keyword === 'select' ||
		keyword === 'with' ||
		keyword === 'pragma' ||
		keyword === 'explain' ||
		keyword === 'values'
	) {
		return true
	}
	return /\breturning\b/i.test(sql)
}

function normalizeRows(rows: Array<Record<string, unknown>>) {
	return rows.map((row) => {
		if (typeof row !== 'object' || row === null) {
			return {}
		}
		return { ...row }
	})
}

function normalizeCountRows(rows: Array<Record<string, unknown>>) {
	return rows.map((row) => {
		const count = row.count
		if (typeof count === 'string') {
			const numeric = Number(count)
			if (!Number.isNaN(numeric)) {
				return {
					...row,
					count: numeric,
				}
			}
		}
		if (typeof count === 'bigint') {
			return {
				...row,
				count: Number(count),
			}
		}
		return row
	})
}

function normalizeAffectedRowsForReader(
	kind: DataManipulationOperation['kind'],
	rows: Array<Record<string, unknown>>,
	meta?: D1Meta,
) {
	if (isWriteStatementKind(kind)) {
		if (typeof meta?.changes === 'number') {
			return meta.changes
		}
		return rows.length
	}
	return undefined
}

function normalizeInsertIdForReader(
	kind: DataManipulationOperation['kind'],
	statement: DataManipulationOperation,
	rows: Array<Record<string, unknown>>,
	meta?: D1Meta,
) {
	if (!isInsertStatementKind(kind) || !isInsertStatement(statement)) {
		return undefined
	}
	const primaryKey = getTablePrimaryKey(statement.table)
	if (primaryKey.length !== 1) {
		return undefined
	}
	const key = primaryKey[0]
	if (!key) {
		return meta?.last_row_id
	}
	const row = rows[rows.length - 1]
	return row?.[key] ?? meta?.last_row_id
}

function normalizeAffectedRowsForRun(
	kind: DataManipulationOperation['kind'],
	result: D1StatementResult,
) {
	if (kind === 'select' || kind === 'count' || kind === 'exists') {
		return undefined
	}
	return result.meta?.changes
}

function normalizeInsertIdForRun(
	kind: DataManipulationOperation['kind'],
	statement: DataManipulationOperation,
	result: D1StatementResult,
) {
	if (!isInsertStatementKind(kind) || !isInsertStatement(statement)) {
		return undefined
	}
	if (getTablePrimaryKey(statement.table).length !== 1) {
		return undefined
	}
	return result.meta?.last_row_id
}

function isWriteStatementKind(kind: DataManipulationOperation['kind']) {
	return (
		kind === 'insert' ||
		kind === 'insertMany' ||
		kind === 'update' ||
		kind === 'delete' ||
		kind === 'upsert'
	)
}

function isInsertStatementKind(kind: DataManipulationOperation['kind']) {
	return kind === 'insert' || kind === 'insertMany' || kind === 'upsert'
}

function isInsertStatement(
	statement: DataManipulationOperation,
): statement is Extract<
	DataManipulationOperation,
	{ kind: 'insert' | 'insertMany' | 'upsert' }
> {
	return (
		statement.kind === 'insert' ||
		statement.kind === 'insertMany' ||
		statement.kind === 'upsert'
	)
}

/**
 * Adapted from `@remix-run/data-table-sqlite` SQL compiler to keep this D1
 * adapter self-contained without depending on internal package paths.
 */
function compileSqliteStatement(
	statement: DataManipulationOperation,
): SqlStatement {
	if (statement.kind === 'raw') {
		return {
			text: statement.sql.text,
			values: [...statement.sql.values],
		}
	}

	const context: SqliteCompileContext = { values: [] }

	if (statement.kind === 'select') {
		let selection = '*'
		if (statement.select !== '*') {
			selection = statement.select
				.map(
					(field) =>
						quotePath(field.column) + ' as ' + quoteIdentifier(field.alias),
				)
				.join(', ')
		}
		return {
			text:
				'select ' +
				(statement.distinct ? 'distinct ' : '') +
				selection +
				compileFromClause(
					statement.table,
					statement.joins as Array<unknown>,
					context,
				) +
				compileWhereClause(statement.where as Array<unknown>, context) +
				compileGroupByClause(statement.groupBy) +
				compileHavingClause(statement.having as Array<unknown>, context) +
				compileOrderByClause(statement.orderBy as Array<unknown>) +
				compileLimitClause(statement.limit) +
				compileOffsetClause(statement.offset),
			values: context.values,
		}
	}

	if (statement.kind === 'count' || statement.kind === 'exists') {
		const inner =
			'select 1' +
			compileFromClause(
				statement.table,
				statement.joins as Array<unknown>,
				context,
			) +
			compileWhereClause(statement.where as Array<unknown>, context) +
			compileGroupByClause(statement.groupBy) +
			compileHavingClause(statement.having as Array<unknown>, context)
		return {
			text:
				'select count(*) as ' +
				quoteIdentifier('count') +
				' from (' +
				inner +
				') as ' +
				quoteIdentifier('__dt_count'),
			values: context.values,
		}
	}

	if (statement.kind === 'insert') {
		return compileInsertStatement(
			statement.table,
			statement.values as Record<string, unknown>,
			statement.returning,
			context,
		)
	}

	if (statement.kind === 'insertMany') {
		return compileInsertManyStatement(
			statement.table,
			statement.values as Array<Record<string, unknown>>,
			statement.returning,
			context,
		)
	}

	if (statement.kind === 'update') {
		const columns = Object.keys(statement.changes)
		return {
			text:
				'update ' +
				quotePath(getTableName(statement.table)) +
				' set ' +
				columns
					.map(
						(column) =>
							quotePath(column) +
							' = ' +
							pushValue(
								context,
								(statement.changes as Record<string, unknown>)[column],
							),
					)
					.join(', ') +
				compileWhereClause(statement.where as Array<unknown>, context) +
				compileReturningClause(statement.returning),
			values: context.values,
		}
	}

	if (statement.kind === 'delete') {
		return {
			text:
				'delete from ' +
				quotePath(getTableName(statement.table)) +
				compileWhereClause(statement.where as Array<unknown>, context) +
				compileReturningClause(statement.returning),
			values: context.values,
		}
	}

	if (statement.kind === 'upsert') {
		return compileUpsertStatement(statement, context)
	}

	throw new Error('Unsupported statement kind')
}

function compileInsertStatement(
	table: Extract<DataManipulationOperation, { kind: 'insert' }>['table'],
	values: Record<string, unknown>,
	returning: Extract<
		DataManipulationOperation,
		{ kind: 'insert' }
	>['returning'],
	context: SqliteCompileContext,
): SqlStatement {
	const columns = Object.keys(values)
	if (columns.length === 0) {
		return {
			text:
				'insert into ' +
				quotePath(getTableName(table)) +
				' default values' +
				compileReturningClause(returning),
			values: context.values,
		}
	}

	return {
		text:
			'insert into ' +
			quotePath(getTableName(table)) +
			' (' +
			columns.map((column) => quotePath(column)).join(', ') +
			') values (' +
			columns.map((column) => pushValue(context, values[column])).join(', ') +
			')' +
			compileReturningClause(returning),
		values: context.values,
	}
}

function compileInsertManyStatement(
	table: Extract<DataManipulationOperation, { kind: 'insertMany' }>['table'],
	rows: Array<Record<string, unknown>>,
	returning: Extract<
		DataManipulationOperation,
		{ kind: 'insertMany' }
	>['returning'],
	context: SqliteCompileContext,
): SqlStatement {
	if (rows.length === 0) {
		return {
			text: 'select 0 where 1 = 0',
			values: context.values,
		}
	}

	const columns = collectColumns(rows)
	if (columns.length === 0) {
		return {
			text:
				'insert into ' +
				quotePath(getTableName(table)) +
				' default values' +
				compileReturningClause(returning),
			values: context.values,
		}
	}

	return {
		text:
			'insert into ' +
			quotePath(getTableName(table)) +
			' (' +
			columns.map((column) => quotePath(column)).join(', ') +
			') values ' +
			rows
				.map(
					(row) =>
						'(' +
						columns
							.map((column) => {
								const value = Object.prototype.hasOwnProperty.call(row, column)
									? row[column]
									: null
								return pushValue(context, value)
							})
							.join(', ') +
						')',
				)
				.join(', ') +
			compileReturningClause(returning),
		values: context.values,
	}
}

function compileUpsertStatement(
	statement: Extract<DataManipulationOperation, { kind: 'upsert' }>,
	context: SqliteCompileContext,
): SqlStatement {
	const insertColumns = Object.keys(statement.values)
	const conflictTarget = statement.conflictTarget ?? [
		...getTablePrimaryKey(statement.table),
	]
	if (insertColumns.length === 0) {
		throw new Error('upsert requires at least one value')
	}

	const updateValues = statement.update ?? statement.values
	const updateColumns = Object.keys(updateValues)
	const insertValues = insertColumns
		.map((column) =>
			pushValue(context, (statement.values as Record<string, unknown>)[column]),
		)
		.join(', ')
	let conflictClause = ''

	if (updateColumns.length === 0) {
		conflictClause =
			' on conflict (' +
			conflictTarget.map((column) => quotePath(column)).join(', ') +
			') do nothing'
	} else {
		conflictClause =
			' on conflict (' +
			conflictTarget.map((column) => quotePath(column)).join(', ') +
			') do update set ' +
			updateColumns
				.map(
					(column) =>
						quotePath(column) +
						' = ' +
						pushValue(
							context,
							(updateValues as Record<string, unknown>)[column],
						),
				)
				.join(', ')
	}

	return {
		text:
			'insert into ' +
			quotePath(getTableName(statement.table)) +
			' (' +
			insertColumns.map((column) => quotePath(column)).join(', ') +
			') values (' +
			insertValues +
			')' +
			conflictClause +
			compileReturningClause(statement.returning),
		values: context.values,
	}
}

function compileFromClause(
	table: Extract<DataManipulationOperation, { table: unknown }>['table'],
	joins: Array<unknown>,
	context: SqliteCompileContext,
) {
	let output = ' from ' + quotePath(getTableName(table))
	for (const join of joins) {
		const typedJoin = join as {
			type: 'inner' | 'left' | 'right'
			table: Parameters<typeof getTableName>[0]
			on: unknown
		}
		output +=
			' ' +
			normalizeJoinType(typedJoin.type) +
			' join ' +
			quotePath(getTableName(typedJoin.table)) +
			' on ' +
			compilePredicate(typedJoin.on, context)
	}
	return output
}

function compileWhereClause(
	predicates: Array<unknown>,
	context: SqliteCompileContext,
) {
	if (predicates.length === 0) {
		return ''
	}
	return (
		' where ' +
		predicates
			.map((predicate) => '(' + compilePredicate(predicate, context) + ')')
			.join(' and ')
	)
}

function compileGroupByClause(columns: Array<string>) {
	if (columns.length === 0) {
		return ''
	}
	return ' group by ' + columns.map((column) => quotePath(column)).join(', ')
}

function compileHavingClause(
	predicates: Array<unknown>,
	context: SqliteCompileContext,
) {
	if (predicates.length === 0) {
		return ''
	}
	return (
		' having ' +
		predicates
			.map((predicate) => '(' + compilePredicate(predicate, context) + ')')
			.join(' and ')
	)
}

function compileOrderByClause(orderBy: Array<unknown>) {
	if (orderBy.length === 0) {
		return ''
	}
	return (
		' order by ' +
		orderBy
			.map((clause) => {
				const typedClause = clause as {
					column: string
					direction: 'asc' | 'desc'
				}
				return (
					quotePath(typedClause.column) +
					' ' +
					compileOrderByDirection(typedClause.direction)
				)
			})
			.join(', ')
	)
}

function compileLimitClause(limit?: number) {
	if (limit === undefined) {
		return ''
	}
	return ' limit ' + String(limit)
}

function compileOffsetClause(offset?: number) {
	if (offset === undefined) {
		return ''
	}
	return ' offset ' + String(offset)
}

function compileReturningClause(returning?: '*' | Array<string>) {
	if (!returning) {
		return ''
	}
	if (returning === '*') {
		return ' returning *'
	}
	return ' returning ' + returning.map((column) => quotePath(column)).join(', ')
}

function compilePredicate(
	predicate: unknown,
	context: SqliteCompileContext,
): string {
	const typedPredicate = predicate as {
		type: string
		[column: string]: unknown
	}

	if (typedPredicate.type === 'comparison') {
		const column = quotePath(String(typedPredicate.column))

		if (typedPredicate.operator === 'eq') {
			if (
				typedPredicate.valueType === 'value' &&
				(typedPredicate.value === null || typedPredicate.value === undefined)
			) {
				return column + ' is null'
			}
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return column + ' = ' + comparisonValue
		}

		if (typedPredicate.operator === 'ne') {
			if (
				typedPredicate.valueType === 'value' &&
				(typedPredicate.value === null || typedPredicate.value === undefined)
			) {
				return column + ' is not null'
			}
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return column + ' <> ' + comparisonValue
		}

		if (typedPredicate.operator === 'gt') {
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return column + ' > ' + comparisonValue
		}

		if (typedPredicate.operator === 'gte') {
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return column + ' >= ' + comparisonValue
		}

		if (typedPredicate.operator === 'lt') {
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return column + ' < ' + comparisonValue
		}

		if (typedPredicate.operator === 'lte') {
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return column + ' <= ' + comparisonValue
		}

		if (
			typedPredicate.operator === 'in' ||
			typedPredicate.operator === 'notIn'
		) {
			const values = Array.isArray(typedPredicate.value)
				? typedPredicate.value
				: []
			if (values.length === 0) {
				return typedPredicate.operator === 'in' ? '1 = 0' : '1 = 1'
			}

			const keyword = typedPredicate.operator === 'in' ? 'in' : 'not in'
			return (
				column +
				' ' +
				keyword +
				' (' +
				values.map((value) => pushValue(context, value)).join(', ') +
				')'
			)
		}

		if (typedPredicate.operator === 'like') {
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return column + ' like ' + comparisonValue
		}

		if (typedPredicate.operator === 'ilike') {
			const comparisonValue = compileComparisonValue(typedPredicate, context)
			return 'lower(' + column + ') like lower(' + comparisonValue + ')'
		}
	}

	if (typedPredicate.type === 'between') {
		return (
			quotePath(String(typedPredicate.column)) +
			' between ' +
			pushValue(context, typedPredicate.lower) +
			' and ' +
			pushValue(context, typedPredicate.upper)
		)
	}

	if (typedPredicate.type === 'null') {
		return (
			quotePath(String(typedPredicate.column)) +
			(typedPredicate.operator === 'isNull' ? ' is null' : ' is not null')
		)
	}

	if (typedPredicate.type === 'logical') {
		const predicates = Array.isArray(typedPredicate.predicates)
			? typedPredicate.predicates
			: []
		if (predicates.length === 0) {
			return typedPredicate.operator === 'and' ? '1 = 1' : '1 = 0'
		}
		const joiner = typedPredicate.operator === 'and' ? ' and ' : ' or '
		return predicates
			.map((child) => '(' + compilePredicate(child, context) + ')')
			.join(joiner)
	}

	throw new Error('Unsupported predicate')
}

function compileComparisonValue(
	predicate: { type: string; [column: string]: unknown },
	context: SqliteCompileContext,
) {
	if (predicate.valueType === 'column') {
		return quotePath(String(predicate.value))
	}
	return pushValue(context, predicate.value)
}

function normalizeJoinType(type: 'inner' | 'left' | 'right') {
	if (type === 'left') {
		return 'left'
	}
	if (type === 'right') {
		return 'right'
	}
	return 'inner'
}

function quoteIdentifier(value: string) {
	return '"' + value.replace(/"/g, '""') + '"'
}

function quotePath(path: string) {
	if (path === '*') {
		return '*'
	}
	return path
		.split('.')
		.map((segment) => {
			if (segment === '*') {
				return '*'
			}
			return quoteIdentifier(segment)
		})
		.join('.')
}

function pushValue(context: SqliteCompileContext, value: unknown) {
	context.values.push(normalizeBoundValue(value))
	return '?'
}

function normalizeBoundValue(value: unknown) {
	if (typeof value === 'boolean') {
		return value ? 1 : 0
	}
	return value
}

function collectColumns(rows: Array<Record<string, unknown>>) {
	const columns: Array<string> = []
	const seen = new Set<string>()
	for (const row of rows) {
		for (const key in row) {
			if (!Object.prototype.hasOwnProperty.call(row, key)) {
				continue
			}
			if (seen.has(key)) {
				continue
			}
			seen.add(key)
			columns.push(key)
		}
	}
	return columns
}
