import type { AnyRouter } from '@tanstack/react-router'

// Once the system has animated to a history entry, keeping the old route
// mounted until the next read completes would reveal it behind the snapshot.
// Let Router present the destination's pending matches instead. Access checks,
// superseded loads, errors and scroll restoration still belong to Router.
export function observeMobileHistory() {
	let visualEntry: string | undefined
	function traversal(event: PopStateEvent) {
		visualEntry = event.hasUAVisualTransition
			? event.state?.__TSR_key
			: undefined
	}
	// Register before createRouter installs its history listener.
	window.addEventListener('popstate', traversal, true)
	return (router: AnyRouter) => {
		const normalDelay = router.options.defaultPendingMs
		const normalMinimum = router.options.defaultPendingMinMs
		function restore() {
			visualEntry = undefined
			router.options.defaultPendingMs = normalDelay
			router.options.defaultPendingMinMs = normalMinimum
		}
		const before = router.subscribe(
			'onBeforeLoad',
			({ fromLocation, toLocation }) => {
				const animated =
					visualEntry &&
					visualEntry === toLocation.state.__TSR_key &&
					fromLocation &&
					(fromLocation.pathname !== toLocation.pathname ||
						fromLocation.searchStr !== toLocation.searchStr)
				restore()
				if (animated) {
					router.options.defaultPendingMs = 0
					router.options.defaultPendingMinMs = 0
					router.shouldViewTransition = false
				}
			},
		)
		const after = router.subscribe('onResolved', restore)
		return () => {
			window.removeEventListener('popstate', traversal, true)
			before()
			after()
			restore()
		}
	}
}
