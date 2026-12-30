/** Serialized into a separate page before any app code runs. Keep self-contained. */
export function observeApp() {
	const {
		window,
		document,
		getComputedStyle,
		MutationObserver,
		HTMLImageElement,
		URL,
		PerformanceObserver,
		location,
		innerWidth,
		innerHeight,
		CSS,
		requestAnimationFrame,
		Element,
		performance,
		HTMLAnchorElement,
	} = globalThis
	const selector = (element) => {
		const parts = []
		for (let current = element; current; current = current.parentElement) {
			if (
				current.id &&
				document.querySelectorAll('#' + CSS.escape(current.id)).length === 1
			) {
				parts.unshift('#' + CSS.escape(current.id))
				break
			}
			const index = current.parentElement
				? Array.from(current.parentElement.children).indexOf(current) + 1
				: 1
			parts.unshift(current.localName + ':nth-child(' + index + ')')
		}
		return parts.join(' > ')
	}
	const background = () => {
		for (const el of [document.body, document.documentElement]) {
			if (!el) continue
			const color = getComputedStyle(el).backgroundColor
			if (color !== 'rgba(0, 0, 0, 0)') return color
		}
		return ''
	}
	let firstBackground = ''
	let windowStart = -Infinity,
		lastShift = 0,
		score = 0,
		maximum = 0,
		affected = 'html'
	let action = 'load'
	let started = 0
	const movement = []
	const shifts =
		PerformanceObserver.supportedEntryTypes.includes('layout-shift')
	if (shifts)
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				const shift = entry
				if (shift.hadRecentInput) continue
				if (
					entry.startTime - lastShift >= 1000 ||
					entry.startTime - windowStart >= 5000
				) {
					windowStart = entry.startTime
					score = 0
				}
				lastShift = entry.startTime
				score += shift.value
				if (score > maximum) {
					maximum = score
					const node = shift.sources?.[0]?.node
					affected = node instanceof Element ? selector(node) : 'html'
				}
			}
		}).observe({ type: 'layout-shift', buffered: true })
	const visible = (el) => {
		const box = el.getBoundingClientRect()
		return (
			box.width > 1 &&
			box.height > 1 &&
			box.top < innerHeight &&
			box.bottom > 0 &&
			box.left < innerWidth &&
			box.right > 0 &&
			el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
		)
	}
	const loading = new Map()
	const flashes = []
	let candidates = []
	let dirty = true
	new MutationObserver(() => {
		dirty = true
	}).observe(document, { subtree: true, childList: true, attributes: true })
	const frame = (time) => {
		if (!firstBackground && document.body) firstBackground = background()
		if (dirty) {
			dirty = false
			candidates = Array.from(
				document.querySelectorAll(
					'progress,[role=progressbar],[aria-busy=true] [role=status],[aria-busy=true] svg[class*=spin],.spinner,.loading-spinner,.skeleton,[data-kody-loading]',
				),
			).slice(0, 50)
		}
		const shown = new Set(candidates.filter(visible))
		for (const [element, info] of loading) {
			if (shown.has(element)) continue
			const duration = Math.round(time - info.start)
			if (duration > 0 && duration < 300 && flashes.length < 20)
				flashes.push({ selector: info.selector, delay: info.delay, duration })
			loading.delete(element)
		}
		for (const el of shown) {
			if (!loading.has(el))
				loading.set(el, {
					selector: selector(el),
					start: time,
					delay: Math.round(time - started),
				})
		}
		requestAnimationFrame(frame)
	}
	requestAnimationFrame(frame)
	const boxes = new Map()
	function begin(target) {
		action = selector(target)
		started = performance.now()
		boxes.clear()
		const region =
			target.closest('details,dialog,form,[role=tablist],section') ?? target
		for (const el of Array.from(
			document.querySelectorAll('header,nav,main,h1,button,a,input'),
		).slice(0, 100)) {
			if (!region.contains(el) && !el.contains(region) && visible(el))
				boxes.set(el, el.getBoundingClientRect())
		}
	}
	document.addEventListener(
		'click',
		(event) => {
			if (event.target instanceof Element) begin(event.target)
		},
		true,
	)
	function snapshot() {
		for (const [el, before] of boxes) {
			if (!el.isConnected || !visible(el)) continue
			const after = el.getBoundingClientRect()
			const delta = Math.round(
				Math.hypot(after.left - before.left, after.top - before.top),
			)
			if (delta >= 4 && movement.length < 20)
				movement.push(selector(el) + ' moved ' + delta + ' px after ' + action)
		}
		boxes.clear()
		const root = document.documentElement
		const colors = [
			root,
			document.body,
			document.querySelector('main'),
			document.querySelector('article,section'),
		].flatMap((el) => {
			if (!el) return []
			const style = getComputedStyle(el)
			return [style.color, style.backgroundColor]
		})
		let right = innerWidth
		let offender = 'html'
		if (root.scrollWidth > innerWidth + 1) {
			for (const el of document.querySelectorAll('body *')) {
				const box = el.getBoundingClientRect()
				if (
					box.right <= right ||
					el.closest('[hidden],[inert],[aria-hidden=true],dialog:not([open])')
				)
					continue
				let clipped = false
				for (
					let parent = el.parentElement;
					parent && parent !== document.body;
					parent = parent.parentElement
				) {
					if (getComputedStyle(parent).overflowX !== 'visible') {
						clipped = true
						break
					}
				}
				if (!clipped) {
					offender = selector(el)
					right = box.right
				}
			}
		}
		return {
			width: innerWidth,
			scrollWidth: root.scrollWidth,
			offender,
			maximum,
			affected,
			action,
			shifts,
			movement,
			flashes,
			colors,
			scheme: getComputedStyle(root).colorScheme,
			background: background(),
			firstBackground,
			choice: !!document.querySelector(
				'[aria-label*="theme" i],[name*="theme" i],[data-theme-toggle]',
			),
			path: location.pathname,
		}
	}
	function media() {
		return Array.from(document.querySelectorAll('img,video')).flatMap((el) => {
			if (el instanceof HTMLImageElement ? el.complete : el.readyState > 0)
				return []
			const box = el.getBoundingClientRect()
			if (
				!el.checkVisibility() ||
				(box.width && box.height) ||
				(el.hasAttribute('width') && el.hasAttribute('height')) ||
				getComputedStyle(el).aspectRatio !== 'auto'
			)
				return []
			const parent = el.parentElement
			if (parent && parent !== document.body) {
				const style = getComputedStyle(parent)
				if (
					style.aspectRatio !== 'auto' ||
					(parent.children.length === 1 &&
						parent.clientHeight > 0 &&
						parent.clientWidth > 0)
				)
					return []
			}
			return [{ selector: selector(el), size: box.width + ' x ' + box.height }]
		})
	}
	function discover() {
		const safe = Array.from(
			document.querySelectorAll(
				'details > summary,[role=tab],[popovertarget],[command="show-modal"],a[href]',
			),
		).filter((el) => {
			if (
				!visible(el) ||
				el.closest('form') ||
				el.matches('[download],[target]')
			)
				return false
			if (!(el instanceof HTMLAnchorElement)) return true
			const link = new URL(el.href)
			return (
				link.origin === location.origin &&
				link.pathname !== location.pathname &&
				!link.search &&
				!/logout|sign.?out|delete|remove|destroy|unsubscribe/i.test(
					link.pathname,
				)
			)
		})
		return safe
			.sort((a, b) => Number(a.matches('a')) - Number(b.matches('a')))
			.slice(0, 4)
			.map(selector)
	}
	Object.assign(window, { __kodyCheck: { snapshot, media, discover } })
	return { snapshot, media, discover }
}
