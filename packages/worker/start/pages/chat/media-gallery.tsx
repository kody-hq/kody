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
	{
		selection: GallerySelection
		close: () => void
		onView: (index: number) => void
	},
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

export function videoState(video: HTMLMediaElement) {
	return {
		time: video.ended ? 0 : video.currentTime,
		muted: video.muted,
		volume: video.volume,
		rate: video.playbackRate,
		playing: !video.paused,
	}
}

export type GallerySelection = {
	items: Array<{
		file: ChatAttachment
		src: string
		initial?: ReturnType<typeof videoState>
	}>
	index: number
}

export function reconcileGallery(
	selection: GallerySelection,
	files: Array<ChatAttachment>,
) {
	const available = new Set(files.map((file) => file.id))
	const current = selection.items[selection.index]
	const items = selection.items.filter((item) => available.has(item.file.id))
	if (!current || !available.has(current.file.id)) return null
	return items.length === selection.items.length
		? selection
		: { items, index: items.indexOf(current) }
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
		if (!selection) return
		const next = canDownload ? reconcileGallery(selection, files) : null
		if (next !== selection) setSelection(next)
	}, [canDownload, files, selection])

	function open(file: ChatAttachment, video?: HTMLMediaElement) {
		const initial = video ? { ...videoState(video), playing: true } : undefined
		video?.pause()
		// Keep the selection stable if more messages arrive while browsing.
		const items = files
			.filter(
				(item) =>
					previewImage.test(item.mediaType) || /^video\//i.test(item.mediaType),
			)
			.map((item) => ({
				file: item,
				src: attachmentUrl(room, item),
				initial: item.id === file.id ? initial : undefined,
			}))
		setSelection({
			items,
			index: items.findIndex((item) => item.file.id === file.id),
		})
	}
	return (
		<MediaContext value={canDownload ? { open, viewing: !!selection } : null}>
			{children}
			{!import.meta.env.SSR && canDownload && selection && (
				<ViewerBoundary
					selection={selection}
					onView={(index) =>
						setSelection((current) =>
							current && current.index !== index
								? { ...current, index }
								: current,
						)
					}
					close={() => setSelection(null)}
				/>
			)}
		</MediaContext>
	)
}
