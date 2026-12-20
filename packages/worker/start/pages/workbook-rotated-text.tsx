import { css, type TokenamiProperties } from '@tokenami/css'
import { useLayoutMeasure } from '../lib/primitives.ts'

import { useRef, useState } from 'react'
import type { WorkbookTextRotation } from '#universal/workspace-workbook.ts'

export function WorkbookRotatedText({
	text,
	rotation,
	width,
	textCss,
	editing,
}: {
	text: string
	rotation: WorkbookTextRotation
	width: number | string
	textCss: TokenamiProperties
	editing: boolean
}) {
	const content = useRef<HTMLSpanElement>(null)
	const [height, setHeight] = useState(0)
	useLayoutMeasure(() => {
		const element = content.current
		if (!element) return
		const measure = () => {
			setHeight(Math.ceil(element.getBoundingClientRect().height) + 4)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(element)
		return () => observer.disconnect()
	}, [rotation, text])

	return (
		<div
			aria-hidden="true"
			data-workbook-rotated-text=""
			{...css(
				{
					'--position': 'relative',
					'--overflow': 'hidden',
					'--pointer-events': 'none',
					'--visibility': editing ? 'hidden' : undefined,
				},
				{
					'--width': typeof width === 'number' ? `${width}px` : width,
					'--height': `${Math.min(360, Math.max(28, height))}px`,
				},
			)}
		>
			<span
				ref={content}
				{...css(textCss, {
					'--position': 'absolute',
					'--left': '50%',
					'--top': '50%',
					'--width': 'max-content',
					'--white-space': 'pre',
					'--writing-mode': rotation === 'stacked' ? 'vertical-rl' : undefined,
					'--text-orientation': rotation === 'stacked' ? 'upright' : undefined,
					'--transform':
						'translate(-50%, -50%)' +
						(typeof rotation === 'number'
							? ' rotate(' + -rotation + 'deg)'
							: ''),
				})}
			>
				{text}
			</span>
		</div>
	)
}
