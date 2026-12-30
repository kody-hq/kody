export const browserOnly = (path, comment) => ({
	'/': path,
	exclude: true,
	comment,
})
export const inApp = (path, comment) => ({
	'/': path,
	comment,
})

// The first matching component wins, so files, downloads, and callbacks under
// app paths are excluded before the app paths themselves. Anything unlisted
// (homepage, docs, blog, pricing, auth, and token flows) stays in the browser.
export const appLinkComponents = [
	browserOnly('/account/*.json', 'Exports download in the browser'),
	browserOnly('/account/mcp-servers/oauth/*', 'OAuth callback'),
	browserOnly('/account/mcp-servers/logos/*', 'Image'),
	browserOnly('/account/repos/*', 'Image'),
	browserOnly('/@*/-/auth/*', 'Auth flow'),
	browserOnly('/@*/webhooks/*', 'Webhook endpoint'),
	browserOnly('/@*/packages/*', 'Hosted package app'),
	browserOnly('/@*/*/raw/*', 'Raw file'),
	browserOnly('/@*/*/assets/*', 'Package asset'),
	browserOnly('/@*/*/icon/*', 'Image'),
	inApp('/account', 'Account'),
	inApp('/account/*', 'Account pages'),
	inApp('/@*', 'Org workspaces, profiles, and packages'),
	inApp('/onboarding', 'Onboarding'),
	inApp('/onboarding/*', 'Onboarding steps'),
	inApp('/admin', 'Admin'),
	inApp('/admin/*', 'Admin pages'),
]

const routes = appLinkComponents.map((component) => ({
	exclude: component.exclude,
	pattern: new RegExp(
		'^' +
			component['/']
				.split('*')
				.map((part) => part.replaceAll('.', '\\.'))
				.join('.*') +
			'$',
	),
}))

export function isDesktopPage(pathname) {
	const match = routes.find((route) => route.pattern.test(pathname))
	return !!match && !match.exclude
}
