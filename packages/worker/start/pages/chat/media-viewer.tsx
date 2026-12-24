/** @jsxImportSource @emotion/react */
import { useMemo } from 'react'
import Lightbox, {
	ACTION_CLOSE,
	createModule,
	LightboxRoot,
	MODULE_NO_SCROLL,
	MODULE_PORTAL,
	useEvents,
	type ComponentProps,
	type Plugin,
	type Slide,
} from 'yet-another-react-lightbox'
import {
	Counter,
	Download,
	Video,
	Zoom,
} from 'yet-another-react-lightbox/plugins'
import 'yet-another-react-lightbox/styles.css'
import 'yet-another-react-lightbox/plugins/counter.css'
import { Dialog } from '../../components/dialog.tsx'
import { useResourceLifetime } from '../../lib/primitives.ts'
import type { GallerySelection } from './media-gallery.tsx'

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
					type: 'video',
					download,
					sources: [
						{
							src:
								tapped && selection.time ? src + '#t=' + selection.time : src,
							type: file.mediaType,
						},
					],
					autoPlay: tapped,
					muted: tapped && selection.muted,
					preload: 'metadata',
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
			plugins={[
				dialogPlugin,
				Video,
				Zoom,
				Download,
				...(multiple ? [Counter] : []),
			]}
			carousel={{ finite: true, preload: 1, padding: 0 }}
			controller={{
				aria: true,
				closeOnPullDown: true,
				closeOnBackdropClick: true,
				closeOnEscape: false,
			}}
			zoom={{ maxZoomPixelRatio: 4, scrollToZoom: true }}
			render={
				multiple ? {} : { buttonPrev: () => null, buttonNext: () => null }
			}
		/>
	)
}
