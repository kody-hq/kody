const channelName = 'kody-browser-account'
let browserChannel: BroadcastChannel | undefined

function broadcastAccountChange() {
	if (browserChannel) {
		browserChannel.postMessage(null)
	} else if (typeof BroadcastChannel !== 'undefined') {
		const channel = new BroadcastChannel(channelName)
		channel.postMessage(null)
		channel.close()
	}
}

export function navigateAfterAccountChange(location: string) {
	broadcastAccountChange()
	window.location.assign(location)
}

let lastAnnouncedSwitch: string | null = null

export function announceAccountSwitch(event: string | null) {
	if (!event || event === lastAnnouncedSwitch) return
	lastAnnouncedSwitch = event
	broadcastAccountChange()
}

export function listenForAccountChanges() {
	if (typeof BroadcastChannel === 'undefined') return () => {}
	const channel = new BroadcastChannel(channelName)
	browserChannel = channel
	channel.addEventListener('message', () => window.location.reload())
	return () => {
		if (browserChannel === channel) browserChannel = undefined
		channel.close()
	}
}
