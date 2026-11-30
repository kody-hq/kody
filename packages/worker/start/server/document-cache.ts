// effect-edge: anonymous document cache render callback
import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { anonymousDocumentCachePolicy } from '../document-cache-policy.ts'
import {
	getResponseHeaders,
	transferResponseBodyOwnership,
} from '@tanstack/react-start/server'
import { getGlobalStartContext, getRouterInstance } from '@tanstack/react-start'
import { getStartRequestEnv } from './request-env.ts'
import { secureNativeResponse } from '../../src/app/native-response-envelope.ts'
import { serveAnonymousHtmlFromCache } from '../../src/app/anonymous-html-edge-cache.ts'
import { deferWork } from '../../src/deferred-work.ts'

export const serveNativeDocument = Effect.fn(
	'document-cache.serveNativeDocument',
)(function* (request: Request, next: () => Promise<Response>) {
	const context = getGlobalStartContext()
	if (!context?.nonce)
		return yield* Effect.fail(
			new Error('Document cache requires its request nonce'),
		)
	const env = getStartRequestEnv()
	const router = yield* (
		// effect-check: allow TanStack router getter may resolve asynchronously.
		Effect.tryPromise({
			try: () => Promise.resolve(getRouterInstance()),
			catch: toEffectError,
		})
	)
	const policy = anonymousDocumentCachePolicy(
		router,
		new URL(request.url).pathname,
	)
	let source: Response | undefined
	const result = yield* serveAnonymousHtmlFromCache(
		request,
		env,
		{
			waitUntil: (promise) => {
				void deferWork('anonymous-document-cache-write-failed', () => promise)
			},
		},
		() =>
			runEdge(
				Effect.gen(function* () {
					const sourceResponse = yield* (
						// effect-check: allow TanStack route continuation returns a Promise.
						Effect.tryPromise({ try: next, catch: toEffectError })
					)
					source = sourceResponse
					const response = secureNativeResponse(
						request,
						sourceResponse,
						env,
						context.nonce,
						context.documentFailure,
						policy,
					)
					// Event cookies are merged after route middleware. They disqualify every
					// content type, including text indexes with an existing public policy.
					if (getResponseHeaders().has('Set-Cookie'))
						response.headers.set('Cache-Control', 'no-store')
					return response
				}),
			),
		{
			policy:
				context.documentFailure || getResponseHeaders().has('Set-Cookie')
					? undefined
					: policy,
			nonce: context.nonce,
		},
	)
	// Cloning for cache storage tees the SSR body. Tell Start that the returned
	// branch still owns its stream, otherwise middleware replacement disposes it.
	return source?.body && result.body
		? transferResponseBodyOwnership(source, result)
		: result
})
