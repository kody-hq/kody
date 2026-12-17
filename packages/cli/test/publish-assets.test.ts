import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import {
	mkdtempSync,
	truncateSync,
	writeFileSync,
	mkdirSync,
	rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
	discoverAssets,
	uploadAssets,
	sourceSizes,
} from '../src/publish-assets.js'

test('check sizes include base64 and escaped JSON', () => {
	const tree = {
		files: { a: '"a"' },
		binaryFiles: { b: 2 },
		binaryContents: { b: 'AAA=' },
	}
	assert.deepEqual(sourceSizes(tree), {
		raw_bytes: 5,
		encoded_bytes: Buffer.byteLength(
			JSON.stringify({
				files: tree.files,
				binary_contents: tree.binaryContents,
			}),
		),
		largest: [
			['a', 3],
			['b', 2],
		],
	})
})

for (const large of [false, true])
	test(
		'ignored Vite output resumes and reuses objects ' +
			(large ? '101 MiB' : 'small'),
		{ skip: large && !process.env.KODY_LARGE_ASSET_TEST },
		async (t) => {
			const cwd = mkdtempSync(join(tmpdir(), 'kody-assets-'))
			t.after(() => rmSync(cwd, { recursive: true, force: true }))
			const git = (...args: Array<string>) =>
				execFileSync(
					'git',
					[
						'-c',
						'user.name=Test',
						'-c',
						'user.email=test@example.com',
						...args,
					],
					{ cwd },
				)
			git('init', '-q')
			mkdirSync(join(cwd, 'dist'))
			writeFileSync(join(cwd, '.gitignore'), 'dist/\n')
			writeFileSync(
				join(cwd, 'package.json'),
				JSON.stringify({
					name: '@test/game',
					kody: {
						app: { entry: './worker.ts', assets: { directory: './dist' } },
					},
				}),
			)
			writeFileSync(
				join(cwd, 'worker.ts'),
				'export default {fetch(){return new Response("game")}}',
			)
			git('add', '.')
			git('commit', '-qm', 'game')
			assert.equal(await discoverAssets(cwd), null)
			if (!large) {
				const path = join(cwd, 'dist', 'oversize.bin')
				writeFileSync(path, '')
				truncateSync(path, 96 * 1024 * 1024)
				assert.equal((await discoverAssets(cwd, true))?.total, 96 * 1024 * 1024)
				await assert.rejects(discoverAssets(cwd), /95 MiB/)
				rmSync(path)
			}
			const count = large ? 101 : 3
			for (let i = 0; i < count; i++)
				writeFileSync(
					join(cwd, 'dist', i + '.png'),
					Buffer.alloc(large ? 1024 * 1024 : 32, i),
				)
			const stored = new Set<string>()
			let interrupted = true
			let live = 'previous'
			const fetchFn: typeof fetch = async (url, init) => {
				const action = String(url).split('/').pop()!
				if (action === 'prepare')
					return Response.json({
						missing: JSON.parse(String(init?.body))
							.files.map((file: { sha256: string }) => file.sha256)
							.filter((key: string) => !stored.has(key)),
					})
				if (action === 'seal') {
					live = 'sealed'
					return Response.json({ digest: 'sealed' })
				}
				if (interrupted && stored.size === 1) throw new Error('interrupted')
				const hash = createHash('sha256')
				for await (const chunk of init!.body as ReadableStream<Uint8Array>)
					hash.update(chunk)
				assert.equal(hash.digest('hex'), action)
				stored.add(action)
				return Response.json({})
			}
			const publish = async () =>
				uploadAssets(
					(await discoverAssets(cwd))!,
					'https://api.example.com',
					{ upload_path: '/build', upload_ticket: 'test' },
					fetchFn,
				)
			await assert.rejects(publish, /interrupted/)
			assert.equal(live, 'previous')
			interrupted = false
			assert.equal((await publish()).uploaded, count - 1)
			writeFileSync(join(cwd, 'dist/1.png'), 'new texture')
			assert.equal((await publish()).uploaded, 1)
			writeFileSync(
				join(cwd, 'worker.ts'),
				'export default {fetch(){return new Response("edited")}}',
			)
			git('commit', '-qam', 'worker')
			assert.equal((await publish()).uploaded, 0)
			assert.equal(stored.size, count + 1)
		},
	)
