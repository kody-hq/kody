import { expect, onTestFinished, test, vi } from 'vitest'
import {
	chatActionSchema,
	type ChatAction,
	type ChatRoomSummary,
} from '#universal/kody-chat.ts'
import { ChatBroadcast } from './broadcast.ts'
import { checkLocalSpeech } from './local-captions-speech.ts'

type Part = Extract<ChatAction, { type: 'stream' }>
const { chatAction } = vi.hoisted(() => ({
	chatAction:
		vi.fn<(input: { data: { action: ChatAction } }) => Promise<unknown>>(),
}))
vi.mock('#start/server/chat', () => ({ chatAction }))
vi.mock('./attachments.tsx', () => ({
	uploadChatFile: async () => crypto.randomUUID(),
}))

const room: ChatRoomSummary = {
	id: 'ad23dbb7-3e6f-4650-9af0-65d74b235c52',
	orgSlug: 'studio',
	name: 'Studio',
	actions: ['stream', 'upload', 'transcribe', 'mention'],
	kind: 'room',
	createdAt: '2026-07-01T12:00:00.000Z',
	href: '/chat',
	canManage: false,
	canWrite: true,
}
const marley = { handle: 'marley', participant_id: 'b'.repeat(32) }
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

function gate() {
	let open!: () => void
	const waiting = new Promise<void>((resolve) => {
		open = resolve
	})
	return { open, waiting }
}

// All devices, recognition events and receipts are local fixtures. Exercise the
// actual recorder lifecycle and transcript publisher through their public API.
function studio(grant = room) {
	vi.useFakeTimers()
	const finished = vi.fn()
	const failed = vi.fn()
	const broadcast = new ChatBroadcast(grant, finished)
	onTestFinished(() => {
		broadcast.dispose()
		vi.useRealTimers()
		vi.unstubAllGlobals()
		chatAction.mockReset()
	})
	const audio = { kind: 'audio', readyState: 'live', stop: vi.fn() }
	const video = {
		kind: 'video',
		readyState: 'live',
		stop: vi.fn(),
		getSettings: () => ({ displaySurface: 'browser' }),
	}
	const stream = {
		active: true,
		getAudioTracks: () => [audio],
		getVideoTracks: () => [video],
		getTracks: () => [audio, video],
	}
	const microphone = vi.fn(async () => stream)
	vi.stubGlobal('navigator', {
		language: 'en-US',
		mediaDevices: {
			getUserMedia: microphone,
			getDisplayMedia: async () => stream,
		},
	})
	class Recorder {
		state = 'inactive'
		mimeType = 'audio/webm'
		ondataavailable?: (input: { data: Blob }) => void
		onstop?: () => void
		start() {
			this.state = 'recording'
			recorders.push(this)
		}
		stop() {
			this.state = 'inactive'
			this.onstop?.()
		}
	}
	const recorders: Array<Recorder> = []
	vi.stubGlobal('MediaRecorder', Recorder)

	const sessions: Array<Speech> = []
	class Speech {
		static available = vi.fn(async () => 'available')
		static install = vi.fn(async () => true)
		processLocally = false
		lang = ''
		continuous = false
		stop = vi.fn()
		abort = vi.fn()
		onspeechstart?: () => void
		onspeechend?: () => void
		onend?: () => void
		onerror?: (input: { error: string }) => void
		onresult?: (event: { resultIndex: number; results: Array<unknown> }) => void
		start(track?: unknown) {
			if (track !== audio) throw new TypeError('Expected MediaStreamTrack')
			sessions.push(this)
		}
		emit(...finals: Array<string>) {
			this.onresult?.({
				resultIndex: 0,
				results: finals.map((transcript) => ({
					isFinal: true,
					0: { transcript },
				})),
			})
		}
	}
	const view = { SpeechRecognition: Speech }
	const frame = { contentWindow: view, remove: vi.fn(), allow: '' }
	vi.stubGlobal('window', view)
	vi.stubGlobal('document', {
		body: { append: vi.fn() },
		createElement: () => frame,
	})
	const parts: Array<Part> = []
	const beforeCommit = vi
		.fn<(part: Part) => Promise<void>>()
		.mockResolvedValue(undefined)
	chatAction.mockImplementation(async ({ data }) => {
		const action = chatActionSchema.parse(data.action)
		if (action.type !== 'stream') throw new Error('Expected a stream part.')
		parts.push(action)
		await beforeCommit(action)
		return {
			event: {
				type: 'media',
				index: action.index,
				streamId: action.stream_id,
				final: action.final,
				sourceStreamId:
					action.stream_id === broadcast.id ? undefined : broadcast.id,
			},
		}
	})
	return {
		Speech,
		sessions,
		broadcast,
		frame,
		microphone,
		audio,
		stream,
		parts,
		beforeCommit,
		finished,
		failed,
		request: { lang: 'en-US', failed, voiceTargets: [marley] },
		fragment: () =>
			recorders.at(-1)!.ondataavailable?.({ data: new Blob(['synthetic']) }),
		captions: () => parts.filter((part) => part.stream_id !== broadcast.id),
	}
}

