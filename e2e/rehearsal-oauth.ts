import type { Page } from '@playwright/test'

export function observeRehearsalOauthAuthorizations(
	page: Page,
	authorizeUrl: string,
) {
	const authorizations: Array<URL> = []
	const endpoint = new URL(authorizeUrl)
	page.on('request', (request) => {
		if (!request.isNavigationRequest()) return
		const url = new URL(request.url())
		if (url.origin === endpoint.origin && url.pathname === endpoint.pathname)
			authorizations.push(url)
	})
	return authorizations
}
