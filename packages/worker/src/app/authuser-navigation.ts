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

export function canSwitchOnDocumentNavigation(request: Request) {
	const { headers } = request
	if (
		request.method !== 'GET' ||
		headers.has('Authorization') ||
		headers.get('Sec-Fetch-Mode') !== 'navigate' ||
		headers.get('Sec-Fetch-Dest') !== 'document' ||
		isSpeculative(headers)
	)
		return false
	const site = headers.get('Sec-Fetch-Site')
	return (
		site === 'same-origin' ||
		((site === 'same-site' || site === 'cross-site' || site === 'none') &&
			headers.get('Sec-Fetch-User') === '?1')
	)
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

function supportsAutomaticSwitch(pathname: string) {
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
	if (
		supportsAutomaticSwitch(url.pathname) &&
		canSwitchOnDocumentNavigation(request)
	) {
		const hint = parseAccountHint(url.searchParams.getAll(authuserParam))
		if (hint) {
			try {
				for (const cookie of await switchToHintedBrowserAccount(
					request,
					env,
					hint,
				))
					headers.append('Set-Cookie', cookie)
			} catch (error) {
				reportHandledError('authuser-switch-failed', error)
			}
		}
	}
	return new Response(null, { status: 303, headers })
}
