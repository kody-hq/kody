import { expect, test } from 'vitest'
import { resolvePackagePageAppRedirect } from './package-page-app-redirect.ts'

const appHref = 'https://notes--owner.kody.run/'
const browser = new Request('https://kody.codes/@owner/notes', {
	headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
})

function page(input: { viewerCanManage: boolean; redirectsToApp: boolean }) {
	return {
		kind: 'page' as const,
		data: { ...input, repoActions: { packageAppHref: appHref } },
	}
}

function resolve(
	loaded: Parameters<typeof resolvePackagePageAppRedirect>[0]['loaded'],
	options: { search?: string; request?: Request } = {},
) {
	return resolvePackagePageAppRedirect({
		request: options.request ?? browser,
		search: options.search,
		loaded,
	})
}

test.each([
	[page({ viewerCanManage: false, redirectsToApp: true }), appHref],
	[
		{ kind: 'no_access', redirectsToApp: true, packageAppHref: appHref },
		appHref,
	],
	[{ kind: 'not_found', appRedirectHref: appHref }, appHref],
	[page({ viewerCanManage: false, redirectsToApp: false }), null],
	[
		{
			kind: 'page',
			data: {
				viewerCanManage: false,
				redirectsToApp: true,
				repoActions: { packageAppHref: null },
			},
		},
		null,
	],
	[{ kind: 'no_access', packageAppHref: appHref }, null],
	[{ kind: 'not_found' }, null],
] as const)('checks package redirects for %j', (visit, expected) => {
	expect(resolve(visit)).toBe(expected)
})

test('managers, ?stay, and agents asking for markdown see the package page', () => {
	expect(
		resolve(page({ viewerCanManage: true, redirectsToApp: true })),
	).toBeNull()
	expect(
		resolve(page({ viewerCanManage: false, redirectsToApp: true }), {
			search: '?stay',
		}),
	).toBeNull()
	expect(
		resolve(
			{ kind: 'not_found', appRedirectHref: appHref },
			{ search: '?stay=1' },
		),
	).toBeNull()
	expect(
		resolve(page({ viewerCanManage: false, redirectsToApp: true }), {
			request: new Request('https://kody.codes/@owner/notes', {
				headers: { Accept: 'text/markdown' },
			}),
		}),
	).toBeNull()
})
