import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getStartRequestEnv } from './request-env.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

// Server route handlers for `/newsletter` and `/newsletter/confirm`. Kept
// apart from the `loadNewsletterPage` server function so the client build can
// drop this module (and the worker code it imports) along with the routes'
// `server.handlers`.

function isSameOriginPost(request: Request) {
	const origin = request.headers.get('Origin')
	const requestOrigin = new URL(request.url).origin
	if (origin) return origin === requestOrigin
	const site = request.headers.get('Sec-Fetch-Site')
	return site === 'same-origin'
}

function seeOther(
	request: Request,
	path: string,
	params: Record<string, string>,
) {
	const location = new URL(path, request.url)
	for (const [name, value] of Object.entries(params))
		location.searchParams.set(name, value)
	return new Response(null, {
		status: 303,
		headers: {
			Location: `${location.pathname}${location.search}`,
			'Cache-Control': 'no-store',
		},
	})
}

const readForm = Effect.fn('newsletter-protocol.readForm')(function* (
	request: Request,
) {
	const contentType = mediaType(request.headers.get('Content-Type'))
	if (contentType !== 'application/x-www-form-urlencoded') return null
	const form = yield* Effect.catch(
		Effect.mapError(
			outbound('newsletter-protocol.formData', () => request.formData(), {
				timeout: 'Infinity',
			}),
			outboundCause,
		),
		() =>
			Effect.sync(() => {
				return null
			}),
	)
	if (!form) return null
	const fields: Record<string, string> = {}
	for (const [name, value] of form)
		if (typeof value === 'string') fields[name] = value
	return fields
})

const rejectForm = Effect.fn('newsletter-protocol.rejectForm')(function* (
	request: Request,
	status: 403 | 415,
) {
	const { discardUnreadRequestBody } = yield* loadServerModule(
		'../../src/request-body.ts',
		() => import('../../src/request-body.ts'),
	)
	yield* legacy('discardUnreadRequestBody', () =>
		discardUnreadRequestBody(request),
	)
	return new Response(
		status === 403 ? 'Forbidden' : 'Unsupported form submission',
		{ status },
	)
})

/**
 * `POST /newsletter`: a plain form post, so it works without JavaScript. It
 * only emails a confirmation link; the outcome is shown after a redirect.
 */
export const handleNewsletterSignupPost = Effect.fn(
	'newsletter-protocol.handleNewsletterSignupPost',
)(function* ({ request }: { request: Request }) {
	if (!isSameOriginPost(request)) return yield* rejectForm(request, 403)
	const form = yield* readForm(request)
	if (!form) return yield* rejectForm(request, 415)
	const [{ requestNewsletterSignup }, { waitUntil }] = yield* Effect.all(
		[
			loadServerModule(
				'../../src/newsletter/signup.ts',
				() => import('../../src/newsletter/signup.ts'),
			),
			loadServerModule(
				'cloudflare:workers',
				() => import('cloudflare:workers'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const result = yield* legacy('requestNewsletterSignup', () =>
		requestNewsletterSignup({
			env: getStartRequestEnv(),
			request,
			form,
			waitUntil,
		}),
	)
	return seeOther(
		request,
		'/newsletter',
		result.ok ? { status: 'sent' } : { error: result.error },
	)
})

/**
 * `POST /newsletter/confirm`: the button on the page the emailed link opens.
 * Opening the link (GET) changes nothing, so mail scanners cannot subscribe
 * an address by prefetching it.
 */
export const handleNewsletterConfirmPost = Effect.fn(
	'newsletter-protocol.handleNewsletterConfirmPost',
)(function* ({ request }: { request: Request }) {
	if (!isSameOriginPost(request)) return yield* rejectForm(request, 403)
	const form = yield* readForm(request)
	if (!form) return yield* rejectForm(request, 415)
	const { confirmNewsletterSignup } = yield* loadServerModule(
		'../../src/newsletter/signup.ts',
		() => import('../../src/newsletter/signup.ts'),
	)
	const result = yield* legacy('confirmNewsletterSignup', () =>
		confirmNewsletterSignup({
			env: getStartRequestEnv(),
			request,
			token: form.token ?? null,
		}),
	)
	return seeOther(
		request,
		'/newsletter',
		result.ok ? { status: 'confirmed' } : { error: result.error },
	)
})

export function rejectNewsletterMethod() {
	return new Response('Method not allowed', {
		status: 405,
		headers: { Allow: 'GET, HEAD, POST' },
	})
}
