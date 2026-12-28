const channelName = 'kody-browser-account'

type AccountChangeScope = 'all' | 'apps'
export type AccountNavigation = {
	kind: 'redirect' | 'reload'
	href: string
}
type AccountChangeListener = (navigation: AccountNavigation) => void
let browser:
	| {
			channel: BroadcastChannel | undefined
			onLeave: AccountChangeListener
	  }
	| undefined

export function broadcastAccountChange(
	change: AccountChangeScope | { eventId: string } = 'all',
) {
	if (browser?.channel) {
		browser.channel.postMessage(change)
	} else if (typeof BroadcastChannel !== 'undefined') {
		const channel = new BroadcastChannel(channelName)
		channel.postMessage(change)
		channel.close()
	}
}

export function navigateAfterAccountChange(
	location: string,
	scope?: AccountChangeScope,
	method: 'assign' | 'replace' = 'assign',
) {
	broadcastAccountChange(scope)
	browser?.onLeave({ kind: 'redirect', href: location })
	window.location[method](location)
}

function reloadAfterAccountChange() {
	// Firefox can ignore a second reload after a canceled beforeunload.
	// Retry with a document navigation. Drop the stale choice on a login
	// link so the destination keeps its fragment. On other pages, remove
	// the fragment so the retry can't just scroll the old document.
	const retry = new URL(window.location.href)
	if (retry.pathname === '/login' && retry.searchParams.has('switchAccount'))
		retry.searchParams.delete('switchAccount')
	else retry.hash = ''
	browser?.onLeave({ kind: 'reload', href: retry.href })
	window.location.reload()
}

export function reloadIfAccountChanged(error: Error) {
	if (error.message.startsWith('Your browser account changed'))
		reloadAfterAccountChange()
}

let lastAnnouncedSwitch: string | null = null

export function announceAccountSwitch(event: string | null) {
	if (!event || event === lastAnnouncedSwitch) return
	lastAnnouncedSwitch = event
	broadcastAccountChange({ eventId: event })
}

export function listenForAccountChanges(onLeave: AccountChangeListener) {
	const channel =
		typeof BroadcastChannel === 'undefined'
			? undefined
			: new BroadcastChannel(channelName)
	const listener = {
		channel,
		onLeave: (navigation: AccountNavigation) => {
			// A faster tab can announce the same change as it reloads. Once
			// we're leaving, that reply must not interrupt our own redirect.
			stopListening()
			onLeave(navigation)
		},
	}
	function stopListening() {
		if (browser === listener) browser = undefined
		channel?.close()
	}
	browser = listener
	channel?.addEventListener('message', ({ data }) => {
		// Two tabs can load the same switch marker. A second announcement
		// must not reload the first tab in the middle of its next navigation.
		if (lastAnnouncedSwitch && data?.eventId === lastAnnouncedSwitch) return
		// Ordinary sign-out leaves unrelated tabs alone. An embedded app can
		// keep running even when hidden behind the app grid or another app.
		if (
			data === 'apps' &&
			!document.querySelector('iframe[data-workspace-app-frame]')
		)
			return
		reloadAfterAccountChange()
	})
	return stopListening
}
