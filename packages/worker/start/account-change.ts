const channelName = 'kody-browser-account'
const leavingAccount = 'kody:leaving-account'
let browserChannel: BroadcastChannel | undefined

type AccountChangeScope = 'all' | 'apps'

export function broadcastAccountChange(scope: AccountChangeScope = 'all') {
	if (browserChannel) {
		browserChannel.postMessage(scope)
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
	window.dispatchEvent(new Event(leavingAccount))
	window.location.assign(location)
}

let lastAnnouncedSwitch: string | null = null

export function announceAccountSwitch(event: string | null) {
	if (!event || event === lastAnnouncedSwitch) return
	lastAnnouncedSwitch = event
	broadcastAccountChange()
}

export function listenForAccountChanges(onLeave: () => void) {
	window.addEventListener(leavingAccount, onLeave)
	const channel =
		typeof BroadcastChannel === 'undefined'
			? undefined
			: new BroadcastChannel(channelName)
	browserChannel = channel
	channel?.addEventListener('message', ({ data }) => {
		// Ordinary sign-out leaves unrelated tabs alone. An embedded app can
		// keep running even when hidden behind the app grid or another app.
		if (
			data === 'apps' &&
			!document.querySelector('iframe[data-workspace-app-frame]')
		)
			return
		onLeave()
		window.location.reload()
	})
	return () => {
		window.removeEventListener(leavingAccount, onLeave)
		if (browserChannel === channel) browserChannel = undefined
		channel?.close()
	}
}
