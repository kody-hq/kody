import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import type {
	ChatAction,
	ChatBotMention,
	ChatCue,
	ChatRoomSummary,
} from '#universal/kody-chat.ts'
import { CaptionSpeech } from './local-captions-speech.ts'
import { performChatAction } from './session.ts'

export type CaptionSettings = {
	lang: string
	voiceTargets: Array<ChatBotMention>
}

export type CaptionRequest = CaptionSettings & {
	failed: (message: string) => void
}
type Part = Extract<ChatAction, { type: 'stream' }>
const idleMs = 60_000

// Media and captions have separate queues and failure paths. The only barrier
// between them is the first media receipt, which creates the source thread.
export class LocalCaptions {
	private readonly room: ChatRoomSummary
	private readonly source: string
	private readonly request: CaptionRequest
	private targets: CaptionSettings['voiceTargets']
	private readonly queue: Array<ChatCue> = []
	private speech?: CaptionSpeech
	private stream?: { id: string; index: number; sent: number }
	private timer?: ReturnType<typeof setTimeout>
	private ready = false
	private writing = false
	private ended = false
	private closed = false
	private complete!: () => void
	private readonly finished = new Promise<void>((resolve) => {
		this.complete = resolve
	})

	constructor(room: ChatRoomSummary, source: string, request: CaptionRequest) {
		this.room = room
		this.source = source
		this.request = request
		this.targets = request.voiceTargets
	}

	// New transcript segments may only narrow the original selection. Existing
	// segments recheck the pinned identity in the room on each spoken request.
	retainTargets(bots: ReadonlyMap<string, { id: string }>) {
		this.targets = this.targets.filter(
			({ handle, participant_id }) => bots.get(handle)?.id === participant_id,
		)
	}

	start(track?: MediaStreamTrack) {
		if (this.closed) return
		if (!track) return this.fail('This broadcast has no audio track.')
		this.speech = new CaptionSpeech({
			line: (text, start, end) => this.line(text, start, end),
			end: (error) => {
				this.ended = true
				if (error) this.request.failed(error)
				void this.drain()
			},
		})
		void this.speech.start(track, this.request.lang)
	}

	recordingCommitted() {
		this.ready = true
		void this.drain()
	}

	private line(text: string, start: number, end: number) {
		// Bound the backlog even before the first recording upload. Split long
		// finals on word boundaries where possible, never inside a surrogate.
		for (let from = 0; from < text.length;) {
			if (this.queue.length >= 32)
				return this.fail('Caption uploads fell behind the broadcast.')
			let to = Math.min(text.length, from + 1_000)
			if (to < text.length) {
				const space = text.lastIndexOf(' ', to - 1)
				if (space > from + 500) to = space + 1
				else if (text.codePointAt(to - 1)! > 0xffff) to--
			}
			const fragment = text.slice(from, to)
			if (/\S/.test(fragment)) {
				const at = (i: number) =>
					start + Math.floor((i / text.length) * (end - start))
				this.queue.push({
					start_ms: at(from),
					end_ms: Math.max(at(from) + 1, at(to)),
					text: fragment,
					speaker: { kind: 'unknown' },
				})
			}
			from = to
		}
		void this.drain()
	}

	private async append(part: Part) {
		const send = () => performChatAction(this.room.orgSlug, part)
		const receipt = await withDeadline(
			{ label: 'chat.captions', timeoutMs: 12_000 },
			() =>
				send().catch((error: unknown) => {
					// A lost fetch response can hide a successful commit. Replay the
					// identical part once. Never retry a room or permission rejection.
					if (this.closed || !(error instanceof TypeError)) throw error
					return send()
				}),
		)
		if (
			!('event' in receipt) ||
			receipt.event.type !== 'media' ||
			receipt.event.streamId !== part.stream_id ||
			receipt.event.index !== part.index ||
			receipt.event.final !== part.final ||
			receipt.event.sourceStreamId !== this.source
		)
			throw new Error('Unconfirmed transcript part.')
	}

	private async drain() {
		if (!this.ready || this.closed || this.writing) return
		this.writing = true
		clearTimeout(this.timer)
		try {
			while (!this.closed) {
				const stream = this.stream
				const age = stream ? Date.now() - stream.sent : 0
				// A background tab can sleep past the room's 90-second expiry.
				// Never append a new line to a potentially interrupted stream.
				if (stream && age >= 85_000) {
					this.stream = undefined
					continue
				}
				const final =
					!!stream && (age >= idleMs || (this.ended && !this.queue.length))
				if (!final && !this.queue.length) {
					if (this.ended) this.dispose()
					else if (stream)
						this.timer = setTimeout(() => void this.drain(), idleMs - age)
					return
				}
				const voiceTargets = this.targets
				const id = stream?.id ?? crypto.randomUUID()
				const index = stream?.index ?? 0
				const sent = Date.now()
				await this.append({
					type: 'stream',
					room_id: this.room.id,
					stream_id: id,
					index,
					...(!stream && { source_stream_id: this.source }),
					...(!stream &&
						voiceTargets.length > 0 && { voice_targets: voiceTargets }),
					...(!final && { cues: this.queue.splice(0, 8) }),
					final,
				})
				this.stream = final ? undefined : { id, index: index + 1, sent }
			}
		} catch {
			this.fail(
				'The transcript could not be saved. Check your connection and room access.',
			)
		} finally {
			this.writing = false
		}
	}

	stop() {
		this.speech?.stop()
	}

	finish() {
		// Recognition has its own stop deadline. Every write, including the
		// final marker, has a bounded deadline and the queue is capped. Let a
		// successful slow write drain instead of racing a shorter overall timer.
		this.stop()
		return this.finished
	}

	fail(message: string) {
		if (this.closed) return
		this.dispose()
		this.request.failed(message)
	}

	dispose() {
		this.closed = true
		this.speech?.dispose()
		this.queue.length = 0
		clearTimeout(this.timer)
		this.complete()
	}
}
