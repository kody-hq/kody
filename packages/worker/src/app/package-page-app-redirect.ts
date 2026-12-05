import { prefersMarkdown } from '#app/markdown-negotiation.ts'

/** `?stay` shows the package page to anyone allowed to see it. */
export const packagePageStayParam = 'stay'

type LoadedPackagePage =
	| {
			kind: 'page'
			data: {
				viewerCanManage: boolean
				redirectsToApp?: boolean
				repoActions?: { packageAppHref?: string | null } | null
			}
	  }
	| {
			kind: 'no_access'
			redirectsToApp?: boolean
			packageAppHref?: string | null
	  }
	| { kind: 'not_found'; appRedirectHref?: string }
	| { kind: 'redirect' | 'unauthorized' }

/**
 * Where a browser visitor of `/@owner/leaf` lands when the owner sends page
 * visitors to the hosted app, or null to show the page. The target is the
 * same app link the page would offer this viewer. Managers, `?stay`, and
 * markdown readers (agents) always get the page.
 */
export function resolvePackagePageAppRedirect(input: {
	request: Request
	search: string | undefined
	loaded: LoadedPackagePage
}): string | null {
	if (prefersMarkdown(input.request)) return null
	if (new URLSearchParams(input.search ?? '').has(packagePageStayParam)) {
		return null
	}
	const { loaded } = input
	switch (loaded.kind) {
		case 'page':
			return loaded.data.redirectsToApp === true && !loaded.data.viewerCanManage
				? (loaded.data.repoActions?.packageAppHref ?? null)
				: null
		case 'no_access':
			return loaded.redirectsToApp === true
				? (loaded.packageAppHref ?? null)
				: null
		case 'not_found':
			return loaded.appRedirectHref ?? null
		default:
			return null
	}
}
