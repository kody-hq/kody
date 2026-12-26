import { expect, test } from 'vitest'
import { selectionAfterTrash } from './workspace-trash-selection.ts'

const files = [
	{ id: 'folder', name: 'Folder' },
	{ id: 'b', name: 'b.txt', parentId: 'folder' },
	{ id: 'a', name: 'a.txt', parentId: 'folder' },
	{ id: 'c', name: 'c.txt', parentId: 'folder' },
	{ id: 'other', name: 'Other' },
	{ id: 'only', name: 'only.txt', parentId: 'other' },
]

test('trashing an item selects its next neighbour, then the previous one', () => {
	expect(selectionAfterTrash(files, 'a')).toBe('b')
	expect(selectionAfterTrash(files, 'b')).toBe('c')
	expect(selectionAfterTrash(files, 'c')).toBe('b')
	const numbered = ['file1', 'file10', 'file2'].map((name) => ({
		id: name,
		name,
	}))
	expect(selectionAfterTrash(numbered, 'file1')).toBe('file2')
})

test('trashing the last item of a folder selects the folder', () => {
	expect(selectionAfterTrash(files, 'only')).toBe('other')
	expect(selectionAfterTrash([{ id: 'x', name: 'x' }], 'x')).toBeUndefined()
	expect(selectionAfterTrash(files, 'missing')).toBeUndefined()
})
