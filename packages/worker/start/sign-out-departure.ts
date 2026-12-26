import type { QueryClient } from '@tanstack/react-query'

/** Held calls while sign-out owns the document's next navigation, else null. */
let held: Array<() => void> | null = null

function untilReleased() {
	return new Promise<void>((resolve) => (held ? held.push(resolve) : resolve()))
}

/**
 * Hold a server function call while sign-out is leaving the page. The page's
 * session is gone, so the server answers its calls with a reload of that page,
 * which would replace the sign-out destination.
 */
export async function yieldToSignOut<T>(call: () => Promise<T>): Promise<T> {
	if (held) await untilReleased()
	try {
		return await call()
	} finally {
		if (held) await untilReleased()
	}
}

/** Drop the signed-out account's data, then load the page sign-out chose. */
export async function leaveAfterSignOut(
	queryClient: QueryClient,
	navigate: () => void,
) {
	held ??= []
	// A running upload or unsaved file asks before the page unloads. The person
	// may stay, so the page's calls have to settle once the prompt closes.
	window.addEventListener('beforeunload', (event) => {
		setTimeout(() => {
			// Checked here because a later listener may be the one that asks.
			if (!event.defaultPrevented) return
			const calls = held ?? []
			held = null
			for (const release of calls) release()
		})
	})
	// The back button can restore this page with its held calls still waiting.
	window.addEventListener('pageshow', (event) => {
		if (event.persisted) window.location.reload()
	})
	await queryClient.cancelQueries()
	queryClient.clear()
	navigate()
}
