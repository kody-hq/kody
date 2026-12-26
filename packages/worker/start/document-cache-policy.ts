import type { AnyRouter } from '@tanstack/react-router'
import type { AnonymousDocumentCachePolicy } from '../src/app/anonymous-html-cache.ts'

declare module '@tanstack/router-core' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface StaticDataRouteOption {
		anonymousDocumentCache?: AnonymousDocumentCachePolicy
		/**
		 * `false` keeps a marketing page out of the Worker's stale window under
		 * `anonymous-html-stale-refresh`. Use it for pages that follow moderation
		 * or visibility decisions. It does not change the response's browser
		 * cache directives.
		 */
		anonymousDocumentStaleWindow?: false
	}
}

export function anonymousDocumentCachePolicy(
	router: Pick<AnyRouter, 'getMatchedRoutes'>,
	pathname: string,
) {
	const [routes, params, leaf] = router.getMatchedRoutes(pathname)
	if (!leaf || params['**'] !== undefined || params.kodyId?.endsWith('.git'))
		return undefined
	return [...routes]
		.reverse()
		.find((route) => route.options.staticData?.anonymousDocumentCache)?.options
		.staticData?.anonymousDocumentCache
}

/**
 * Whether the page at `pathname` may be served past its fresh minute while
 * the `anonymous-html-stale-refresh` flag is on: a marketing page none of
 * whose matched routes opted out.
 */
export function anonymousDocumentStaleWindow(
	router: Pick<AnyRouter, 'getMatchedRoutes'>,
	pathname: string,
) {
	if (anonymousDocumentCachePolicy(router, pathname) !== 'marketing')
		return false
	const [routes] = router.getMatchedRoutes(pathname)
	return routes.every(
		(route) => route.options.staticData?.anonymousDocumentStaleWindow !== false,
	)
}
