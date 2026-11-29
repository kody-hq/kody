import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'

export { normalizeRedirectTo }

type RedirectToLoginOptions = {
	redirectTo?: string
	setCookie?: string
}

export function redirectToLogin(
	request: Request,
	options: RedirectToLoginOptions = {},
) {
	const requestUrl = new URL(request.url)
	const target =
		normalizeRedirectTo(options.redirectTo ?? null) ??
		`${requestUrl.pathname}${requestUrl.search}`
	const loginUrl = new URL('/login', requestUrl)

	if (target) {
		loginUrl.searchParams.set('redirectTo', target)
	}

	if (options.setCookie) {
		return new Response(null, {
			status: 302,
			headers: {
				Location: loginUrl.toString(),
				'Set-Cookie': options.setCookie,
			},
		})
	}

	return Response.redirect(loginUrl, 302)
}

export const redirectToLoginWhenUnauthenticated = Effect.fn(
	'auth-redirect.redirectToLoginWhenUnauthenticated',
)(function* (request: Request, env: Env, options: RedirectToLoginOptions = {}) {
	const resolved = yield* legacy('auth-redirect.loadResolvedRequestAuth', () =>
		loadResolvedRequestAuth(request, env),
	)
	return redirectToLogin(request, {
		...options,
		setCookie: resolved.setCookie,
	})
})
