import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { isRedirect } from '@tanstack/react-router'

const departures = isolateCollection(new Set<Promise<void>>())
const departureTimeoutMs = 10_000

export async function signOutWithNavigation<T>(
	request: () => Promise<T>,
	navigate: (result: T) => void,
) {
	let resolveDeparture!: () => void
	let rejectDeparture!: () => void
	const departure = new Promise<void>((resolve, reject) => {
		resolveDeparture = resolve
		rejectDeparture = reject
	})
	void departure.catch(() => {})
	departures.add(departure)
	let timeout: ReturnType<typeof setTimeout> | undefined
	const onPageHide = () => finish(true)
	function finish(leaving: boolean) {
		clearTimeout(timeout)
		window.removeEventListener('pagehide', onPageHide)
		departures.delete(departure)
		if (leaving) resolveDeparture()
		else rejectDeparture()
	}
	window.addEventListener('pagehide', onPageHide, { once: true })
	try {
		const result = await request()
		if (departures.has(departure)) {
			navigate(result)
			// A beforeunload prompt can cancel the navigation without pagehide.
			if (departures.has(departure))
				timeout = setTimeout(() => finish(false), departureTimeoutMs)
		}
		return result
	} catch (error) {
		finish(false)
		throw error
	}
}

export async function deferReadRedirectDuringSignOut(error: unknown) {
	// A stale document's reads can request a reload after the session is revoked
	// but before the sign-out response has even reached this tab.
	if (isRedirect(error)) {
		while (departures.size > 0) {
			const leaving = await Promise.any(departures).then(
				() => true,
				() => false,
			)
			if (leaving) return new Promise<never>(() => {})
		}
	}
	throw error
}
