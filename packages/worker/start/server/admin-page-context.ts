import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	getRequest,
	setResponseHeader,
	setResponseStatus,
} from '@tanstack/react-start/server'
import { redirect } from '@tanstack/react-router'
import { env } from 'cloudflare:workers'
import { getEnv } from '../../src/app/env.ts'
import { setAuthSessionSecret } from '../../src/app/auth-session.ts'
import { readAuthenticatedAppUser } from '../../src/app/authenticated-user.ts'
import { loadResolvedRequestAuth } from '../../src/app/request-auth-cache.ts'
import { userHasRole } from '../../universal/permissions.ts'

/** Admin page authorization uses the RPC principal and an explicit navigation target. */
export const readAdminPageContext = Effect.fn(
	'admin-page-context.readAdminPageContext',
)(function* (href: string) {
	if (!/^\/admin(?:\/|$)/.test(href) || href.includes('\\'))
		return yield* Effect.fail(new Error('Invalid admin destination'))
	const bindings = getEnv(env)
	setAuthSessionSecret(bindings.COOKIE_SECRET)
	setResponseHeader('Cache-Control', 'private, no-store')
	const request = getRequest()
	const url = new URL(href, request.url)
	const authenticated = yield* legacy('readAuthenticatedAppUser', () =>
		readAuthenticatedAppUser(request, bindings, {
			prefetchFeatureFlags: true,
		}),
	)
	if (!authenticated) {
		const { setCookie } = yield* legacy('loadResolvedRequestAuth', () =>
			loadResolvedRequestAuth(request, bindings),
		)
		if (setCookie) setResponseHeader('Set-Cookie', setCookie)
		return yield* Effect.fail(
			redirect({
				href: `/login?${new URLSearchParams({ redirectTo: url.pathname + url.search })}`,
				statusCode: 302,
			}),
		)
	}
	const user = userHasRole(authenticated, 'admin') ? authenticated : null
	if (!user) setResponseStatus(403)
	return { bindings, request, url, user }
})
