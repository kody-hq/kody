import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { setResponseHeader } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'

export const resolvePackageAppOauth = Effect.fn(
	'package-app-oauth-protocol.resolvePackageAppOauth',
)(function* (request: Request, allowConsentSkip: boolean) {
	const { handlePackageAppOauthAuthorizeRequest } = yield* loadServerModule(
		'../../src/app/package-app-oauth-authorize.ts',
		() => import('../../src/app/package-app-oauth-authorize.ts'),
	)
	return yield* legacy('handlePackageAppOauthAuthorizeRequest', () =>
		handlePackageAppOauthAuthorizeRequest(request, getStartRequestEnv(), {
			allowConsentSkip,
		}),
	)
})

/** Only the document protocol dispatch can skip consent and issue a code. */
export const packageAppOauthAuthorizeDocument = Effect.fn(
	'package-app-oauth-protocol.packageAppOauthAuthorizeDocument',
)(function* <T>({ request, next }: { request: Request; next: () => T }) {
	const result = yield* resolvePackageAppOauth(request, true)
	if (result instanceof Response) return result
	setResponseHeader('Cache-Control', 'private, no-store')
	setResponseHeader('Referrer-Policy', 'no-referrer')
	return next()
})

export const packageAppOauthAuthorizePost = Effect.fn(
	'package-app-oauth-protocol.packageAppOauthAuthorizePost',
)(function* ({ request }: { request: Request }) {
	const result = yield* resolvePackageAppOauth(request, true)
	if (!(result instanceof Response)) {
		return yield* Effect.fail(
			new Error('Authorization decisions must return a protocol response'),
		)
	}
	// The plain HTML consent form (ADR 0094) lands on the app host's callback.
	// `form-action 'self'` blocks that redirect, so continue with a page.
	const { continueNavigationResponse, isCrossOriginRedirect } =
		yield* loadServerModule(
			'../../src/app/continue-navigation.ts',
			() => import('../../src/app/continue-navigation.ts'),
		)
	if (!isCrossOriginRedirect(result, request.url)) return result
	return continueNavigationResponse({
		location: result.headers.get('Location') ?? '/',
		setCookies: result.headers.getSetCookie(),
	})
})

export function rejectPackageAppOauthMethod() {
	return new Response('Method not allowed.', {
		status: 405,
		headers: { Allow: 'GET, HEAD, POST', 'Cache-Control': 'no-store' },
	})
}

export const packageAppOauthHostAuth = Effect.fn(
	'package-app-oauth-protocol.packageAppOauthHostAuth',
)(function* ({ request }: { request: Request }) {
	const env = getStartRequestEnv()
	const { getPackageAppBaseUrl } = yield* loadServerModule(
		'../../src/app-base-url.ts',
		() => import('../../src/app-base-url.ts'),
	)
	if (getPackageAppBaseUrl({ env }))
		return new Response('Not found.', { status: 404 })
	const { handlePackageAppOauthHostAuth } = yield* loadServerModule(
		'../../src/app/package-app-oauth-host-auth.ts',
		() => import('../../src/app/package-app-oauth-host-auth.ts'),
	)
	return (
		(yield* legacy('handlePackageAppOauthHostAuth', () =>
			handlePackageAppOauthHostAuth({
				env,
				request,
				url: new URL(request.url),
			}),
		)) ?? new Response('Not found.', { status: 404 })
	)
})
