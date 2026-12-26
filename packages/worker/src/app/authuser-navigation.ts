import { authuserParam, stripAccountHint } from '#universal/authuser-link.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	parseAccountHint,
	switchToHintedBrowserAccount,
} from './browser-account-switch.ts'

function isSpeculative(headers: Headers) {
	return ['Sec-Purpose', 'Purpose'].some((name) =>
		/\b(?:prefetch|prerender)\b/i.test(headers.get(name) ?? ''),
	)
}

export function accountLinkPolicy(request: Request) {
	const { headers } = request
	if (
		request.method !== 'GET' ||
		headers.has('Authorization') ||
		headers.get('Sec-Fetch-Mode') !== 'navigate' ||
		headers.get('Sec-Fetch-Dest') !== 'document' ||
		isSpeculative(headers)
	)
		return null
	const site = headers.get('Sec-Fetch-Site')
	const clicked = headers.get('Sec-Fetch-User') === '?1'
	if (site === 'same-origin' || (site === 'none' && clicked))
		return { confirmSwitch: false, allowSignIn: true }
	// WebKit can omit Sec-Fetch-User on a click. It can still show the
	// choice, but a missing click must never sign someone in automatically.
	if (site === 'same-site' || site === 'cross-site')
		return { confirmSwitch: true, allowSignIn: clicked }
	return null
}

function isDocumentNavigation(headers: Headers) {
	const destination = headers.get('Sec-Fetch-Dest')
	if (destination !== null)
		return (
			destination === 'document' ||
			destination === 'iframe' ||
			destination === 'frame'
		)
	return (
		headers
			.get('Accept')
			?.split(',')
			.some(
				(value) => value.split(';', 1)[0]?.trim().toLowerCase() === 'text/html',
			) ?? false
	)
}

function supportsAccountHint(pathname: string) {
	try {
		pathname = decodeURI(pathname.replace(/%25/gi, '%2525'))
	} catch {
		return false
	}
	return (
		(pathname === '/account' ||
			pathname.startsWith('/account/') ||
			/^\/@[a-z0-9_-]+(?:\/|$)/i.test(pathname)) &&
		!/(?:\.git(?:\/|$)|\/(?:approve|authorize)(?:[-/]|$))/i.test(pathname)
	)
}

export async function resolveAuthuserNavigation(
	request: Request,
	url: URL,
	env: Env,
) {
	if (!url.searchParams.has(authuserParam)) return null
	const headers = new Headers({
		'Cache-Control': 'private, no-store',
		'Referrer-Policy': 'no-referrer',
	})
	if (request.method === 'GET' && isSpeculative(request.headers))
		return new Response(null, { status: 204, headers })
	if (
		(request.method !== 'GET' && request.method !== 'HEAD') ||
		!isDocumentNavigation(request.headers)
	)
		return null
	const location = normalizeRedirectTo(url.pathname + stripAccountHint(url))
	if (!location) return new Response(null, { status: 400, headers })
	headers.set('Location', location)
	const policy = accountLinkPolicy(request)
	if (policy && supportsAccountHint(url.pathname)) {
		const hint = parseAccountHint(url.searchParams.getAll(authuserParam))
		if (hint) {
			try {
				const result = await switchToHintedBrowserAccount(request, env, hint, {
					...policy,
					destination: location,
				})
				if (Array.isArray(result)) {
					for (const cookie of result) headers.append('Set-Cookie', cookie)
				} else {
					const params = new URLSearchParams({
						...result,
						redirectTo: location,
					})
					headers.set('Location', '/login?' + params)
				}
			} catch (error) {
				reportHandledError('authuser-switch-failed', error)
			}
		}
	}
	return new Response(null, { status: 303, headers })
}
