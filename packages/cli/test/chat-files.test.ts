import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
	mkdtemp,
	readFile,
	readdir,
	rm,
	stat,
	truncate,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { chatApi, room } from './chat-api.js'

const roomId = room.id
const attachment = 'f433bcea-dfab-4590-bd9f-5c74eed60a91'
const download = ['download', roomId, attachment, '--out']
const chunkSize = 196608

async function tempDir(t: TestContext) {
	const dir = await mkdtemp(join(tmpdir(), 'kody-chat-'))
	t.after(() => rm(dir, { recursive: true, force: true }))
	return dir
}

test('upload reads sequential 192 KiB chunks, with one upload ID and a short final part', async (t) => {
	const dir = await tempDir(t)
	const path = join(dir, 'short clip.WEBM')
	const source = randomBytes(2 * chunkSize + 7)
	await writeFile(path, source)
	const { run, calls } = chatApi(t, ({ params }) => ({
		id: params.upload_id,
		nextOffset:
			Number(params.offset) +
			Buffer.from(String(params.content), 'base64').length,
		complete: params.final,
	}))
	const result = await run(['upload', roomId, path, '--json'])
	assert.equal(result.code, 0, result.stderr)
	const { id } = JSON.parse(result.stdout)
	assert.match(id, /^[0-9a-f-]{36}$/)
	assert.deepEqual(JSON.parse(result.stdout), {
		id,
		name: 'short clip.WEBM',
		mediaType: 'video/webm',
		nextOffset: source.length,
		complete: true,
		bytes: source.length,
	})
	assert.deepEqual(
		calls.map(({ operationId, params }) => [
			operationId,
			params.offset,
			params.final,
		]),
		[
			['chatUpload', 0, false],
			['chatUpload', chunkSize, false],
			['chatUpload', 2 * chunkSize, true],
		],
	)
	for (const { params } of calls) {
		assert.equal(params.upload_id, id)
		assert.equal(params.room_id, roomId)
		assert.equal(params.name, 'short clip.WEBM')
		assert.equal(params.media_type, 'video/webm')
		assert.ok(String(params.content).length <= 262144)
	}
	const uploaded = Buffer.concat(
		calls.map(({ params }) => Buffer.from(String(params.content), 'base64')),
	)
	assert.equal(Buffer.compare(source, uploaded), 0)
})

test('empty and exactly full files send a single final upload chunk', async (t) => {
	const dir = await tempDir(t)
	const path = join(dir, 'blob')
	const { run, calls } = chatApi(t, ({ params }) => ({
		id: params.upload_id,
		nextOffset: Buffer.from(String(params.content), 'base64').length,
		complete: true,
	}))
	for (const size of [0, chunkSize]) {
		await writeFile(path, Buffer.alloc(size))
		const result = await run([
			'upload',
			roomId,
			path,
			'--media-type',
			'audio/ogg',
		])
		assert.equal(result.code, 0, result.stderr)
		assert.match(result.stdout, /Uploaded.*blob/)
		assert.equal(calls.at(-1)?.params.final, true)
		assert.equal(calls.at(-1)?.params.media_type, 'audio/ogg')
		assert.equal(calls.at(-1)?.params.offset, 0)
	}
	assert.equal(calls.length, 2)
})

test('a lost upload acknowledgement retries just that chunk with the original receipt', async (t) => {
	const dir = await tempDir(t)
	const path = join(dir, 'test.bin')
	await writeFile(path, randomBytes(chunkSize + 9))
	t.mock.timers.enable({ apis: ['setTimeout'] })
	let lost!: () => void
	const failure = new Promise<void>((resolve) => {
		lost = resolve
	})
	const { run, calls } = chatApi(t, ({ params }, count) => {
		if (count === 2) {
			lost()
			throw new TypeError('response lost')
		}
		return {
			id: params.upload_id,
			nextOffset: params.final ? chunkSize + 9 : chunkSize,
			complete: params.final,
		}
	})
	const running = run(['upload', roomId, path, '--json'])
	await failure
	await nextTurn()
	t.mock.timers.tick(1000)
	const result = await running
	assert.equal(result.code, 0, result.stderr)
	assert.equal(JSON.parse(result.stdout).bytes, chunkSize + 9)
	assert.deepEqual(
		calls.map(({ params }) => params.offset),
		[0, chunkSize, chunkSize],
	)
	assert.deepEqual(calls[1]?.params, calls[2]?.params)
})

test('upload stops on unexpected acknowledgement, oversized input, or a changing file', async (t) => {
	const dir = await tempDir(t)
	const path = join(dir, 'changing')
	await writeFile(path, Buffer.alloc(chunkSize + 2))
	const { run, calls } = chatApi(t, async ({ params }, count) => {
		if (count === 1)
			return { id: params.upload_id, nextOffset: 1, complete: false }
		await truncate(path, chunkSize)
		return { id: params.upload_id, nextOffset: chunkSize, complete: false }
	})
	const bad = await run(['upload', roomId, path])
	assert.equal(bad.code, 1)
	assert.match(bad.stderr, /acknowledge/)
	const changed = await run(['upload', roomId, path])
	assert.equal(changed.code, 1)
	assert.match(changed.stderr, /file changed/)
	await truncate(path, 1024 ** 3 + 1)
	const oversized = await run(['upload', roomId, path])
	assert.match(oversized.stderr, /1 GiB/)
	assert.equal(calls.length, 2)
})

