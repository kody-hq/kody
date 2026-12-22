import { expect, test } from 'vitest'
import { readEveryPage } from './record-table-export-pages.ts'

test('reads until the total is reached and keeps a moved row once', async () => {
	const pages = [['a', 'b'], ['b', 'c'], ['d']]
	const asked: Array<number> = []
	const rows = await readEveryPage(
		async (page) => {
			asked.push(page)
			return { rows: pages[page - 1] ?? [], total: 5 }
		},
		(row) => row,
	)
	expect(rows).toEqual(['a', 'b', 'c', 'd'])
	expect(asked).toEqual([1, 2, 3])
})

test('stops at an empty page when rows were removed during the export', async () => {
	const rows = await readEveryPage(
		async (page) => ({ rows: page === 1 ? ['a'] : [], total: 3 }),
		(row) => row,
	)
	expect(rows).toEqual(['a'])
})
