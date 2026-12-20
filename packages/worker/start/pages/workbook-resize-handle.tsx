import { css } from '@tokenami/css'
import { useRef } from 'react'
import {
	workbookColumnWidth,
	workbookRowHeight,
} from '#universal/workspace-workbook.ts'
import { colors } from '#universal/styles/tokens.ts'

export function WorkbookResizeHandle(props: {
	axis: 'row' | 'column'
	label: string
	size: number
	onPreview: (size: number | undefined) => void
	onResize: (size: number | null) => void
	onAutoFit?: () => void
}) {
	const column = props.axis === 'column'
	const limits = column ? workbookColumnWidth : workbookRowHeight
	const coordinate = (event: { clientX: number; clientY: number }) =>
		column ? event.clientX : event.clientY
	const boundedSize = (size: number) =>
		Math.max(limits.min, Math.min(limits.max, Math.round(size)))

	const drag = useRef<
		| { start: number; startSize: number; size: number; direction: number }
		| undefined
	>(undefined)
	return (
		<div
			role="separator"
			aria-label={'Resize ' + props.axis + ' ' + props.label}
			aria-orientation={column ? 'vertical' : 'horizontal'}
			aria-valuemin={limits.min}
			aria-valuemax={limits.max}
			aria-valuenow={props.size}
			tabIndex={0}
			aria-keyshortcuts={props.onAutoFit ? 'Enter Delete' : 'Delete'}
			onDoubleClick={props.onAutoFit}
			{...css(
				{ '--position': 'absolute' },
				column
					? {
							'--inset-block': '0',
							'--inset-inline-end': '0',
							'--width': '8px',
							'--cursor': 'col-resize',
						}
					: {
							'--inset-inline': '0',
							'--bottom': '0',
							'--height': '7px',
							'--cursor': 'row-resize',
						},
				{
					'--touch-action': 'none',
					'--{&:hover,&:focus-visible}_background': colors.primarySoftest,
				},
			)}
			onPointerDown={(event) => {
				if (event.button !== 0 || !event.isPrimary) return
				const direction =
					column && getComputedStyle(event.currentTarget).direction === 'rtl'
						? -1
						: 1
				drag.current = {
					start: coordinate(event),
					startSize: props.size,
					size: props.size,
					direction,
				}
				event.currentTarget.setPointerCapture(event.pointerId)
			}}
			onPointerMove={(event) => {
				const active = drag.current
				if (!active || !event.isPrimary) return
				active.size = boundedSize(
					active.startSize +
						(coordinate(event) - active.start) * active.direction,
				)
				props.onPreview(active.size)
			}}
			onPointerUp={(event) => {
				if (!event.isPrimary) return
				const active = drag.current
				drag.current = undefined
				props.onPreview(undefined)
				if (active && active.size !== active.startSize)
					props.onResize(active.size)
			}}
			onLostPointerCapture={() => {
				drag.current = undefined
				props.onPreview(undefined)
			}}
			onKeyDown={(event) => {
				if (event.key === 'Enter' && props.onAutoFit) {
					event.preventDefault()
					props.onAutoFit()
					return
				}
				const rtl =
					column && getComputedStyle(event.currentTarget).direction === 'rtl'
				const step = rtl ? -8 : 8
				const sizes: Record<string, number | null> = {
					[column ? 'ArrowLeft' : 'ArrowUp']: props.size - step,
					[column ? 'ArrowRight' : 'ArrowDown']: props.size + step,
					Home: limits.min,
					End: limits.max,
					Delete: null,
				}
				if (!Object.hasOwn(sizes, event.key)) return
				const size = sizes[event.key]
				if (size === undefined) return
				event.preventDefault()
				props.onResize(size === null ? null : boundedSize(size))
			}}
		/>
	)
}
