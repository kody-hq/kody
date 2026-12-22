import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { chatChunkBytes } from '#universal/chat-protocol.ts'
import type { ChatAttachment } from '#universal/kody-chat.ts'
import type { chatRoomRpc } from '../../src/chat/room-client.ts'
import type { ChatViewer } from '../../src/chat/access.ts'

type Room = Pick<ReturnType<typeof chatRoomRpc>, 'download' | 'streamParts'>
type Recording = Awaited<ReturnType<Room['streamParts']>>

/** A live recording is an ordered byte stream. Completed recordings also
 * support browser range requests that cross any number of part boundaries. */
export function chatAssetBody(input: {
	file: ChatAttachment
	recording?: Recording
	room: Room
	viewer: ChatViewer
	offset: number
	length: number
	hasAccess: () => Promise<boolean>
}) {
	const { room, viewer, file } = input
	let page = input.recording
	let recheckAt = Date.now() + 5_000
	let skip = input.offset
	let remaining = page && !page.final ? Infinity : input.length
	let partIndex = 0
	let partOffset = 0
	let cancelled = false

	async function check() {
		if (Date.now() < recheckAt) return
		if (!(await input.hasAccess())) throw new Error('Chat access expired.')
		recheckAt = Date.now() + 5_000
	}

	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			while (!cancelled && remaining > 0) {
				await check()
				if (page && partIndex >= page.parts.length) {
					if (page.final && !page.hasMore) break
					page = await room.streamParts(viewer, file.id, page.next, 50, true)
					partIndex = 0
					continue
				}
				const part = page ? page.parts[partIndex]?.attachment : file
				if (!part || skip >= part.bytes) {
					if (part) skip -= part.bytes
					partIndex++
					if (!page) break
					continue
				}
				partOffset += skip
				skip = 0
				const count = Math.min(
					chatChunkBytes,
					part.bytes - partOffset,
					remaining,
				)
				const chunk = await room.download(viewer, part.id, partOffset, count)
				if (cancelled) return
				const bytes = base64ToBytes(chunk.content)
				if (
					!bytes.length ||
					bytes.length > count ||
					(chunk.nextOffset ?? part.bytes) !== partOffset + bytes.length
				)
					throw new Error('Incomplete attachment.')
				controller.enqueue(bytes)
				remaining -= bytes.length
				partOffset += bytes.length
				if (partOffset === part.bytes) {
					partOffset = 0
					partIndex++
				}
				if (remaining === 0) controller.close()
				return
			}
			if (!cancelled) controller.close()
		},
		cancel() {
			cancelled = true
		},
	})
}
