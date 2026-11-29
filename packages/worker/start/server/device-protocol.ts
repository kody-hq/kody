import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getStartRequestEnv } from './request-env.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

// Server route handlers for `/device`. Kept apart from the `loadDevicePage`
// server function so the client build can drop this module (and the worker
// code it imports) along with the route's `server.handlers`.

function isSameOriginPost(request: Request) {
	const origin = request.headers.get('Origin')
	const requestOrigin = new URL(request.url).origin
	if (origin) return origin === requestOrigin
	const site = request.headers.get('Sec-Fetch-Site')
	return site === 'same-origin'
}

function seeOther(location: URL) {
	return new Response(null, {
		status: 303,
		headers: {
			Location: `${location.pathname}${location.search}`,
			'Cache-Control': 'no-store',
		},
	})
}

/** `POST /device`: Approve or Deny from the consent form. */
export const handleDevicePost = Effect.fn('device-protocol.handleDevicePost')(
	function* ({ request }: { request: Request }) {
		const [
			{ setAuthSessionSecret },
			{ readAuthenticatedAppUser },
			{ decideDeviceAuthorizationForPerson },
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
					'../../src/oauth-device/verification.ts',
					() => import('../../src/oauth-device/verification.ts'),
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
							outbound('device-protocol.formData', () => request.formData(), {
								timeout: 'Infinity',
							}),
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
		const userCode = String(form.get('user_code') ?? '').trim()
		const decisionValue = String(form.get('decision') ?? '')
		const orgValue = String(form.get('org') ?? '').trim()
		const location = new URL('/device', request.url)
		const user = yield* legacy('readAuthenticatedAppUser', () =>
			readAuthenticatedAppUser(request, env),
		)
		if (!user) {
			if (userCode) location.searchParams.set('user_code', userCode)
			return seeOther(location)
		}
		if (decisionValue !== 'approve' && decisionValue !== 'deny') {
			return new Response('Unknown decision', { status: 400 })
		}
		const result = yield* legacy('decideDeviceAuthorizationForPerson', () =>
			decideDeviceAuthorizationForPerson({
				request,
				env,
				user: { personId: user.mcpUser.userId, email: user.email },
				userCode,
				decision: decisionValue,
				orgSlug: orgValue || null,
				confirmFullAccount: form.get('confirm') === 'full_account',
			}),
		)
		if (result.kind === 'approved' || result.kind === 'denied') {
			location.searchParams.set('result', result.kind)
			if (result.account) location.searchParams.set('kind', 'account')
			return seeOther(location)
		}
		if (userCode) location.searchParams.set('user_code', userCode)
		location.searchParams.set('error', result.kind)
		return seeOther(location)
	},
)

export function rejectDeviceMethod() {
	return new Response('Method not allowed', {
		status: 405,
		headers: { Allow: 'GET, POST' },
	})
}
