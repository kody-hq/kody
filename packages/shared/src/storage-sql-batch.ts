import {
	settleStorageSqlRead,
	type StorageSqlReadCollection,
	type StorageSqlReadResult,
	type StorageSqlReadRowObserver,
} from './storage-sql-read-policy.ts'
import {
	hasMultipleSqlStatements,
	isReadOnlyStorageSqlQuery,
	maskSqlLiteralsAndComments,
	normalizeSqlParams,
} from './storage-sql-statement.ts'

export const maxStorageSqlBatchStatements = 50
export const maxStorageSqlBoundParameters = 100
export const maxStorageSqlBatchResultBytes = 1024 * 1024

export type StorageSqlBatchStatement = {
	query: string
	params?: Array<unknown>
}

export function storageSqlBatchStatementMessage(
	index: number,
	message: string,
) {
	return `packageStorage().sqlBatch statement index ${index}: ${message}`
}

export class StorageSqlBatchStatementError extends Error {
	constructor(index: number, cause: unknown) {
		super(
			storageSqlBatchStatementMessage(
				index,
				cause instanceof Error ? cause.message : String(cause),
			),
			{ cause },
		)
	}
}

type NormalizedStatement = {
	query: string
	params: ReturnType<typeof normalizeSqlParams>
}

export function storageSqlBatchQueryIssue(query: unknown) {
	if (
		typeof query !== 'string' ||
		!query.trim() ||
		hasMultipleSqlStatements(query)
	) {
		return 'Expected a single non-empty SQL statement.'
	}
	const unquoted = maskSqlLiteralsAndComments(query).trim()
	if (
		/^(?:begin|commit|end|rollback|savepoint|release|attach|detach)\b/i.test(
			unquoted,
		) ||
		(/^pragma\b/i.test(unquoted) && !isReadOnlyStorageSqlQuery(query))
	) {
		return 'Transaction control and non-transactional database commands are not allowed.'
	}

	return null
}

export function normalizeStorageSqlBatch(
	statements: unknown,
	queryIssues?: ReadonlyArray<ReturnType<typeof storageSqlBatchQueryIssue>>,
): Array<NormalizedStatement> {
	if (!Array.isArray(statements) || statements.length === 0) {
		throw new Error(
			'packageStorage().sqlBatch requires a non-empty array of statements.',
		)
	}
	if (statements.length > maxStorageSqlBatchStatements) {
		throw new Error(
			`packageStorage().sqlBatch allows at most ${maxStorageSqlBatchStatements} statements.`,
		)
	}
	return Array.from(statements, (entry: unknown, index) => {
		try {
			if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
				throw new Error('Expected a statement object.')
			}
			const { query, params } = entry as { query?: unknown; params?: unknown }
			const issue =
				queryIssues?.[index] === undefined
					? storageSqlBatchQueryIssue(query)
					: queryIssues[index]
			if (issue || typeof query !== 'string')
				throw new Error(issue ?? 'Expected a single non-empty SQL statement.')
			if (params !== undefined && !Array.isArray(params)) {
				throw new Error('Expected params to be an array.')
			}
			if (params && params.length > maxStorageSqlBoundParameters) {
				throw new Error(
					`Expected at most ${maxStorageSqlBoundParameters} bound parameters.`,
				)
			}
			return { query: query.trim(), params: normalizeSqlParams(params) }
		} catch (error) {
			throw new StorageSqlBatchStatementError(index, error)
		}
	})
}

export function runStorageSqlBatchStatements(
	statements: Array<NormalizedStatement>,
	execute: (
		statement: NormalizedStatement,
		onResultRow: StorageSqlReadRowObserver,
	) => StorageSqlReadCollection,
	onRead?: (rowsRead: number) => void,
	onStatementSettled?: (statement: NormalizedStatement, index: number) => void,
): Array<StorageSqlReadResult> {
	const encoder = new TextEncoder()
	let responseBytes = 2
	const checkResultBytes = (added: number) => {
		responseBytes += added
		if (responseBytes > maxStorageSqlBatchResultBytes) {
			throw new Error(
				`Batch results exceed ${maxStorageSqlBatchResultBytes} bytes.`,
			)
		}
	}
	return statements.map((statement, index) => {
		let result: StorageSqlReadResult
		try {
			let rowCount = 0
			const collection = execute(statement, (row, rowsRead) => {
				try {
					let binaryBytes = 0
					const json = JSON.stringify(row, (_key, value: unknown) => {
						if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
							binaryBytes += value.byteLength
							return null
						}
						return value
					})
					checkResultBytes(
						(rowCount++ === 0 ? 0 : 1) +
							encoder.encode(json).length +
							binaryBytes,
					)
				} catch (error) {
					onRead?.(rowsRead)
					throw error
				}
			})
			onRead?.(collection.rowsRead)
			const settled = settleStorageSqlRead(collection)
			if (settled.outcome === 'error') throw settled.error
			checkResultBytes(
				(index === 0 ? 0 : 1) +
					encoder.encode(JSON.stringify({ ...settled.result, rows: [] }))
						.length,
			)
			result = settled.result
		} catch (error) {
			throw new StorageSqlBatchStatementError(index, error)
		}
		onStatementSettled?.(statement, index)
		return result
	})
}
