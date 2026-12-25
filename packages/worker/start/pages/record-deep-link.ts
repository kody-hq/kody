/**
 * A list/detail URL opened as a document (first load or a hard reload)
 * scrolls its selected record into view and flashes it once. Row clicks and
 * other client navigation never scroll: the first committed client
 * navigation marks the document with `data-spa-nav` and ends the chance.
 */
function createDeepLinkFocus() {
	let pending = true
	return function claim(input: { spaNavigated: boolean; hasTarget: boolean }) {
		if (!pending) return false
		if (input.spaNavigated) {
			pending = false
			return false
		}
		if (!input.hasTarget) return false
		pending = false
		return true
	}
}

export const documentDeepLinkFocus = createDeepLinkFocus()

export const recordHighlightMs = 1600

/** Scroll after the router's own scroll restoration has run. */
export function revealDeepLinkedRecord(
	target: HTMLElement,
	win: Pick<
		Window,
		'matchMedia' | 'requestAnimationFrame' | 'setTimeout'
	> = window,
) {
	const reduceMotion = win.matchMedia(
		'(prefers-reduced-motion: reduce)',
	).matches
	target.setAttribute('data-record-highlight', 'true')
	win.setTimeout(
		() => target.removeAttribute('data-record-highlight'),
		recordHighlightMs,
	)
	win.requestAnimationFrame(() =>
		win.requestAnimationFrame(() =>
			target.scrollIntoView({
				block: 'start',
				behavior: reduceMotion ? 'auto' : 'smooth',
			}),
		),
	)
}

function isEditable(element: Element | null) {
	return (
		element instanceof HTMLElement &&
		(element.isContentEditable ||
			element.matches('input, textarea, select, [role="combobox"]'))
	)
}

/**
 * A create form (`/new`) unfolds under the page header and the table
 * toolbar, which is below the fold on a phone. Bring it into view and put
 * the cursor in its first field. Pass this function itself as the `ref` of
 * the element that holds the form: a stable ref runs once, when the form
 * mounts, and not again when the URL's search changes.
 */
export function revealCreateRecord(record: HTMLElement | null) {
	if (!record) return
	// After the router's own scroll restoration has run.
	requestAnimationFrame(() =>
		requestAnimationFrame(() => {
			if (!record.isConnected) return
			const active = document.activeElement
			// The person is already typing somewhere, such as the page's search.
			if (isEditable(active)) return
			// A form that starts in the top half of the window already shows its
			// first fields, so the page header stays where it is.
			const top = record.getBoundingClientRect().top
			if (top < 0 || top > window.innerHeight / 2) {
				// Instant: an animated scroll keeps moving the page after the
				// person has started typing in another field.
				record.scrollIntoView({ block: 'start', behavior: 'instant' })
			}
			record
				.querySelector<HTMLElement>(
					'input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"], [disabled]), textarea:not([disabled])',
				)
				?.focus({ preventScroll: true })
		}),
	)
}
