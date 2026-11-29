import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getStartRequestEnv } from './request-env.ts'

// Plain HTML form POSTs for `/login`, `/verify`, and `/restore-account`
// (ADR 0094). Browsers that
// cannot run the page JavaScript (old engines, JavaScript turned off) submit
// the server-rendered form here and get a redirect, never JSON. Modern
// browsers keep the in-page submit. The per-IP auth rate limit runs in the
// origin handler before these, and Turnstile and the honeypot are checked by
// the same operations the in-page submit uses.

// Top-level `import type` is erased; an inline `{ type X }` would keep a
// side-effect import.
import type { AuthFormError } from '../../universal/auth-form-errors.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

export function isSameOriginFormPost(request: Request) {
	const requestOrigin = new URL(request.url).origin
	const origin = request.headers.get('Origin')
	if (origin) return origin === requestOrigin
	const site = request.headers.get('Sec-Fetch-Site')
	if (site) return site === 'same-origin'
	const referer = request.headers.get('Referer')
	if (!referer) return false
	return URL.parse(referer)?.origin === requestOrigin
}

// Sign-in forms are a few short fields; anything bigger is not ours.
const maxFormBytes = 16 * 1024

export const readUrlEncodedForm = Effect.fn(
	'auth-document-protocol.readUrlEncodedForm',
)(function* (request: Request) {
	const contentType = mediaType(request.headers.get('Content-Type'))
	if (contentType !== 'application/x-www-form-urlencoded') return null
	const declared = Number(request.headers.get('Content-Length') ?? '0')
	if (declared > maxFormBytes || !request.body) return null
	const reader = request.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	const cancel = outbound(
		'auth-document-protocol.cancel',
		() => reader.cancel(),
		{
			timeout: 'Infinity',
		},
	).pipe(Effect.ignore)
	const complete = yield* Effect.catchCause(
		Effect.gen(function* () {
			while (true) {
				const { done, value } = yield* Effect.mapError(
					outbound('auth-document-protocol.read', () => reader.read(), {
						timeout: 'Infinity',
					}),
					outboundCause,
				)
				if (done) break
				total += value.byteLength
				if (total > maxFormBytes) {
					yield* cancel
					return false
				}
				chunks.push(value)
			}

			return true
		}),
		() => Effect.as(cancel, false),
	)
	if (!complete) return null
	const bytes = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return new URLSearchParams(new TextDecoder().decode(bytes))
})

function formString(form: URLSearchParams, name: string) {
	const value = form.get(name)
	return typeof value === 'string' ? value : ''
}

function seeOther(location: string, setCookies: Array<string> = []) {
	const headers = new Headers({
		Location: location,
		'Cache-Control': 'no-store',
	})
	for (const cookie of setCookies) headers.append('Set-Cookie', cookie)
	return new Response(null, { status: 303, headers })
}

/**
 * Where a plain HTML sign-in lands. A package-app authorize resume can end
 * in a redirect to the app host, which `form-action 'self'` blocks inside a
 * form submission, so that one continues with a page instead (ADR 0094).
 */
