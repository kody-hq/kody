import { expect, test } from 'vitest'
import { compareRecordNumbers } from './record-table-model.ts'

test('numeric sort ranks placeholders together below every number', () => {
	expect([3, 'n/a', -1, '', 20].sort(compareRecordNumbers)).toEqual([
		'n/a',
		'',
		-1,
		3,
		20,
	])
})
