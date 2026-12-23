import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { uploadChatFile } from './attachments.tsx'
import { LocalCaptions, type CaptionRequest } from './local-captions.ts'
import { performChatAction } from './session.ts'

export type BroadcastSource = 'audio' | 'camera' | 'tab'

function releaseStream(stream?: MediaStream) {
	for (const track of stream?.getTracks() ?? []) {
		track.onended = null
		track.stop()
	}
}

/** A browser recorder produces successive fragments of one file. Never submit
 * part n+1 until n has committed, even if uploads fall behind the microphone. */
export class ChatBroadcast {
	readonly id = crypto.randomUUID()
	private readonly room: ChatRoomSummary
	private readonly finished: (message?: string) => void
	private readonly abort = new AbortController()
	private pending = Promise.resolve()
	private outstandingBytes = 0
	private captured = 0
	private tab?: MediaStream
	private mic?: MediaStream
	private splitAudio = false
	private mix?: AudioContext
	private part = 0
	private recorder?: MediaRecorder
	private captions?: LocalCaptions
	private source?: MediaStream
	private stopping = false

	constructor(room: ChatRoomSummary, finished: (message?: string) => void) {
		this.room = room
		this.finished = finished
	}

	// Hold a local preview until the user confirms the audience and audio.
	// Browser hints are not constraints. Check the surface before recording.
	async chooseTab() {
		if (
			!navigator.mediaDevices?.getDisplayMedia ||
			typeof MediaRecorder === 'undefined'
		)
			throw new Error(
				'Tab sharing needs a desktop browser with tab capture support.',
			)
		const options = {
			video: {
				displaySurface: 'browser',
				width: { ideal: 1280 },
				height: { ideal: 720 },
				frameRate: { ideal: 12 },
			},
			audio: true,
			monitorTypeSurfaces: 'exclude',
			selfBrowserSurface: 'exclude',
			surfaceSwitching: 'exclude',
			systemAudio: 'exclude',
		}
		const stream = await navigator.mediaDevices.getDisplayMedia(options)
		if (this.abort.signal.aborted) {
			releaseStream(stream)
			return
		}
		const track = stream.getVideoTracks()[0]
		if (!track || track.getSettings().displaySurface !== 'browser') {
			releaseStream(stream)
			throw new Error(
				'Choose a single browser tab. Windows and entire screens cannot be broadcast.',
			)
		}
		this.tab = stream
		track.onended = () => {
			if (!this.recorder)
				this.fail('Tab sharing ended before the broadcast started.')
			else this.stop()
		}
		return stream
	}

	private async tabSource(includeMic: boolean) {
		const tab = this.tab
		if (!tab?.active) throw new Error('Choose a live tab first.')
		if (!includeMic) return tab
		const mic = await navigator.mediaDevices.getUserMedia({ audio: true })
		this.mic = mic
		if (this.abort.signal.aborted) {
			this.release()
			return
		}
		if (
			!tab.active ||
			!tab.getVideoTracks().some((track) => track.readyState === 'live')
		)
			throw new Error('Tab sharing has ended.')
		if (!tab.getAudioTracks().length)
			return new MediaStream([...tab.getVideoTracks(), ...mic.getAudioTracks()])
		// MediaRecorder needs one track. Request stereo so a transcriber
		// can distinguish tab audio (left) from the optional mic (right).
		// Do not connect either input to the speakers.
		const mix = new AudioContext()
		this.mix = mix
		const output = mix.createMediaStreamDestination()
		const split = mix.createChannelMerger(2)
		mix.createMediaStreamSource(tab).connect(split, 0, 0)
		mix.createMediaStreamSource(mic).connect(split, 0, 1)
		split.connect(output)
		this.splitAudio = true
		for (const track of mic.getAudioTracks())
			track.onended = () =>
				this.recorder
					? this.stop()
					: this.fail('Microphone ended before recording started.')
		await mix.resume()
		return new MediaStream([
			...tab.getVideoTracks(),
			...output.stream.getAudioTracks(),
		])
	}

