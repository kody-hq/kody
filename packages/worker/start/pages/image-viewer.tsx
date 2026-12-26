/** @jsxImportSource @emotion/react */
import { useHotkeys } from '@tanstack/react-hotkeys'
import { appHotkeys } from '../commands/hotkeys.ts'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { ContextMenuSurface } from '../components/context-menu-surface.tsx'
import { createPortal } from 'react-dom'
import { useCallback, useContext, useRef, useState } from 'react'
import { useLayoutMeasure } from '../lib/primitives.ts'
import { FileAnchorContext } from './file-anchor-context.ts'
import { FileAnchorMarker } from './file-anchor-markers.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { WorkspaceFileStatus } from './workspace-file-status.tsx'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'

const clamp = (value: number) => Math.min(16, Math.max(0.02, value))

export function ImageViewer({
	src,
	name,
	download,
}: {
	src: string
	name: string
	download?: string
}) {
	const comments = useContext(FileAnchorContext)
	const [showMarkers, setShowMarkers] = useState(true)
	const pins = new Map<string, { x: number; y: number }>()
	for (const thread of comments?.threads ?? []) {
		if (thread.anchor.kind === 'image' && !thread.outdated)
			pins.set(`${thread.anchor.x},${thread.anchor.y}`, thread.anchor)
	}

	const dialog = useRef<HTMLDialogElement>(null)
	const fullscreenButton = useRef<HTMLButtonElement>(null)
	const viewport = useRef<HTMLDivElement>(null)
	const surface = useRef<HTMLDivElement>(null)
	const image = useRef<HTMLImageElement>(null)
	const [size, setSize] = useState({ width: 0, height: 0 })
	const [bounds, setBounds] = useState({ width: 0, height: 0 })
	const [mode, setMode] = useState<'fit' | 'manual'>('fit')
	const [manualScale, setManualScale] = useState(1)
	const [fullscreen, setFullscreen] = useState(false)
	const returnFocusToButton = useRef(false)
	const focusAfterFullscreenChange = useRef(false)
	const [error, setError] = useState(false)
	const points = useRef(new Map<number, { x: number; y: number }>())
	const anchor = useRef<{
		x: number
		y: number
		imageX: number
		imageY: number
	} | null>(null)
	const fit =
		size.width && size.height && bounds.width && bounds.height
			? Math.min(
					1,
					Math.max(1, bounds.width - 48) / size.width,
					Math.max(1, bounds.height - 48) / size.height,
				)
			: 1
	const scale = mode === 'fit' ? fit : manualScale
	const scaleRef = useRef(scale)
	scaleRef.current = scale

	const imageRef = useCallback(
		(img: HTMLImageElement | null) => {
			image.current = img
			if (img?.complete && img.naturalWidth) {
				setSize({ width: img.naturalWidth, height: img.naturalHeight })
			}
		},
		// oxlint-disable-next-line react/exhaustive-deps -- re-read a cached image after a source or fullscreen change
		[src, fullscreen],
	)

	const viewportRef = useCallback((element: HTMLDivElement | null) => {
		viewport.current = element
		if (!element) return
		const observer = new ResizeObserver(([entry]) => {
			if (entry)
				setBounds({
					width: entry.contentRect.width,
					height: entry.contentRect.height,
				})
		})
		observer.observe(element)
		function wheel(event: WheelEvent) {
			if (!event.ctrlKey && !event.metaKey) return
			event.preventDefault()
			latestZoom.current(
				scaleRef.current * Math.exp(-event.deltaY * 0.01),
				event.clientX,
				event.clientY,
			)
		}
		element.addEventListener('wheel', wheel, { passive: false })
		return () => {
			viewport.current = null
			observer.disconnect()
			element.removeEventListener('wheel', wheel)
		}
	}, [])

	function zoom(value: number, clientX?: number, clientY?: number) {
		const element = viewport.current
		const img = image.current
		if (!element || !img || !size.width) return
		const box = element.getBoundingClientRect()
		const imageBox = img.getBoundingClientRect()
		const x = clientX ?? box.left + element.clientWidth / 2
		const y = clientY ?? box.top + element.clientHeight / 2
		anchor.current = {
			x: x - box.left,
			y: y - box.top,
			imageX: (x - imageBox.left) / scaleRef.current,
			imageY: (y - imageBox.top) / scaleRef.current,
		}
		const next = clamp(value)
		scaleRef.current = next
		setManualScale(next)
		setMode('manual')
	}

	const latestZoom = useRef(zoom)
	latestZoom.current = zoom

	useLayoutMeasure(() => {
		const element = viewport.current
		const img = image.current
		const point = anchor.current
		if (!element || !img || !point) return
		anchor.current = null
		const box = element.getBoundingClientRect()
		const imageBox = img.getBoundingClientRect()
		element.scrollLeft +=
			imageBox.left - box.left + point.imageX * scale - point.x
		element.scrollTop += imageBox.top - box.top + point.imageY * scale - point.y
	}, [scale, mode])

	const dialogRef = useCallback(
		(element: HTMLDialogElement | null) => {
			dialog.current = element
			if (fullscreen && element && !element.open) element.showModal()
			if (!fullscreen && element?.open) element.close()
		},
		[fullscreen],
	)

	function toggleFullscreen(fromButton = false) {
		if (!fullscreen) returnFocusToButton.current = fromButton
		anchor.current = null
		points.current.clear()
		focusAfterFullscreenChange.current = true
		setFullscreen((value) => !value)
	}

	useLayoutMeasure(() => {
		if (!focusAfterFullscreenChange.current) return
		focusAfterFullscreenChange.current = false
		const target =
			!fullscreen && returnFocusToButton.current ? fullscreenButton : viewport
		target.current?.focus({ preventScroll: true })
	}, [fullscreen])

	useHotkeys(
		[
			{
				hotkey: appHotkeys['image.zoomIn'],
				callback: () => zoom(scale * 1.25),
			},
			{
				hotkey: appHotkeys['image.zoomInEquals'],
				callback: () => zoom(scale * 1.25),
			},
			{
				hotkey: appHotkeys['image.zoomOut'],
				callback: () => zoom(scale / 1.25),
			},
			{ hotkey: appHotkeys['image.fit'], callback: () => resetFit() },
			{ hotkey: appHotkeys['image.actual'], callback: () => zoom(1) },
			{
				hotkey: appHotkeys['image.fullscreen'],
				callback: () => toggleFullscreen(),
			},
		],
		{ target: surface },
	)

	function resetFit() {
		anchor.current = null
		setMode('fit')
		viewport.current?.scrollTo(0, 0)
	}

	// A broken image has nothing to zoom or pan, so the tools go with it.
	if (error)
		return (
			<WorkspaceFileStatus
				message="Could not load this image."
				action={download ? { label: 'Download', href: download } : undefined}
			/>
		)
	const viewer = (
		<ContextMenuSurface
			resolve={(target, point) => {
				const img = image.current
				if (
					!comments?.onComment ||
					!img ||
					!size.width ||
					(target !== img && (point || target !== viewport.current))
				)
					return
				const rect = img.getBoundingClientRect()
				const x = point ? (point.x - rect.left) / rect.width : 0.5
				const y = point ? (point.y - rect.top) / rect.height : 0.5
				return [
					{
						id: 'comment-image',
						label: 'Comment here',
						run: () => {
							setFullscreen(false)
							setShowMarkers(true)
							comments.onComment?.({
								kind: 'image',
								x: Math.max(0, Math.min(1, x)),
								y: Math.max(0, Math.min(1, y)),
								revisionId: comments.revisionId,
							})
						},
					},
				]
			}}
		>
			<div
				ref={surface}
				css={{
					flex: 1,
					minHeight: 0,
					display: 'flex',
					flexDirection: 'column',
					background: colors.background,
					height: '100%',
				}}
			>
				<div
					css={{
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
						flexWrap: 'wrap',
						gap: spacing.xs,
						padding: `${spacing.xs} ${spacing.sm}`,
						fontSize: typography.fontSize.xs,
						borderBottom: `1px solid ${colors.borderSubtle}`,
						flexShrink: 0,
					}}
				>
					{pins.size > 0 && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => setShowMarkers((value) => !value)}
						>
							{showMarkers ? 'Hide markers' : 'Show markers'}
						</Button>
					)}
					<Button
						variant="ghost"
						size="xs"
						iconOnly
						aria-label="Zoom out"
						title="Zoom out (−)"
						disabled={!size.width || scale <= 0.02}
						onClick={() => zoom(scale / 1.25)}
					>
						−
					</Button>
					<output
						aria-label="Zoom level"
						css={{
							minWidth: 47,
							textAlign: 'center',
							fontVariantNumeric: 'tabular-nums',
							color: colors.textMuted,
						}}
					>
						{Math.round(scale * 100)}%
					</output>
					<Button
						variant="ghost"
						size="xs"
						iconOnly
						aria-label="Zoom in"
						title="Zoom in (+)"
						disabled={!size.width || scale >= 16}
						onClick={() => zoom(scale * 1.25)}
					>
						+
					</Button>
					<Button
						variant="ghost"
						size="xs"
						aria-pressed={mode === 'fit'}
						onClick={resetFit}
						title="Fit to panel (0)"
					>
						Fit
					</Button>
					<Button
						variant="ghost"
						size="xs"
						aria-label="Actual size"
						title="Actual size (1)"
						onClick={() => zoom(1)}
					>
						1:1
					</Button>
					<Button
						ref={fullscreenButton}
						variant="ghost"
						size="xs"
						iconOnly
						aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
						title={fullscreen ? 'Exit fullscreen' : 'Fullscreen (F)'}
						onClick={() => toggleFullscreen(true)}
					>
						<svg
							aria-hidden="true"
							width="16"
							height="16"
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.3"
						>
							<path
								d={
									fullscreen
										? 'M2 6h4V2m4 0v4h4M2 10h4v4m4 0v-4h4'
										: 'M6 2H2v4m8-4h4v4M2 10v4h4m4 0h4v-4'
								}
							/>
						</svg>
					</Button>
				</div>
				<div
					ref={viewportRef}
					role="region"
					aria-label="Image viewer"
					// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scroll region needs focus for native keyboard panning.
					tabIndex={0}
					css={{
						flex: 1,
						minHeight: 0,
						overflow: 'auto',
						touchAction: 'none',
						overscrollBehavior: 'contain',
						cursor: 'grab',
						'&:active': { cursor: 'grabbing' },
						'&:focus-visible': {
							outline: `2px solid ${colors.primary}`,
							outlineOffset: -2,
						},
						userSelect: 'none',
					}}
					onDoubleClick={(event) => {
						if (mode === 'fit') zoom(1, event.clientX, event.clientY)
						else resetFit()
					}}
					onPointerDown={(event) => {
						if (
							event.button !== 0 ||
							(event.target instanceof Element &&
								event.target.closest('button'))
						)
							return
						points.current.set(event.pointerId, {
							x: event.clientX,
							y: event.clientY,
						})
						event.currentTarget.setPointerCapture(event.pointerId)
						event.currentTarget.focus({ preventScroll: true })
					}}
					onPointerMove={(event) => {
						const old = points.current.get(event.pointerId)
						if (!old) return
						const previous = [...points.current.values()]
						points.current.set(event.pointerId, {
							x: event.clientX,
							y: event.clientY,
						})
						const next = [...points.current.values()]
						const first = previous[0],
							second = previous[1],
							a = next[0],
							b = next[1]
						if (first && second && a && b) {
							const distance = Math.hypot(
								first.x - second.x,
								first.y - second.y,
							)
							if (distance > 0)
								zoom(
									(scaleRef.current * Math.hypot(a.x - b.x, a.y - b.y)) /
										distance,
									(a.x + b.x) / 2,
									(a.y + b.y) / 2,
								)
						} else {
							event.currentTarget.scrollLeft -= event.clientX - old.x
							event.currentTarget.scrollTop -= event.clientY - old.y
						}
					}}
					onPointerUp={(event) => points.current.delete(event.pointerId)}
					onPointerCancel={(event) => points.current.delete(event.pointerId)}
					onLostPointerCapture={(event) =>
						points.current.delete(event.pointerId)
					}
				>
					<div
						css={{
							display: 'grid',
							placeItems: 'center',
							width: `max(100%, ${size.width * scale + 48}px)`,
							height: `max(100%, ${size.height * scale + 48}px)`,
						}}
					>
						{!size.width && <LoadingIndicator label="Loading image" />}
						<div css={{ position: 'relative' }}>
							<img
								ref={imageRef}
								src={src}
								alt={name}
								draggable={false}
								onError={() => setError(true)}
								onLoad={(event) =>
									setSize({
										width: event.currentTarget.naturalWidth,
										height: event.currentTarget.naturalHeight,
									})
								}
								css={{
									display: 'block',
									width: size.width ? size.width * scale : 1,
									height: size.height ? size.height * scale : 1,
									maxWidth: 'none',
									objectFit: 'contain',
									WebkitTouchCallout: 'none',
									boxShadow: '0 2px 14px #0001',
									// Until it has loaded its size is unknown: it would paint at
									// full size from the top and then jump to fit.
									visibility: size.width ? undefined : 'hidden',
									// Shows through transparent pixels only. Always light, so
									// dark artwork stays visible on the dark theme.
									background:
										'#fff repeating-conic-gradient(#e9e9e9 0% 25%, transparent 0% 50%) 50% / 16px 16px',
								}}
							/>
							{showMarkers &&
								size.width > 0 &&
								Array.from(pins, ([key, pin]) => (
									<span
										key={key}
										css={{
											position: 'absolute',
											left: `${pin.x * 100}%`,
											top: `${pin.y * 100}%`,
											// Align the bubble’s tip at (5, 22) with the image point.
											transform: 'translate(-5px, -22px)',
											lineHeight: 0,
										}}
									>
										<FileAnchorMarker
											imagePin
											label="Open image comment"
											onOpen={() => setFullscreen(false)}
											matches={(anchor) =>
												anchor.kind === 'image' &&
												anchor.x === pin.x &&
												anchor.y === pin.y
											}
										/>
									</span>
								))}
						</div>
					</div>
				</div>
			</div>
		</ContextMenuSurface>
	)
	return (
		<>
			<ShortcutContext id="image" />
			{/* oxlint-disable-next-line kody-custom/no-raw-dialog -- full-screen image viewer owns its own chrome and keyboard paging. */}
			<dialog
				ref={dialogRef}
				aria-label={`Image viewer: ${name}`}
				onCancel={(event) => {
					event.preventDefault()
					toggleFullscreen()
				}}
				onClose={(event) => {
					if (!event.currentTarget.open) setFullscreen(false)
				}}
				css={{
					width: '100vw',
					height: '100dvh',
					maxWidth: '100vw',
					maxHeight: '100dvh',
					margin: 0,
					padding: 0,
					border: 0,
					color: colors.text,
					background: colors.background,
					'&::backdrop': { background: colors.background },
				}}
			/>
			{fullscreen && dialog.current
				? createPortal(viewer, dialog.current)
				: viewer}
		</>
	)
}
