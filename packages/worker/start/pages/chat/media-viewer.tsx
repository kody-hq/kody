/** @jsxImportSource @emotion/react */
import { useCallback, useMemo, useRef, useState } from 'react'
import Lightbox, {
	ACTION_CLOSE,
	CloseIcon,
	createModule,
	IconButton,
	LightboxRoot,
	MODULE_NO_SCROLL,
	MODULE_PORTAL,
	useEvents,
	useDelay,
	type ComponentProps,
	type Plugin,
	type Slide,
} from 'yet-another-react-lightbox'
import { Counter, Download, Zoom } from 'yet-another-react-lightbox/plugins'
import 'yet-another-react-lightbox/styles.css'
import 'yet-another-react-lightbox/plugins/counter.css'
import { releaseMedia } from '../../components/media-player.tsx'
import { Dialog } from '../../components/dialog.tsx'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../../lib/primitives.ts'
import { videoState, type GallerySelection } from './media-gallery.tsx'

declare module 'yet-another-react-lightbox' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- The lightbox registers custom slides through interface merging.
	interface SlideTypes {
		chatVideo: {
			type: 'chatVideo'
			download: { url: string; filename: string }
			src: string
		}
	}
}

function overVideoControls(target: Element, y: number) {
	return (
		target instanceof HTMLVideoElement &&
		target.getBoundingClientRect().bottom - y < 48
	)
}

const overlays =
	':is(.yarl__toolbar, .yarl__counter, .yarl__navigation_prev, .yarl__navigation_next)'

// Keep focus, scroll locking and nested Escape handling in the app's dialog stack.
function ViewerDialog({ close, children }: ComponentProps) {
	const { subscribe } = useEvents()
	const [hidden, setHidden] = useState(false)
	const delay = useDelay()
	const reveal = useCallback(() => {
		setHidden(false)
		delay(() => setHidden(true), 2500)
	}, [delay])
	const tap = useRef<{ id: number; x: number; y: number } | null>(null)

	useExternalInstanceSync(reveal, [reveal])
	useResourceLifetime(() => subscribe(ACTION_CLOSE, close), [subscribe, close])
	return (
		<Dialog
			open
			flush
			aria-label="Chat media"
			onClose={close}
			css={{
				inset: 0,
				transform: 'none',
				width: '100%',
				height: '100dvh',
				maxHeight: 'none',
				border: 0,
				borderRadius: 0,
				overflow: 'hidden',
				background: 'black',
				color: 'white',
				'& video': { width: '100%', height: '100%', objectFit: 'contain' },
			}}
		>
			<LightboxRoot
				data-controls-hidden={hidden}
				onKeyDownCapture={reveal}
				onPointerDownCapture={(event) => {
					tap.current = null
					const target = event.target
					if (!(target instanceof Element)) return
					if (target.closest(overlays)) {
						reveal()
						return
					}
					if (!event.isPrimary || event.button !== 0) return
					if (overVideoControls(target, event.clientY)) return
					tap.current = {
						id: event.pointerId,
						x: event.clientX,
						y: event.clientY,
					}
				}}
				onPointerMoveCapture={(event) => {
					if (event.pointerType === 'mouse' && !event.buttons) reveal()
					const start = tap.current
					if (
						start &&
						Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10
					)
						tap.current = null
				}}
				onPointerCancelCapture={() => {
					tap.current = null
				}}
				onPointerUpCapture={(event) => {
					if (tap.current?.id !== event.pointerId) return
					tap.current = null
					if (hidden) reveal()
					else setHidden(true)
				}}
				css={{
					[`& ${overlays}`]: {
						transition: 'opacity 180ms ease',
						'@media (prefers-reduced-motion: reduce)': { transition: 'none' },
					},
					[`&[data-controls-hidden="true"]:not(:has(button:focus-visible)) ${overlays}`]:
						{
							opacity: 0,
							pointerEvents: 'none',
						},
					position: 'absolute',
					inset:
						'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
				}}
			>
				{children}
			</LightboxRoot>
		</Dialog>
	)
}

const dialogPlugin: Plugin = ({ replace, remove }) => {
	remove(MODULE_NO_SCROLL)
	replace(MODULE_PORTAL, createModule(MODULE_PORTAL, ViewerDialog))
}

export function MediaViewer({
	selection,
	onView,
	close,
}: {
	selection: GallerySelection
	onView: (index: number) => void
	close: () => void
}) {
	// Keep only playback settings between slides. Detached elements release their bytes.
	const playback = useRef(new Map<string, ReturnType<typeof videoState>>())
	const opened = useRef(selection.items[selection.index])
	const bindVideo = useCallback((node: HTMLVideoElement | null) => {
		if (!node) return
		const src = node.getAttribute('src')
		if (!src) return
		const saved =
			playback.current.get(src) ??
			(opened.current?.src === src ? opened.current.initial : undefined)
		if (saved) {
			node.muted = saved.muted
			node.volume = saved.volume
			node.defaultPlaybackRate = saved.rate
			node.playbackRate = saved.rate
			if (saved.time) node.currentTime = saved.time
			if (saved.playing) void node.play().catch(() => {})
		}
		return () => {
			playback.current.set(src, videoState(node))
			releaseMedia(node)
		}
	}, [])
	const slides = useMemo(
		() =>
			selection.items.map(({ file, src }): Slide => {
				const download = { url: src, filename: file.name }
				if (!/^video\//i.test(file.mediaType))
					return { src, alt: file.name, download }
				return { type: 'chatVideo', download, src }
			}),
		[selection.items],
	)
	const multiple = slides.length > 1
	return (
		<Lightbox
			open
			close={close}
			slides={slides}
			index={selection.index}
			on={{ view: ({ index }) => onView(index) }}
			plugins={[dialogPlugin, Zoom, Download, ...(multiple ? [Counter] : [])]}
			carousel={{ finite: true, preload: 1, padding: 0 }}
			controller={{
				aria: true,
				closeOnPullDown: true,
				closeOnBackdropClick: false,
				closeOnEscape: false,
			}}
			zoom={{ maxZoomPixelRatio: 4, scrollToZoom: true }}
			render={{
				buttonClose: () => (
					<IconButton
						key="close"
						label="Close"
						icon={CloseIcon}
						onClick={close}
						onTouchEnd={(event) => {
							// Permanent: touch release after a swipe can arrive without a click.
							// Only activate on release inside the original button.
							const touch = event.changedTouches[0]
							if (
								!touch ||
								event.touches.length ||
								event.changedTouches.length !== 1
							)
								return
							const button = event.currentTarget
							const target = button.ownerDocument.elementFromPoint(
								touch.clientX,
								touch.clientY,
							)
							if (!button.contains(target)) return
							event.preventDefault()
							close()
						}}
					/>
				),
				...(!multiple && { buttonPrev: () => null, buttonNext: () => null }),
				// Only the active slide should hold a private video response.
				slide: ({ slide, offset }) =>
					slide.type === 'chatVideo' && offset === 0 ? (
						// oxlint-disable-next-line jsx-a11y/media-has-caption -- Chat uploads have no sidecar captions.
						<video
							ref={bindVideo}
							src={slide.src}
							aria-label={slide.download.filename}
							controls
							playsInline
							onKeyDown={(event) => {
								if (document.fullscreenElement === event.currentTarget)
									event.stopPropagation()
							}}
							preload="metadata"
							onPointerDown={(event) => {
								// Leave scrubbing to the native controls.
								if (overVideoControls(event.currentTarget, event.clientY))
									event.stopPropagation()
							}}
						/>
					) : null,
			}}
		/>
	)
}
