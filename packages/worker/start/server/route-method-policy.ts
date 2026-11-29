import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { getRouterInstance } from '@tanstack/react-start'
import { allowReplicaReads } from '../../src/d1-replica-reads.ts'
import {
	routeMethodRejection,
	unknownPathRejection,
} from '../route-method-policy.ts'

export const rejectUnsupportedRouteMethod = Effect.fn(
	'route-method-policy.rejectUnsupportedRouteMethod',
)(function* (request: Request) {
	const method = request.method.toUpperCase()
	const router = yield* (
		// effect-check: allow TanStack router getter may resolve asynchronously.
		Effect.tryPromise({
			try: () => Promise.resolve(getRouterInstance()),
			catch: toEffectError,
		})
	)
	const [, params, route] = router.getMatchedRoutes(
		new URL(request.url).pathname,
	)
	const hasUnmatchedRemainder = params['**'] !== undefined
	const rejected =
		unknownPathRejection(method, route, hasUnmatchedRemainder, request) ??
		routeMethodRejection(
			method,
			route,
			Boolean(route && !hasUnmatchedRemainder),
			request,
		)
	// A page with its own server handler may act on what it reads (token
	// links, OAuth callbacks), so only plain pages read from a replica.
	if (
		!rejected &&
		route &&
		!hasUnmatchedRemainder &&
		!route.options.server?.handlers
	)
		allowReplicaReads(request)
	return rejected
})
