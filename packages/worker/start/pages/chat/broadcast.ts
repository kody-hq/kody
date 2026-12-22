import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { uploadChatFile } from './attachments.tsx'
import { performChatAction } from './session.ts'

/** A browser recorder produces successive fragments of one file. Never submit
 * part n+1 until n has committed, even if uploads fall behind the microphone. */
export class ChatBroadcast {
	readonly id = crypto.randomUUID()
	private readonly room: ChatRoomSummary
	private readonly finished: (message?: string) => void
	private readonly abort = new AbortController()
	private pending = Promise.resolve()
	private outstandingBytes = 0
	private part = 0
	private recorder?: MediaRecorder
	private source?: MediaStream
	private stopping = false

	constructor(room: ChatRoomSummary, finished: (message?: string) => void) {
		this.room = room
		this.finished = finished
	}

	async start(video: boolean) {
		if (
			!navigator.mediaDevices?.getUserMedia ||
			typeof MediaRecorder === 'undefined'
		)
			throw new Error(
				'Live recording needs a browser with microphone and recording support.',
			)
		const source = await navigator.mediaDevices.getUserMedia({
			audio: true,
			video: video
				? {
						width: { ideal: 640 },
						height: { ideal: 360 },
						frameRate: { ideal: 24 },
						facingMode: 'user',
					}
				: false,
		})
		this.source = source
		if (this.abort.signal.aborted) {
			this.release()
			return
		}
		const recorder = new MediaRecorder(source, {
			audioBitsPerSecond: 64_000,
			...(video ? { videoBitsPerSecond: 640_000 } : {}),
		})
		this.recorder = recorder
		recorder.ondataavailable = ({ data }) => {
			if (!data.size || this.abort.signal.aborted) return
			// A paused client or slow connection must not queue unbounded media.
			if (this.outstandingBytes + data.size > 4 * 1024 * 1024) {
				this.fail(
					'Your connection fell behind the recording. Start a new broadcast when it improves.',
				)
				return
			}
			this.outstandingBytes += data.size
			this.pending = this.pending
				.then(async () => {
					const type =
						(recorder.mimeType || data.type).split(';')[0] ||
						(video ? 'video/webm' : 'audio/webm')
					const name = `recording-${this.part}.${type.split('/')[1]}`
					const file = new File([data], name, { type })
					const id = await uploadChatFile(
						this.room.orgSlug,
						this.room.id,
						{ file, id: crypto.randomUUID() },
						() => {},
						this.abort.signal,
					)
					await this.append(id, false)
					this.outstandingBytes -= data.size
				})
				.catch((error: unknown) => this.fail(error))
		}
		recorder.onerror = () => this.fail('The device stopped recording.')
		recorder.onstop = () => {
			this.release()
			void this.pending
				.then(async () => {
					if (this.abort.signal.aborted) return
					if (!this.part) throw new Error('No media was recorded.')
					await this.append(undefined, true)
					this.abort.abort()
					this.finished()
				})
				.catch((error: unknown) => this.fail(error))
		}
		for (const track of source.getTracks()) track.onended = () => this.stop()
		recorder.start(1_250)
		return source
	}

	private async append(attachment_id: string | undefined, final: boolean) {
		this.abort.signal.throwIfAborted()
		const receipt = await performChatAction(this.room.orgSlug, {
			type: 'stream',
			room_id: this.room.id,
			stream_id: this.id,
			index: this.part,
			attachment_id,
			final,
		})
		if (
			!('event' in receipt) ||
			receipt.event.type !== 'media' ||
			receipt.event.index !== this.part
		)
			throw new Error('The recording could not be saved.')
		this.part++
	}

	private release() {
		for (const track of this.source?.getTracks() ?? []) track.stop()
	}

	private fail(error: unknown) {
		if (this.abort.signal.aborted) return
		this.dispose()
		this.finished(
			error instanceof Error
				? error.message
				: typeof error === 'string'
					? error
					: 'Live recording stopped.',
		)
	}

	stop() {
		if (this.stopping) return
		this.stopping = true
		if (this.recorder && this.recorder.state !== 'inactive')
			this.recorder.stop()
		this.release()
	}

	dispose() {
		this.abort.abort()
		this.stop()
	}
}
