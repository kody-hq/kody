/** @jsxImportSource @emotion/react */
import {
	useExternalInstanceSync,
	useLayoutMeasure,
	useResourceLifetime,
} from '../../lib/primitives.ts'
import { useCallback, useContext, useMemo, useRef, useState } from 'react'
import { Button } from '../../components/button.tsx'
import { FileAnchorContext } from '../file-anchor-context.ts'
import { FileAnchorMarker } from '../file-anchor-markers.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	htmlPreviewPath,
	parseExternalPreviewUrl,
	parseHtmlPreviewPinPositions,
	parseHtmlPreviewSpotAnchor,
	type HtmlPreviewPinPosition,
	type HtmlPreviewSpotPick,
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

export function resolveHtmlPreviewSpotRequest(
	raw: unknown,
	{
		userActive = typeof navigator !== 'undefined' &&
			Boolean(navigator.userActivation?.isActive),
	}: {
		userActive?: boolean
	} = {},
): HtmlPreviewSpotPick | null {
	if (!userActive) return null
	return parseHtmlPreviewSpotAnchor(raw)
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
	const comments = useContext(FileAnchorContext)
	const frame = useRef<HTMLIFrameElement>(null)
	const [assetBudget] = useState(() => createHtmlPreviewAssetBudget(content))
	const [pendingExternalUrl, setPendingExternalUrl] = useState<{
		content: string
		url: string
	} | null>(null)
	const [pinMode, setPinMode] = useState(false)
	const [showMarkers, setShowMarkers] = useState(true)
	const [pinPositions, setPinPositions] = useState<
		Array<HtmlPreviewPinPosition>
	>([])
	const [contextSpot, setContextSpot] = useState<HtmlPreviewSpotPick | null>(
		null,
	)
	const externalUrl =
		pendingExternalUrl?.content === content ? pendingExternalUrl.url : null
	const timeline = timelineTime !== undefined
	const hasAssets = Boolean(resolveAsset)
	const spotCommentsEnabled = Boolean(comments) && !inline && !timeline
	const spotPins = useMemo(() => {
		if (!spotCommentsEnabled || !comments) return []
		const pins: Array<{
			id: string
			x: number
			y: number
			elementId?: string
			imagePath?: string
		}> = []
		for (const thread of comments.threads) {
			if (
				thread.anchor.kind !== 'image' ||
				thread.outdated ||
				(thread.resolvedAt && comments.activeId !== thread.id)
			)
				continue
			pins.push({
				id: thread.id,
				x: thread.anchor.x,
				y: thread.anchor.y,
				...(thread.anchor.elementId
					? { elementId: thread.anchor.elementId }
					: {}),
				...(thread.anchor.imagePath
					? { imagePath: thread.anchor.imagePath }
					: {}),
			})
		}
		return pins
	}, [comments, spotCommentsEnabled])
	const allowedPinIds = useMemo(
		() => new Set(spotPins.map((pin) => pin.id)),
		[spotPins],
	)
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
	const sendSpotConfig = useCallback(() => {
		frame.current?.contentWindow?.postMessage(
			{
				type: 'kody-preview-spot-config',
				enabled: spotCommentsEnabled,
				pinMode: spotCommentsEnabled && pinMode,
				pins: spotPins,
			},
			'*',
		)
	}, [pinMode, spotCommentsEnabled, spotPins])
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
		setContextSpot(null)
	}, [assetBudget, content])
	useExternalInstanceSync(sendSpotConfig, [sendSpotConfig])
	useExternalInstanceSync(() => {
		if (
			!spotCommentsEnabled ||
			!comments?.activeId ||
			!allowedPinIds.has(comments.activeId)
		)
			return
		frame.current?.contentWindow?.postMessage(
			{ type: 'kody-preview-scroll-to-pin', id: comments.activeId },
			'*',
		)
	}, [allowedPinIds, comments?.activeId, spotCommentsEnabled])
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
			if (spotCommentsEnabled && data?.type === 'kody-preview-pin-positions') {
				const parsed = parseHtmlPreviewPinPositions(
					data.positions,
					allowedPinIds,
				)
				if (parsed) setPinPositions(parsed)
				return
			}
			if (
				spotCommentsEnabled &&
				pinMode &&
				comments?.onComment &&
				data?.type === 'kody-preview-spot-pick'
			) {
				const spot = resolveHtmlPreviewSpotRequest(data)
				if (!spot) return
				setPinMode(false)
				setContextSpot(null)
				setShowMarkers(true)
				comments.onComment({
					kind: 'image',
					x: spot.x,
					y: spot.y,
					revisionId: comments.revisionId,
					...(spot.elementId ? { elementId: spot.elementId } : {}),
					...(spot.imagePath ? { imagePath: spot.imagePath } : {}),
				})
				return
			}
			if (
				spotCommentsEnabled &&
				comments?.onComment &&
				data?.type === 'kody-preview-spot-contextmenu'
			) {
				const spot = resolveHtmlPreviewSpotRequest(data)
				if (!spot) return
				setContextSpot(spot)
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
	}, [
		allowedPinIds,
		assetBudget,
		comments,
		content,
		pinMode,
		resolveAsset,
		spotCommentsEnabled,
	])

	const visiblePositions =
		spotCommentsEnabled && showMarkers
			? pinPositions.filter((pos) => pos.visible && allowedPinIds.has(pos.id))
			: []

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
			{spotCommentsEnabled && (comments?.onComment || spotPins.length > 0) && (
				<div
					key="spot-toolbar"
					css={{
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'flex-end',
						flexWrap: 'wrap',
						gap: spacing.xs,
						padding: `${spacing.xs} ${spacing.sm}`,
						fontSize: typography.fontSize.xs,
						borderBottom: `1px solid ${colors.borderSubtle}`,
						flexShrink: 0,
					}}
				>
					{spotPins.length > 0 && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => setShowMarkers((value) => !value)}
						>
							{showMarkers ? 'Hide markers' : 'Show markers'}
						</Button>
					)}
					{comments?.onComment && (
						<Button
							type="button"
							variant={pinMode ? 'primary' : 'ghost'}
							size="xs"
							aria-pressed={pinMode}
							onClick={() => {
								setContextSpot(null)
								setPinMode((value) => !value)
							}}
						>
							{pinMode ? 'Click a spot to comment' : 'Comment on spot'}
						</Button>
					)}
				</div>
			)}
			{externalUrl && (
				<div
					key="external-link-bar"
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
			<div
				key="preview-stage"
				css={{
					position: 'relative',
					width: '100%',
					display: 'flex',
					flexDirection: 'column',
					flex: fill ? 1 : undefined,
					minHeight: fill ? 0 : undefined,
					height: fill ? '100%' : undefined,
				}}
			>
				<iframe
					key="preview-frame"
					ref={frameRef}
					src={htmlPreviewPath(orgSlug)}
					onLoad={() => {
						sendContent()
						sendTime()
						sendSpotConfig()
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
				{visiblePositions.length > 0 && (
					<div
						key="spot-markers"
						aria-label="HTML preview comment markers"
						css={{
							position: 'absolute',
							inset: 0,
							overflow: 'hidden',
							pointerEvents: 'none',
						}}
					>
						{visiblePositions.map((pos) => (
							<div
								key={pos.id}
								css={{
									position: 'absolute',
									left: pos.left,
									top: pos.top,
									transform: 'translate(-22%, -92%)',
									pointerEvents: 'auto',
									zIndex: comments?.activeId === pos.id ? 2 : 1,
								}}
							>
								<FileAnchorMarker
									imagePin
									label="Open discussion on this spot"
									matches={(anchor) =>
										anchor.kind === 'image' &&
										comments?.threads.some(
											(thread) =>
												thread.id === pos.id && thread.anchor === anchor,
										) === true
									}
								/>
							</div>
						))}
					</div>
				)}
				{contextSpot && comments?.onComment && (
					<div
						key="spot-context-menu"
						role="region"
						aria-label="Spot comment actions"
						css={{
							position: 'absolute',
							left: `clamp(8px, ${Math.max(8, contextSpot.clientX ?? 8)}px, max(8px, calc(100% - 200px)))`,
							top: `clamp(8px, ${Math.max(8, contextSpot.clientY ?? 8)}px, max(8px, calc(100% - 48px)))`,
							maxWidth: 'calc(100% - 16px)',
							zIndex: 4,
							display: 'flex',
							alignItems: 'center',
							gap: spacing.xs,
							padding: spacing.xs,
							background: colors.surface,
							border: `1px solid ${colors.border}`,
							borderRadius: 8,
							boxShadow: '0 4px 16px rgb(0 0 0 / 16%)',
						}}
					>
						<Button
							type="button"
							variant="primary"
							size="xs"
							onClick={() => {
								const spot = contextSpot
								setContextSpot(null)
								setShowMarkers(true)
								comments.onComment?.({
									kind: 'image',
									x: spot.x,
									y: spot.y,
									revisionId: comments.revisionId,
									...(spot.elementId ? { elementId: spot.elementId } : {}),
									...(spot.imagePath ? { imagePath: spot.imagePath } : {}),
								})
							}}
						>
							Comment here
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => setContextSpot(null)}
						>
							Cancel
						</Button>
					</div>
				)}
			</div>
		</div>
	)
}
