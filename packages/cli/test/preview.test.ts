import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runPreview } from '../src/preview.js'

test('preview uploads built bytes without Git and only prints the finalized preview', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-preview-'))
	t.after(() => rm(dir, { recursive: true, force: true }))
	const bytes = new Uint8Array([0, 255, 1, 128, 17])
	await writeFile(join(dir, 'site.png'), bytes)
	await writeFile(join(dir, '.env'), 'NOT_AN_ASSET=true')
	const buildId = 'pb_' + 'a'.repeat(24)
	const preview = {
		preview_id: 'b'.repeat(24),
		url: 'https://app.example.test/preview',
	}
	const calls: Array<[string, Record<string, unknown>]> = []
	const chunks: Array<Array<number>> = []
	let document: unknown
	let stdout = ''
	await runPreview({
		positionals: [dir],
		flags: { from: '@owner/app', ttl: '3h', json: true },
		cwd: '/',
		apiUrl: 'https://api.example.test',
		call: async (id, args) => {
			calls.push([id, args])
			return calls.length === 1
				? {
						preview,
						upload: {
							build_id: buildId,
							upload_path: `/v1/publish-builds/${buildId}`,
							upload_ticket: 'test-ticket',
							chunk_bytes: 3,
							max_upload_bytes: 20,
						},
					}
				: { preview }
		},
		fetchFn: async (url, request) => {
			assert.equal(new URL(String(url)).origin, 'https://api.example.test')
			assert.equal(
				new Headers(request?.headers).get('authorization'),
				'Bearer test-ticket',
			)
			assert.equal(request?.redirect, 'error')
			if (request?.method === 'PUT') {
				chunks.push(Array.from(request.body as Uint8Array))
				return Response.json({ ok: true })
			}
			document = JSON.parse(String(request?.body))
			return Response.json({ status: 'sealed' })
		},
		write: (value) => {
			stdout += value
		},
		writeErr: assert.fail,
	})
	assert.deepEqual(calls, [
		['packagePreviewCreate', { from: '@owner/app', ttl_seconds: 10800 }],
		[
			'packagePreviewCreate',
			{ preview_id: preview.preview_id, build_id: buildId },
		],
	])
	assert.deepEqual(chunks, [
		[0, 255, 1],
		[128, 17],
	])
	assert.deepEqual(document, {
		purpose: 'direct_assets',
		version: 1,
		files: [
			{
				path: 'site.png',
				size: bytes.length,
				chunks: chunks.map((chunk) =>
					createHash('sha256').update(Uint8Array.from(chunk)).digest('hex'),
				),
			},
		],
	})
	assert.deepEqual(JSON.parse(stdout), { preview })
})

test('preview refuses a full-stack app source before contacting the API', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-preview-'))
	t.after(() => rm(dir, { recursive: true, force: true }))
	await writeFile(join(dir, 'index.html'), '<h1>Test</h1>')
	await writeFile(
		join(dir, 'package.json'),
		JSON.stringify({ kody: { app: { entry: './app.ts' } } }),
	)
	await assert.rejects(
		runPreview({
			positionals: [dir],
			flags: {},
			cwd: '/',
			apiUrl: 'https://api.example.test',
			call: async () => assert.fail('No API call expected'),
			write: assert.fail,
			writeErr: assert.fail,
		}),
		/Full-stack package app previews are not supported yet/,
	)
})

test('preview refuses symlink assets before preparing an upload', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-preview-'))
	t.after(() => rm(dir, { recursive: true, force: true }))
	await writeFile(join(dir, 'index.html'), '<h1>Test</h1>')
	try {
		await symlink('index.html', join(dir, 'alias.html'))
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
		t.skip('Symlinks unavailable')
		return
	}
	await assert.rejects(
		runPreview({
			positionals: [dir],
			flags: {},
			cwd: '/',
			apiUrl: 'https://api.example.test',
			call: async () => assert.fail('No API call expected'),
			write: assert.fail,
			writeErr: assert.fail,
		}),
		/Cannot upload a symlink: alias\.html/,
	)
})

for (const output of ['dist', 'build']) {
	test(`preview detects ${output}/ without including project files`, async (t) => {
		const dir = await mkdtemp(join(tmpdir(), 'kody-preview-'))
		t.after(() => rm(dir, { recursive: true, force: true }))
		await mkdir(join(dir, output))
		await writeFile(join(dir, 'not-built.ts'), 'export {}')
		await writeFile(join(dir, 'package.json'), '{}')
		await writeFile(join(dir, output, 'index.html'), '<h1>Test</h1>')
		let uploaded: unknown
		const buildId = 'pb_' + 'a'.repeat(24)
		const preview = { preview_id: 'b'.repeat(24), url: 'https://example.test/' }
		await runPreview({
			positionals: [],
			flags: { name: 'site' },
			cwd: dir,
			apiUrl: 'https://api.example.test',
			call: async (_id, args) =>
				args.preview_id
					? { preview }
					: {
							preview,
							upload: {
								build_id: buildId,
								upload_path: `/v1/publish-builds/${buildId}`,
								upload_ticket: 'test-ticket',
								chunk_bytes: 32,
								max_upload_bytes: 32,
							},
						},
			fetchFn: async (_url, init) => {
				if (init?.method === 'POST') {
					uploaded = JSON.parse(String(init.body)).files.map(
						(file: { path: string }) => file.path,
					)
				}
				return Response.json({ status: 'sealed' })
			},
			write() {},
			writeErr: assert.fail,
		})
		assert.deepEqual(uploaded, ['index.html'])
	})
}

test('preview of an explicit index.html does not upload neighboring files', async (t) => {
	const dir = await mkdtemp(join(tmpdir(), 'kody-preview-'))
	t.after(() => rm(dir, { recursive: true, force: true }))
	await writeFile(join(dir, 'index.html'), '<h1>Test</h1>')
	await writeFile(join(dir, 'notes.txt'), 'Not part of the preview')
	const buildId = 'pb_' + 'a'.repeat(24)
	const preview = { preview_id: 'b'.repeat(24), url: 'https://example.test/' }
	let uploaded: unknown
	await runPreview({
		positionals: ['index.html'],
		flags: {},
		cwd: dir,
		apiUrl: 'https://api.example.test',
		call: async (_id, args) =>
			args.preview_id
				? { preview }
				: {
						preview,
						upload: {
							build_id: buildId,
							upload_path: `/v1/publish-builds/${buildId}`,
							upload_ticket: 'test-ticket',
							chunk_bytes: 32,
							max_upload_bytes: 32,
						},
					},
		fetchFn: async (_url, init) => {
			if (init?.method === 'POST') {
				uploaded = JSON.parse(String(init.body)).files.map(
					(file: { path: string }) => file.path,
				)
			}
			return Response.json({ status: 'sealed' })
		},
		write() {},
		writeErr: assert.fail,
	})
	assert.deepEqual(uploaded, ['index.html'])
})