test('a private tab preview starts no speech, and a missing pack never installs itself', async () => {
	const {
		broadcast,
		Speech,
		frame,
		microphone,
		request,
		sessions,
		failed,
		fragment,
		finished,
	} = studio()
	Speech.available.mockResolvedValue('downloadable')
	await broadcast.chooseTab()
	expect(Speech.available).not.toHaveBeenCalled()
	const support = await checkLocalSpeech()
	expect(support?.status).toBe('downloadable')
	expect(frame.allow).toBe("microphone 'none'")
	expect(frame.remove).toHaveBeenCalledOnce()
	expect(Speech.available).toHaveBeenCalledWith({
		langs: ['en-US'],
		processLocally: true,
	})
	await broadcast.start('tab', false, request)
	await advance()
	expect(microphone).not.toHaveBeenCalled()
	expect(sessions).toHaveLength(0)
	expect(Speech.install).not.toHaveBeenCalled()
	expect(failed).toHaveBeenCalledWith(expect.stringMatching(/pack/))
	fragment()
	broadcast.stop()
	await advance()
	expect(finished.mock.calls).toEqual([[]])
})

test('a browser ignoring the track argument or local-only flag cannot capture speech', async () => {
	const { Speech, frame, sessions } = studio()
	const ignored = vi.spyOn(Speech.prototype, 'start').mockImplementation(() => {
		expect(frame.remove).toHaveBeenCalled()
	})
	expect(await checkLocalSpeech()).toBeUndefined()
	expect(ignored).toHaveBeenCalledOnce()
	ignored.mockRestore()
	vi.stubGlobal('window', {
		SpeechRecognition: class {
			static available = Speech.available
			get processLocally() {
				return false
			}
			set processLocally(_enabled: boolean) {}
		},
	})
	expect(await checkLocalSpeech()).toBeUndefined()
	expect(Speech.available).not.toHaveBeenCalled()
	expect(sessions).toHaveLength(0)
})

test('tab captions wait for a committed source, pin bots once, and flush late finals at the actual stop time', async () => {
	const {
		broadcast,
		microphone,
		request,
		sessions,
		fragment,
		beforeCommit,
		captions,
		failed,
		finished,
	} = studio()
	const first = gate()
	beforeCommit.mockReturnValueOnce(first.waiting)
	await broadcast.chooseTab()
	await broadcast.start('tab', false, request)
	await advance(300)
	expect(microphone).not.toHaveBeenCalled()
	expect(sessions).toHaveLength(1)
	const live = sessions[0]!
	expect(live).toMatchObject({
		lang: 'en-US',
		processLocally: true,
		continuous: true,
	})
	live.onspeechstart?.()
	live.onresult?.({
		resultIndex: 0,
		results: [{ isFinal: false, 0: { transcript: 'draft' } }],
	})
	fragment()
	await advance(600)
	live.onspeechend?.()
	await advance(200)
	live.emit('Hey Marley, can you recap?')
	live.emit('Hey Marley, can you recap?')
	expect(captions()).toHaveLength(0)
	first.open()
	await advance()
	const initial = captions()[0]!
	expect(captions()).toEqual([
		{
			type: 'stream',
			room_id: room.id,
			stream_id: initial.stream_id,
			source_stream_id: broadcast.id,
			voice_targets: [marley],
			index: 0,
			final: false,
			cues: [
				{
					start_ms: 300,
					end_ms: 900,
					text: 'Hey Marley, can you recap?',
					speaker: { kind: 'unknown' },
				},
			],
		},
	])
	await advance(100)
	live.onspeechstart?.()
	await advance(700)
	broadcast.stop()
	expect(live.stop).toHaveBeenCalledOnce()
	await advance(300)
	live.emit('Hey Marley, can you recap?', 'Thanks.')
	live.onend?.()
	live.emit('Hey Marley, can you recap?', 'Thanks.', 'Too late.')
	await advance()
	const base = {
		type: 'stream',
		room_id: room.id,
		stream_id: initial.stream_id,
	}
	expect(captions().slice(1)).toEqual([
		{
			...base,
			index: 1,
			final: false,
			cues: [
				{
					start_ms: 1200,
					end_ms: 1900,
					text: 'Thanks.',
					speaker: { kind: 'unknown' },
				},
			],
		},
		{ ...base, index: 2, final: true },
	])
	expect(failed).not.toHaveBeenCalled()
	expect(finished.mock.calls).toEqual([[]])
})

