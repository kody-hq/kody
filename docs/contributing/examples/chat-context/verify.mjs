// Run from the repository checkout with tsx after building the local dev runtime.
// Install three actual packages into disposable Workers, D1, R2 and Durable
// Objects. Only the speech endpoint and the two inboxes are local HTTP doubles.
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
import { appendPart } from './publisher/source.ts'
import assert from 'node:assert/strict'
const example = import.meta.dirname
const [model, stereo, mono] = process.argv.slice(2).map((path) => resolve(path))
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
const {root,model,stereo,mono}=${config}
import {readFileSync,appendFileSync} from 'node:fs'
export const handlers=[http.post('*',async({request})=>{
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
	async function publish(mixed = false) {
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
	for (const name of ['artist', 'engineer']) {
		const path = join(root, name)
		cpSync(join(example, 'relay'), path, { recursive: true })
		const data = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
		data.name = '@your-org/' + name
		data.kody.id = name
		data.kody.credentials.agent.provider = name
		data.kody.subscriptions = {
			'chat.transcript': {
				handler: './on-context.ts',
				filters: { room_id: id, participant_id: first.actor.id },
			},
		}
		writeFileSync(join(path, 'package.json'), JSON.stringify(data))
		writeFileSync(
			join(path, 'settings.ts'),
			'export const roomId=' +
				JSON.stringify(id) +
				'\nexport const participantId=' +
				JSON.stringify(first.actor.id) +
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
	const second = await publish(true)
	const until = Date.now() + 6500
	let lines = []
	while (Date.now() < until) {
		if (existsSync(join(root, 'deliveries')))
			lines = readFileSync(join(root, 'deliveries'), 'utf8')
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line))
		if (lines.length >= 2) break
		await new Promise((r) => setTimeout(r, 100))
	}
	if (lines.length !== 2)
		for (const r of relays)
			console.log(
				'Relay runs',
				JSON.stringify(
					await call('runList', { package_id: r.packageId(), limit: 2 }),
				).slice(0, 1200),
			)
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
} finally {
	await kody?.close()
	rmSync(root, { recursive: true, force: true })
}
