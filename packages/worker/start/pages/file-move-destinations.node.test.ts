import { expect, test } from 'vitest'
import { sortMoveDestinations } from './file-move-destinations.ts'

test('move destinations list each folder above its children, in natural order', () => {
	const names = [
		'Projects / Launch',
		'Projects',
		'Empty folder',
		'Finance / Reports',
		'Finance / 2026 / Q10',
		'Finance / 2026 / Q2',
		'Finance',
		'Finance / 2026',
	]
	expect(
		sortMoveDestinations(names.map((name) => ({ name }))).map(
			(item) => item.name,
		),
	).toEqual([
		'Empty folder',
		'Finance',
		'Finance / 2026',
		'Finance / 2026 / Q2',
		'Finance / 2026 / Q10',
		'Finance / Reports',
		'Projects',
		'Projects / Launch',
	])
})
