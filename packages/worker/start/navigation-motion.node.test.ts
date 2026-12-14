import { expect, test, vi } from 'vitest'
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	redirect,
	type AnyRoute,
} from '@tanstack/react-router'
import { installNavigationMotion } from './navigation-motion.ts'

function fixture() {
	const root = createRootRoute()
	let releaseSlow!: () => void
	const slow = new Promise<void>((resolve) => {
		releaseSlow = resolve
	})
	const children: Array<AnyRoute> = [
		'/',
		'/pricing',
		'/docs/one',
		'/docs/two',
		'/account',
		'/account/jobs',
	].map((path) =>
		createRoute({
			getParentRoute: () => root,
			path,
		}),
	)
	children.push(
		createRoute({
			getParentRoute: () => root,
			path: '/slow',
			loader: () => slow,
		}),
	)
	children.push(
		createRoute({
			getParentRoute: () => root,
			path: '/redirect',
			loader: () => {
				throw redirect({ href: '/docs/one' })
			},
		}),
	)
	const router = createRouter({
		routeTree: root.addChildren(children),
		history: createMemoryHistory({ initialEntries: ['/'] }),
		isServer: false,
		origin: 'https://motion.test',
		defaultViewTransition: false,
	})
	let marked = 0
	const stop = installNavigationMotion(router, {
		markSpaNavigation: () => {
			marked++
		},
	})
	// Mirror Router's mounted history subscription. A history observer alone
	// disables the router's no-subscriber fallback used by headless fixtures.
	const stopHistory = router.history.subscribe(({ action }) => {
		void router.load({ action })
	})
	return {
		router,
		stop: () => {
			stop()
			stopHistory()
		},
		releaseSlow,
		marked: () => marked,
	}
}

test('page navigation cuts directly and marks only committed client navigation', async () => {
	const f = fixture()
	await f.router.load()
	expect(f.marked()).toBe(0)
	await f.router.navigate({ href: '/pricing' })
	expect(f.marked()).toBe(1)
	await f.router.navigate({ href: '/docs/one' })
	await f.router.navigate({ href: '/docs/two' })
	const marks = f.marked()
	await f.router.invalidate()
	expect(f.marked()).toBe(marks)
	await f.router.navigate({ href: '/pricing' })
	await f.router.navigate({ href: '/' })
	f.stop()
})

test('history and redirects cut directly and mark committed client navigation', async () => {
	const f = fixture()
	await f.router.load()
	await f.router.navigate({ href: '/docs/one' })
	await f.router.navigate({ href: '/docs/two' })
	f.router.history.back()
	await f.router.load()
	expect(f.router.state.location.pathname).toBe('/docs/one')
	await f.router.navigate({ href: '/pricing' })
	await f.router.navigate({ href: '/redirect' })
	expect(f.router.state.location.pathname).toBe('/docs/one')
	expect(f.marked()).toBeGreaterThan(0)
	f.stop()
})

test('superseded slow navigation never mounts or marks its stale destination', async () => {
	const f = fixture()
	await f.router.load()
	const navigation = f.router.navigate({ href: '/slow' })
	await f.router.navigate({ href: '/docs/one' })
	const marks = f.marked()
	f.releaseSlow()
	await navigation
	expect(f.router.state.location.pathname).toBe('/docs/one')
	expect(f.marked()).toBe(marks)
	f.stop()
})

test.each(['throws', 'skips before committing', 'skips after committing'])(
	'a view transition that %s still commits exactly once',
	async (behavior) => {
		const f = fixture()
		const startViewTransition = vi.fn(
			(update: ViewTransitionUpdateCallback) => {
				const skipped = new DOMException('busy', 'InvalidStateError')
				if (behavior === 'throws') throw skipped
				if (behavior === 'skips after committing') void update()
				return {
					ready: Promise.reject(skipped),
					finished: Promise.reject(skipped),
					updateCallbackDone: Promise.reject(skipped),
				}
			},
		)
		vi.stubGlobal('document', { startViewTransition })
		try {
			await f.router.load()
			await f.router.navigate({ href: '/pricing', viewTransition: true })
			expect(startViewTransition).toHaveBeenCalledTimes(1)
			expect(f.router.state.resolvedLocation?.pathname).toBe('/pricing')
			expect(f.marked()).toBe(1)
		} finally {
			vi.unstubAllGlobals()
			f.stop()
		}
	},
)
