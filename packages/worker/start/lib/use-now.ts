import { useMemo, useSyncExternalStore } from 'react'

/** Re-render every `intervalMs` with the current time. */
export function useNow(intervalMs: number | null, serverNow?: number) {
	const clock = useMemo(
		() => createClock(intervalMs, serverNow),
		[intervalMs, serverNow],
	)
	return useSyncExternalStore(
		clock.subscribe,
		clock.read,
		() => serverNow ?? clock.read(),
	)
}

function createClock(intervalMs: number | null, serverNow?: number) {
	// Live measurements are relative to the server's last snapshot. A
	// viewer's wall clock may be ahead of or behind the build machine.
	const start = Date.now()
	const origin = serverNow ?? start
	let now = origin
	return {
		read: () => now,
		subscribe(notify: () => void) {
			if (intervalMs === null) return () => {}
			const id = setInterval(() => {
				now = origin + (Date.now() - start)
				notify()
			}, intervalMs)
			return () => clearInterval(id)
		},
	}
}
