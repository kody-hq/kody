/** @jsxImportSource @emotion/react */
import { createContext, lazy, Suspense, useState, type ReactNode } from 'react'
import type { ChatAttachment, ChatRoomSummary } from '#universal/kody-chat.ts'

const MediaViewer = lazy(async () => ({
	default: (await import('./media-viewer.tsx')).MediaViewer,
}))
export const previewImage = /^image\/(png|jpeg|gif|webp|avif)$/i

export function attachmentUrl(room: ChatRoomSummary, file: ChatAttachment) {
	return `/chat-assets/${encodeURIComponent(room.orgSlug)}/${encodeURIComponent(room.id)}/${encodeURIComponent(file.id)}`
}

export const MediaContext = createContext<
	((file: ChatAttachment, video?: HTMLMediaElement) => void) | null
>(null)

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
	if (!room.actions.includes('download')) return children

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
		<MediaContext value={open}>
			{children}
			{selection && (
				<Suspense fallback={null}>
					<MediaViewer selection={selection} close={() => setSelection(null)} />
				</Suspense>
			)}
		</MediaContext>
	)
}
