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
