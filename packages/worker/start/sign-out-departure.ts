import type { QueryClient } from '@tanstack/react-query'

let leaving = false
const neverSettles = new Promise<never>(() => {})

/**
 * Hold a server function call once sign-out owns the document's next
 * navigation. The old page's session is gone, so the server answers its reads
 * with a reload of that page, which would replace the sign-out destination.
 * A held call never settles; the document is about to be replaced.
 */
export async function yieldToSignOut<T>(call: () => Promise<T>): Promise<T> {
	if (leaving) return neverSettles
	try {
		return await call()
	} finally {
		if (leaving) await neverSettles
	}
}

/** Drop the signed-out account's data, then load the page sign-out chose. */
export async function leaveAfterSignOut(
	queryClient: QueryClient,
	navigate: () => void,
) {
	leaving = true
	// The back button can restore this page with its held calls still waiting.
	window.addEventListener('pageshow', (event) => {
		if (event.persisted) window.location.reload()
	})
	await queryClient.cancelQueries()
	queryClient.clear()
	navigate()
}