test('a slow successful upload drains the last utterance before closing captions', async () => {
	const {
		broadcast,
		request,
		fragment,
		sessions,
		beforeCommit,
		captions,
		finished,
		failed,
	} = studio()
	await broadcast.start('audio', false, request)
	fragment()
	await advance(1_000)
	const waiting = gate()
	beforeCommit.mockReturnValueOnce(waiting.waiting)
	const live = sessions[0]!
	live.emit('First line.')
	await advance(100)
	broadcast.stop()
	live.emit('First line.', 'Keep this last line.')
	live.onend?.()
	await advance(9_000)
	expect(finished).not.toHaveBeenCalled()
	expect(failed).not.toHaveBeenCalled()
	waiting.open()
	await advance()
	expect(captions()).toMatchObject([
		{ index: 0, cues: [{ text: 'First line.' }] },
		{ index: 1, cues: [{ text: 'Keep this last line.' }] },
		{ index: 2, final: true },
	])
	expect(finished.mock.calls).toEqual([[]])
})

test('a changed bot drops out of future segments while other targets and speech continue', async () => {
	const { broadcast, request, fragment, sessions, captions, failed } = studio()
	const other = { handle: 'kody', participant_id: 'c'.repeat(32) }
	await broadcast.start('audio', false, {
		...request,
		voiceTargets: [marley, other],
	})
	fragment()
	await advance(1000)
	const live = sessions[0]!
	live.emit('Opening line.')
	await advance()
	broadcast.retainCaptionTargets(
		new Map([
			[marley.handle, { id: 'e'.repeat(32) }],
			[other.handle, { id: other.participant_id }],
		]),
	)
	await advance(61_000)
	live.emit('Opening line.', 'Still here.')
	await advance()
	expect(captions()).toMatchObject([
		{ index: 0, voice_targets: [marley, other] },
		{ index: 1, final: true },
		{ index: 0, voice_targets: [other], cues: [{ text: 'Still here.' }] },
	])
	expect(failed).not.toHaveBeenCalled()
})

test('serializes bounded Unicode batches and replays an unconfirmed write with identical contents', async () => {
	const {
		broadcast,
		request,
		fragment,
		sessions,
		beforeCommit,
		captions,
		finished,
	} = studio()
	await broadcast.start('audio', false, { ...request, voiceTargets: [] })
	fragment()
	await advance(1_500)
	const waiting = gate()
	beforeCommit
		.mockRejectedValueOnce(new TypeError('response lost'))
		.mockReturnValueOnce(waiting.waiting)
	const live = sessions[0]!
	const phrase = 'x'.repeat(999) + '🎙️' + 'z'.repeat(7_999)
	live.emit(phrase)
	await advance(300)
	live.emit(phrase, 'Another sentence.')
	expect(captions()).toHaveLength(2)
	const [first, retry] = captions()
	expect(retry).toEqual(first)
	expect(first?.cues).toHaveLength(8)
	expect(first?.voice_targets).toBeUndefined()
	expect(first?.cues?.[0]?.text).toBe('x'.repeat(999))
	waiting.open()
	await advance()
	const next = captions()[2]!
	expect(next.index).toBe(1)
	expect(next.source_stream_id).toBeUndefined()
	const lines = [...first!.cues!, ...next.cues!]
	expect(lines.map((line) => line.text).join('')).toBe(
		phrase + 'Another sentence.',
	)
	for (const [index, line] of lines.entries()) {
		expect(line.text.length).toBeLessThanOrEqual(1_000)
		expect(line.end_ms).toBeGreaterThan(line.start_ms)
		expect(line.start_ms).toBeGreaterThanOrEqual(lines[index - 1]?.end_ms ?? 0)
	}
	broadcast.stop()
	live.onend?.()
	await advance()
	expect(finished.mock.calls).toEqual([[]])
})