	async start(
		kind: BroadcastSource,
		includeMic = false,
		captions?: CaptionRequest,
		// A tab can stay in preview while its room permissions change.
		actions = this.room.actions,
	) {
		if (!navigator.mediaDevices || typeof MediaRecorder === 'undefined')
			throw new Error('Live recording needs a browser with recording support.')
		if (captions) {
			if (
				actions.includes('transcribe') &&
				(!captions.voiceTargets.length || actions.includes('mention'))
			)
				this.captions = new LocalCaptions(this.room, this.id, captions)
			else captions.failed('Check your transcription and mention access.')
		}
		const video = kind !== 'audio'
		const source =
			kind === 'tab'
				? await this.tabSource(includeMic)
				: await navigator.mediaDevices.getUserMedia({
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
		if (!source) return
		this.source = source
		if (this.abort.signal.aborted) {
			this.release()
			return
		}
		const recorder = new MediaRecorder(source, {
			audioBitsPerSecond: this.splitAudio ? 96_000 : 64_000,
			...(video ? { videoBitsPerSecond: 640_000 } : {}),
		})
		this.recorder = recorder
		recorder.ondataavailable = ({ data }) => {
			if (!data.size || this.abort.signal.aborted) return
			// A paused client or slow connection must not queue unbounded media.
			if (
				this.captured - this.part >= 6 ||
				this.outstandingBytes + data.size > 4 * 1024 * 1024
			) {
				this.fail(
					'Your connection fell behind the recording. Start a new broadcast when it improves.',
				)
				return
			}
			this.outstandingBytes += data.size
			// Upload the next private fragment while the previous one is being
			// published. Append strictly in capture order, even if uploads race.
			const type =
				(recorder.mimeType || data.type).split(';')[0] ||
				(video ? 'video/webm' : 'audio/webm')
			const name = `recording-${this.captured++}.${type.split('/')[1]}`
			const file = new File([data], name, { type })
			const upload = uploadChatFile(
				this.room.orgSlug,
				this.room.id,
				{ file, id: crypto.randomUUID() },
				() => {},
				this.abort.signal,
			)
			this.pending = Promise.all([this.pending, upload])
				.then(async ([, id]) => {
					await this.append(id, false)
					this.outstandingBytes -= data.size
				})
				.catch((error: unknown) => this.fail(error))
		}
		recorder.onerror = () => this.fail('The device stopped recording.')
		recorder.onstop = () => {
			this.captions?.stop()
			this.release()
			void this.pending
				.then(async () => {
					if (this.abort.signal.aborted) return
					if (!this.part) throw new Error('No media was recorded.')
					await this.append(undefined, true)
					await this.captions?.finish()
					if (this.abort.signal.aborted) return
					this.abort.abort()
					this.finished()
				})
				.catch((error: unknown) => this.fail(error))
		}
		for (const track of source.getTracks()) track.onended = () => this.stop()
		recorder.start(1_250)
		this.captions?.start(source.getAudioTracks()[0])
		return source
	}

	private async append(attachment_id: string | undefined, final: boolean) {
		this.abort.signal.throwIfAborted()
		const receipt = await performChatAction(this.room.orgSlug, {
			type: 'stream',
			room_id: this.room.id,
			stream_id: this.id,
			index: this.part,
			...(this.part === 0 &&
				this.splitAudio && { audio_layout: 'tab-mic' as const }),
			attachment_id,
			final,
		})
		if (
			!('event' in receipt) ||
			receipt.event.type !== 'media' ||
			receipt.event.streamId !== this.id ||
			receipt.event.index !== this.part
		)
			throw new Error('The recording could not be saved.')
		this.part++
		if (this.part === 1 && !this.abort.signal.aborted)
			this.captions?.recordingCommitted()
	}

	retainCaptionTargets(bots: ReadonlyMap<string, { id: string }>) {
		this.captions?.retainTargets(bots)
	}

	revokeCaptions() {
		this.captions?.fail('Caption or spoken callout access changed.')
	}

	private release() {
		releaseStream(this.source)
		releaseStream(this.mic)
		releaseStream(this.tab)
		if (this.mix) void this.mix.close().catch(() => {})
		this.mix = undefined
		this.mic = undefined
		this.tab = undefined
		this.source = undefined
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
		if (!this.recorder && !this.abort.signal.aborted) {
			this.dispose()
			this.finished()
			return
		}
		this.stopping = true
		this.captions?.stop()
		if (this.recorder && this.recorder.state !== 'inactive')
			this.recorder.stop()
		this.release()
	}

	dispose() {
		this.abort.abort()
		this.captions?.dispose()
		this.stop()
	}
}
