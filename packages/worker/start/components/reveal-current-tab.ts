type ObserveResize = (
	targets: ReadonlyArray<Element>,
	onResize: () => void,
) => () => void

function reveal(nav: HTMLElement) {
	const current = nav.querySelector<HTMLElement>('[aria-current="page"]')
	if (!current) return
	const overflow = current.offsetLeft + current.offsetWidth - nav.clientWidth
	if (overflow > 0) nav.scrollLeft = overflow + current.offsetWidth / 2
}

function observeResize(targets: ReadonlyArray<Element>, onResize: () => void) {
	const observer = new ResizeObserver(onResize)
	for (const target of targets) observer.observe(target)
	return () => observer.disconnect()
}

/**
 * Keeps the current tab in view when an underline tab row scrolls sideways on
 * narrow screens. Only the row scrolls; the page never jumps. Use as the
 * row's ref; the row must be the tabs' offset parent.
 *
 * Tabs change width after the row mounts (web fonts swap in, labels change),
 * so the row is measured again whenever it or any tab resizes.
 */
export function revealCurrentTab(
	nav: HTMLElement | null,
	observe: ObserveResize = observeResize,
) {
	if (!nav) return
	reveal(nav)
	return observe([nav, ...Array.from(nav.children)], () => reveal(nav))
}
