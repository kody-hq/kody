import type { AuditCheck, AuditConfig } from './config.ts'
import {
	boxesOverlap,
	boxesTouchVertically,
	expandToMinimum,
	isUndersizedTarget,
	overflowsBy,
	sharesColumn,
	type Box,
} from './geometry.ts'

export type PageFinding = {
	check: AuditCheck
	selector: string
	text: string
	details: string
	rect: Box
}

export type PageAuditResult = {
	findings: Array<PageFinding>
	scrollHeight: number
	viewportHeight: number
}

/**
 * Runs inside the browser. It may only use its argument, DOM globals, and the
 * geometry helpers, which `pageAuditScript` defines next to it.
 */
function collectPageFindings(config: AuditConfig): PageAuditResult {
	const findings: Array<PageFinding> = []
	const perCheck = new Map<string, number>()
	const flagged = new Set<string>()
	const doc = document.documentElement
	const viewportWidth = doc.clientWidth

	function toBox(rect: DOMRect): Box {
		return {
			x: rect.x + window.scrollX,
			y: rect.y + window.scrollY,
			width: rect.width,
			height: rect.height,
		}
	}

	function isVisible(element: Element) {
		const rect = element.getBoundingClientRect()
		if (rect.width === 0 && rect.height === 0) return false
		const style = getComputedStyle(element)
		if (style.visibility === 'hidden' || style.display === 'none') return false
		if (Number(style.opacity) === 0) return false
		if (element.closest('[aria-hidden="true"], [inert]')) return false
		if (element.getClientRects().length === 0) return false
		// Content of a closed <details> keeps a box but is not rendered.
		if (!element.checkVisibility()) return false
		return !isVisuallyHidden(rect, style)
	}

	function isVisuallyHidden(
		rect: DOMRect,
		style: CSSStyleDeclaration,
	): boolean {
		if (rect.width <= 2 || rect.height <= 2) return true
		if (style.clip && style.clip !== 'auto') return true
		if (style.clipPath && style.clipPath !== 'none') return true
		return rect.right < 0 || rect.bottom + window.scrollY < 0
	}

	function ownText(element: Element) {
		let text = ''
		for (const node of element.childNodes) {
			if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? ''
		}
		return text.replace(/\s+/g, ' ').trim()
	}

	function cssPath(element: Element) {
		const parts: Array<string> = []
		let current: Element | null = element
		while (current && current !== document.body && parts.length < 6) {
			const tag = current.tagName.toLowerCase()
			const testId = current.getAttribute('data-testid')
			if (current.id && !/\d{4,}|^_r|^:r/.test(current.id)) {
				parts.unshift(`${tag}#${CSS.escape(current.id)}`)
				break
			}
			if (testId) {
				parts.unshift(`${tag}[data-testid="${testId}"]`)
				break
			}
			let part = tag
			if (current.hasAttribute('data-account-section'))
				part += '[data-account-section]'
			const parent: Element | null = current.parentElement
			if (parent) {
				const same = [...parent.children].filter(
					(child) => child.tagName === current!.tagName,
				)
				if (same.length > 1)
					part += `:nth-of-type(${same.indexOf(current) + 1})`
			}
			parts.unshift(part)
			if (tag === 'main') break
			current = parent
		}
		return parts.join(' > ')
	}

	function label(element: Element) {
		const text =
			element.getAttribute('aria-label') ??
			(element as HTMLElement).innerText ??
			element.textContent ??
			''
		return text.replace(/\s+/g, ' ').trim().slice(0, 80)
	}

	function add(
		check: AuditCheck,
		element: Element,
		details: string,
		rect?: Box,
	) {
		const selector =
			check === 'horizontal-overflow' && element === doc
				? 'html'
				: cssPath(element)
		const key = `${check} ${selector}`
		if (flagged.has(key)) return
		const count = perCheck.get(check) ?? 0
		if (count >= config.maxFindingsPerCheck) return
		perCheck.set(check, count + 1)
		flagged.add(key)
		findings.push({
			check,
			selector,
			text: label(element),
			details,
			rect: rect ?? toBox(element.getBoundingClientRect()),
		})
	}

	const all = [...document.body.querySelectorAll('*')].filter(
		(element) =>
			!['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(element.tagName),
	)
	const visible = all.filter(isVisible)
	const visibleSet = new Set(visible)

	// overlap: sibling interactive or text-bearing elements whose boxes cross.
	const groups = new Map<Element, Array<Element>>()
	for (const element of visible) {
		if (!element.matches(config.interactiveSelector) && !ownText(element))
			continue
		if (getComputedStyle(element).position === 'fixed') continue
		const parent = element.parentElement
		if (!parent) continue
		const list = groups.get(parent) ?? []
		list.push(element)
		groups.set(parent, list)
	}
	// An absolutely positioned control over a field is an input adornment.
	function isAdornment(a: Element, b: Element) {
		const field = 'input, textarea, select'
		const absolute = (element: Element) =>
			getComputedStyle(element).position === 'absolute'
		return (
			(absolute(a) && b.matches(field)) || (absolute(b) && a.matches(field))
		)
	}
	for (const siblings of groups.values()) {
		if (siblings.length < 2 || siblings.length > 80) continue
		for (let i = 0; i < siblings.length; i += 1) {
			const aRects = [...siblings[i]!.getClientRects()].map(toBox)
			for (let j = i + 1; j < siblings.length; j += 1) {
				if (isAdornment(siblings[i]!, siblings[j]!)) continue
				const bRects = [...siblings[j]!.getClientRects()].map(toBox)
				const hit = aRects.some((a) =>
					bRects.some((b) => boxesOverlap(a, b, config.overlapTolerancePx)),
				)
				if (hit) {
					add(
						'overlap',
						siblings[j]!,
						`overlaps sibling ${cssPath(siblings[i]!)} ("${label(siblings[i]!).slice(0, 40)}")`,
					)
				}
			}
		}
	}

	// zero-gap: stacked visible siblings inside card-like containers that touch.
	function flowChildren(container: Element) {
		return [...container.children].filter((child) => {
			if (!visibleSet.has(child)) return false
			const style = getComputedStyle(child)
			if (style.position === 'absolute' || style.position === 'fixed')
				return false
			return child.getBoundingClientRect().height >= 1
		})
	}
	function checkGaps(container: Element, depth: number) {
		if (depth > config.zeroGapDepth || container.matches(config.joinedSelector))
			return
		const children = flowChildren(container)
		for (let i = 1; i < children.length; i += 1) {
			const previous = children[i - 1]!
			const next = children[i]!
			if (
				previous.matches(config.joinedSelector) ||
				next.matches(config.joinedSelector)
			)
				continue
			const a = toBox(previous.getBoundingClientRect())
			const b = toBox(next.getBoundingClientRect())
			if (b.y < a.y + a.height / 2) continue
			// Padding and borders on the touching edges are visible space.
			const edgeSpace =
				parseFloat(getComputedStyle(previous).paddingBottom) +
				parseFloat(getComputedStyle(previous).borderBottomWidth) +
				parseFloat(getComputedStyle(next).paddingTop) +
				parseFloat(getComputedStyle(next).borderTopWidth)
			if (edgeSpace >= config.zeroGapPx) continue
			if (boxesTouchVertically(a, b, config.zeroGapPx)) {
				add(
					'zero-gap',
					next,
					`touches ${cssPath(previous)} with ${(b.y - (a.y + a.height)).toFixed(1)}px gap`,
				)
			}
		}
		for (const child of children) checkGaps(child, depth + 1)
	}
	const cards = visible.filter((element) =>
		element.matches(config.cardSelector),
	)
	for (const card of cards) checkGaps(card, 1)

	// horizontal-overflow: page, cards, and outermost elements past the viewport.
	const pageOverflow = overflowsBy(doc.scrollWidth, doc.clientWidth)
	if (pageOverflow > config.overflowTolerancePx) {
		add(
			'horizontal-overflow',
			doc,
			`page scrollWidth exceeds clientWidth by ${pageOverflow}px`,
			{
				x: doc.clientWidth,
				y: window.scrollY,
				width: pageOverflow,
				height: window.innerHeight,
			},
		)
	}
	function inScroller(element: Element) {
		for (let node = element.parentElement; node; node = node.parentElement) {
			const overflowX = getComputedStyle(node).overflowX
			if (
				overflowX === 'auto' ||
				overflowX === 'scroll' ||
				overflowX === 'hidden' ||
				overflowX === 'clip'
			)
				return true
		}
		return false
	}
	// scrollWidth also counts ::before/::after decoration; only real elements
	// spilling past the card edges are content overflow.
	function elementsOverflow(card: Element) {
		const box = card.getBoundingClientRect()
		const tolerance = config.overflowTolerancePx
		for (const element of card.querySelectorAll('*')) {
			if (!visibleSet.has(element)) continue
			const rect = element.getBoundingClientRect()
			if (rect.right > box.right + tolerance) return true
			if (rect.left < box.left - tolerance) return true
		}
		return false
	}
	for (const card of cards) {
		const overflowX = getComputedStyle(card).overflowX
		// Scrollers scroll on purpose; hidden or clip cards crop decoration.
		if (overflowX !== 'visible') continue
		const by = overflowsBy(card.scrollWidth, card.clientWidth)
		if (by > config.overflowTolerancePx && elementsOverflow(card)) {
			add(
				'horizontal-overflow',
				card,
				`card content is ${by}px wider than the card`,
			)
		}
	}
	const overflowing = new Set<Element>()
	for (const element of visible) {
		const rect = element.getBoundingClientRect()
		if (rect.right <= viewportWidth + config.overflowTolerancePx) continue
		if (inScroller(element)) continue
		overflowing.add(element)
		if (element.parentElement && overflowing.has(element.parentElement))
			continue
		add(
			'horizontal-overflow',
			element,
			`extends ${Math.round(rect.right - viewportWidth)}px past the viewport`,
		)
	}

	// clipped-text: text cut by its own box without an ellipsis or line clamp.
	for (const element of visible) {
		if (!ownText(element)) continue
		const style = getComputedStyle(element)
		const clipsX = style.overflowX === 'hidden' || style.overflowX === 'clip'
		const clipsY = style.overflowY === 'hidden' || style.overflowY === 'clip'
		const lineClamp = style.getPropertyValue('-webkit-line-clamp')
		if (
			clipsX &&
			style.textOverflow !== 'ellipsis' &&
			overflowsBy(element.scrollWidth, element.clientWidth) >
				config.overflowTolerancePx
		) {
			add(
				'clipped-text',
				element,
				'text overflows horizontally with no ellipsis',
			)
		} else if (
			clipsY &&
			(!lineClamp || lineClamp === 'none') &&
			overflowsBy(element.scrollHeight, element.clientHeight) >
				config.overflowTolerancePx
		) {
			add(
				'clipped-text',
				element,
				'text overflows vertically with no line clamp',
			)
		}
	}

	// raw-button: buttons that skip the shared Button.
	for (const element of visible) {
		if (!element.matches(config.rawButtonSelector)) continue
		if (element.closest(config.rawButtonAllowlist)) continue
		add('raw-button', element, 'button does not use the shared Button')
	}

	// unbounded: tall pages, long lists, long text runs with no search or paging.
	// A list counts as bounded when a card around it (or the page, for a tall
	// page) holds a search field or paging control.
	const pagingPattern = new RegExp(config.pagingTextPattern, 'i')
	function hasSearchOrPaging(scope: Element) {
		if (scope.querySelector(config.searchSelector)) return true
		if (scope.querySelector(config.pagingSelector)) return true
		return [...scope.querySelectorAll('button, a')].some((element) =>
			pagingPattern.test((element.textContent ?? '').trim()),
		)
	}
	const scrollHeight = doc.scrollHeight
	if (
		scrollHeight > window.innerHeight * config.tallPageViewports &&
		!hasSearchOrPaging(document.body)
	) {
		const main = document.querySelector('main') ?? document.body
		add(
			'unbounded',
			main,
			`page is ${Math.round(scrollHeight / window.innerHeight)} viewports tall with no search or paging`,
			{
				x: 0,
				y: 0,
				width: viewportWidth,
				height: Math.min(scrollHeight, window.innerHeight),
			},
		)
	}
	for (const element of visible) {
		const rows = flowChildren(element)
		if (rows.length < config.maxListRows) continue
		const sameTag = rows.filter(
			(row) => row.tagName === rows[0]?.tagName,
		).length
		if (!element.matches(config.listSelector) && sameTag < config.maxListRows)
			continue
		let bounded = false
		for (
			let node = element.parentElement;
			node && node !== document.body;
			node = node.parentElement
		) {
			if (node.matches(config.cardSelector) && hasSearchOrPaging(node)) {
				bounded = true
				break
			}
		}
		if (bounded) continue
		add(
			'unbounded',
			element,
			`${rows.length} rows with no search or paging in its card`,
		)
	}
	for (const element of visible) {
		const text = ownText(element)
		if (text.length > config.maxTextChars) {
			add('unbounded', element, `single text run of ${text.length} characters`)
		}
	}

	// small-target: focusable controls under the minimum size, unless a
	// minimum-size box centered on them stays clear of other targets.
	const targets = visible
		.filter((element) => element.matches(config.interactiveSelector))
		.filter((element) => !(element as HTMLButtonElement).disabled)
		.map((element) => {
			const labelRect = element.closest('label')?.getBoundingClientRect()
			const rect = element.getBoundingClientRect()
			return {
				element,
				box: toBox(labelRect && labelRect.width > 2 ? labelRect : rect),
			}
		})
	for (const target of targets) {
		const { element, box } = target
		if (!isUndersizedTarget(box, config.minTargetPx)) continue
		const style = getComputedStyle(element)
		if (
			element.tagName === 'A' &&
			style.display === 'inline' &&
			element.parentElement &&
			ownText(element.parentElement)
		)
			continue
		const zone = expandToMinimum(box, config.minTargetPx)
		const crowded = targets.some(
			(other) =>
				other !== target &&
				!other.element.contains(element) &&
				!element.contains(other.element) &&
				boxesOverlap(zone, other.box, 0),
		)
		if (crowded) {
			add(
				'small-target',
				element,
				`${Math.round(box.width)}x${Math.round(box.height)}px target with a neighbor inside ${config.minTargetPx}px`,
			)
		}
	}

	return { findings, scrollHeight, viewportHeight: window.innerHeight }
}

/** Script for `page.evaluate`: geometry helpers plus the page checks. */
export function pageAuditScript(config: AuditConfig) {
	const helpers = [
		boxesOverlap,
		boxesTouchVertically,
		expandToMinimum,
		isUndersizedTarget,
		overflowsBy,
		sharesColumn,
	]
		.map((fn) => fn.toString())
		.join('\n')
	return `(() => {\n${helpers}\nreturn (${collectPageFindings.toString()})(${JSON.stringify(config)})\n})()`
}
