const channelName = 'kody-browser-account'
let browserChannel: BroadcastChannel | undefined

export function navigateAfterAccountChange(location: string) {
	if (browserChannel) {
		browserChannel.postMessage(null)
	} else if (typeof BroadcastChannel !== 'undefined') {
		const channel = new BroadcastChannel(channelName)
		channel.postMessage(null)
		channel.close()
	}
	window.location.assign(location)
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
