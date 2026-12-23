/** @jsxImportSource @emotion/react */
import { useCallback, useRef } from 'react'
import { colors } from '#universal/styles/tokens.ts'

/**
 * A vertical splitter that resizes the adjacent panel: pointer drag with
 * capture (mouse, pen, touch), 16px arrow steps, Home and End, and a
 * double-click to reset. Return a width or restore automatic sizing directly.
 * `onDrag` previews a width while dragging (null when the drag ends) and `onResize` commits one. `all`
 * is true while Option (Alt) is held, which column browsers use to resize
 * every column at once.
 */
export function ResizeSeparator({
	label,
	value,
	min,
	max,
	reset,
	side = 'left',
	onDrag,
	onResize,
	className,
}: {
	label: string
	value: number
	min: number
	max: number
	reset: () => number | void
	side?: 'left' | 'right'
	onDrag: (width: number | null, all: boolean) => void
	onResize: (width: number, all: boolean) => void
	className?: string
}) {
	const direction = side === 'right' ? -1 : 1
	const drag = useRef<{
		id: number
		x: number
		start: number
		width: number
		all: boolean
		moved: boolean
		onDrag: typeof onDrag
	} | null>(null)
	const clamp = (width: number) => Math.max(min, Math.min(max, width))
	const end = () => {
		drag.current = null
		onDrag(null, false)
	}
	const unmount = useCallback(
		() => () => {
			drag.current?.onDrag(null, false)
		},
		[],
	)
	return (
		<div
			ref={unmount}
			role="separator"
			aria-label={label}
			aria-orientation="vertical"
			aria-valuemin={min}
			aria-valuemax={max}
			aria-valuenow={value}
			tabIndex={0}
			className={className}
			css={{
				cursor: 'col-resize',
				touchAction: 'none',
				'&:hover, &:focus-visible, &:active': {
					background: `color-mix(in srgb, ${colors.text} 20%, transparent)`,
				},
			}}
			onDoubleClick={() => {
				const width = reset()
				if (typeof width === 'number') onResize(clamp(width), false)
			}}
			onKeyDown={(event) => {
				const next =
					event.key === 'ArrowLeft'
						? value - 16 * direction
						: event.key === 'ArrowRight'
							? value + 16 * direction
							: event.key === 'Home'
								? min
								: event.key === 'End'
									? max
									: null
				if (next !== null) {
					event.preventDefault()
					onResize(clamp(next), event.altKey)
				}
			}}
			onPointerDown={(event) => {
				if (event.button !== 0) return
				event.preventDefault()
				event.currentTarget.focus({ preventScroll: true })
				event.currentTarget.setPointerCapture(event.pointerId)
				drag.current = {
					id: event.pointerId,
					x: event.clientX,
					start: value,
					width: value,
					all: event.altKey,
					moved: false,
					onDrag,
				}
				onDrag(value, event.altKey)
			}}
			onPointerMove={(event) => {
				if (drag.current?.id !== event.pointerId) return
				const width = clamp(
					drag.current.start + direction * (event.clientX - drag.current.x),
				)
				drag.current.width = width
				drag.current.all = event.altKey
				drag.current.moved ||= event.clientX !== drag.current.x
				drag.current.onDrag = onDrag
				onDrag(width, event.altKey)
			}}
			onPointerUp={(event) => {
				if (drag.current?.id !== event.pointerId) return
				// A click (or Option-click) is not a resize.
				if (drag.current.moved) onResize(drag.current.width, event.altKey)
				end()
				if (event.currentTarget.hasPointerCapture(event.pointerId))
					event.currentTarget.releasePointerCapture(event.pointerId)
			}}
			onPointerCancel={end}
			onLostPointerCapture={end}
		/>
	)
}
