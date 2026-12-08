/** @jsxImportSource @emotion/react */
import { useRef, useLayoutEffect } from 'react'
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
	useLayoutEffect(sendContent, [
		content,
		timeline,
		viewport?.width,
		viewport?.height,
	])
	useLayoutEffect(sendTime, [timelineTime])

	return (
		<>
			<iframe
				ref={frame}
				src={htmlPreviewPath(orgSlug)}
				onLoad={() => {
					sendContent()
					sendTime()
				}}
				title={title}
				sandbox="allow-scripts"
				referrerPolicy="no-referrer"
				css={{
					width: '100%',
					display: 'block',
					minHeight: fill ? 0 : inline ? 230 : '55vh',
					flex: fill ? 1 : undefined,
					height: fill ? '100%' : undefined,
					boxSizing: 'border-box',
					border: fill ? 0 : `1px solid ${colors.border}`,
					borderRadius: fill ? 0 : 8,
					background: backdrop,
				}}
			/>
		</>
	)
}
