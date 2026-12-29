/** @jsxImportSource @emotion/react */
import { LoadingIndicator } from './components/loading-indicator.tsx'
import type {} from './request-context.ts'
import type { CommittedPage } from './presentation-navigation.ts'
import { readRouterNonce } from '#start/server/router-nonce'
import { createRouter } from '@tanstack/react-router'
import { QueryClient } from '@tanstack/react-query'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import { RouteErrorPage } from './components/route-error-page.tsx'
import { captureClientException } from '#client/sentry-client.ts'
import { observeMobileHistory } from './mobile-navigation.ts'
import { isInMobileApp } from './mobile-shell.ts'
import { installNavigationMotion } from './navigation-motion.ts'
import { readDocumentActor } from './document-actor.ts'
import { shouldDehydrateAppQuery } from './query-dehydration.ts'
import { routeTree } from './routeTree.gen'
import { parseRouterSearch, stringifyRouterSearch } from './router-search.ts'

export function getRouter() {
	const nonce = readRouterNonce()
	// Start calls this factory once per server request, and once per browser router.
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: {
				staleTime: 30_000,
				gcTime: 5 * 60_000,
				retry: false,
				// Root activation verifies identity before refreshing private queries.
				refetchOnWindowFocus: false,
				refetchOnReconnect: false,
			},
			mutations: { retry: false },
		},
	})
	if (typeof document !== 'undefined') readDocumentActor()
	const bindMobileHistory =
		typeof document !== 'undefined' && isInMobileApp()
			? observeMobileHistory()
			: undefined
	const router = createRouter({
		ssr: { nonce },
		routeTree,
		context: {
			queryClient,
			getCommittedPage: (): CommittedPage | null =>
				router.state.resolvedLocation
					? {
							location: router.state.resolvedLocation,
							matches: router.state.matches,
						}
					: null,
		},
		caseSensitive: true,
		parseSearch: parseRouterSearch,
		stringifySearch: stringifyRouterSearch,
		defaultErrorComponent: RouteErrorPage,
		defaultPendingComponent: LoadingIndicator,
		// Keep the mounted page during ordinary navigation. A completed system
		// swipe already revealed the destination, see observeMobileHistory.
		defaultPendingMs: Infinity,
		defaultOnCatch: captureClientException,
		defaultViewTransition: false,
		scrollRestoration: true,
		scrollRestorationBehavior: 'instant',
		defaultPreload: 'intent',
		defaultStaleTime: 0,
		// Router retains head metadata, but Query owns payload readiness. Wait
		// for loader completion when Query has evicted a payload. Retained stale
		// Query data still returns immediately and revalidates in the background.
		defaultStaleReloadMode: 'blocking',
		// Query owns freshness, including intent preloads.
		defaultPreloadStaleTime: 0,
	})
	setupRouterSsrQueryIntegration({
		router,
		queryClient,
		dehydrateOptions: { shouldDehydrateQuery: shouldDehydrateAppQuery },
	})
	if (typeof document !== 'undefined') {
		// Client-side transitions never reach Electron's will-navigate guard.
		const sections =
			window.kodyDesktop?.navigation.initialState?.browserSections
		if (sections) {
			router.history.block({
				enableBeforeUnload: false,
				blockerFn: ({ nextLocation }) => {
					if (!sections.includes(nextLocation.pathname.split('/')[1] ?? ''))
						return false
					window.open(nextLocation.href, '_blank', 'noopener')
					return true
				},
			})
		}
		bindMobileHistory?.(router)
		installNavigationMotion(router, {
			markSpaNavigation: () =>
				document.documentElement.setAttribute('data-spa-nav', ''),
		})
	}
	return router
}

declare module '@tanstack/router-core' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface Register {
		ssr: true
		router: ReturnType<typeof getRouter>
	}
}
