/**
 * SQL statement classification shared by the hosted StorageRunner and the
 * CLI mock target so both pick the same cursor policy for a statement.
 */

/** Response row cap for `storage.sql` / `packageStorage().sql`. */
export const maxStorageSqlQueryRows = 1_000

/**
 * Coerce caller bindings to the values `ctx.storage.sql.exec` accepts.
 * Bindings are one array: `sql(query, [a, b])` binds `a` and `b`, so an array
 * or object element throws instead of binding as JSON text. A missing or
 * non-array `params` binds nothing.
 */
export function normalizeSqlParams(params: unknown) {
	if (!Array.isArray(params)) return []
	return params.map((value: unknown) => {
		if (
			value === null ||
			typeof value === 'string' ||
			typeof value === 'number'
		) {
			return value
		}
		if (typeof value === 'boolean') {
			return value ? 1 : 0
		}
		throw new Error(
			'storage.sql params only support strings, numbers, booleans, and null.',
		)
	})
}

const storageSqlReturningMutationVerbs = [
	'insert',
	'update',
	'delete',
	'replace',
] as const

const storageSqlWriteVerbs = [
	...storageSqlReturningMutationVerbs,
	'create',
	'drop',
	'alter',
] as const

// `replace` is a statement only as `REPLACE INTO`; `replace(...)` is the
// scalar function, which a pure read may call.
const storageSqlReturningMutationVerbInWithPattern =
	/(?:^|[^a-z0-9_])(?:insert|update|delete|replace\s+into)(?:[^a-z0-9_]|$)/

function isSqlIdChar(char: string) {
	return /[a-z0-9_$]/i.test(char) || char.charCodeAt(0) >= 0x80
}

/**
 * End of the SQLite bind parameter (`?1`, `:name`, `@name`, `$name`,
 * `#name`) starting at `index`, or `index` when none starts there. Mirrors
 * SQLite's tokenizer: a `$name(...)` suffix runs to `)` and may hold quote
 * characters, which must not open a literal here.
 */
function sqlBindParameterEnd(query: string, index: number) {
	const current = query.charAt(index)
	if (current === '?') {
		let end = index + 1
		while (/[0-9]/.test(query.charAt(end))) end += 1
		return end
	}
	if (!'$@:#'.includes(current) || !current) return index
	if (current === '$' && index > 0 && isSqlIdChar(query.charAt(index - 1))) {
		return index
	}
	let end = index + 1
	let nameLength = 0
	while (end < query.length) {
		const char = query.charAt(end)
		if (isSqlIdChar(char)) {
			nameLength += 1
			end += 1
		} else if (char === '(' && nameLength > 0) {
			end += 1
			while (end < query.length && !/[\s)]/.test(query.charAt(end))) end += 1
			if (query.charAt(end) === ')') end += 1
			break
		} else if (char === ':' && query.charAt(end + 1) === ':') {
			end += 2
		} else {
			break
		}
	}
	return nameLength > 0 ? end : index
}

/**
 * Replace comments, quoted literals, and bind parameters with spaces so verb checks cannot see
 * words inside strings, identifiers, or comments.
 */
export function maskSqlLiteralsAndComments(query: string) {
	return scanSql(query).masked
}

/**
 * Bind parameter tokens in `query` (`?3`, `:name`, `$name(x)`), in source
 * order, skipping any inside comments or quoted literals.
 */
export function sqlBindParameterTokens(query: string) {
	return scanSql(query).parameters
}

function scanSql(query: string) {
	const parameters: Array<string> = []
	let masked = ''
	let inSingleQuote = false
	let inDoubleQuote = false
	let inBacktickQuote = false
	let inBracketQuote = false
	let inLineComment = false
	let inBlockComment = false

	for (let index = 0; index < query.length; index += 1) {
		const current = query.charAt(index)
		const next = query.charAt(index + 1)

		if (inLineComment) {
			masked += current === '\n' ? '\n' : ' '
			if (current === '\n') inLineComment = false
			continue
		}
		if (inBlockComment) {
			masked += ' '
			if (current === '*' && next === '/') {
				inBlockComment = false
				masked += ' '
				index += 1
			}
			continue
		}
		if (inSingleQuote) {
			masked += ' '
			if (current === "'" && next === "'") {
				masked += ' '
				index += 1
				continue
			}
			if (current === "'") inSingleQuote = false
			continue
		}
		if (inDoubleQuote) {
			masked += ' '
			if (current === '"' && next === '"') {
				masked += ' '
				index += 1
				continue
			}
			if (current === '"') inDoubleQuote = false
			continue
		}
		if (inBacktickQuote) {
			masked += ' '
			if (current === '`') inBacktickQuote = false
			continue
		}
		if (inBracketQuote) {
			masked += ' '
			if (current === ']') inBracketQuote = false
			continue
		}
		if (current === '-' && next === '-') {
			inLineComment = true
			masked += '  '
			index += 1
			continue
		}
		if (current === '/' && next === '*') {
			inBlockComment = true
			masked += '  '
			index += 1
			continue
		}
		const parameterEnd = sqlBindParameterEnd(query, index)
		if (parameterEnd > index) {
			parameters.push(query.slice(index, parameterEnd))
			masked += ' '.repeat(parameterEnd - index)
			index = parameterEnd - 1
			continue
		}
		if (current === "'") {
			inSingleQuote = true
			masked += ' '
			continue
		}
		if (current === '"') {
			inDoubleQuote = true
			masked += ' '
			continue
		}
		if (current === '`') {
			inBacktickQuote = true
			masked += ' '
			continue
		}
		if (current === '[') {
			inBracketQuote = true
			masked += ' '
			continue
		}
		masked += current
	}

	return { masked, parameters }
}

