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

test('a visitor of a package that sends visitors to its app goes to the app', () => {
	expect(resolve(page({ viewerCanManage: false, redirectsToApp: true }))).toBe(
		appHref,
	)
	expect(
		resolve({
			kind: 'no_access',
			redirectsToApp: true,
			packageAppHref: appHref,
		}),
	).toBe(appHref)
	expect(resolve({ kind: 'not_found', appRedirectHref: appHref })).toBe(appHref)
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

test('no redirect when the setting is off or there is no app to open', () => {
	expect(
		resolve(page({ viewerCanManage: false, redirectsToApp: false })),
	).toBeNull()
	expect(
		resolve({
			kind: 'page',
			data: {
				viewerCanManage: false,
				redirectsToApp: true,
				repoActions: { packageAppHref: null },
			},
		}),
	).toBeNull()
	expect(resolve({ kind: 'no_access', packageAppHref: appHref })).toBeNull()
	expect(resolve({ kind: 'not_found' })).toBeNull()
})
