/** @jsxImportSource @emotion/react */
import { useMemo } from 'react'
import Lightbox, {
	ACTION_CLOSE,
	CloseIcon,
	createModule,
	IconButton,
	LightboxRoot,
	MODULE_NO_SCROLL,
	MODULE_PORTAL,
	useEvents,
	type ComponentProps,
	type Plugin,
	type Slide,
} from 'yet-another-react-lightbox'
import { Counter, Download, Zoom } from 'yet-another-react-lightbox/plugins'
import 'yet-another-react-lightbox/styles.css'
import 'yet-another-react-lightbox/plugins/counter.css'
import { releaseMedia } from '../../components/media-player.tsx'
import { Dialog } from '../../components/dialog.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import type { GallerySelection } from './media-gallery.tsx'

declare module 'yet-another-react-lightbox' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- The lightbox registers custom slides through interface merging.
	interface SlideTypes {
		chatVideo: {
			type: 'chatVideo'
			download: { url: string; filename: string }
			src: string
			autoPlay: boolean
			muted: boolean
		}
	}
}

function bindVideo(node: HTMLVideoElement | null) {
	if (node) return () => releaseMedia(node)
}

// Keep focus, scroll locking and nested Escape handling in the app's dialog stack.
function ViewerDialog({ close, children }: ComponentProps) {
	const { subscribe } = useEvents()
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
				css={{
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
	close,
}: {
	selection: GallerySelection
	close: () => void
}) {
	const slides = useMemo(
		() =>
			selection.items.map(({ file, src }, index): Slide => {
				const download = { url: src, filename: file.name }
				if (!/^video\//i.test(file.mediaType))
					return { src, alt: file.name, download }
				const tapped = index === selection.index
				return {
					type: 'chatVideo',
					download,
					src: tapped && selection.time ? src + '#t=' + selection.time : src,
					autoPlay: tapped,
					muted: tapped && selection.muted,
				}
			}),
		[selection],
	)
	const multiple = slides.length > 1
	return (
		<Lightbox
			open
			close={close}
			slides={slides}
			index={selection.index}
			plugins={[dialogPlugin, Zoom, Download, ...(multiple ? [Counter] : [])]}
			carousel={{ finite: true, preload: 1, padding: 0 }}
			controller={{
				aria: true,
				closeOnPullDown: true,
				closeOnBackdropClick: true,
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
							autoPlay={slide.autoPlay}
							muted={slide.muted}
							preload="metadata"
							onPointerDown={(event) => {
								// Leave scrubbing to the native controls.
								if (
									event.currentTarget.getBoundingClientRect().bottom -
										event.clientY <
									48
								)
									event.stopPropagation()
							}}
						/>
					) : null,
			}}
		/>
	)
}
