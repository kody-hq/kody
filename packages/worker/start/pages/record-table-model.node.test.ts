import { expect, test } from 'vitest'
import {
	compareRecordNumbers,
	compareRecordText,
} from './record-table-model.ts'

test('numeric sort ranks placeholders together below every number', () => {
	expect([3, 'n/a', -1, '', 20].sort(compareRecordNumbers)).toEqual([
		'n/a',
		'',
		-1,
		3,
		20,
	])
})

test('text sort is natural and ignores case', () => {
	expect(
		['receipts.zip', 'file10.txt', 'Notes.md', '2026-Q1.csv', 'file2.txt'].sort(
			compareRecordText,
		),
	).toEqual([
		'2026-Q1.csv',
		'file2.txt',
		'file10.txt',
		'Notes.md',
		'receipts.zip',
	])
	expect([3, 20, 1].sort(compareRecordText)).toEqual([1, 3, 20])
	expect([null, 'b', '', 'a'].sort(compareRecordText)).toEqual([
		null,
		'',
		'a',
		'b',
	])
})
