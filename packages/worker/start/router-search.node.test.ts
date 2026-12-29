import { expect, test } from 'vitest'
import { workspaceLibraryPath } from '#universal/org-pages.ts'
import { parseRouterSearch, stringifyRouterSearch } from './router-search.ts'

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
