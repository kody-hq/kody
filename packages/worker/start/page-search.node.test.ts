import { expect, it } from 'vitest'
import { pageSearch, repositoryPageSearch } from './page-search.ts'

it.each([
	[
		'?utm_source=email&view=enabled&q=deploy&selected=job-1',
		['selected'],
		'?selected=job-1',
	],
	[
		'?includeDeleted=yes&q=&q=second&selected=a%2Fb',
		['selected', 'q', 'includeDeleted'],
		'?selected=a%2Fb&q=&includeDeleted=yes',
	],
	['?q=one&selected=two', ['selected', 'q'], '?selected=two&q=one'],
	[
		'?selected=two&q=one&utm_campaign=test',
		['selected', 'q'],
		'?selected=two&q=one',
	],
	['?utm_source=test', [], ''],
] as const)('uses only data filters from %s', (search, keys, expected) => {
	expect(pageSearch(search, keys)).toBe(expected)
})

it('repository cache inputs ignore local filters and only send search for capped inventory', () => {
	expect(repositoryPageSearch('?q=local&visibility=private&sort=name')).toBe('')
	expect(
		repositoryPageSearch('?sort=name&q=server&limit=20&utm_source=email'),
	).toBe('?limit=20&q=server')
	expect(repositoryPageSearch('?limit=20')).toBe('?limit=20')
})