test('download follows short reads and writes a private, explicitly named file without printing its contents', async (t) => {
	const dir = await tempDir(t)
	const out = join(dir, 'chosen.bin')
	const source = randomBytes(chunkSize + 600)
	const { run, calls } = chatApi(t, ({ params }, count) => {
		const start = Number(params.offset)
		const end = Math.min(source.length, start + (count === 1 ? 256 : chunkSize))
		return {
			name: '../untrusted.bin',
			mediaType: 'application/octet-stream',
			bytes: source.length,
			content: source.subarray(start, end).toString('base64'),
			nextOffset: end === source.length ? null : end,
		}
	})
	const result = await run([...download, out, '--json'])
	assert.equal(result.code, 0, result.stderr)
	assert.deepEqual(JSON.parse(result.stdout), {
		out,
		name: '../untrusted.bin',
		mediaType: 'application/octet-stream',
		bytes: source.length,
	})
	assert.equal(Buffer.compare(await readFile(out), source), 0)
	if (process.platform !== 'win32')
		assert.equal((await stat(out)).mode & 0o077, 0)
	assert.deepEqual(await readdir(dir), ['chosen.bin'])
	assert.deepEqual(
		calls.map(({ operationId, params }) => [operationId, params]),
		[0, 256, chunkSize + 256].map((offset) => [
			'chatDownload',
			{ room_id: roomId, attachment_id: attachment, offset, length: chunkSize },
		]),
	)
})

test('download refuses existing files even if one appears during the transfer', async (t) => {
	const dir = await tempDir(t)
	const out = join(dir, 'keep.txt')
	const { run, calls } = chatApi(t, async () => {
		await writeFile(out, 'Keep me')
		return {
			name: 'file.txt',
			mediaType: 'text/plain',
			bytes: 0,
			content: '',
			nextOffset: null,
		}
	})
	const race = await run([...download, out])
	assert.equal(race.code, 1)
	assert.equal(await readFile(out, 'utf8'), 'Keep me')
	const existing = await run([...download, out])
	assert.equal(existing.code, 1)
	assert.match(existing.stderr, /already exists/)
	assert.equal(calls.length, 1)
	assert.deepEqual(await readdir(dir), ['keep.txt'])
})

test('download bounds temporary retries, stops on denied access and cleans up', async (t) => {
	const dir = await tempDir(t)
	const out = join(dir, 'out')
	t.mock.timers.enable({ apis: ['setTimeout'] })
	let lost!: () => void
	const failure = new Promise<void>((resolve) => {
		lost = resolve
	})
	const { run, calls } = chatApi(t, (_call, count) => {
		lost()
		return Response.json(
			{ error: 'unavailable' },
			{ status: count <= 3 ? 503 : 403 },
		)
	})
	const running = run([...download, out, '--json'])
	await failure
	await nextTurn()
	t.mock.timers.tick(1000)
	await nextTurn()
	assert.equal(calls.length, 2)
	t.mock.timers.tick(2000)
	const result = await running
	assert.equal(result.code, 1)
	assert.equal(JSON.parse(result.stdout).status, 503)
	assert.equal(calls.length, 3)
	const denied = await run([...download, out, '--json'])
	assert.equal(JSON.parse(denied.stdout).status, 403)
	assert.equal(calls.length, 4)
	assert.deepEqual(await readdir(dir), [])
})

test('download removes partial files on invalid chunks, offset drift and interrupts', async (t) => {
	const dir = await tempDir(t)
	const out = join(dir, 'download.txt')
	const start = {
		name: 'readme.txt',
		mediaType: 'text/plain',
		bytes: 4,
		content: 'YWJj',
		nextOffset: 3,
	}
	const invalid = [
		{ content: '', nextOffset: 3 },
		{ content: '****', nextOffset: null },
		{ content: 'ZA==', nextOffset: 3 },
		{ content: 'ZA==', nextOffset: null, name: 'other.txt' },
		{ content: 'ZA==', nextOffset: null, bytes: 5 },
		{ content: 'A'.repeat(262148), nextOffset: null },
	]
	const { run, calls } = chatApi(t, ({ params }) => {
		if (params.offset === 0) return start
		const change = invalid.shift()
		if (!change) process.emit('SIGINT')
		return { ...start, ...change }
	})
	while (invalid.length) {
		const result = await run([...download, out])
		assert.equal(result.code, 1)
		assert.match(result.stderr, /[Aa]ttachment/)
		assert.deepEqual(await readdir(dir), [])
	}
	const interrupted = await run([...download, out])
	assert.equal(interrupted.code, 130)
	assert.equal(calls.at(-1)?.params.offset, 3)
	assert.deepEqual(await readdir(dir), [])
})
