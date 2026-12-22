// The keyboard can resize or pan the visible part of the page independently
// of 100dvh. Track the workspace and a portalled thread independently.
export function trackChatViewport(container: HTMLElement | null) {
	const viewport = window.visualViewport
	if (!container || !viewport) return
	const update = () => {
		// A pinch zoom should not resize the layout.
		const active = viewport.scale === 1 && viewport.height > 0
		container.style.setProperty(
			'--chat-viewport-top',
			active ? viewport.offsetTop + 'px' : null,
		)
		container.style.setProperty(
			'--chat-viewport-bottom',
			active ? viewport.offsetTop + viewport.height + 'px' : null,
		)
	}
	update()
	viewport.addEventListener('resize', update)
	viewport.addEventListener('scroll', update)
	window.addEventListener('resize', update)
	return () => {
		viewport.removeEventListener('resize', update)
		viewport.removeEventListener('scroll', update)
		window.removeEventListener('resize', update)
		container.style.removeProperty('--chat-viewport-top')
		container.style.removeProperty('--chat-viewport-bottom')
	}
}

// Browsers dispatch scroll asynchronously. By the time our own scroll event
// arrives, a pending send can have resized the composer or another message
// can have arrived. Remember the actual (possibly fractional) position we
// set so that event doesn't look like the reader scrolled up.
export function pinToBottom(node: HTMLElement | null) {
	if (!node) return 0
	node.scrollTop = node.scrollHeight
	return node.scrollTop
}

export function bottomPosition(node: HTMLElement) {
	return node.scrollHeight - node.scrollTop - node.clientHeight < 24
		? node.scrollTop
		: null
}