test('silence can restart speech and rotate a transcript while retaining the recording clock and source', async () => {
	const { broadcast, request, fragment, sessions, captions, failed } = studio()
	await broadcast.start('audio', false, request)
	fragment()
	await advance(1_000)
	const original = sessions[0]!
	original.emit('One.')
	await advance(9_000)
	original.onerror?.({ error: 'no-speech' })
	original.onend?.()
	original.emit('One.', 'Stale result.')
	await advance()
	expect(sessions).toHaveLength(2)
	await advance(91_000)
	expect(captions()).toHaveLength(2)
	expect(captions()[1]).toMatchObject({ index: 1, final: true })
	const next = sessions[1]!
	next.onspeechstart?.()
	await advance(900)
	next.emit('Two.')
	await advance()
	const fresh = captions()[2]!
	expect(fresh).toMatchObject({
		index: 0,
		source_stream_id: broadcast.id,
		voice_targets: [marley],
		cues: [{ text: 'Two.', start_ms: 101_000, end_ms: 101_900 }],
	})
	expect(fresh.stream_id).not.toBe(captions()[0]?.stream_id)
	// Simulate throttled timers during sleep, after the server expired part 0.
	vi.setSystemTime(Date.now() + 120_000)
	next.emit('Two.', 'Three.')
	await advance()
	expect(captions()[3]).toMatchObject({
		index: 0,
		source_stream_id: broadcast.id,
		cues: [{ text: 'Three.' }],
	})
	expect(captions()[3]?.stream_id).not.toBe(fresh.stream_id)
	expect(failed).not.toHaveBeenCalled()
})

test('distributes simultaneous final results and ignores a late end from the previous utterance', async () => {
	const { broadcast, request, fragment, sessions, captions } = studio()
	await broadcast.start('audio', false, request)
	await advance(200)
	const live = sessions[0]!
	live.onspeechstart?.()
	await advance(2_000)
	live.emit('First.', 'Second.')
	await advance(100)
	live.onspeechend?.()
	await advance(20_000)
	live.onresult?.({
		resultIndex: 2,
		results: [null, null, { isFinal: false, 0: { transcript: 'Thi' } }],
	})
	await advance(500)
	live.emit('First.', 'Second.', 'Third.')
	fragment()
	await advance()
	expect(captions()[0]?.cues).toMatchObject([
		{ text: 'First.', start_ms: 200, end_ms: 1_200 },
		{ text: 'Second.', start_ms: 1_200, end_ms: 2_200 },
		{ text: 'Third.', start_ms: 22_300, end_ms: 22_800 },
	])
})

test('no opt-in or insufficient room permissions leaves the media-only path alone', async () => {
	const { broadcast, request, fragment, Speech, finished, failed, parts } =
		studio({
			...room,
			actions: ['stream', 'upload'],
		})
	await broadcast.start('camera', false, request)
	fragment()
	broadcast.stop()
	await advance()
	expect(failed).toHaveBeenCalledOnce()
	expect(finished.mock.calls).toEqual([[]])
	const plain = new ChatBroadcast(room, finished)
	await plain.start('audio')
	fragment()
	plain.stop()
	await advance()
	expect(Speech.available).not.toHaveBeenCalled()
	expect(parts.map((part) => part.stream_id)).toEqual([
		broadcast.id,
		broadcast.id,
		plain.id,
		plain.id,
	])
})

test('a tab preview uses permissions at confirmation when captions become available', async () => {
	const { broadcast, request, sessions, failed } = studio({
		...room,
		actions: ['stream', 'upload'],
	})
	await broadcast.chooseTab()
	await broadcast.start('tab', false, request, room.actions)
	await advance()
	expect(sessions).toHaveLength(1)
	expect(failed).not.toHaveBeenCalled()
})

test('a tab preview also respects lost mention access at confirmation', async () => {
	const { broadcast, request, sessions, failed } = studio()
	await broadcast.chooseTab()
	await broadcast.start('tab', false, request, [
		'stream',
		'upload',
		'transcribe',
	])
	await advance()
	expect(sessions).toHaveLength(0)
	expect(failed).toHaveBeenCalledOnce()
})

test('permissions changing during device approval prevent recognition from starting', async () => {
	const {
		broadcast,
		request,
		stream,
		microphone,
		Speech,
		failed,
		fragment,
		finished,
	} = studio()
	const permission = gate()
	microphone.mockImplementationOnce(async () => {
		await permission.waiting
		return stream
	})
	const start = broadcast.start('audio', false, request)
	broadcast.revokeCaptions()
	permission.open()
	await start
	fragment()
	broadcast.stop()
	await advance()
	expect(Speech.available).not.toHaveBeenCalled()
	expect(failed).toHaveBeenCalledOnce()
	expect(finished.mock.calls).toEqual([[]])
})

