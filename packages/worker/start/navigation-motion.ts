import type { AnyRouter } from '@tanstack/react-router'
import { getLocationChangeInfo } from '@tanstack/router-core'

function installViewTransition(router: AnyRouter) {
	router.startViewTransition = (commit) => {
		const transition =
			router.shouldViewTransition ?? router.options.defaultViewTransition
		router.shouldViewTransition = undefined
		if (
			!transition ||
			typeof document === 'undefined' ||
			typeof document.startViewTransition !== 'function'
		) {
			return commit()
		}

		let committed: Promise<void> | undefined
		const update = () => (committed ??= Promise.resolve().then(commit))
		let options: ViewTransitionUpdateCallback | StartViewTransitionOptions =
			update
		if (
			typeof transition === 'object' &&
			globalThis.CSS?.supports('selector(:active-view-transition-type(a))')
		) {
			const types =
				typeof transition.types === 'function'
					? transition.types(
							getLocationChangeInfo(
								router.latestLocation,
								router.state.resolvedLocation,
							),
						)
					: transition.types
			if (types === false) return update()
			options = { update, types }
		}

		try {
			const animation = document.startViewTransition(options)
			void animation.ready.catch(() => {})
			void animation.finished.catch(() => {})
			return animation.updateCallbackDone.catch(() => update())
		} catch {
			return update()
		}
	}
}

/** Suppress repeated entrance animations after committed client navigation. */
export function installNavigationMotion(
	router: AnyRouter,
	environment: { markSpaNavigation: () => void },
) {
	installViewTransition(router)
	const stopMount = router.subscribe('onBeforeRouteMount', (event) => {
		const from = event.fromLocation
		const to = event.toLocation
		// Hydration, hash-only movement and focus refresh retain initial motion.
		if (
			from &&
			(from.pathname !== to.pathname || from.searchStr !== to.searchStr)
		)
			environment.markSpaNavigation()
	})
	return stopMount
}
