// Observe intent once per gesture without competing with native scrolling,
// back/forward, pinch zoom, or a component that owns the drag.
export function listenForMobileDrags() {
	let drag: { field: HTMLElement; x: number; y: number } | undefined
	function reset() {
		drag = undefined
	}
	function start(event: TouchEvent) {
		reset()
		const touch = event.touches[0]
		if (
			!touch ||
			event.touches.length !== 1 ||
			event.defaultPrevented ||
			!(event.target instanceof Element)
		)
			return
		const x = touch.clientX
		const field = document.activeElement
		const editing =
			field instanceof HTMLElement &&
			(field.isContentEditable ||
				field.matches('textarea:read-write, input:read-write'))
		if (!editing) return
		if (
			event.target.closest(
				'input, textarea, [contenteditable], [role=slider]',
			) ||
			!window.getSelection()?.isCollapsed
		)
			return
		drag = { field, x, y: touch.clientY }
	}
	function move(event: TouchEvent) {
		if (!drag) return
		const touch = event.touches[0]
		if (!touch || event.touches.length !== 1 || event.defaultPrevented)
			return reset()
		const dx = touch.clientX - drag.x
		const dy = Math.abs(touch.clientY - drag.y)
		if (Math.max(Math.abs(dx), dy) < 12) return
		const { field } = drag
		reset()
		if (!window.getSelection()?.isCollapsed) return
		if (dy > Math.abs(dx)) {
			// Scrolling caused by focus, history restoration or incoming messages
			// never gets here. Keep the draft and let the native keyboard close.
			if (field === document.activeElement) field.blur()
		}
	}
	const controller = new AbortController()
	const options = { passive: true, signal: controller.signal }
	document.addEventListener('touchstart', start, options)
	document.addEventListener('touchmove', move, options)
	document.addEventListener('touchend', reset, options)
	document.addEventListener('touchcancel', reset, options)
	return () => controller.abort()
}
