const appOrigin = 'https://kody.codes'
// Top-level site sections. Sign-in, invitations, approvals and account
// recovery still need the session in the desktop window.
const browserSections = [
	'',
	'about',
	'believe',
	'blog',
	'brand-guide',
	'case-studies',
	'community',
	'compare',
	'contact',
	'discord',
	'docs',
	'download',
	'faq',
	'features',
	'for',
	'integrations',
	'newsletter',
	'pricing',
	'privacy',
	'solutions',
	'support',
	'terms',
	'use-cases',
	'with',
]
function isAppUrl(value) {
	try {
		const url = new URL(value)
		return url.origin === appOrigin && !url.username && !url.password
	} catch {
		return false
	}
}
// A browser request for a workspace app always starts with a fresh /open
// visit. Never forward a handoff token or an embedded launch request.
function isBrowserAppLaunch(value, origin = appOrigin) {
	try {
		const url = new URL(value)
		return (
			url.origin === origin &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash &&
			/^\/@[a-z0-9-]+\/packages\/[a-z0-9]+(?:-[a-z0-9]+)*(?:%40(?=[a-z0-9-]{1,32}\/)[a-z0-9]+(?:-[a-z0-9]+)*)?\/open$/.test(
				url.pathname,
			)
		)
	} catch {
		return false
	}
}
function isExternalUrl(value) {
	try {
		const url = new URL(value)
		return (
			['https:', 'mailto:'].includes(url.protocol) &&
			!url.username &&
			!url.password
		)
	} catch {
		return false
	}
}
// Social sign-in must return to this webview so its session cookie stays here.
// These pages receive the same sandbox as the website, with no native bridge.
function isNavigationUrl(value) {
	if (isAppUrl(value)) return true
	try {
		const url = new URL(value)
		return (
			!url.username &&
			!url.password &&
			[
				'https://github.com',
				'https://accounts.google.com',
				'https://x.com',
				'https://twitter.com',
				'https://discord.com',
			].includes(url.origin)
		)
	} catch {
		return false
	}
}
module.exports = {
	browserSections,
	appOrigin,
	isAppUrl,
	isBrowserAppLaunch,
	isExternalUrl,
	isNavigationUrl,
}
