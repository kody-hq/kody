import { css } from '@tokenami/css'
import { useLayoutMeasure } from '../../lib/primitives.ts'
import { useCallback, useRef } from 'react'
import { colors } from '#universal/styles/tokens.ts'
import { htmlPreviewPath } from '#universal/html-preview.ts'
export function HtmlPreview({
	content,
	orgSlug,
	inline,
	fill,
	backdrop = 'white',
	title = 'HTML preview',
	timelineTime,
	viewport,
}: {
	content: string
	orgSlug: string
	inline: boolean
	fill: boolean
	backdrop?: string
	title?: string
	timelineTime?: number
	viewport?: { width: number; height: number }
}) {
	const frame = useRef<HTMLIFrameElement>(null)
	const timeline = timelineTime !== undefined
	const sendContent = () =>
		frame.current?.contentWindow?.postMessage(
			{ type: 'kody-html-preview', content, timeline, viewport },
			'*',
		)
	const sendTime = () => {
		if (timelineTime !== undefined)
			frame.current?.contentWindow?.postMessage(
				{ type: 'kody-timeline-seek', time: timelineTime },
				'*',
			)
	}
	const frameRef = useCallback(
		(node: HTMLIFrameElement | null) => {
			frame.current = node
			node?.contentWindow?.postMessage(
				{ type: 'kody-html-preview', content, timeline, viewport },
				'*',
			)
		},
		[content, timeline, viewport],
	)
	useLayoutMeasure(sendTime, [timelineTime])

	return (
		<>
			<iframe
				ref={frameRef}
				src={htmlPreviewPath(orgSlug)}
				onLoad={() => {
					sendContent()
					sendTime()
				}}
				title={title}
				sandbox="allow-scripts"
				referrerPolicy="no-referrer"
				{...css({
					'--width': '100%',
					'--display': 'block',
					'--min-height': fill ? '0' : inline ? '230px' : '55vh',
					'--flex': fill ? 1 : undefined,
					'--height': fill ? '100%' : undefined,
					'--box-sizing': 'border-box',
					'--border': fill ? '0' : `1px solid ${colors.border}`,
					'--border-radius': fill ? '0' : '8px',
					'--background': backdrop,
				})}
			/>
		</>
	)
}
