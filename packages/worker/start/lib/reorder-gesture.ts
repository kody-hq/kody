import {
	useRef,
	useState,
	type DragEvent,
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
} from 'react'
import { useExternalInstanceSync, useResourceLifetime } from './primitives.ts'

/** Mouse drags start after this much movement. */
const mouseDragDistance = 4
/** Touch drags start after a still hold this long; moving first scrolls. */
const touchHoldMs = 350
const touchSlop = 8

const itemSelector = ':scope > [data-reorder-item]'

type ReorderGesture = {
	pointerId: number
	key: string
	touch: boolean
	startX: number
	startY: number
	active: boolean
	timer: ReturnType<typeof setTimeout> | undefined
	element: HTMLElement
	list: HTMLElement
	stop: () => void
}

/**
 * The slot a pointer at `y` would drop into, counted in the current list:
 * before every item whose middle is below it.
 */
function slotAt(list: HTMLElement, y: number) {
	let slot = 0
	for (const item of list.querySelectorAll<HTMLElement>(itemSelector)) {
		const box = item.getBoundingClientRect()
		if (y > box.top + box.height / 2) slot++
	}
	return slot
}

function moveKey(keys: Array<string>, key: string, to: number) {
	const next = keys.filter((other) => other !== key)
	next.splice(Math.max(0, Math.min(to, next.length)), 0, key)
	return next
}

/**
 * A vertical list the person can drag into their own order with a mouse,
 * hold and drag on touch, or move with Alt+Up/Down. Pointer events rather
 * than native drag and drop, which links, touch screens and the desktop
 * app don't reliably fire.
 *
 * Each item renders an element with `data-reorder-item` and
 * `data-reorder-key`, all direct children of one list element, and spreads
 * `handleProps(key, index)` on the control inside it.
 */