test('a delayed pack check cannot start speech after the broadcast has closed', async () => {
	const { broadcast, request, fragment, Speech, sessions, finished, failed } =
		studio()
	const pack = gate()
	Speech.available.mockImplementationOnce(async () => {
		await pack.waiting
		return 'available'
	})
	await broadcast.start('audio', false, request)
	fragment()
	broadcast.stop()
	await advance()
	expect(finished.mock.calls).toEqual([[]])
	pack.open()
	await advance()
	expect(sessions).toHaveLength(0)
	expect(failed).not.toHaveBeenCalled()
})

test('a silent tab has no implicit microphone or speech input', async () => {
	const {
		broadcast,
		request,
		stream,
		microphone,
		fragment,
		Speech,
		failed,
		finished,
	} = studio()
	stream.getAudioTracks = () => []
	await broadcast.chooseTab()
	await broadcast.start('tab', false, request)
	fragment()
	broadcast.stop()
	await advance()
	expect(failed).toHaveBeenCalledWith(expect.stringMatching(/no audio/))
	expect(microphone).not.toHaveBeenCalled()
	expect(Speech.available).not.toHaveBeenCalled()
	expect(finished.mock.calls).toEqual([[]])
})

test('a stalled recognizer cannot delay the media close or publish after the stop deadline', async () => {
	const {
		broadcast,
		request,
		fragment,
		sessions,
		parts,
		captions,
		finished,
		failed,
	} = studio()
	await broadcast.start('audio', false, request)
	fragment()
	await advance(700)
	const live = sessions[0]!
	live.emit('Keep this.')
	broadcast.stop()
	await advance()
	expect(
		parts.find((part) => part.stream_id === broadcast.id && part.final),
	).toBeDefined()
	await advance(2_500)
	live.emit('Keep this.', 'Drop this.')
	live.onend?.()
	await advance()
	expect(finished.mock.calls).toEqual([[]])
	expect(failed).toHaveBeenCalledOnce()
	expect(live.abort).toHaveBeenCalledOnce()
	expect(captions()).toMatchObject([
		{ index: 0, cues: [{ text: 'Keep this.' }] },
		{ index: 1, final: true },
	])
})

test('cancellation discards queued finals, ignores late recognition and never retries an in-flight part', async () => {
	const {
		broadcast,
		request,
		fragment,
		sessions,
		beforeCommit,
		captions,
		failed,
		finished,
		audio,
	} = studio()
	await broadcast.start('audio', false, request)
	fragment()
	await advance(1_000)
	const pending = gate()
	beforeCommit.mockImplementationOnce(async () => {
		await pending.waiting
		throw new TypeError('response lost')
	})
	const live = sessions[0]!
	live.emit('Committed?')
	live.emit('Committed?', 'Queued.')
	broadcast.dispose()
	live.emit('Committed?', 'Queued.', 'Late.')
	live.onend?.()
	pending.open()
	await advance(90_000)
	expect(live.abort).toHaveBeenCalledOnce()
	expect(audio.stop).toHaveBeenCalled()
	expect(sessions).toHaveLength(1)
	expect(captions()).toHaveLength(1)
	expect(failed).not.toHaveBeenCalled()
	expect(finished).not.toHaveBeenCalled()
})

test.each(['backlog', 'speech', 'denied', 'timeout', 'revoked'])(
	'%s stops captions, reports the problem and allows further recording parts and a normal media close',
	async (problem) => {
		const {
			broadcast,
			request,
			fragment,
			sessions,
			beforeCommit,
			captions,
			parts,
			failed,
			finished,
		} = studio()
		await broadcast.start('audio', false, request)
		fragment()
		await advance(1_000)
		const live = sessions[0]!
		if (problem === 'speech')
			live.onerror?.({ error: 'language-not-supported' })
		else if (problem === 'revoked') broadcast.revokeCaptions()
		else {
			if (problem === 'denied')
				beforeCommit.mockRejectedValueOnce(new Error('access denied'))
			else beforeCommit.mockReturnValueOnce(gate().waiting)
			live.emit('First.')
			if (problem === 'backlog')
				live.emit('First.', ...Array<string>(33).fill('Next.'))
			await advance(problem === 'timeout' ? 15_000 : 0)
		}
		live.emit('First.', 'Too late.')
		expect(live.abort).toHaveBeenCalledOnce()
		expect(failed).toHaveBeenCalledOnce()
		fragment()
		broadcast.stop()
		await advance()
		expect(finished.mock.calls).toEqual([[]])
		expect(captions().length).toBeLessThanOrEqual(1)
		expect(
			parts
				.filter((part) => part.stream_id === broadcast.id)
				.map((part) => [part.index, part.final]),
		).toEqual([
			[0, false],
			[1, false],
			[2, true],
		])
	},
)