const signedInLanding = Effect.fn('auth-document-protocol.signedInLanding')(
	function* (redirectTo: string | null, cookies: Array<string>) {
		const [
			{ resolvePostAuthLandingPath },
			{ packageAppOauthPaths },
			{ continueNavigationResponse },
		] = yield* Effect.all(
			[
				loadServerModule(
					'../../universal/safe-redirect.ts',
					() => import('../../universal/safe-redirect.ts'),
				),
				loadServerModule(
					'../../universal/package-app-oauth-paths.ts',
					() => import('../../universal/package-app-oauth-paths.ts'),
				),
				loadServerModule(
					'../../src/app/continue-navigation.ts',
					() => import('../../src/app/continue-navigation.ts'),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const landing = resolvePostAuthLandingPath(redirectTo) ?? '/account'
		if (
			new URL(landing, 'https://kody.invalid').pathname !==
			packageAppOauthPaths.authorize
		) {
			return seeOther(landing, cookies)
		}
		return continueNavigationResponse({
			location: landing,
			setCookies: cookies,
		})
	},
)

function pagePath(
	path: '/login' | '/verify',
	redirectTo: string | null,
	error: AuthFormError,
) {
	const params = new URLSearchParams()
	if (redirectTo) params.set('redirectTo', redirectTo)
	params.set('formError', error)
	return `${path}?${params.toString()}`
}

function errorForStatus(status: number, error: unknown): AuthFormError {
	if (status === 429) return 'rate_limited'
	if (status >= 500) return 'unavailable'
	if (typeof error === 'string' && /human verification/i.test(error)) {
		return 'human_check'
	}
	return 'invalid'
}

function protectionFields(form: URLSearchParams) {
	return {
		kody_hp: formString(form, 'kody_hp'),
		turnstileToken:
			formString(form, 'turnstileToken') ||
			formString(form, 'cf-turnstile-response'),
	}
}

/** `POST /login` with `application/x-www-form-urlencoded`. */
export const loginDocumentPost = Effect.fn(
	'auth-document-protocol.loginDocumentPost',
)(function* ({ request }: { request: Request }) {
	const [
		{ setAuthSessionSecret },
		{ authenticateWebsite },
		{ normalizeRedirectTo },
		{ discardUnreadRequestBody },
	] = yield* Effect.all(
		[
			loadServerModule(
				'../../src/app/auth-session.ts',
				() => import('../../src/app/auth-session.ts'),
			),
			loadServerModule(
				'../../src/identity/auth-operations.ts',
				() => import('../../src/identity/auth-operations.ts'),
			),
			loadServerModule(
				'../../universal/safe-redirect.ts',
				() => import('../../universal/safe-redirect.ts'),
			),
			loadServerModule(
				'../../src/request-body.ts',
				() => import('../../src/request-body.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const url = new URL(request.url)
	const redirectTo = normalizeRedirectTo(url.searchParams.get('redirectTo'))
	if (!isSameOriginFormPost(request)) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return new Response('Cross-origin sign-in is not allowed.', {
			status: 403,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	const form = yield* readUrlEncodedForm(request)
	if (!form) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return seeOther(pagePath('/login', redirectTo, 'invalid'))
	}
	const env = getStartRequestEnv()
	setAuthSessionSecret(env.COOKIE_SECRET)
	const result = yield* legacy('authenticateWebsite', () =>
		authenticateWebsite({
			env,
			request,
			url: new URL('/login', request.url),
			body: {
				email: formString(form, 'email'),
				password: formString(form, 'password'),
				mode: 'login',
				rememberMe: form.get('rememberMe') === 'on',
				...protectionFields(form),
			},
		}),
	)
	const cookies = result.headers.getSetCookie()
	if (result.status >= 400) {
		const data = result.data as { error?: unknown }
		return seeOther(
			pagePath('/login', redirectTo, errorForStatus(result.status, data.error)),
			cookies,
		)
	}
	// Same landing as the in-page submit (`resolvePasswordAuthRedirect`).
	const data = result.data as {
		requiresTwoFactor?: unknown
		accountRestoreRequired?: unknown
	}
	if (data.accountRestoreRequired === true) {
		return seeOther('/restore-account', cookies)
	}
	if (data.requiresTwoFactor === true) {
		return seeOther(
			redirectTo
				? `/verify?redirectTo=${encodeURIComponent(redirectTo)}`
				: '/verify',
			cookies,
		)
	}
	return yield* signedInLanding(redirectTo, cookies)
})

/** `POST /verify` (two-factor code) with `application/x-www-form-urlencoded`. */
export const verifyDocumentPost = Effect.fn(
	'auth-document-protocol.verifyDocumentPost',
)(function* ({ request }: { request: Request }) {
	const [
		{ verifyWebsiteTwoFactor },
		{ normalizeRedirectTo },
		{ discardUnreadRequestBody },
	] = yield* Effect.all(
		[
			loadServerModule(
				'../../src/identity/verify-operations.ts',
				() => import('../../src/identity/verify-operations.ts'),
			),
			loadServerModule(
				'../../universal/safe-redirect.ts',
				() => import('../../universal/safe-redirect.ts'),
			),
			loadServerModule(
				'../../src/request-body.ts',
				() => import('../../src/request-body.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const url = new URL(request.url)
	const redirectTo = normalizeRedirectTo(url.searchParams.get('redirectTo'))
	if (!isSameOriginFormPost(request)) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return new Response('Cross-origin sign-in is not allowed.', {
			status: 403,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	const form = yield* readUrlEncodedForm(request)
	if (!form) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return seeOther(pagePath('/verify', redirectTo, 'invalid'))
	}
	const env = getStartRequestEnv()
	const result = yield* legacy('verifyWebsiteTwoFactor', () =>
		verifyWebsiteTwoFactor({
			env,
			request,
			url: new URL('/verify', request.url),
			body: { code: formString(form, 'code'), ...protectionFields(form) },
		}),
	)
	const cookies = result.headers.getSetCookie()
	const data = result.data as { ok?: unknown; code?: unknown; error?: unknown }
	if (result.status >= 400 || data.ok !== true) {
		if (data.code === 'expired') {
			return seeOther(pagePath('/login', redirectTo, 'expired'), cookies)
		}
		return seeOther(
			pagePath(
				'/verify',
				redirectTo,
				errorForStatus(result.status, data.error),
			),
			cookies,
		)
	}
	return yield* signedInLanding(redirectTo, cookies)
})

/**
 * `POST /restore-account` with `application/x-www-form-urlencoded`: the
 * restore page's "Restore my account", "Sign out", and "Give it up and start
 * new" buttons.
 */
export const restoreAccountDocumentPost = Effect.fn(
	'auth-document-protocol.restoreAccountDocumentPost',
)(function* ({ request }: { request: Request }) {
	const [
		{ setAuthSessionSecret },
		{ restoreDeletedAccount, leaveAccountRecovery },
		{ discardUnreadRequestBody },
	] = yield* Effect.all(
		[
			loadServerModule(
				'../../src/app/auth-session.ts',
				() => import('../../src/app/auth-session.ts'),
			),
			loadServerModule(
				'../../src/identity/account-recovery-operations.ts',
				() => import('../../src/identity/account-recovery-operations.ts'),
			),
			loadServerModule(
				'../../src/request-body.ts',
				() => import('../../src/request-body.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	if (!isSameOriginFormPost(request)) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return new Response('Cross-origin sign-in is not allowed.', {
			status: 403,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	const form = yield* readUrlEncodedForm(request)
	if (!form) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return seeOther(pagePath('/login', null, 'expired'))
	}
	const env = getStartRequestEnv()
	setAuthSessionSecret(env.COOKIE_SECRET)
	const csrf = formString(form, 'csrf')
	const intent = form.get('intent')
	const result =
		intent === 'restore'
			? yield* legacy('restoreDeletedAccount', () =>
					restoreDeletedAccount({ env, request, body: { csrf } }),
				)
			: yield* legacy('leaveAccountRecovery', () =>
					leaveAccountRecovery({
						env,
						request,
						body: { csrf, startNewAccount: intent === 'new-account' },
					}),
				)
	const cookies = result.headers.getSetCookie()
	const data = result.data as { ok?: unknown; redirectTo?: unknown }
	if (data.ok !== true || typeof data.redirectTo !== 'string') {
		return seeOther(pagePath('/login', null, 'expired'), cookies)
	}
	return seeOther(data.redirectTo, cookies)
})
