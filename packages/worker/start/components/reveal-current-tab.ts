type TabRow = Pick<HTMLElement, 'clientWidth' | 'scrollLeft' | 'querySelector'>
type FontLoads = { ready: Promise<unknown> }

function reveal(nav: TabRow) {
	const current = nav.querySelector<HTMLElement>('[aria-current="page"]')
	if (!current) return
	const overflow = current.offsetLeft + current.offsetWidth - nav.clientWidth
	if (overflow > 0) nav.scrollLeft = overflow + current.offsetWidth / 2
}

/**
 * Keeps the current tab in view when an underline tab row scrolls sideways on
 * narrow screens. Only the row scrolls; the page never jumps. Use as the
 * row's ref; the row must be the tabs' offset parent.
 *
 * Web fonts swap in after the row mounts and change every tab's width, so the
 * row is measured again once they have loaded.
 */
export function revealCurrentTab(
	nav: TabRow | null,
	fonts: FontLoads = document.fonts,
) {
	if (!nav) return
	reveal(nav)
	void fonts.ready.then(() => reveal(nav))
}
