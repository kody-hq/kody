import { expect, test, vi } from 'vitest'
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
} from '@tanstack/react-router'
import {
	armNavigationLoads,
	setNavigationLoadArmed,
} from '#client/navigation-load.ts'
import {
	reloadOnStaleRouteChunk,
	staleRouteChunkReloadFlag,
} from '#client/reload-on-stale-route-chunk.ts'

const chunkMiss = new TypeError(
	'Failed to fetch dynamically imported module: https://kody.codes/assets/pricing-CgSDztSN.js',
)

test('a route load arms stale-chunk reload and settling disarms it', async () => {
	const root = createRootRoute()
	let reloadedDuringImport = false
	let pathAtImport: string | undefined
	const index = createRoute({
		getParentRoute: () => root,
		path: '/',
	})
	const pricing = createRoute({
		getParentRoute: () => root,
		path: '/pricing',
	}).lazy(() => {
		pathAtImport ??= router.history.location.pathname
		// The router retries the chunk after the first rejection. The first
		// call reloads; the retry must see the one-shot flag and refuse.
		reloadedDuringImport =
			reloadOnStaleRouteChunk(chunkMiss) || reloadedDuringImport
		return Promise.reject(chunkMiss)
	})
	const router = createRouter({
		routeTree: root.addChildren([index, pricing]),
		history: createMemoryHistory({ initialEntries: ['/'] }),
		isServer: false,
		origin: 'https://kody.test',
	})
	const store = new Map<string, string>()
	vi.stubGlobal('sessionStorage', {
		getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
		setItem: (key: string, value: string) => {
			store.set(key, value)
		},
		removeItem: (key: string) => {
			store.delete(key)
		},
	})
	const reload = vi.fn()
	vi.stubGlobal('window', { location: { reload } })
	setNavigationLoadArmed(false)
	expect(reloadOnStaleRouteChunk(chunkMiss)).toBe(false)

	expect(reload).not.toHaveBeenCalled()
	expect(store.has(staleRouteChunkReloadFlag)).toBe(false)
	armNavigationLoads(router)
	await router.load()
	const stopHistory = router.history.subscribe(({ action }) => {
		void router.load({ action })
	})
	try {
		await router.navigate({ href: '/pricing' })
		expect(pathAtImport).toBe('/pricing')
		expect(router.state.location.pathname).toBe('/pricing')
		expect(
			router.state.matches.find((match) => match.routeId === pricing.id)
				?.status,
		).toBe('error')
		expect(reload).toHaveBeenCalledOnce()
		expect(reloadedDuringImport).toBe(true)
		expect(store.get(staleRouteChunkReloadFlag)).toBe('1')
		store.delete(staleRouteChunkReloadFlag)
		expect(reloadOnStaleRouteChunk(chunkMiss)).toBe(false)
	} finally {
		stopHistory()
		setNavigationLoadArmed(false)
		vi.unstubAllGlobals()
	}
})
