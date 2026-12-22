// Offline demonstration using the ten-second synthetic fixture. Encode one
// WebM recording. Part two has no file header. Keep a single decoder open
// across both deliveries, as an agent would for a MediaRecorder broadcast.
import { execFileSync, spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { recognizeLocally } from './whisper.mjs'

function recording(stereo) {
	const bytes = execFileSync(
		'ffmpeg',
		[
			'-nostdin',
			'-v',
			'error',
			'-i',
			stereo,
			'-t',
			'10',
			'-c:a',
			'libopus',
			'-b:a',
			'64k',
			'-vbr',
			'off',
			'-f',
			'webm',
			'-cluster_time_limit',
			'500',
			'-live',
			'1',
			'pipe:1',
		],
		{ timeout: 10000 },
	)
	const split = Math.floor(bytes.length * 0.56)
	return [bytes.subarray(0, split), bytes.subarray(split)]
}

// 16 kHz, signed 16-bit PCM in two channels. The fixture has a known
// silence at 4.5 s. In a real service use speech boundaries and a streaming
// recognizer. Never assume a network chunk ends on a word or frame.
const bytesPerMs = 16 * 2 * 2
const rawPcm = ['-f', 's16le', '-ar', '16000', '-ac', '2']
function openDecoder(model) {
	const child = spawn(
		'ffmpeg',
		[
			'-nostdin',
			'-v',
			'error',
			'-protocol_whitelist',
			'pipe',
			'-f',
			'webm',
			'-probesize',
			'2048',
			'-analyzeduration',
			'0',
			'-i',
			'pipe:0',
			'-t',
			'11',
			'-map',
			'0:a:0',
			'-c:a',
			'pcm_s16le',
			...rawPcm,
			'-flush_packets',
			'1',
			'pipe:1',
		],
		{ timeout: 60000, stdio: ['pipe', 'pipe', 'inherit'] },
	)
	const pcm = child.stdout[Symbol.asyncIterator]()
	const exit = new Promise((resolve) => child.once('close', resolve))
	// A stalled or failed decoder closes its input and output. Report the
	// status through the iterator and exit check instead of an uncaught EPIPE.
	child.stdin.on('error', () => child.kill())
	let pending = Buffer.alloc(0)
	let startMs = 0
	return {
		async accept(part, final) {
			if (final) child.stdin.end(part)
			else child.stdin.write(part)
			const cut = 4500 * bytesPerMs
			while (final || pending.length < cut) {
				const chunk = await pcm.next()
				if (chunk.done) {
					assert.ok(
						final,
						'Expected the first speech before the decoder closed',
					)
					assert.equal(await exit, 0)
					break
				}
				pending = Buffer.concat([pending, chunk.value])
				assert.ok(pending.length <= 11000 * bytesPerMs)
			}
			const samples = final ? pending : pending.subarray(0, cut)
			pending = pending.subarray(samples.length)
			const bytes = execFileSync(
				'ffmpeg',
				['-v', 'error', ...rawPcm, '-i', 'pipe:0', '-f', 'wav', 'pipe:1'],
				{ input: samples, timeout: 5000 },
			)
			const lines = recognizeLocally({ bytes, layout: 'tab-mic' }, model)
			const cues = lines.map(({ start_ms, end_ms, text, channel }) => ({
				start_ms: startMs + start_ms,
				end_ms: startMs + end_ms,
				text,
				speaker:
					channel === 0 || channel === 1
						? { kind: 'channel', channel }
						: { kind: 'unknown' },
			}))
			startMs += samples.length / bytesPerMs
			return cues
		},
		close() {
			if (child.exitCode === null) child.kill()
		},
	}
}

export async function verifyLiveAudio({
	stereo,
	model,
	call,
	invoke,
	id,
	source,
	self,
	expectDelivery,
}) {
	const source_stream_id = crypto.randomUUID()
	const stream_id = crypto.randomUUID()
	const bytes = recording(stereo)
	// Both artificial parts fit in one relay request. Larger deliveries must
	// be reassembled by part index and offset before feeding the decoder.
	assert.ok(bytes.every((part) => part.length > 0 && part.length <= 65536))
	const decoder = openDecoder(model)
	let thread
	try {
		for (const [index, data] of bytes.entries()) {
			const final = index === bytes.length - 1
			const part = await invoke('append', {
				stream_id: source_stream_id,
				index,
				upload_id: crypto.randomUUID(),
				media_type: 'audio/webm',
				...(index === 0 && {
					audio_layout: 'tab-mic',
					title: 'Live studio test',
				}),
				content: data.toString('base64'),
				final,
			})
			thread ??= part.thread_id
			const audio = await expectDelivery('dispatch')
			assert.equal(audio.event, 'chat.stream')
			assert.equal(audio.actor.id, source)
			assert.equal(audio.media_type, 'audio/webm')
			assert.equal(audio.audio_layout, 'tab-mic')
			assert.equal(audio.stream_id, source_stream_id)
			assert.equal(audio.sequence, part.sequence)
			assert.equal(audio.part_index, index)
			assert.equal(audio.thread_id, thread)
			assert.equal(audio.final, final)
			assert.equal(audio.interrupted, false)
			assert.equal(audio.offset, 0)
			assert.equal(audio.next_offset, null)
			const received = Buffer.from(audio.content, 'base64')
			assert.deepEqual(received, data)
			const cues = await decoder.accept(received, final)
			assert.equal(cues.length, 1)
			assert.equal(cues[0].speaker.channel, index)
			assert.match(cues[0].text, final ? /lighthouse/i : /pier dark/i)
			const { event } = await call('chatStream', {
				room_id: id,
				stream_id,
				index,
				cues,
				final,
				...(index === 0 && { source_stream_id }),
			})
			const text = await expectDelivery('live-notes')
			assert.equal(text.event, 'chat.transcript')
			assert.equal(text.actor.id, self)
			assert.equal(text.sequence, event.sequence)
			assert.equal(text.source_stream_id, source_stream_id)
			assert.equal(text.stream_id, stream_id)
			assert.equal(text.part_index, index)
			assert.equal(text.thread_id, thread)
			assert.equal(text.final, final)
			assert.deepEqual(text.cues, cues)
			assert.equal('content' in text, false)
			const sourcePage = await call('chatStreamRead', {
				room_id: id,
				stream_id: source_stream_id,
				from: 0,
			})
			assert.equal(sourcePage.final, final)
			assert.equal(sourcePage.parts.length, index + 1)
			console.log(
				final
					? 'PASS: the same decoder read the remaining WebM bytes and the microphone line stayed in the thread'
					: 'PASS: local Whisper captioned tab audio and a subscriber received it before recording ended',
			)
		}
	} finally {
		decoder.close()
	}
}
