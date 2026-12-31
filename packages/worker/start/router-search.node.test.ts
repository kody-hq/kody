import { expect, test } from 'vitest'
import { workspaceLibraryPath } from '#universal/org-pages.ts'
import { parseRouterSearch, stringifyRouterSearch } from './router-search.ts'
import { buildFilters, buildsHref } from '#universal/builds.ts'

test('saved and raw searches retain their spelling in the router and build links', () => {
	expect(parseRouterSearch('?q=%22123%22').q).toBe('123')
	expect(parseRouterSearch('?q=123').q).toBe('123')
	expect(parseRouterSearch('?q=1e3').q).toBe('1e3')
	for (const q of [
		'123',
		'1e3',
		'true',
		'null',
		'"123"',
		'"foo"',
		'"one two"',
		'a "word"',
		'{"n": 2}',
	]) {
		const search = stringifyRouterSearch({ q })
		const href = new URL(buildsHref('team', { q }), 'https://kody.test')
		for (const link of [search, href.search]) {
			expect(parseRouterSearch(link).q).toBe(q)
			expect(buildFilters(link).q).toBe(q)
		}
	}
})

test.each(['true', 'false', 'null', '123', '1e3', '1.0', 'my-tool'])(
	'Library, Jobs and Apps keep %s as a literal ID',
	(work) => {
		const { search } = new URL(
			workspaceLibraryPath('acme', work),
			'https://kody.test',
		)
		const parsed = parseRouterSearch(search + '&app=' + work + '&page=2')
		expect(parsed).toEqual({ work, app: work, page: 2 })
		const next = stringifyRouterSearch(parsed)
		expect(new URLSearchParams(next).get('work')).toBe(work)
		expect(new URLSearchParams(next).get('app')).toBe(work)
		expect(parseRouterSearch(next)).toEqual(parsed)
	},
)
