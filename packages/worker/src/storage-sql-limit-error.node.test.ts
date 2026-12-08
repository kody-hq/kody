import { expect, test } from 'vitest'
import { isUserStorageSqlCallerMessage } from '#worker/storage-sql-caller-error.ts'
import { explainStorageLimitError } from '#worker/storage-sql-limit-error.ts'

test.each([
	['string or blob too big: SQLITE_TOOBIG', 'at most 8 MiB'],
	['statement too long: SQLITE_TOOBIG', 'at most 100,000 bytes'],
	[
		'too many SQL variables at offset 207: SQLITE_ERROR',
		'at most 100 parameters',
	],
])('names the storage limit behind %s', (raw, limit) => {
	const raw_error = new Error(raw)
	const explained = explainStorageLimitError(raw_error)
	expect(explained).toBeInstanceOf(Error)
	const { message, cause } = explained as Error
	expect(message).toMatch(/^Storage limit exceeded: /)
	expect(message).toContain(limit)
	expect(message.endsWith(raw)).toBe(true)
	expect(cause).toBe(raw_error)
	expect(isUserStorageSqlCallerMessage(message)).toBe(true)
})

test('leaves other storage errors unchanged', () => {
	const other = new Error('no such table: notes: SQLITE_ERROR')
	expect(explainStorageLimitError(other)).toBe(other)
	expect(explainStorageLimitError('plain')).toBe('plain')
})
