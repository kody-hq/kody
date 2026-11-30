/** @jsxImportSource @emotion/react */
import { useCallback, useRef } from 'react'
import { colors } from '#universal/styles/tokens.ts'

/**
 * A vertical splitter that resizes the panel before it: pointer drag with
 * capture (mouse, pen, touch), 16px arrow steps, Home and End, and a
 * double-click reset. `onDrag` previews a width while dragging (null when the
 * drag ends) and `onResize` commits one.
 */
export function ResizeSeparator({
	label,
	value,
	min,
	max,
	reset,
	onDrag,
	onResize,
	className,
}: {
	label: string
	value: number
	min: number
	max: number
	reset: number
	onDrag: (width: number | null) => void
	onResize: (width: number) => void
	className?: string
}) {
	const drag = useRef<{
		id: number
		x: number
		start: number
		width: number
	} | null>(null)
	const clamp = (width: number) => Math.max(min, Math.min(max, width))
	const end = () => {
		drag.current = null
		onDrag(null)
	}
	const unmount = useCallback(
		() => () => {
			if (drag.current) onDrag(null)
		},
		[onDrag],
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
			onDoubleClick={() => onResize(clamp(reset))}
			onKeyDown={(event) => {
				const next =
					event.key === 'ArrowLeft'
						? value - 16
						: event.key === 'ArrowRight'
							? value + 16
							: event.key === 'Home'
								? min
								: event.key === 'End'
									? max
									: null
				if (next !== null) {
					event.preventDefault()
					onResize(clamp(next))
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
				}
				onDrag(value)
			}}
			onPointerMove={(event) => {
				if (drag.current?.id !== event.pointerId) return
				const width = clamp(drag.current.start + event.clientX - drag.current.x)
				drag.current.width = width
				onDrag(width)
			}}
			onPointerUp={(event) => {
				if (drag.current?.id !== event.pointerId) return
				onResize(drag.current.width)
				end()
				if (event.currentTarget.hasPointerCapture(event.pointerId))
					event.currentTarget.releasePointerCapture(event.pointerId)
			}}
			onPointerCancel={end}
			onLostPointerCapture={end}
		/>
	)
}
