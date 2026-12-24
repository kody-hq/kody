/** @jsxImportSource @emotion/react */
import {
	Component,
	createContext,
	lazy,
	Suspense,
	useState,
	type ReactNode,
} from 'react'
import type { ChatAttachment, ChatRoomSummary } from '#universal/kody-chat.ts'
import { Button } from '../../components/button.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { useLayoutMeasure } from '../../lib/primitives.ts'

class ViewerBoundary extends Component<
	{ selection: GallerySelection; close: () => void },
	{ failed: boolean }
> {
	override state = { failed: false }
	// A rejected lazy import is cached. Give each new attempt its own loader.
	private Viewer = lazy(async () => ({
		default: (await import('./media-viewer.tsx')).MediaViewer,
	}))

	static getDerivedStateFromError() {
		return { failed: true }
	}

	override render() {
		const { close } = this.props
		if (this.state.failed)
			return (
				<Dialog open title="Couldn’t open media" onClose={close}>
					<DialogActions>
						<Button onClick={close}>Close</Button>
					</DialogActions>
				</Dialog>
			)
		return (
			<Suspense fallback={null}>
				<this.Viewer {...this.props} />
			</Suspense>
		)
	}
}

export const previewImage = /^image\/(png|jpeg|gif|webp|avif)$/i

export function attachmentUrl(room: ChatRoomSummary, file: ChatAttachment) {
	return `/chat-assets/${encodeURIComponent(room.orgSlug)}/${encodeURIComponent(room.id)}/${encodeURIComponent(file.id)}`
}

export const MediaContext = createContext<{
	open: (file: ChatAttachment, video?: HTMLMediaElement) => void
	viewing: boolean
} | null>(null)

export type GallerySelection = {
	items: Array<{ file: ChatAttachment; src: string }>
	index: number
	time: number
	muted: boolean
}

export function MediaGallery({
	room,
	files,
	children,
}: {
	room: ChatRoomSummary
	files: Array<ChatAttachment>
	children: ReactNode
}) {
	const [selection, setSelection] = useState<GallerySelection | null>(null)
	const canDownload = room.actions.includes('download')
	useLayoutMeasure(() => {
		if (!canDownload) setSelection(null)
	}, [canDownload])

	function open(file: ChatAttachment, video?: HTMLMediaElement) {
		video?.pause()
		// Keep the selection stable if more messages arrive while browsing.
		const items = files
			.filter(
				(item) =>
					previewImage.test(item.mediaType) || /^video\//i.test(item.mediaType),
			)
			.map((item) => ({ file: item, src: attachmentUrl(room, item) }))
		setSelection({
			items,
			index: items.findIndex((item) => item.file.id === file.id),
			time: video && !video.ended ? video.currentTime : 0,
			muted: video?.muted ?? false,
		})
	}
	return (
		<MediaContext value={canDownload ? { open, viewing: !!selection } : null}>
			{children}
			{canDownload && selection && (
				<ViewerBoundary
					selection={selection}
					close={() => setSelection(null)}
				/>
			)}
		</MediaContext>
	)
}
