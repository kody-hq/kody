/** @jsxImportSource @emotion/react */
import { useLayoutMeasure, useResourceLifetime } from '../../lib/primitives.ts'
import { useCallback, useRef } from 'react'
import { colors } from '#universal/styles/tokens.ts'
import { htmlPreviewPath } from '#universal/html-preview.ts'

export type HtmlPreviewAssetResolver = (
	relativePath: string,
) => Promise<{ bytes: ArrayBuffer; mediaType: string } | null>

export async function readHtmlPreviewAsset(
	url: string,
	credentials: 'same-origin' | 'omit',
) {
	const response = await fetch(url, { credentials, redirect: 'error' })
	if (!response.ok || response.headers.get('X-Kody-File-Asset') !== '1')
		return null
	return {
		bytes: await response.arrayBuffer(),
		mediaType:
			response.headers.get('Content-Type') ?? 'application/octet-stream',
	}
}

export function HtmlPreview({
	content,
	orgSlug,
	inline,
	fill,
	backdrop = 'white',
	title = 'HTML preview',
	timelineTime,
	viewport,
	resolveAsset,
}: {
	content: string
	orgSlug: string
	inline: boolean
	fill: boolean
	backdrop?: string
	title?: string
	timelineTime?: number
	viewport?: { width: number; height: number }
	resolveAsset?: HtmlPreviewAssetResolver
}) {
	const frame = useRef<HTMLIFrameElement>(null)
	const timeline = timelineTime !== undefined
	const hasAssets = Boolean(resolveAsset)
	const sendContent = () =>
		frame.current?.contentWindow?.postMessage(
			{ type: 'kody-html-preview', content, timeline, viewport, hasAssets },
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
				{ type: 'kody-html-preview', content, timeline, viewport, hasAssets },
				'*',
			)
		},
		[content, timeline, viewport, hasAssets],
	)
	useLayoutMeasure(sendTime, [timelineTime])
	useResourceLifetime(() => {
		if (!resolveAsset) return () => {}
		async function onMessage(event: MessageEvent) {
			const source = frame.current?.contentWindow
			const data = event.data
			if (
				!resolveAsset ||
				!source ||
				event.source !== source ||
				event.origin !== 'null' ||
				data?.type !== 'kody-preview-asset' ||
				!Number.isSafeInteger(data.id) ||
				typeof data.path !== 'string'
			)
				return
			const asset = await resolveAsset(data.path).catch(() => null)
			if (frame.current?.contentWindow !== source) return
			source.postMessage(
				{
					type: 'kody-preview-asset-response',
					id: data.id,
					ok: !!asset,
					...asset,
				},
				'*',
				asset ? [asset.bytes] : [],
			)
		}
		window.addEventListener('message', onMessage)
		return () => window.removeEventListener('message', onMessage)
	}, [resolveAsset])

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
