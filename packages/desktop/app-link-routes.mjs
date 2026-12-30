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

// Each * can span multiple path segments. Match the literal pieces in order
// without backtracking over earlier slashes on long incoming links.
function compilePath(pattern) {
	const [prefix, ...parts] = pattern.split('*')
	if (!parts.length) return (path) => path === prefix
	const suffix = parts.pop()
	return (path) => {
		if (!path.startsWith(prefix) || !path.endsWith(suffix)) return false
		let offset = prefix.length
		for (const part of parts) {
			const index = path.indexOf(part, offset)
			if (index < 0) return false
			offset = index + part.length
		}
		return offset <= path.length - suffix.length
	}
}

const routes = appLinkComponents.map((component) => ({
	exclude: component.exclude,
	matches: compilePath(component['/']),
}))

export function isDesktopPage(pathname) {
	const match = routes.find((route) => route.matches(pathname))
	return !!match && !match.exclude
}
