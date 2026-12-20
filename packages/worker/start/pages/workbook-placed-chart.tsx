import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { useRef, useState, type PointerEvent } from 'react'
import { spacing, colors } from '#universal/styles/tokens.ts'
import {
	workbookChartSize,
	type WorkbookChart,
	type WorkspaceWorkbook,
} from '#universal/workspace-workbook.ts'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	WorkbookEmbeddedChart,
	workbookChartTitle,
} from './workbook-chart-view.tsx'

const arrowSteps = {
	ArrowUp: [0, -1],
	ArrowDown: [0, 1],
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
} as const

type Delta = { x: number; y: number }
type Size = { width: number; height: number }

function chartSize(width: number, height: number): Size {
	return {
		width: Math.round(
			Math.min(
				workbookChartSize.width.max,
				Math.max(workbookChartSize.width.min, width),
			),
		),
		height: Math.round(
			Math.min(
				workbookChartSize.height.max,
				Math.max(workbookChartSize.height.min, height),
			),
		),
	}
}

export function WorkbookPlacedChart({
	sheet,
	chart,
	display,
	cellNumber,
	onOpen,
	onMove,
	onResize,
}: {
	sheet: WorkspaceWorkbook['sheets'][number]
	chart: WorkbookChart
	display: (key: string) => string
	cellNumber: (key: string) => number | undefined
	onOpen: () => void
	onMove?: (target: { point: Delta } | { step: Delta }) => void
	onResize?: (size: Size) => void
}) {
	const title = workbookChartTitle(sheet, chart)
	const width = chart.placement?.width ?? workbookChartSize.width.default
	const height = chart.placement?.height ?? workbookChartSize.height.default
	const gesture = useRef<{
		origin: Delta
		size: Size
		kind: 'move' | 'resize'
	}>(null)
	const [preview, setPreview] = useState<{ delta: Delta; size?: Size }>()
	const size = preview?.size ?? { width, height }

	function begin(
		event: PointerEvent<HTMLButtonElement>,
		kind: 'move' | 'resize',
	) {
		if (event.button !== 0) return
		gesture.current = {
			origin: { x: event.clientX, y: event.clientY },
			size: { width, height },
			kind,
		}
		event.currentTarget.setPointerCapture(event.pointerId)
	}

	function update(event: PointerEvent<HTMLButtonElement>) {
		const drag = gesture.current
		if (!drag) return
		const delta = {
			x: event.clientX - drag.origin.x,
			y: event.clientY - drag.origin.y,
		}
		setPreview(
			drag.kind === 'resize'
				? {
						delta: { x: 0, y: 0 },
						size: chartSize(
							drag.size.width + delta.x,
							drag.size.height + delta.y,
						),
					}
				: { delta },
		)
	}

	function cancel() {
		gesture.current = null
		setPreview(undefined)
	}

	function finish(event: PointerEvent<HTMLButtonElement>) {
		const drag = gesture.current
		cancel()
		if (!drag) return
		const x = event.clientX - drag.origin.x
		const y = event.clientY - drag.origin.y
		if (Math.abs(x) + Math.abs(y) < 3) return
		if (drag.kind === 'move')
			onMove?.({ point: { x: event.clientX, y: event.clientY } })
		else onResize?.(chartSize(drag.size.width + x, drag.size.height + y))
	}

	const pointerHandlers = {
		onPointerMove: update,
		onPointerUp: finish,
		onLostPointerCapture: cancel,
		onPointerCancel: cancel,
	}

	return (
		<section
			aria-label={'On-sheet chart: ' + title}
			{...css(
				{
					'--position': 'absolute',
					'--inset-block-start': '3px',
					'--inset-inline-start': '3px',
					'--z-index': preview ? 7 : 4,
					'--box-sizing': 'border-box',
					'--padding': spacing.sm,
					'--border': `1px solid ${colors.border}`,
					'--border-radius': '8px',
					'--background': colors.surface,
					'--box-shadow': '0 2px 10px rgb(0 0 0 / 0.12)',
				},
				{
					'--width': `${size.width}px`,
					'--transform': preview
						? `translate(${preview.delta.x}px, ${preview.delta.y}px)`
						: undefined,
				},
			)}
		>
			<div
				{...css({
					'--display': 'flex',
					'--align-items': 'center',
					'--gap': spacing.xs,
					'--margin-bottom': spacing.xs,
				})}
			>
				{onMove && (
					<ControlTooltip
						trigger={
							<Button
								variant="ghost"
								type="button"
								id={'move-chart-' + chart.id}
								aria-label={'Move chart: ' + title}
								{...css({
									'--touch-action': 'none',
									'--cursor': 'grab',
								})}
								{...pointerHandlers}
								onPointerDown={(event) => begin(event, 'move')}
								onKeyDown={(event) => {
									const step = arrowSteps[event.key as keyof typeof arrowSteps]
									if (!step) return
									event.preventDefault()
									onMove({ step: { x: step[0], y: step[1] } })
								}}
							>
								{renderIcon('dots-horizontal')}
							</Button>
						}
					>
						Drag or use arrow keys to move
					</ControlTooltip>
				)}
				<Button
					variant="ghost"
					type="button"
					aria-label={'Open ' + title}
					{...css({
						'--min-width': '0',
						'--overflow': 'hidden',
						'--text-overflow': 'ellipsis',
						'--white-space': 'nowrap',
					})}
					onClick={onOpen}
				>
					{title}
				</Button>
			</div>
			<WorkbookEmbeddedChart
				sheet={sheet}
				chart={chart}
				display={display}
				cellNumber={cellNumber}
				height={size.height}
			/>
			{onResize && (
				<ControlTooltip
					trigger={
						<Button
							variant="ghost"
							type="button"
							aria-label={'Resize chart: ' + title}
							{...css({
								'--position': 'absolute',
								'--inset-block-end': '0',
								'--inset-inline-end': '0',
								'--touch-action': 'none',
								'--cursor': 'nwse-resize',
							})}
							{...pointerHandlers}
							onPointerDown={(event) => begin(event, 'resize')}
							onKeyDown={(event) => {
								const step = arrowSteps[event.key as keyof typeof arrowSteps]
								if (!step) return
								event.preventDefault()
								const increment = event.shiftKey ? 48 : 16
								onResize(
									chartSize(
										width + step[0] * increment,
										height + step[1] * increment,
									),
								)
							}}
						>
							<span
								{...css({
									'--display': 'flex',
									'--transform': 'rotate(90deg)',
								})}
							>
								{renderIcon('arrow-up-right', { size: '13px' })}
							</span>
						</Button>
					}
				>
					Drag or use arrow keys to resize
				</ControlTooltip>
			)}
		</section>
	)
}
