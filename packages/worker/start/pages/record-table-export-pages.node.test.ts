import { expect, test } from 'vitest'
import { readEveryPage } from './record-table-export-pages.ts'

function pagedReads(...walks: Array<Array<Array<string>>>) {
	let walk = -1
	return async (page: number) => {
		if (page === 1) walk++
		return { rows: walks[walk]?.[page - 1] ?? [], total: 3 }
	}
}

test('reads pages until every row is found', async () => {
	expect(
		await readEveryPage(pagedReads([['a', 'b'], ['c']]), (row) => row),
	).toEqual(['a', 'b', 'c'])
})

test('reads again when a row changed pages and hid another', async () => {
	expect(
		await readEveryPage(
			pagedReads([['a', 'b'], ['b']], [['b', 'a'], ['c']]),
			(row) => row,
		),
	).toEqual(['b', 'a', 'c'])
})

test('refuses to export a list that stays incomplete', async () => {
	await expect(
		readEveryPage(pagedReads([['a', 'b'], ['b']], [['a']]), (row) => row),
	).rejects.toThrow('The list changed during the export.')
})
