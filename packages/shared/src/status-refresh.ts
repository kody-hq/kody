import { escapeHtml } from './escape-html.ts'

/** The link is also the no-script path. Only the GET URL is ever refreshed,
 * including when a workflow was just started by a POST. */
export function statusRefreshControl(url: string, seconds: number) {
	return `<a class="button" data-refresh-seconds="${seconds}" href="${escapeHtml(url)}">Refresh</a>`
}

// Shared by the public status and recovery pages. Keep this static. All
// values, including workflow ids, travel as escaped HTML, never script.
export const statusRefreshScript = `<script>
(() => {
	const link = document.querySelector('a[data-refresh-seconds]')
	if (!link || link.origin !== location.origin) return
	let seconds = Number(link.dataset.refreshSeconds)
	if (!seconds) return
	const toggle = document.createElement('button')
	toggle.type = 'button'
	toggle.textContent = 'Pause updates'
	const notice = document.querySelector('[data-refresh-notice]') ?? document.createElement('span')
	notice.setAttribute('aria-live', 'polite')
	const announcement = document.createElement('span')
	announcement.setAttribute('role', 'status')
	announcement.style.cssText = 'position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden'
	link.after(' ', toggle, announcement)
	if (!notice.isConnected) toggle.after(' ', notice)
	let paused = false
	let timer
	let request

	function schedule() {
		clearTimeout(timer)
		if (!seconds || paused || request) return
		timer = setTimeout(() => refresh(false), seconds * 1000)
	}
	function pause() {
		paused = true
		clearTimeout(timer)
		request?.abort()
		request = undefined
		toggle.textContent = 'Resume updates'
		notice.textContent = 'Updates paused.'
	}
	toggle.addEventListener('click', () => {
		if (!seconds) return
		if (!paused) return pause()
		paused = false
		toggle.textContent = 'Pause updates'
		notice.textContent = ''
		refresh(true)
	})
	document.addEventListener('pause-status-updates', pause)
	link.addEventListener('click', event => {
		if (!seconds || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
		event.preventDefault()
		refresh(true)
	})

	function update(page) {
		const nextLink = page.querySelector('a[data-refresh-seconds]')
		if (!nextLink || nextLink.getAttribute('href') !== link.getAttribute('href')) throw Error()
		const summary = document.querySelector('[data-refresh-summary]')?.textContent
		const next = new Map(Array.from(page.querySelectorAll('[data-refresh-part]'), node => [node.dataset.refreshPart, node]))
		const parts = Array.from(document.querySelectorAll('[data-refresh-part]'))
		if (!parts.every(part => next.has(part.dataset.refreshPart))) throw Error()
		for (const current of parts) {
			const replacement = next.get(current.dataset.refreshPart)
			// Do not detach a focused link or an incident someone is reading.
			// This region will catch up after focus leaves on the next tick.
			if (current.contains(document.activeElement)) continue
			for (const details of replacement.querySelectorAll('details[id]')) {
				const previous = document.getElementById(details.id)
				if (previous instanceof HTMLDetailsElement) details.open = previous.open
			}
			if (!current.isEqualNode(replacement)) current.replaceWith(replacement)
		}
		document.title = page.title
		if (page.body.dataset.overallStatus) {
			document.body.dataset.overallStatus = page.body.dataset.overallStatus
			for (const rel of ['icon', 'apple-touch-icon']) {
				const query = 'link[rel="' + rel + '"]'
				const icons = document.querySelectorAll(query)
				page.querySelectorAll(query).forEach((icon, index) => {
					if (icons[index] && !icons[index].isEqualNode(icon)) icons[index].replaceWith(icon)
				})
			}
		}
		seconds = Number(nextLink.dataset.refreshSeconds)
		link.dataset.refreshSeconds = String(seconds)
		const status = document.querySelector('[data-refresh-summary]')?.textContent
		document.dispatchEvent(new Event('status-updated'))
		return status !== summary ? status : ''
	}

	async function refresh(manual) {
		if (request || !seconds) return
		clearTimeout(timer)
		const controller = new AbortController()
		request = controller
		const timeout = setTimeout(() => controller.abort(), 15000)
		let phase = 'request'
		try {
			const response = await fetch(link.href, {
				cache: 'no-store', mode: 'same-origin', redirect: 'error', signal: controller.signal
			})
			phase = 'response'
			// A failed or incomplete workflow can be a valid terminal HTML view.
			if (!response.headers.get('content-type')?.startsWith('text/html')) throw Error()
			const text = await response.text()
			if (controller.signal.aborted) return
			phase = 'update'
			const changed = update(new DOMParser().parseFromString(text, 'text/html'))
			if (changed) announcement.textContent = changed
			if (!seconds) {
				if (document.activeElement === toggle) link.focus({ preventScroll: true })
				toggle.remove()
				notice.textContent = changed ? '' : 'Automatic updates finished.'
			} else if (manual) notice.textContent = paused ? 'Refreshed. Updates paused.' : 'Refreshed.'
			else notice.textContent = ''
		} catch {
			if (request !== controller) return
			const message = 'Could not refresh. Showing the last available status.'
			// Fetch errors may contain a recovery URL. Log only the failed phase.
			console.warn('status_refresh_failed', controller.signal.aborted ? 'timeout' : phase, message)
			notice.textContent = notice.dataset.refreshNotice || message
		} finally {
			clearTimeout(timeout)
			// An immediate resume may have started a newer fetch.
			if (request === controller) {
				request = undefined
				schedule()
			}
		}
	}
	schedule()
})()
</script>`
