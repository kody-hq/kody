import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getStartRequestEnv } from './request-env.ts'
import { getRequestIp } from '#worker/audit-log.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

// Server route handlers for `/claim/<code>`. Kept apart from the loader so the
// client build drops this module with `server.handlers`.

function isSameOriginPost(request: Request) {
	const origin = request.headers.get('Origin')
	const requestOrigin = new URL(request.url).origin
	if (origin) return origin === requestOrigin
	return request.headers.get('Sec-Fetch-Site') === 'same-origin'
}

function seeOther(location: string, headers?: HeadersInit) {
	const out = new Headers(headers)
	out.set('Location', location)
	out.set('Cache-Control', 'no-store')
	return new Response(null, { status: 303, headers: out })
}

export function rejectGuestClaimMethod() {
	return new Response('Method Not Allowed', {
		status: 405,
		headers: { Allow: 'GET, POST' },
	})
}

/** `POST /claim/<code>`: email code start/finish, signed-in merge, social start. */
export const handleGuestClaimPost = Effect.fn(
	'guest-claim-protocol.handleGuestClaimPost',
)(function* ({
	request,
	params,
}: {
	request: Request
	params: { code: string }
}) {
	const [
		{ setAuthSessionSecret, createAuthCookie, isSecureRequest },
		{ readAuthenticatedAppUser },
		{ readGuestAccountByClaimCode, guestEmailDomain },
		claim,
		{ startGuestClaim, finishGuestClaim, GuestClaimCodeError },
		{ startWebsiteOAuth },
		{ getAppBaseUrl },
		{ discardUnreadRequestBody },
	] = yield* Effect.all(
		[
			loadServerModule(
				'../../src/app/auth-session.ts',
				() => import('../../src/app/auth-session.ts'),
			),
			loadServerModule(
				'../../src/app/authenticated-user.ts',
				() => import('../../src/app/authenticated-user.ts'),
			),
			loadServerModule(
				'../../src/guest/guest-accounts.ts',
				() => import('../../src/guest/guest-accounts.ts'),
			),
			loadServerModule(
				'../../src/guest/guest-claim.ts',
				() => import('../../src/guest/guest-claim.ts'),
			),
			loadServerModule(
				'../../src/guest/guest-claim-code.ts',
				() => import('../../src/guest/guest-claim-code.ts'),
			),
			loadServerModule(
				'../../src/identity/oauth-start-operation.ts',
				() => import('../../src/identity/oauth-start-operation.ts'),
			),
			loadServerModule(
				'../../src/app-base-url.ts',
				() => import('../../src/app-base-url.ts'),
			),
			loadServerModule(
				'../../src/request-body.ts',
				() => import('../../src/request-body.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	if (!isSameOriginPost(request)) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return new Response('Forbidden', { status: 403 })
	}
	const env = getStartRequestEnv()
	setAuthSessionSecret(env.COOKIE_SECRET)
	const contentType = mediaType(request.headers.get('Content-Type'))
	const form =
		contentType === 'application/x-www-form-urlencoded'
			? yield* Effect.catch(
					Effect.mapError(
						outbound(
							'guest-claim-protocol.formData',
							() => request.formData(),
							{ timeout: 'Infinity' },
						),
						outboundCause,
					),
					() =>
						Effect.sync(() => {
							return null
						}),
				)
			: null
	if (!form) {
		yield* legacy('discardUnreadRequestBody', () =>
			discardUnreadRequestBody(request),
		)
		return new Response('Unsupported form submission', { status: 415 })
	}
	const code = params.code
	const pagePath = `/claim/${encodeURIComponent(code)}`
	const fail = (error: string, extra?: Record<string, string>) =>
		seeOther(`${pagePath}?${new URLSearchParams({ error, ...extra })}`)
	const guest = yield* legacy('readGuestAccountByClaimCode', () =>
		readGuestAccountByClaimCode(env, code),
	)
	if (!guest || guest.claimedAt) return fail('already_claimed')
	const action = String(form.get('action') ?? '')
	const baseUrl = getAppBaseUrl({ env, requestUrl: request.url })
	const field = (name: string) => String(form.get(name) ?? '').trim()
	const loginAs = (personId: string) =>
		Effect.gen(function* () {
			const row = yield* Effect.mapError(
				outbound(
					'guest-claim-protocol.lookupGuest',
					() =>
						env.APP_DB.prepare(
							`SELECT email FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
						)
							.bind(personId)
							.first<{ email: string }>(),
					{ timeout: 'Infinity' },
				),
				outboundCause,
			)
			if (!row) return undefined
			return yield* legacy('createAuthCookie', () =>
				createAuthCookie(
					{
						stableUserId: personId as never,
						email: row.email,
						rememberMe: true,
					},
					isSecureRequest(request),
				),
			)
		})
	return yield* Effect.catchCause(
		Effect.gen(function* () {
			if (action === 'email_start') {
				const started = yield* legacy('startGuestClaim', () =>
					startGuestClaim({
						env,
						guest,
						email: field('email'),
						username: field('username') || null,
						merge: field('mode') === 'merge',
						requestUrl: request.url,
						requestIp: getRequestIp(request),
					}),
				)
				const next = new URLSearchParams({ step: 'code', email: started.email })
				if (started.devCode) next.set('dev_code', started.devCode)
				return seeOther(`${pagePath}?${next}`)
			}
			if (action === 'email_finish') {
				const comesWith = yield* legacy('guestComesWithCounts', () =>
					claim.guestComesWithCounts(env, guest),
				)
				const result = yield* legacy('finishGuestClaim', () =>
					finishGuestClaim({
						env,
						guest,
						code: field('code'),
						baseUrl,
						method: 'email_code',
						requestIp: getRequestIp(request),
					}),
				)
				const setCookie =
					result.mode === 'new' ? yield* loginAs(result.personId) : undefined
				return seeOther(
					claim.guestClaimDonePath(code, result.mode, comesWith),
					setCookie ? { 'Set-Cookie': setCookie } : undefined,
				)
			}
			if (action === 'merge_signed_in') {
				const user = yield* legacy('readAuthenticatedAppUser', () =>
					readAuthenticatedAppUser(request, env),
				)
				if (!user || user.email.endsWith(`@${guestEmailDomain}`)) {
					return fail('no_account')
				}
				const target = yield* legacy('findClaimTargetByDbId', () =>
					claim.findClaimTargetByDbId(env.APP_DB, user.userId),
				)
				if (!target) return fail('account_unavailable')
				const comesWith = yield* legacy('guestComesWithCounts', () =>
					claim.guestComesWithCounts(env, guest),
				)
				const result = yield* legacy('mergeGuestIntoAccount', () =>
					claim.mergeGuestIntoAccount({
						env,
						guest,
						target,
						baseUrl,
						method: 'signed_in_merge',
					}),
				)
				return seeOther(claim.guestClaimDonePath(code, result.mode, comesWith))
			}
			if (action === 'provider') {
				const provider = field('provider')
				const started = yield* legacy('startWebsiteOAuth', () =>
					startWebsiteOAuth({
						env,
						request,
						url: new URL(request.url),
						body: {},
						provider,
						guestClaim: { code, username: field('username') || null },
					}),
				)
				const data = started.data as { ok: boolean; authorizeUrl?: string }
				if (!data.ok || !data.authorizeUrl) return fail('provider_unavailable')
				return seeOther(data.authorizeUrl, started.headers)
			}
			return new Response('Unknown claim action', { status: 400 })
		}),
		(cause1) => {
			const error = Cause.squash(cause1)
			return Effect.gen(function* () {
				if (error instanceof GuestClaimCodeError) {
					const keepCodeStep =
						action === 'email_finish' &&
						(error.code === 'code_invalid' || error.code === 'code_missing')
					return fail(
						error.code,
						keepCodeStep ? { step: 'code', email: field('email') } : undefined,
					)
				}
				if (error instanceof claim.GuestClaimError) return fail(error.code)
				return yield* Effect.fail(error)
			})
		},
	)
})
