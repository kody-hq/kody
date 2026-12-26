import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { isRedirect } from '@tanstack/react-router'

const signOut = isolateState<Promise<boolean> | undefined>(() => undefined)

export async function signOutWithNavigation<T>(
	request: () => Promise<T>,
	navigate: (result: T) => void,
) {
	let resolveDeparture!: (leaving: boolean) => void
	const departure = new Promise<boolean>((resolve) => {
		resolveDeparture = resolve
	})
	signOut.current = departure
	try {
		const result = await request()
		window.addEventListener(
			'pagehide',
			() => {
				if (signOut.current === departure) signOut.current = undefined
			},
			{ once: true },
		)
		navigate(result)
		resolveDeparture(true)
		return result
	} catch (error) {
		if (signOut.current === departure) signOut.current = undefined
		resolveDeparture(false)
		throw error
	}
}

export async function deferReadRedirectDuringSignOut(error: unknown) {
	// A stale document's reads can request a reload after the session is revoked
	// but before the sign-out response has even reached this tab.
	if (signOut.current && isRedirect(error) && (await signOut.current)) {
		return new Promise<never>(() => {})
	}
	throw error
}
