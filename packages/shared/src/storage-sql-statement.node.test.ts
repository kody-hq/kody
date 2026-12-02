import { expect, test } from 'vitest'
import {
	isReadOnlyStorageSqlQuery,
	normalizeSqlParams,
} from './storage-sql-statement.ts'

test('normalizeSqlParams binds each array element to one placeholder', () => {
	expect(normalizeSqlParams([])).toEqual([])
	expect(normalizeSqlParams(['k'])).toEqual(['k'])
	expect(normalizeSqlParams(['k', 2, true, false, null])).toEqual([
		'k',
		2,
		1,
		0,
		null,
	])
})

test('normalizeSqlParams binds nothing for a missing or non-array params', () => {
	expect(normalizeSqlParams(undefined)).toEqual([])
	expect(normalizeSqlParams(null)).toEqual([])
	expect(normalizeSqlParams('k')).toEqual([])
})

test('normalizeSqlParams rejects array, object, and undefined elements', () => {
	const message =
		'storage.sql params only support strings, numbers, booleans, and null.'
	expect(() => normalizeSqlParams([['k']])).toThrow(message)
	expect(() => normalizeSqlParams([{ k: 1 }])).toThrow(message)
	expect(() => normalizeSqlParams([undefined])).toThrow(message)
})

test('isReadOnlyStorageSqlQuery accepts schema PRAGMA with spacing and rejects writes', () => {
	for (const query of [
		'SELECT 1',
		"PRAGMA table_info('items')",
		"PRAGMA table_info ('items')",
		"pragma\n  index_list ( 'items' )",
		'PRAGMA table_list',
		'WITH t AS (SELECT 1) SELECT * FROM t',
		'EXPLAIN SELECT * FROM items',
		'EXPLAIN QUERY PLAN SELECT * FROM items',
	]) {
		expect(isReadOnlyStorageSqlQuery(query), query).toBe(true)
	}
	for (const query of [
		'INSERT INTO items VALUES (1)',
		'PRAGMA journal_mode = WAL',
		'PRAGMA table_infox',
		'selectx 1',
		'SELECT 1; DELETE FROM items',
		'EXPLAIN PRAGMA ignore_check_constraints=ON',
		'EXPLAIN DELETE FROM items',
		'EXPLAIN WITH t AS (SELECT 1) DELETE FROM items',
	]) {
		expect(isReadOnlyStorageSqlQuery(query), query).toBe(false)
	}
})
