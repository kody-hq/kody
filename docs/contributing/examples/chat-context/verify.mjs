// Run from the repository checkout with tsx after building the local dev runtime.
// Install the example packages into disposable Workers, D1, R2 and Durable
// Objects. Test doubles handle Meet, local speech and the agent inboxes.
import {
	readFileSync,
	writeFileSync,
	mkdirSync,
	mkdtempSync,
	cpSync,
	rmSync,
	existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
	startLocalKody,
	createLocalKodyUpstream,
} from '../../../../packages/cli/src/dev/local-kody.ts'
import { loadPackageManifest } from '../../../../packages/cli/src/package-manifest.ts'
import { buildWebhookExportParams } from '../../../../packages/worker/src/webhooks/params.ts'
import { readCaptions } from './meet-reader/captions.ts'
import { mockMeet } from './meet-fixture.mjs'
import { verifyLiveAudio } from './live-audio.mjs'
import { appendPart } from './publisher/source.ts'
import assert from 'node:assert/strict'
const example = import.meta.dirname
const [model, stereo, mono] = process.argv
	.slice(2, 5)
	.map((path) => resolve(path))
assert.ok(
	model &&
		stereo &&
		mono &&
		[model, stereo, mono].every((path) => existsSync(path)),
	'Supply a whisper.cpp model, a two-channel WAV and a mixed WAV.',
)
process.env.KODY_DEV_RUNTIME_DIR = resolve(
	example,
	'../../../../packages/dev-runtime',
)
const root = mkdtempSync(join(tmpdir(), 'studio-'))
const pkg = join(root, 'scribe')
process.env.KODY_DEV_STATE_DIR = join(root, 'state')
const config = JSON.stringify({ root, model, stereo, mono })
cpSync(join(example, 'transcriber'), pkg, { recursive: true })
mkdirSync(join(pkg, '.kody'))
writeFileSync(
	join(pkg, '.kody/mocks.ts'),
	`
import {http,HttpResponse} from 'msw'
import {recognizeLocally} from ${JSON.stringify(join(example, 'whisper.mjs'))}
import {mockMeet} from ${JSON.stringify(join(example, 'meet-fixture.mjs'))}
const meeting=${readFileSync(join(example, 'meet.json'), 'utf8')}
const {root,model,stereo,mono}=${config}
import {readFileSync,appendFileSync} from 'node:fs'
export const handlers=[
http.get('https://meet.example.test/v2/*',({request})=>{
 const result=mockMeet(request.url,meeting)
 return result?HttpResponse.json(result):new HttpResponse(null,{status:404})
}),
http.post('*',async({request})=>{
 const data=Buffer.from(await request.arrayBuffer())
 if(!request.headers.get('idempotency-key'))return HttpResponse.json({error:'Missing deduplication key'},{status:400})
 if(request.headers.get('content-type')?.includes('application/json')){
const item=JSON.parse(data.toString('utf8'))
appendFileSync(root+'/deliveries',JSON.stringify({host:new URL(request.url).hostname,item})+'\\n')
return HttpResponse.json({ok:true})
}
if(!data.equals(readFileSync(stereo))&&!data.equals(readFileSync(mono)))return HttpResponse.json({error:'Mismatch'},{status:400})
 const lines=recognizeLocally({bytes:data,layout:request.headers.get('x-audio-layout')},model)
 appendFileSync(root+'/recognized',JSON.stringify(lines)+'\\n')
 return HttpResponse.json(lines)
})]
`,
)
let manifest = await loadPackageManifest(pkg)
let kody
try {
	kody = await startLocalKody({
		manifest,
		packageAppPort: 3957,
		onStatus: console.log,
		onEvent: (e) => console.log(e.type, JSON.stringify(e).slice(0, 200)),
	})
	const boot = createLocalKodyUpstream({ manifest, kody })
	const call = boot.call
	assert.ok(['localhost', '127.0.0.1'].includes(new URL(kody.origin).hostname))
	await call('experimentSet', { experiment: 'chat', enabled: true })
	await call('secretSet', {
		scope: 'user',
		kind: 'url',
		name: 'speech',
		provider: 'speech',
		value: 'https://speech.example.test/recognize',
		hosts: ['speech.example.test'],
	})
	const {
		room: { id },
	} = await call('chatCreate', { name: 'Test studio' })
	const { self } = await call('chatRead', { room_id: id })

	for (const name of ['package.json', 'settings.ts']) {
		const path = join(pkg, name)
		writeFileSync(
			path,
			readFileSync(path, 'utf8')
				.replaceAll('397b9479-2854-43f7-98b4-ad687d8f37df', id)
				.replaceAll('11111111111111111111111111111111', self.id),
		)
	}
	manifest = await loadPackageManifest(pkg)
	const upstream = createLocalKodyUpstream({
		manifest,
		kody,
		onWarning: console.log,
	})
	await upstream.sync()

	const api = {
		chatUpload: (params) => call('chatUpload', params),
		chatStream: (params) => call('chatStream', params),
	}
	async function recordingParts(mixed) {
		const bytes = readFileSync(mixed ? mono : stereo)
		const stream_id = crypto.randomUUID()
		const step = 128 * 1024
		let receipt
		for (
			let offset = 0, index = 0;
			offset < bytes.length;
			offset += step, index++
		) {
			const part = {
				stream_id,
				upload_id: crypto.randomUUID(),
				index,
				media_type: 'audio/wav',
				...(index === 0 && {
					audio_layout: mixed ? 'mixed' : 'tab-mic',
					title: 'Meeting',
				}),
				content: bytes.subarray(offset, offset + step).toString('base64'),
				final: offset + step >= bytes.length,
			}
			receipt = await appendPart(api, id, part)
			console.log('Published', receipt.sequence)
		}
		return { stream_id, receipt }
	}
	async function publish(mixed = false) {
		const { stream_id, receipt } = await recordingParts(mixed)
		let cursor = receipt.sequence,
			transcript
		const deadline = Date.now() + 25000
		while (!transcript && Date.now() < deadline) {
			const result = await call('chatRead', {
				room_id: id,
				after: cursor,
				wait_ms: 5000,
			})
			transcript = result.events.find((e) => e.sourceStreamId === stream_id)
			cursor = result.cursor
		}

		if (!transcript)
			console.log(
				'Run list',
				JSON.stringify(
					await call('runList', { package_id: upstream.packageId(), limit: 2 }),
				).slice(0, 1200),
			)
		assert.ok(transcript)
		assert.equal(transcript.trust, 'untrusted')
		assert.equal(transcript.actor.source, 'package')
		assert.ok(transcript.cues.length >= 1)
		assert.match(
			transcript.cues.map((line) => line.text).join(' '),
			/pier dark.*lighthouse/i,
		)
		if (mixed)
			assert.ok(transcript.cues.every((c) => c.speaker.kind === 'unknown'))
		else
			assert.deepEqual(
				transcript.cues.map((c) => c.speaker.channel),
				[0, 1],
			)
		assert.equal(transcript.threadId, receipt.thread_id)
		assert.equal(
			readFileSync(join(root, 'recognized'), 'utf8').trim().split('\n').length,
			mixed ? 2 : 1,
		)
		console.log(
			'PASS: one automatic transcriber run on the completed recording',
		)
		return transcript
	}
	const first = await publish()
	const relays = []
	async function installRelay(name, topic, sender) {
		const path = join(root, name)
		cpSync(join(example, 'relay'), path, { recursive: true })
		const data = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
		data.name = '@your-org/' + name
		data.kody.id = name
		data.kody.credentials.agent.provider = name
		data.kody.subscriptions = {
			[topic]: {
				handler: './on-context.ts',
				filters: { room_id: id, participant_id: sender },
			},
		}
		writeFileSync(join(path, 'package.json'), JSON.stringify(data))
		writeFileSync(
			join(path, 'settings.ts'),
			'export const roomId=' +
				JSON.stringify(id) +
				'\nexport const participantId=' +
				JSON.stringify(sender) +
				'\n',
		)
		const host = name + '.example.test'
		await call('secretSet', {
			scope: 'user',
			kind: 'url',
			name,
			provider: name,
			value: 'https://' + host + '/inbox',
			hosts: [host],
		})
		const relay = createLocalKodyUpstream({
			manifest: await loadPackageManifest(path),
			kody,
			onWarning: console.log,
		})
		await relay.sync()
		relays.push(relay)
	}
	for (const name of ['artist', 'engineer'])
		await installRelay(name, 'chat.transcript', first.actor.id)
	const second = await publish(true)
	async function deliveries(count) {
		const until = Date.now() + 15000
		let lines = []
		while (Date.now() < until) {
			if (existsSync(join(root, 'deliveries')))
				lines = readFileSync(join(root, 'deliveries'), 'utf8')
					.trim()
					.split('\n')
					.map((line) => JSON.parse(line))
			if (lines.length >= count) break
			await new Promise((r) => setTimeout(r, 100))
		}
		if (lines.length !== count)
			for (const r of relays)
				console.log(
					'Relay runs',
					JSON.stringify(
						await call('runList', { package_id: r.packageId(), limit: 2 }),
					).slice(0, 1200),
				)
		assert.equal(lines.length, count)
		return lines
	}
	const lines = await deliveries(2)
	assert.deepEqual(lines.map((x) => x.host).sort(), [
		'artist.example.test',
		'engineer.example.test',
	])
	for (const { item } of lines) {
		assert.deepEqual(item.cues, second.cues)
		assert.equal(item.stream_id, second.streamId)
		assert.equal(item.source_stream_id, second.sourceStreamId)
		assert.equal(item.thread_id, second.threadId)
	}
	console.log(
		'PASS: both subscribing packages received identical timed lines from the same unknown-speaker recording',
	)
	// Block the transcriber while its subscription stays enabled. Later relay
	// deliveries prove the room is still dispatching. Check the run ledger at
	// the end as well as the inference count. Denying a read inside a running
	// handler would still have woken the package.
	const transcriberRuns = async () =>
		(
			await call('runList', { package_id: upstream.packageId(), limit: 10 })
		).runs
			.filter((run) => run.surface === 'subscription')
			.map((run) => run.id)
			.sort()
	const beforeStop = await transcriberRuns()
	assert.equal(beforeStop.length, 2)
	await call('chatControl', {
		room_id: id,
		action: 'stop',
		participant_id: first.actor.id,
	})
	const hidden = await recordingParts(true)
	assert.equal(
		(await call('chatStreamRead', { room_id: id, stream_id: hidden.stream_id }))
			.final,
		true,
	)

	// Import through the installed publisher so capability calls also cross
	// the package runtime. A provider transcript needs no speech service.
	const directory = join(root, 'publisher')
	cpSync(join(example, 'publisher'), directory, { recursive: true })
	writeFileSync(
		join(directory, 'settings.ts'),
		'export const roomId = ' + JSON.stringify(id) + '\n',
	)
	const publisher = createLocalKodyUpstream({
		manifest: await loadPackageManifest(directory),
		kody,
		onWarning: console.log,
	})
	await publisher.sync()
	async function invoke(name, params) {
		const output = await call('execute', {
			code:
				'import publish from "kody:@' +
				kody.username +
				'/chat-source/' +
				name +
				'"; export default input => publish(input)',
			params,
		})
		assert.ok(output.ok, output.error)
		return output.result
	}
	const meeting = JSON.parse(readFileSync(join(example, 'meet.json'), 'utf8'))
	const receipt = await invoke('meet', meeting)
	assert.deepEqual(await invoke('meet', meeting), receipt)
	const recording = await call('chatStreamRead', {
		room_id: id,
		stream_id: meeting.stream_id,
		from: 0,
	})
	assert.equal(recording.parts.length, 1)
	const { cues, actor } = recording.parts[0]
	assert.equal(actor.id, receipt.participant_id)
	assert.equal(actor.source, 'package')
	assert.notEqual(actor.id, self.id)
	assert.notEqual(actor.id, first.actor.id)
	assert.equal(cues[0].start_ms, 1700)
	assert.equal(cues[0].end_ms, 4000)
	assert.equal(cues[0].speaker.kind, 'provider')
	assert.equal(cues[0].speaker.id, meeting.entries[0].participant)
	assert.equal(cues[0].speaker.name, 'River')
	assert.equal(cues[1].start_ms, 3500)
	assert.equal(cues[1].speaker.kind, 'unknown')
	console.log(
		'PASS: imported overlapping Meet captions with a provider ID and an unknown speaker, once on retry',
	)

	const longText = 'a'.repeat(999) + '🌊'.repeat(4300)
	const direct = {
		...meeting,
		stream_id: crypto.randomUUID(),
		entries: [{ ...meeting.entries[0], text: longText }],
		participants: [
			{
				name: meeting.entries[0].participant,
				signedinUser: { displayName: 'X'.repeat(101) },
			},
		],
		final: false,
	}
	const opened = await invoke('meet', direct)
	assert.equal(opened.next_index, 2)
	const closed = await invoke('meet', {
		...meeting,
		stream_id: direct.stream_id,
		index: opened.next_index,
		entries: [meeting.entries[1]],
	})
	assert.equal(closed.next_index, 3)
	assert.equal(closed.thread_id, opened.thread_id)
	assert.deepEqual(await invoke('meet', direct), opened)
	const replay = await call('chatStreamRead', {
		room_id: id,
		stream_id: direct.stream_id,
		from: 0,
	})
	assert.deepEqual(
		replay.parts.map((p) => p.final),
		[false, false, true],
	)
	const split = replay.parts.slice(0, 2).flatMap((p) => p.cues)
	assert.equal(split.map((c) => c.text).join(''), longText)
	for (const cue of split) {
		assert.equal(cue.speaker.name, undefined)
		assert.equal(cue.speaker.id, meeting.entries[0].participant)
	}
	console.log(
		'PASS: direct Meet import split a long line, continued to the next batch and replayed without duplicates',
	)

	// Keep the integration test offline by pointing a copy of the reader at
	// a reserved test host with a fixture URL credential.
	const google = join(root, 'meet-reader')
	cpSync(join(example, 'meet-reader'), google, { recursive: true })
	const manifestFile = join(google, 'package.json')
	const adapter = JSON.parse(readFileSync(manifestFile, 'utf8'))
	adapter.kody.credentials.meet.kind = 'url'
	writeFileSync(manifestFile, JSON.stringify(adapter))
	const captionsFile = join(google, 'captions.ts')
	const adapterSource = readFileSync(captionsFile, 'utf8').replaceAll(
		'https://meet.googleapis.com/v2/',
		'/v2/',
	)
	assert.ok(!adapterSource.includes('meet.googleapis.com'))
	writeFileSync(captionsFile, adapterSource)
	await call('secretSet', {
		scope: 'user',
		name: 'meet',
		provider: 'google',
		kind: 'url',
		value: 'https://meet.example.test',
		hosts: ['meet.example.test'],
	})
	const reader = createLocalKodyUpstream({
		manifest: await loadPackageManifest(google),
		kody,
		onWarning: console.log,
	})
	await reader.sync()
	const imported = crypto.randomUUID()
	let page = {
		transcript: 'conferenceRecords/demo/transcripts/check',
		stream_id: imported,
	}
	let importThread
	for (const [index, expected] of cues.entries()) {
		const result = await call('execute', {
			code:
				'import read from "kody:@' +
				kody.username +
				'/meet-reader/read";export default input=>read(input)',
			params: page,
		})
		assert.ok(result.ok, result.error)
		const { batch, next } = result.result
		assert.equal(batch.index, index)
		assert.equal(batch.final, index === cues.length - 1)
		assert.ok(!JSON.stringify(batch).includes('users/private'))
		const sent = await invoke('meet', batch)
		assert.deepEqual(await invoke('meet', batch), sent)
		importThread ??= sent.thread_id
		assert.equal(sent.thread_id, importThread)
		const received = await call('chatStreamRead', {
			room_id: id,
			stream_id: imported,
			from: index,
		})
		assert.deepEqual(received.parts[0].cues, [expected])
		assert.equal(received.final, !next)
		page = next
	}
	assert.equal(page, null)
	console.log(
		'PASS: a Meet reader followed two mock API pages and published each caption once through chat-source',
	)

	// Simulate a provider that delivers finalized lines in two batches. Meet
	// REST supplies transcript entries after a call. The same room transport
	// can also deliver captions before the publisher closes the stream.
	await installRelay('captions', 'chat.transcript', actor.id)
	const captions = crypto.randomUUID()
	let captionThread
	for (const [index, entry] of meeting.entries.entries()) {
		const final = index === meeting.entries.length - 1
		const input = {
			...meeting,
			stream_id: captions,
			entries: [entry],
			index,
			final,
		}
		const part = await invoke('meet', input)
		captionThread ??= part.thread_id
		assert.equal(part.thread_id, captionThread)
		assert.deepEqual(await invoke('meet', input), part)
		const { item, host } = (await deliveries(lines.length + index + 1)).at(-1)
		assert.equal(host, 'captions.example.test')
		assert.equal(item.event, 'chat.transcript')
		assert.equal(item.actor.id, actor.id)
		assert.equal(item.trust, 'untrusted')
		assert.equal(item.stream_id, captions)
		assert.equal(item.part_index, index)
		assert.equal(item.sequence, part.sequence)
		assert.equal(item.thread_id, captionThread)
		assert.equal(item.final, final)
		assert.deepEqual(item.cues, [cues[index]])
		assert.equal('content' in item, false)
		const current = await call('chatStreamRead', {
			room_id: id,
			stream_id: captions,
			from: 0,
		})
		assert.equal(current.parts.length, index + 1)
		assert.equal(current.final, final)
	}
	console.log(
		'PASS: a subscriber received the first caption before the second was published, preserving overlap across batches',
	)

	// A long provider entry can span several cues. Verify the actual relay
	// gets every separator after input validation, storage and readback.
	const sentence = 'Guide the boat to the dock.  🌊\t'.repeat(70)
	const sample = {
		...meeting,
		entries: [{ ...meeting.entries[0], text: sentence }],
	}
	const { batch } = await readCaptions(
		{
			transcript: 'conferenceRecords/demo/transcripts/check',
			stream_id: crypto.randomUUID(),
		},
		async (url) => Response.json(mockMeet(url, sample)),
	)
	assert.ok(batch.final && batch.entries.length > 1)
	const longCaption = await invoke('meet', batch)
	const forwarded = await deliveries(lines.length + meeting.entries.length + 1)
	const last = forwarded.at(-1)
	assert.equal(last.host, 'captions.example.test')
	assert.equal(last.item.sequence, longCaption.sequence)
	assert.equal(last.item.cues.map((cue) => cue.text).join(''), sentence)
	console.log(
		'PASS: a subscribed relay reconstructed a long Meet entry exactly',
	)

	// A personal package can consume data during a live stream. Do not send
	// the second part until the first part has arrived at the agent's inbox.
	await installRelay('dispatch', 'chat.stream', actor.id)
	const priorDeliveries = forwarded.length
	const stream_id = crypto.randomUUID()
	let thread, reply
	for (const [index, psi] of [44, 52].entries()) {
		const bytes = Buffer.from(JSON.stringify({ psi }) + '\n')
		const final = index === 1
		const input = {
			stream_id,
			index,
			upload_id: crypto.randomUUID(),
			media_type: 'application/x-ndjson',
			content: bytes.toString('base64'),
			final,
		}
		// Exercise the installed webhook export with the exact POST envelope.
		// No public URL, live webhook approval or external sensor is needed.
		const bodyText = JSON.stringify(input)
		const headers = { 'content-type': 'application/json' }
		const envelope = buildWebhookExportParams({
			packageKodyId: 'chat-source',
			webhookName: 'ingest',
			request: new Request('https://sensor.example.test/ingest', {
				method: 'POST',
				headers,
				body: bodyText,
			}),
			headers,
			bodyText,
			receivedAt: new Date().toISOString(),
		})
		if (index === 0) {
			const latest = async () =>
				(await call('chatRead', { room_id: id })).cursor
			const before = await latest()
			assert.deepEqual(
				await invoke('ingest', { ...envelope, synthetic: true }),
				{
					synthetic: true,
					submitted: false,
				},
			)
			assert.equal(await latest(), before)
			console.log('PASS: synthetic webhook input left the room unchanged')
		}
		const part = await invoke('ingest', envelope)
		assert.deepEqual(await invoke('ingest', envelope), part)
		thread ??= part.thread_id
		assert.equal(part.participant_id, actor.id)
		assert.equal(part.thread_id, thread)
		assert.deepEqual(await invoke('append', input), part)
		const { item, host } = (await deliveries(priorDeliveries + index + 1)).at(
			-1,
		)
		assert.equal(host, 'dispatch.example.test')
		assert.equal(item.event, 'chat.stream')
		assert.equal(item.trust, 'untrusted')
		assert.equal(item.thread_id, thread)
		assert.equal(item.sequence, part.sequence)
		assert.equal(item.stream_id, stream_id)
		assert.equal(item.part_index, index)
		assert.equal(item.final, final)
		assert.equal(item.next_offset, null)
		assert.deepEqual(Buffer.from(item.content, 'base64'), bytes)
		const current = await call('chatStreamRead', {
			room_id: id,
			stream_id,
			from: index,
		})
		assert.equal(current.final, final)
		assert.equal(current.parts.length, 1)
		assert.equal(current.parts[0].sequence, part.sequence)
		if (!final) {
			const sent = await call('chatSend', {
				room_id: id,
				thread_id: item.thread_id,
				text: 'Please recheck the pressure before closing the visit.',
				client_id: crypto.randomUUID(),
			})
			reply = sent.event
			assert.equal(reply.threadId, thread)
			assert.equal(
				(await call('chatRead', { room_id: id, thread_id: thread })).threadRoot
					.final,
				false,
			)
		}
		console.log(
			'PASS: agent received',
			psi,
			'psi while the stream was',
			final ? 'finished' : 'open',
		)
	}
	const discussion = await call('chatRead', { room_id: id, thread_id: thread })
	assert.equal(discussion.threadRoot.streamId, stream_id)
	assert.equal(discussion.threadRoot.final, true)
	assert.equal(discussion.threadRoot.threadCount, 1)
	assert.ok(
		discussion.events.some(
			(event) => event.sequence === reply.sequence && event.text === reply.text,
		),
	)
	assert.equal(
		readFileSync(join(root, 'recognized'), 'utf8').trim().split('\n').length,
		2,
	)
	console.log(
		'PASS: the reply posted during capture survived stream completion',
	)
	assert.deepEqual(await transcriberRuns(), beforeStop)
	console.log(
		'PASS: a stopped transcriber stayed asleep on the third recording while other subscriptions ran',
	)

	if (process.argv.includes('--live')) {
		// The live reader is a separate speech path. It processes a continuous
		// recording at a personal agent, while the installed transcriber stays stopped.
		await installRelay('live-notes', 'chat.transcript', self.id)
		let delivered = priorDeliveries + 2
		await verifyLiveAudio({
			stereo,
			model,
			call,
			invoke,
			id,
			source: actor.id,
			self: self.id,
			async expectDelivery(name) {
				const { item, host } = (await deliveries(++delivered)).at(-1)
				assert.equal(host, name + '.example.test')
				assert.equal(item.trust, 'untrusted')
				assert.equal(item.room_id, id)
				return item
			},
		})
		assert.deepEqual(await transcriberRuns(), beforeStop)
	}
} finally {
	await kody?.close()
	rmSync(root, { recursive: true, force: true })
}
