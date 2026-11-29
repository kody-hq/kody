import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import { setResponseStatus } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { verifyPublicFormProtection } from '../../src/app/public-form-protection.ts'
import { discardUnreadRequestBody } from '../../src/request-body.ts'
import {
	handleAuthorizeRequest,
	handleAuthorizeRouteException,
	tryHandleSilentOidcAuthorize,
} from '../../src/oauth-handlers.ts'

// Silent authorization can issue a code. Only document GET dispatch runs it,
// never a loader, a server-function read, or a client-side preload.
export const oauthAuthorizeDocument = Effect.fn(
	'oauth-protocol.oauthAuthorizeDocument',
)(function* <T>({ request, next }: { request: Request; next: () => T }) {
	return yield* Effect.catchCause(
		Effect.gen(function* () {
			const response = yield* legacy('tryHandleSilentOidcAuthorize', () =>
				tryHandleSilentOidcAuthorize(request, getStartRequestEnv()),
			)
			return response ?? (yield* Effect.sync(() => next()))
		}),
		(cause1) => {
			const error = Cause.squash(cause1)
			return Effect.gen(function* () {
				Sentry.captureException(error)
				return yield* legacy('handleAuthorizeRouteException', () =>
					Promise.resolve(handleAuthorizeRouteException(request)),
				)
			})
		},
	)
})

export function oauthAuthorizePost({ request }: { request: Request }) {
	return handleOAuthAuthorizePost(request, getStartRequestEnv())
}

/** Explicit bindings preserve the provider-injected helpers at transport boundaries. */
export const handleOAuthAuthorizePost = Effect.fn(
	'oauth-protocol.handleOAuthAuthorizePost',
)(function* (request: Request, bindings: Env) {
	return yield* Effect.catchCause(
		Effect.gen(function* () {
			if (
				request.headers
					.get('Content-Type')
					?.includes('application/x-www-form-urlencoded')
			) {
				const formData = yield* Effect.mapError(
					outbound(
						'oauth-protocol.formData',
						() => request.clone().formData(),
						{ timeout: 'Infinity' },
					),
					outboundCause,
				)
				if (formData.has('email') || formData.has('password')) {
					const protection = yield* legacy('verifyPublicFormProtection', () =>
						verifyPublicFormProtection({
							env: bindings,
							request,
							body: Object.fromEntries(formData),
						}),
					)
					if (!protection.ok) {
						yield* legacy('discardUnreadRequestBody', () =>
							discardUnreadRequestBody(request),
						)
						return protection.response
					}
				}
			}
			return yield* legacy('handleAuthorizeRequest', () =>
				handleAuthorizeRequest(request, bindings),
			)
		}),
		(cause2) => {
			const error = Cause.squash(cause2)
			return Effect.gen(function* () {
				Sentry.captureException(error)
				return yield* legacy('handleAuthorizeRouteException', () =>
					Promise.resolve(handleAuthorizeRouteException(request)),
				)
			})
		},
	)
})

export function rejectOAuthAuthorizeMethod() {
	return new Response('Method not allowed', {
		status: 405,
		headers: { Allow: 'GET, POST' },
	})
}

export function oauthCallbackDocument<T>({
	request,
	next,
}: {
	request: Request
	next: () => T
}) {
	const search = new URL(request.url).searchParams
	setResponseStatus(
		search.has('error') || search.has('error_description') ? 400 : 200,
	)
	return next()
}
