/** @jsxImportSource @emotion/react */
import {
	useExternalInstanceSync,
	useLayoutMeasure,
	useResourceLifetime,
} from '../../lib/primitives.ts'
import { useCallback, useRef, useState } from 'react'
import { Button } from '../../components/button.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	htmlPreviewPath,
	parseExternalPreviewUrl,
} from '#universal/html-preview.ts'

export type HtmlPreviewAssetResolver = (
	relativePath: string,
) => Promise<{ bytes: ArrayBuffer; mediaType: string } | null>

const MAX_PREVIEW_ASSET_REQUESTS = 100
const MAX_CONCURRENT_PREVIEW_ASSET_READS = 16
const MAX_PREVIEW_ASSET_BYTES = 25 * 1024 * 1024

type HtmlPreviewAssetResult = Awaited<ReturnType<HtmlPreviewAssetResolver>>

export function createHtmlPreviewAssetBudget(initialContent: string) {
	let content = initialContent
	let requests = 0
	let inFlight = 0
	const queue: Array<{
		resolve: () => ReturnType<HtmlPreviewAssetResolver>
		finish: (asset: HtmlPreviewAssetResult) => void
	}> = []

	function cancelQueued() {
		for (const item of queue.splice(0)) item.finish(null)
	}

	function drain() {
		while (inFlight < MAX_CONCURRENT_PREVIEW_ASSET_READS && queue.length > 0) {
			const next = queue.shift()!
			void run(next.resolve).then(next.finish)
		}
	}

	async function run(resolve: () => ReturnType<HtmlPreviewAssetResolver>) {
		inFlight++
		try {
			return await resolve()
		} catch {
			return null
		} finally {
			inFlight--
			drain()
		}
	}

	return {
		setContent(nextContent: string) {
			if (nextContent === content) return
			content = nextContent
			requests = 0
			cancelQueued()
		},
		clear() {
			cancelQueued()
		},
		async read(resolve: () => ReturnType<HtmlPreviewAssetResolver>) {
			if (requests >= MAX_PREVIEW_ASSET_REQUESTS) return null
			requests++
			if (inFlight < MAX_CONCURRENT_PREVIEW_ASSET_READS) return run(resolve)
			return new Promise<HtmlPreviewAssetResult>((finish) => {
				queue.push({ resolve, finish })
			})
		},
	}
}

async function readPreviewAssetBytes(response: Response) {
	if (
		Number(response.headers.get('Content-Length')) > MAX_PREVIEW_ASSET_BYTES
	) {
		await response.body?.cancel().catch(() => {})
		return null
	}
	if (!response.body) return new ArrayBuffer(0)
	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let size = 0
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			size += value.byteLength
			if (size > MAX_PREVIEW_ASSET_BYTES) {
				await reader.cancel().catch(() => {})
				return null
			}
			chunks.push(value)
		}
	} finally {
		reader.releaseLock()
	}
	const bytes = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return bytes.buffer
}

export async function readHtmlPreviewAsset(
	url: string,
	credentials: 'same-origin' | 'omit',
) {
	const response = await fetch(url, { credentials, redirect: 'error' })
	if (!response.ok || response.headers.get('X-Kody-File-Asset') !== '1') {
		await response.body?.cancel().catch(() => {})
		return null
	}
	const bytes = await readPreviewAssetBytes(response)
	if (!bytes) return null
	return {
		bytes,
		mediaType:
			response.headers.get('Content-Type') ?? 'application/octet-stream',
	}
}

export function resolveHtmlPreviewExternalLinkRequest(
	rawUrl: unknown,
	{
		userActive = typeof navigator !== 'undefined' &&
			Boolean(navigator.userActivation?.isActive),
	}: {
		userActive?: boolean
	} = {},
) {
	if (!userActive || typeof rawUrl !== 'string') return null
	return parseExternalPreviewUrl(rawUrl)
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
	const [assetBudget] = useState(() => createHtmlPreviewAssetBudget(content))
	const [pendingExternalUrl, setPendingExternalUrl] = useState<{
		content: string
		url: string
	} | null>(null)
	const externalUrl =
		pendingExternalUrl?.content === content ? pendingExternalUrl.url : null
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
	useExternalInstanceSync(() => {
		assetBudget.setContent(content)
	}, [assetBudget, content])
	useResourceLifetime(() => () => assetBudget.clear(), [assetBudget])
	useResourceLifetime(() => {
		async function onMessage(event: MessageEvent) {
			const source = frame.current?.contentWindow
			const data = event.data
			if (!source || event.source !== source || event.origin !== 'null') return
			if (data?.type === 'kody-preview-open-link') {
				const url = resolveHtmlPreviewExternalLinkRequest(data.url)
				if (url) setPendingExternalUrl({ content, url })
				return
			}
			if (
				!resolveAsset ||
				data?.type !== 'kody-preview-asset' ||
				!Number.isSafeInteger(data.id) ||
				typeof data.path !== 'string'
			)
				return
			const asset = await assetBudget.read(() => resolveAsset(data.path))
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
	}, [assetBudget, content, resolveAsset])

	return (
		<div
			css={{
				display: 'flex',
				flexDirection: 'column',
				width: '100%',
				flex: fill ? 1 : undefined,
				minHeight: fill ? 0 : undefined,
				height: fill ? '100%' : undefined,
				gap: fill ? 0 : spacing.xs,
			}}
		>
			{externalUrl && (
				<div
					role="region"
					aria-label="External link confirmation"
					css={{
						display: 'flex',
						alignItems: 'center',
						gap: spacing.sm,
						padding: `${spacing.xs} ${spacing.sm}`,
						background: colors.surface,
						border: fill ? 0 : `1px solid ${colors.border}`,
						borderBottom: `1px solid ${colors.border}`,
						borderRadius: fill ? 0 : 8,
						fontSize: typography.fontSize.xs,
						flexShrink: 0,
					}}
				>
					<span
						css={{
							flex: 1,
							minWidth: 0,
							overflow: 'hidden',
							textOverflow: 'ellipsis',
							whiteSpace: 'nowrap',
							color: colors.textMuted,
						}}
						title={externalUrl}
					>
						Open external link:{' '}
						<strong css={{ color: colors.text, fontWeight: 500 }}>
							{externalUrl}
						</strong>
					</span>
					<Button
						href={externalUrl}
						reloadDocument
						target="_blank"
						rel="noopener noreferrer"
						variant="primary"
						size="xs"
						onClick={() => setPendingExternalUrl(null)}
					>
						Open in new tab
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						onClick={() => setPendingExternalUrl(null)}
					>
						Cancel
					</Button>
				</div>
			)}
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
		</div>
	)
}