function sqlStartsWithVerb(normalized: string, verbs: ReadonlyArray<string>) {
	for (const verb of verbs) {
		if (normalized.startsWith(verb)) return true
	}
	return false
}

/**
 * True when `query` can mutate while yielding rows (SQLite RETURNING on
 * INSERT / UPDATE / DELETE / REPLACE, including after a WITH clause).
 *
 * Used by {@link collectStorageSqlCursor} drainOverflow: only these statements must
 * keep stepping past the row cap so the write finishes. Pure reads, including
 * `WITH … SELECT` sent with `writable: true` from packageStorage, stop early.
 * Words inside strings, identifiers, and comments are ignored.
 */
export function isStorageSqlReturningMutation(query: string) {
	const normalized = maskSqlLiteralsAndComments(query).trim().toLowerCase()
	if (!normalized) return false
	if (sqlStartsWithVerb(normalized, storageSqlReturningMutationVerbs)) {
		return true
	}
	if (!normalized.startsWith('with')) return false
	return storageSqlReturningMutationVerbInWithPattern.test(normalized)
}

/**
 * True when the statement can change the bucket, including DDL such as
 * `CREATE TABLE AS SELECT`. Unlike {@link isStorageSqlReturningMutation}, this
 * does not require a row-yielding DML verb. Quoted words do not count.
 * After `WITH`, only INSERT / UPDATE / DELETE / REPLACE count: SQLite does
 * not allow CREATE / DROP / ALTER there, so those tokens are identifiers.
 */
export function isStorageSqlWrite(query: string) {
	const normalized = maskSqlLiteralsAndComments(query).trim().toLowerCase()
	if (!normalized) return false
	if (sqlStartsWithVerb(normalized, storageSqlWriteVerbs)) return true
	if (!normalized.startsWith('with')) return false
	return storageSqlReturningMutationVerbInWithPattern.test(normalized)
}

const readOnlyStorageSqlPrefixes = [
	/^select(?![a-z0-9_])/,
	/^pragma\s+(?:table_info|index_list|index_info)\s*\(/,
	/^pragma\s+(?:database_list|table_list)(?![a-z0-9_])/,
] as const

/** True when `query` holds more than one statement (quoted `;` ignored). */
export function hasMultipleSqlStatements(query: string) {
	return /;\s*[^\s;]/.test(maskSqlLiteralsAndComments(query))
}

/**
 * True when `query` is a single SELECT (including `WITH ... SELECT`) /
 * EXPLAIN / schema PRAGMA that the read-only storage.sql contract accepts.
 * SQLite only lets WITH lead SELECT, INSERT, UPDATE, DELETE, or REPLACE, so a
 * WITH statement is a read when no unquoted DML verb follows it. DO SQL has
 * no `sqlite3_stmt_readonly` and refuses `PRAGMA query_only`, so the check
 * classifies the statement text. Mutating SQL (and multi-statement
 * batches) return false even when the caller passed `writable: true`.
 * Comments before the statement do not change the answer.
 *
 * Used to skip the all-bucket storage-byte entitlement fan-out on pure reads:
 * `packageStorage().sql(...)` always marks calls writable so CREATE/INSERT
 * work, but SELECT-heavy package exports were paying that fan-out on every
 * query and timing out under large bucket inventories.
 */
export function isReadOnlyStorageSqlQuery(query: string) {
	const trimmed = query.trim()
	if (!trimmed || hasMultipleSqlStatements(trimmed)) {
		return false
	}
	const normalized = maskSqlLiteralsAndComments(trimmed).trim().toLowerCase()
	const explained =
		/^explain(?:\s+query\s+plan)?\s+(select|with)(?![a-z0-9_])/.exec(normalized)
	if (explained) {
		return (
			explained[1] === 'select' ||
			!isStorageSqlWrite(
				trimmed.replace(/^\s*explain(?:\s+query\s+plan)?\s+/i, ''),
			)
		)
	}
	if (/^with[^a-z0-9_]/.test(normalized)) return !isStorageSqlWrite(trimmed)
	return readOnlyStorageSqlPrefixes.some((prefix) => prefix.test(normalized))
}
