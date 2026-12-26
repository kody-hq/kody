/* oxlint-disable no-undef -- classic browser script inlined in the document. */
;(function () {
	const reloadFlag = 'kody:boot-asset-reload'
	const retryDelays = [2000, 4000, 8000, 8000, 10000]
	const initialPath = location.pathname + location.search
	let retryTimer

	function onBootAssetError(event) {
		if (retryTimer !== undefined) return
		const target = event.target
		let src
		if (target.tagName === 'SCRIPT') src = target.src
		else if (target.tagName === 'LINK' && target.rel === 'modulepreload')
			src = target.href
		if (!src) return
		let url
		try {
			url = new URL(src, location.href)
		} catch {
			return
		}
		if (
			url.origin !== location.origin ||
			!/^\/assets\/[^/]+-[\w-]{8}\.js$/.test(url.pathname)
		)
			return

		let attempt
		try {
			attempt = Number(sessionStorage.getItem(reloadFlag))
			if (
				!Number.isInteger(attempt) ||
				attempt < 0 ||
				attempt >= retryDelays.length
			)
				return
			sessionStorage.setItem(reloadFlag, String(attempt + 1))
		} catch {
			return
		}
		retryTimer = setTimeout(() => {
			if (location.pathname + location.search === initialPath) location.reload()
		}, retryDelays[attempt])
	}

	addEventListener('error', onBootAssetError, true)
	addEventListener(
		'kody:client-booted',
		() => {
			removeEventListener('error', onBootAssetError, true)
			clearTimeout(retryTimer)
			try {
				sessionStorage.removeItem(reloadFlag)
			} catch {
				// Storage may be unavailable.
			}
		},
		{ once: true },
	)
})()
