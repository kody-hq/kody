import { spacing } from '#universal/styles/tokens.ts'
import { overlayPositionerCss } from '../components/overlay-styles.ts'
import { placePageCaretLabel } from './workspace-page-caret-placement.ts'
import { workspaceProse } from './workspace-prose.ts'

export function mountPageCaretLabels(
	editor: HTMLElement,
	labels: WeakMap<HTMLElement, HTMLElement>,
) {
	const doc = editor.ownerDocument
	const win = doc.defaultView!
	const viewport = win.visualViewport
	const layer = doc.createElement('div')
	layer.setAttribute('aria-hidden', 'true')
	Object.assign(layer.style, {
		position: 'fixed',
		pointerEvents: 'none',
		zIndex: String(overlayPositionerCss.zIndex + 1),
	})
	doc.body.append(layer)

	const tracked = new Map<HTMLElement, boolean>()
	const visibleRects = new Map<HTMLElement, DOMRect>()
	let frame: number | undefined
	const intersection = new win.IntersectionObserver(
		(entries) => {
			for (const { target, isIntersecting, intersectionRect } of entries) {
				const caret = target as HTMLElement
				if (tracked.has(caret))
					tracked.set(
						caret,
						isIntersecting &&
							intersectionRect.width > 0 &&
							intersectionRect.height > 0,
					)
			}
			update()
		},
		{ threshold: [0, 0.001] },
	)
	const resize = new win.ResizeObserver(update)
	resize.observe(editor)
	win.addEventListener('scroll', update, true)
	win.addEventListener('resize', update)
	viewport?.addEventListener('scroll', update)
	viewport?.addEventListener('resize', update)
	update()

	function update() {
		if (frame !== undefined) win.cancelAnimationFrame(frame)
		frame = win.requestAnimationFrame(render)
	}

	function followLayout() {
		for (const [caret, previous] of visibleRects) {
			const rect = caret.getBoundingClientRect()
			if (
				rect.left !== previous.left ||
				rect.top !== previous.top ||
				rect.bottom !== previous.bottom ||
				rect.right !== previous.right
			) {
				render()
				return
			}
		}
		frame = win.requestAnimationFrame(followLayout)
	}

	function render() {
		frame = undefined
		visibleRects.clear()
		const carets = Array.from(
			editor.querySelectorAll<HTMLElement>('.collaboration-carets__caret'),
		).filter((caret) => labels.has(caret))
		const current = new Set(carets)
		for (const caret of tracked.keys()) {
			if (current.has(caret)) continue
			intersection.unobserve(caret)
			labels.get(caret)?.remove()
			tracked.delete(caret)
		}
		if (!carets.length) return
		const { clientWidth, clientHeight } = doc.documentElement
		const width = Math.min(viewport?.width ?? clientWidth, clientWidth)
		const height = Math.min(viewport?.height ?? clientHeight, clientHeight)
		const left = viewport?.offsetLeft ?? 0
		const top = viewport?.offsetTop ?? 0
		Object.assign(layer.style, {
			left: `${left}px`,
			top: `${top}px`,
			width: `${width}px`,
			height: `${height}px`,
		})
		const visible = []
		for (const caret of carets) {
			const label = labels.get(caret)!
			if (!tracked.has(caret)) {
				tracked.set(caret, false)
				intersection.observe(caret)
				Object.assign(label.style, {
					position: 'absolute',
					boxSizing: 'border-box',
					width: 'max-content',
					maxWidth: '100%',
					overflowWrap: 'anywhere',
					padding: `1px ${spacing.xs}`,
					borderRadius: '3px 3px 3px 0',
					fontSize: '11px',
					lineHeight: String(workspaceProse.body.lineHeight),
					color: '#fff',
					visibility: 'hidden',
				})
				layer.append(label)
			}
			const rect = caret.getBoundingClientRect()
			if (
				tracked.get(caret) &&
				rect.right > left &&
				rect.left < left + width &&
				rect.bottom > top &&
				rect.top < top + height
			) {
				visibleRects.set(caret, rect)
				visible.push({
					label,
					caret: {
						left: rect.left - left,
						top: rect.top - top,
						bottom: rect.bottom - top,
					},
					size: label.getBoundingClientRect(),
				})
			} else {
				label.style.visibility = 'hidden'
			}
		}
		const placed = []
		for (const { label, caret, size } of visible) {
			const rect = placePageCaretLabel(caret, size, { width, height }, placed)
			Object.assign(label.style, {
				left: `${rect.left}px`,
				top: `${rect.top}px`,
				visibility: 'visible',
			})
			placed.push(rect)
		}
		if (visibleRects.size) frame = win.requestAnimationFrame(followLayout)
	}

	return {
		update,
		destroy() {
			if (frame !== undefined) win.cancelAnimationFrame(frame)
			intersection.disconnect()
			resize.disconnect()
			win.removeEventListener('scroll', update, true)
			win.removeEventListener('resize', update)
			viewport?.removeEventListener('scroll', update)
			viewport?.removeEventListener('resize', update)
			layer.remove()
		},
	}
}
