/** @jsxImportSource @emotion/react */
import { useLayoutMeasure } from '../lib/primitives.ts'
import type { CSSObject } from '@emotion/react'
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
	textCss: CSSObject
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
			css={{
				position: 'relative',
				overflow: 'hidden',
				pointerEvents: 'none',
				visibility: editing ? 'hidden' : undefined,
			}}
			style={{ width, height: Math.min(360, Math.max(28, height)) }}
		>
			<span
				ref={content}
				css={{
					...textCss,
					position: 'absolute',
					left: '50%',
					top: '50%',
					width: 'max-content',
					whiteSpace: 'pre',
					writingMode: rotation === 'stacked' ? 'vertical-rl' : undefined,
					textOrientation: rotation === 'stacked' ? 'upright' : undefined,
					transform:
						'translate(-50%, -50%)' +
						(typeof rotation === 'number'
							? ' rotate(' + -rotation + 'deg)'
							: ''),
				}}
			>
				{text}
			</span>
		</div>
	)
}
