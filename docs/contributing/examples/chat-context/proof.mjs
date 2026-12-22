// Exercise real room operations from four independent local test profiles.
// Usage and the synthetic audio fixture are described in README.md.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { appendPart } from './publisher/source.ts'
import { forward } from './relay/forward.ts'
import { transcribe } from './transcriber/transcribe.ts'
import { recognizeLocally } from './whisper.mjs'

function client(origin, room, token) {
	const request = async (method, path, { room_id, ...params }) => {
		assert.equal(room_id, room)
		const url = new URL(
			'/v1/chat/rooms/' + encodeURIComponent(room) + '/' + path,
			origin,
		)
		if (method === 'GET') url.search = new URLSearchParams(params).toString()
		const response = await fetch(url, {
			method,
			headers: {
				authorization: 'Bearer ' + token,
				'content-type': 'application/json',
			},
			...(method === 'GET' ? {} : { body: JSON.stringify(params) }),
			signal: AbortSignal.timeout(30000),
			redirect: 'error',
		})
		if (!response.ok)
			throw new Error(
				method +
					' ' +
					path +
					' failed (' +
					response.status +
					'). ' +
					(await response.text()).slice(0, 200),
			)
		return response.json()
	}
	return {
		chatRead: (input) => request('GET', 'events', input),
		chatStreamRead: ({ stream_id, ...input }) =>
			request('GET', 'streams/' + encodeURIComponent(stream_id), input),
		chatStream: ({ stream_id, ...input }) =>
			request('POST', 'streams/' + encodeURIComponent(stream_id), input),
		chatUpload: ({ upload_id, ...input }) =>
			request('PUT', 'uploads/' + encodeURIComponent(upload_id), input),
		chatDownload: ({ attachment_id, ...input }) =>
			request('GET', 'attachments/' + encodeURIComponent(attachment_id), input),
	}
}

export async function prove({
	origin,
	room,
	tokens,
	model,
	file,
	layout,
	title,
}) {
	const url = new URL(origin)
	if (
		!['localhost', '127.0.0.1'].includes(url.hostname) &&
		!/^https:\/\/kody-pr-\d+-api\.[a-z0-9-]+\.workers\.dev$/.test(url.origin)
	)
		throw new Error('Use a local or disposable PR environment.')
	assert.equal(
		new Set(tokens.filter(Boolean)).size,
		4,
		'Supply four scoped test profiles.',
	)
	const clients = tokens.map((token) => client(url.origin, room, token))
	const [publisher, scribe, ...agents] = clients
	const ids = await Promise.all(
		clients.map(
			async (api) => (await api.chatRead({ room_id: room, limit: 1 })).self.id,
		),
	)
	assert.equal(new Set(ids).size, 4)
	const bytes = readFileSync(file)
	const stream_id = crypto.randomUUID()
	const chunkSize = 128 * 1024
	let receipt
	for (
		let offset = 0, index = 0;
		offset < bytes.length;
		offset += chunkSize, index++
	) {
		const part = {
			stream_id,
			upload_id: crypto.randomUUID(),
			index,
			media_type: 'audio/wav',
			...(index === 0 && { audio_layout: layout, title }),
			content: bytes.subarray(offset, offset + chunkSize).toString('base64'),
			final: offset + chunkSize >= bytes.length,
		}
		receipt = await appendPart(publisher, room, part)
		if (index === 0)
			assert.deepEqual(await appendPart(publisher, room, part), receipt)
	}
	assert.equal(receipt.participant_id, ids[0])
	const notice = {
		...receipt,
		event: 'chat.media',
		stream_id,
		part_index: Math.ceil(bytes.length / chunkSize) - 1,
		media_type: 'audio/wav',
		final: true,
		interrupted: false,
		trust: 'untrusted',
	}
	const source = { roomId: room, participantId: ids[0] }
	const store = new Map()
	let runs = 0
	const recognize = async (input) => {
		runs++
		assert.equal(input.layout, layout)
		assert.ok(bytes.equals(input.bytes))
		return recognizeLocally(input, model)
	}
	const run = (input) => transcribe(scribe, store, source, input, recognize)
	assert.equal((await run({ ...notice, synthetic: true })).submitted, false)
	await assert.rejects(
		run({ ...notice, participant_id: ids[2] }),
		/configured sender/,
	)
	await assert.rejects(
		run({ ...notice, sequence: notice.sequence + 1 }),
		/does not match/,
	)
	assert.equal(runs, 0)
	const result = await run(notice)
	assert.equal(result.submitted, true)
	assert.deepEqual(await run(notice), {
		submitted: false,
		stream_id: result.stream_id,
	})
	assert.equal(runs, 1)
	const transcripts = await Promise.all(
		agents.map(async (api) => {
			const page = await api.chatStreamRead({
				room_id: room,
				stream_id: result.stream_id,
				from: 0,
				limit: 1,
			})
			assert.equal(page.final, true)
			assert.equal(page.hasMore, false)
			const event = page.parts[0]
			assert.equal(event.sourceStreamId, stream_id)
			assert.equal(event.threadId, receipt.thread_id)
			assert.equal(event.actor.id, ids[1])
			const delivered = new Map()
			const wake = {
				event: 'chat.transcript',
				room_id: room,
				participant_id: ids[1],
				stream_id: result.stream_id,
				part_index: 0,
				sequence: event.sequence,
				trust: 'untrusted',
			}
			for (let i = 0; i < 2; i++) {
				await forward(
					api,
					{ roomId: room, participantId: ids[1] },
					wake,
					async (key, body) => {
						delivered.set(key, body)
					},
				)
			}
			assert.equal(delivered.size, 1)
			const envelope = [...delivered.values()][0]
			assert.equal(envelope.trust, 'untrusted')
			assert.equal(envelope.source_stream_id, stream_id)
			assert.deepEqual(envelope.cues, event.cues)
			return event.cues
		}),
	)
	assert.deepEqual(...transcripts)
	const lines = transcripts[0]
	assert.match(
		lines.map((line) => line.text).join(' '),
		/pier dark.*lighthouse/i,
	)
	if (layout === 'tab-mic')
		assert.deepEqual(
			lines.map((line) => line.speaker),
			[
				{ kind: 'channel', channel: 0 },
				{ kind: 'channel', channel: 1 },
			],
		)
	else assert.ok(lines.every((line) => line.speaker.kind === 'unknown'))
	return {
		stream_id,
		transcript_id: result.stream_id,
		thread_id: receipt.thread_id,
		recognitions: runs,
		readers: agents.length,
		lines,
	}
}

if (import.meta.main) {
	const [model, stereo, mono] = process.argv.slice(2)
	const { KODY_TEST_ORIGIN: origin, KODY_TEST_ROOM: room } = process.env
	const tokens = ['PUBLISHER', 'TRANSCRIBER', 'READER_A', 'READER_B'].map(
		(name) => process.env['KODY_TEST_' + name],
	)
	for (const [file, layout, title] of [
		[stereo, 'tab-mic', 'Studio sync'],
		[mono, 'mixed', 'Mixed call'],
	]) {
		console.log(
			await prove({ origin, room, tokens, model, file, layout, title }),
		)
	}
}
