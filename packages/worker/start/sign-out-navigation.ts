import {
	isolateCollection,
	isolateState,
} from '@kody-internal/shared/isolate-state.ts'
import { isRedirect } from '@tanstack/react-router'

const departures = isolateCollection(new Set<Promise<void>>())
type SignOutResult = { location: string }
const signedOut = isolateState<(() => SignOutResult) | undefined>(
	() => undefined,
)

export async function signOutWithNavigation(
	request: () => Promise<SignOutResult>,
	navigate: (result: SignOutResult) => void,
) {
	if (signedOut.current) return signedOut.current()
	let resolveDeparture!: () => void
	let rejectDeparture!: () => void
	const departure = new Promise<void>((resolve, reject) => {
		resolveDeparture = resolve
		rejectDeparture = reject
	})
	void departure.catch(() => {})
	departures.add(departure)
	try {
		const result = await request()
		if (!signedOut.current) {
			signedOut.current = () => {
				navigate(result)
				return result
			}
			window.addEventListener(
				'pagehide',
				() => {
					signedOut.current = undefined
				},
				{ once: true },
			)
			signedOut.current()
		}
		resolveDeparture()
		return result
	} catch (error) {
		rejectDeparture()
		throw error
	} finally {
		departures.delete(departure)
	}
}

export async function deferReadRedirectDuringSignOut(
	error: unknown,
): Promise<never> {
	// A stale document's reads can request a reload after the session is revoked
	// but before the sign-out response has even reached this tab.
	if (isRedirect(error)) {
		let leaving = false
		while (!signedOut.current && departures.size > 0) {
			leaving = await Promise.any(departures).then(
				() => true,
				() => false,
			)
			if (leaving) break
		}
		if (signedOut.current || leaving)
			throw new DOMException('The operation was aborted.', 'AbortError')
	}
	throw error
}
