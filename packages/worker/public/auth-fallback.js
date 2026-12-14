/* oxlint-disable no-undef -- classic browser script served from public/;
   the lint config's browser env does not apply here. */
// Low-JavaScript fallback for Kody's sign-in forms (ADR 0094). Older browsers
// (for example e-readers on Chromium 80) may not run the page's app
// JavaScript, which is what normally draws the Turnstile human check. When
// the page has not hydrated a few seconds after the DOM is ready, this script
// draws the check itself so the server-rendered form can still be posted.
;(function () {
	var hydratedAttribute = 'data-hydrated'
	var checkFailed = false
	function isHydrated() {
		return document.documentElement.getAttribute(hydratedAttribute) === 'true'
	}
	// Point at the page's other options when the check cannot run here.
	function showHelp() {
		if (isHydrated()) return true
		checkFailed = true
		var notes = document.querySelectorAll('[data-human-check-help]')
		for (var index = 0; index < notes.length; index += 1) {
			notes[index].removeAttribute('hidden')
		}
		return true
	}
	function renderFallbackChecks() {
		if (isHydrated()) return
		var boxes = document.querySelectorAll('.kody-turnstile[data-sitekey]')
		if (!boxes.length) return
		var form = document.querySelector('form[data-public-auth-form]')
		if (form) {
			form.addEventListener('submit', function (event) {
				if (isHydrated() || !checkFailed) return
				var token = form.elements.namedItem('turnstileToken')
				if (!token || !token.value) event.preventDefault()
			})
		}
		function renderChecks() {
			if (isHydrated()) return
			if (!window.turnstile) {
				showHelp()
				return
			}
			for (var index = 0; index < boxes.length; index += 1) {
				var box = boxes[index]
				if (box.getAttribute('data-turnstile-rendered') === 'true') continue
				try {
					var widgetId = window.turnstile.render(box, {
						sitekey: box.getAttribute('data-sitekey'),
						'response-field-name': 'turnstileToken',
						'error-callback': showHelp,
						'unsupported-callback': showHelp,
						'timeout-callback': showHelp,
					})
					if (!widgetId) {
						showHelp()
						continue
					}
					box.setAttribute('data-turnstile-rendered', 'true')
					box.setAttribute('data-turnstile-fallback', 'true')
					box.setAttribute('data-turnstile-widget-id', widgetId)
					// oxlint-disable-next-line no-unused-vars -- ES5 requires a catch binding.
				} catch (error) {
					showHelp()
				}
			}
		}
		if (window.turnstile) {
			renderChecks()
			return
		}
		var script = document.createElement('script')
		script.src =
			'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
		script.async = true
		script.setAttribute('data-kody-turnstile', 'true')
		var timeout = setTimeout(function () {
			script.remove()
			showHelp()
		}, 10000)
		script.onload = function () {
			clearTimeout(timeout)
			renderChecks()
		}
		script.onerror = function () {
			clearTimeout(timeout)
			script.remove()
			showHelp()
		}
		document.head.appendChild(script)
	}
	function start() {
		setTimeout(renderFallbackChecks, 2500)
	}
	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', start)
	} else start()
})()