export function useReorderGesture({
	keys,
	onReorder,
}: {
	keys: ReadonlyArray<string>
	onReorder: (keys: Array<string>) => void
}) {
	const [dragging, setDragging] = useState<string | null>(null)
	// The slot the dragged item would land in: before item `index`.
	const [slot, setSlot] = useState<number | null>(null)
	const gesture = useRef<ReorderGesture | null>(null)
	// Window listeners outlive the render that started the gesture.
	const latestReorder = useRef(onReorder)
	useExternalInstanceSync(() => {
		latestReorder.current = onReorder
	}, [onReorder])
	// A refresh can remove the list mid-gesture: drop it with the list.
	useResourceLifetime(
		() => () => {
			const current = gesture.current
			if (!current) return
			gesture.current = null
			clearTimeout(current.timer)
			current.stop()
			current.element.style.transform = ''
		},
		[],
	)
	const commit = (from: Array<string>, key: string, to: number) => {
		const next = moveKey(from, key, to)
		if (next.some((other, index) => other !== from[index]))
			latestReorder.current(next)
	}

	function end(drop: { y: number } | null) {
		const current = gesture.current
		if (!current) return
		gesture.current = null
		clearTimeout(current.timer)
		current.stop()
		current.element.style.transform = ''
		if (current.active) {
			// The pointer is released over a link; that click is the drop.
			const swallow = (event: globalThis.MouseEvent) => {
				event.preventDefault()
				event.stopPropagation()
			}
			window.addEventListener('click', swallow, { capture: true, once: true })
			setTimeout(() => window.removeEventListener('click', swallow, true), 0)
			if (drop) {
				// Read the list as it is now: a refresh may have changed it.
				const latest = Array.from(
					current.list.querySelectorAll<HTMLElement>(itemSelector),
					(item) => item.dataset.reorderKey ?? '',
				)
				const from = latest.indexOf(current.key)
				const to = slotAt(current.list, drop.y)
				if (from !== -1) commit(latest, current.key, to > from ? to - 1 : to)
			}
		}
		setDragging(null)
		setSlot(null)
	}

	function activate(current: ReorderGesture) {
		current.active = true
		setDragging(current.key)
		setSlot(slotAt(current.list, current.startY))
	}

	function start(event: PointerEvent<HTMLElement>, key: string) {
		if (event.button !== 0 || gesture.current) return
		const element = event.currentTarget.closest<HTMLElement>(
			'[data-reorder-item]',
		)
		const list = element?.parentElement
		if (!element || !list) return
		const touch = event.pointerType !== 'mouse'
		const move = (next: globalThis.PointerEvent) => {
			const current = gesture.current
			if (!current || next.pointerId !== current.pointerId) return
			const dx = next.clientX - current.startX
			const dy = next.clientY - current.startY
			if (!current.active) {
				const distance = Math.hypot(dx, dy)
				if (current.touch) {
					// Moving before the hold ends is a scroll.
					if (distance > touchSlop) end(null)
					return
				}
				if (distance < mouseDragDistance) return
				activate(current)
			}
			next.preventDefault()
			// Measure where it sits, as the drop does, not where it's drawn.
			current.element.style.transform = ''
			const slot = slotAt(current.list, next.clientY)
			current.element.style.transform = `translateY(${dy}px)`
			setSlot(slot)
		}
		const up = (next: globalThis.PointerEvent) => {
			if (next.pointerId === gesture.current?.pointerId)
				end({ y: next.clientY })
		}
		const cancel = (next: globalThis.PointerEvent) => {
			if (next.pointerId === gesture.current?.pointerId) end(null)
		}
		// Once a touch drag starts, keep the page from scrolling under it.
		const holdScroll = (next: TouchEvent) => {
			if (gesture.current?.active) next.preventDefault()
		}
		const escape = (next: globalThis.KeyboardEvent) => {
			if (next.key === 'Escape') end(null)
		}
		window.addEventListener('pointermove', move, { passive: false })
		window.addEventListener('pointerup', up)
		window.addEventListener('pointercancel', cancel)
		window.addEventListener('touchmove', holdScroll, { passive: false })
		window.addEventListener('keydown', escape)
		const current: ReorderGesture = {
			pointerId: event.pointerId,
			key,
			touch,
			startX: event.clientX,
			startY: event.clientY,
			active: false,
			timer: undefined,
			element,
			list,
			stop: () => {
				window.removeEventListener('pointermove', move)
				window.removeEventListener('pointerup', up)
				window.removeEventListener('pointercancel', cancel)
				window.removeEventListener('touchmove', holdScroll)
				window.removeEventListener('keydown', escape)
			},
		}
		if (touch)
			current.timer = setTimeout(() => {
				if (gesture.current === current) activate(current)
			}, touchHoldMs)
		gesture.current = current
	}

	return {
		dragging,
		/** `before` or `after` for the item the drop indicator sits on. */
		dropAt(key: string, index: number): 'before' | 'after' | undefined {
			if (dragging === null || dragging === key) return undefined
			if (slot === index) return 'before'
			if (slot === index + 1 && index === keys.length - 1) return 'after'
			return undefined
		},
		handleProps(key: string, index: number) {
			return {
				'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
				draggable: false,
				// An image inside the handle is natively draggable: its drag would
				// cancel the pointer gesture.
				onDragStart: (event: DragEvent<HTMLElement>) => event.preventDefault(),
				onPointerDown: (event: PointerEvent<HTMLElement>) => start(event, key),
				onContextMenu: (event: MouseEvent<HTMLElement>) => {
					// A touch hold reorders instead of opening the link menu.
					if (gesture.current?.touch) event.preventDefault()
				},
				onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
					if (
						!event.altKey ||
						event.shiftKey ||
						event.metaKey ||
						event.ctrlKey ||
						(event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
					)
						return
					event.preventDefault()
					const control = event.currentTarget
					commit([...keys], key, index + (event.key === 'ArrowUp' ? -1 : 1))
					// Moving a focused node in the DOM blurs it: keep the focus on it.
					requestAnimationFrame(() => {
						if (control.isConnected && document.activeElement !== control)
							control.focus()
					})
				},
			} as const
		},
	}
}
