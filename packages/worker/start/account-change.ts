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

export function broadcastAccountChange(scope: AccountChangeScope = 'all') {
	if (browser?.channel) {
		browser.channel.postMessage(scope)
	} else if (typeof BroadcastChannel !== 'undefined') {
		const channel = new BroadcastChannel(channelName)
		channel.postMessage(scope)
		channel.close()
	}
}

export function navigateAfterAccountChange(
	location: string,
	scope?: AccountChangeScope,
) {
	broadcastAccountChange(scope)
	browser?.onLeave({ kind: 'redirect', href: location })
	window.location.assign(location)
}

export function reloadIfAccountChanged(error: Error) {
	if (error.message.startsWith('Your browser account changed'))
		window.location.reload()
}

let lastAnnouncedSwitch: string | null = null

export function announceAccountSwitch(event: string | null) {
	if (!event || event === lastAnnouncedSwitch) return
	lastAnnouncedSwitch = event
	broadcastAccountChange()
}

export function listenForAccountChanges(onLeave: AccountChangeListener) {
	const channel =
		typeof BroadcastChannel === 'undefined'
			? undefined
			: new BroadcastChannel(channelName)
	const listener = { channel, onLeave }
	browser = listener
	channel?.addEventListener('message', ({ data }) => {
		// Ordinary sign-out leaves unrelated tabs alone. An embedded app can
		// keep running even when hidden behind the app grid or another app.
		if (
			data === 'apps' &&
			!document.querySelector('iframe[data-workspace-app-frame]')
		)
			return
		// A recovery click must fetch the document, even on a page with a
		// fragment where following the same URL would only scroll.
		const page = new URL(window.location.href)
		page.hash = ''
		onLeave({ kind: 'reload', href: page.href })
		window.location.reload()
	})
	return () => {
		if (browser === listener) browser = undefined
		channel?.close()
	}
}
