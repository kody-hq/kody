import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import {
	mkdtempSync,
	truncateSync,
	writeFileSync,
	mkdirSync,
	symlinkSync,
	rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { runCli } from '../src/cli.js'
import {
	discoverCheckAssets,
	discoverAssets,
	discoverAssetSizes,
	uploadAssets,
	sourceSizes,
} from '../src/publish-assets.js'
import { publishGitSizes } from '../src/publish-git-sizes.js'
import {
	collectPackageCheckFiles,
	packageCheckBody,
} from '../src/package-check-files.js'

function gitIn(cwd: string) {
	return (...args: Array<string>) =>
		execFileSync(
			'git',
			['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
			{ cwd, encoding: 'utf8' },
		).trim()
}

test('check sizes include base64 and escaped JSON', () => {
	const tree = {
		files: { a: '"a"' },
		binaryFiles: { b: 2 },
		binaryContents: { b: 'AAA=' },
	}
	assert.deepEqual(sourceSizes(tree), {
		raw_bytes: 5,
		files: 2,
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

test('dry run measures only HEAD with Git inputs, check source and generated assets counted separately', async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'kody-git-sizes-'))
	t.after(() => rmSync(cwd, { recursive: true, force: true }))
	const git = gitIn(cwd)
	assert.equal(await publishGitSizes(cwd), null)
	git('init', '-q')
	assert.equal(await publishGitSizes(cwd), null)
	writeFileSync(join(cwd, 'old.txt'), 'old commit')
	git('add', '.')
	git('commit', '-qm', 'old')
	git('rm', '-q', 'old.txt')
	writeFileSync(join(cwd, '.kodyignore'), 'art/\n')
	writeFileSync(join(cwd, '.gitignore'), 'out/\n')
	writeFileSync(
		join(cwd, 'package.json'),
		JSON.stringify({ kody: { app: { assets: './out' } } }),
	)
	mkdirSync(join(cwd, 'art'))
	const png = Buffer.alloc(1024 * 1024 + 1, 0xff)
	writeFileSync(join(cwd, 'art/large image.png'), png)
	writeFileSync(join(cwd, 'art/second.png'), png)
	mkdirSync(join(cwd, 'out'))
	writeFileSync(join(cwd, 'out/result.png'), png)
	git('add', '.')
	git('commit', '-qm', 'game')
	const sizes = await publishGitSizes(join(cwd, 'art'))
	assert.ok(sizes && 'depth_one_pack_bytes' in sizes)
	assert.equal(sizes.head, git('rev-parse', 'HEAD'))
	assert.equal(sizes.tracked_files, 5)
	assert.equal(sizes.depth_one_objects, 7)
	assert.equal(sizes.largest_file?.bytes, png.length)
	assert.equal(sizes.publish_pack_bytes, 0)
	assert.ok(sizes.depth_one_pack_bytes! > 12)
	const tree = await collectPackageCheckFiles(cwd)
	const source = sourceSizes(tree)
	assert.equal(source.files, 3)
	assert.equal(sizes.tracked_bytes, source.raw_bytes + png.length * 2)
	const assets = (await discoverCheckAssets(
		cwd,
		new Set(Object.keys(tree.files)),
	))!
	assert.equal(assets.files[0]?.bytes, png.length)
	const check = { ...tree, externalAssets: assets }
	const upload = sourceSizes(check)
	assert.equal(upload.raw_bytes, source.raw_bytes)
	assert.equal(upload.files, source.files)
	assert.equal(
		upload.encoded_bytes,
		Buffer.byteLength(JSON.stringify(packageCheckBody(check))),
	)
	assert.ok(upload.encoded_bytes > source.encoded_bytes)
	assert.ok(upload.encoded_bytes < png.length)
	// Tracked files within the actual source budgets stay in the source tree.
	writeFileSync(join(cwd, '.gitignore'), '')
	git('add', '.')
	git('commit', '-qm', 'track output')
	assert.equal(await discoverAssets(cwd), null)
	assert.equal((await discoverAssetSizes(cwd))?.tracked, true)
})

test('package publish dry-run counts only filtered files in a nested package', async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'kody-publish-count-'))
	t.after(() => rmSync(cwd, { recursive: true, force: true }))
	const git = gitIn(cwd)
	git('init', '-q')
	const root = join(cwd, 'packages', 'example')
	const modules = join(root, 'node_modules')
	mkdirSync(modules, { recursive: true })
	writeFileSync(join(cwd, 'outside.txt'), 'outside the source root')
	writeFileSync(join(cwd, '.kodyignore'), '*\n')
	writeFileSync(join(root, 'package.json'), '{}')
	writeFileSync(join(root, '.kodyignore'), '/ignored.txt\n')
	writeFileSync(join(root, '.gitignore'), '/generated.txt\n')
	writeFileSync(join(root, 'ignored.txt'), 'excluded by .kodyignore')
	writeFileSync(join(root, 'module.wasm'), Buffer.from([0, 97, 115, 109]))
	writeFileSync(join(modules, 'vendored.js'), 'export {}')
	git('add', '.')
	git('add', '-f', 'packages/example/node_modules/vendored.js')
	git('commit', '-qm', 'package')
	writeFileSync(join(root, 'generated.txt'), 'excluded by .gitignore')
	writeFileSync(join(modules, 'local.js'), 'export {}')

	const previous = process.cwd()
	try {
		process.chdir(root)
		async function dryRun(...flags: Array<string>) {
			let stdout = ''
			let stderr = ''
			assert.equal(
				await runCli(['package', 'publish', '--dry-run', ...flags], {
					stdout: (value) => (stdout += value),
					stderr: (value) => (stderr += value),
				}),
				0,
			)
			return { report: JSON.parse(stdout), stderr }
		}
		const { report, stderr } = await dryRun('--json')
		assert.equal(stderr, '')
		assert.equal(report.git.tracked_files, 8)
		assert.equal(report.files, 5)
		assert.deepEqual(
			report.largest.map(([path]: [string, number]) => path).sort(),
			[
				'.gitignore',
				'.kodyignore',
				'module.wasm',
				'node_modules/vendored.js',
				'package.json',
			],
		)
		assert.equal((await dryRun()).stderr, 'Filtered source files: 5\n')
	} finally {
		process.chdir(previous)
	}
})

test('an incomplete checkout reports unavailable Git sizes without a partial pack estimate', async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'kody-git-partial-'))
	t.after(() => rmSync(cwd, { recursive: true, force: true }))
	const git = gitIn(cwd)
	git('init', '-q')
	writeFileSync(join(cwd, 'art.png'), 'not in the local object database')
	const missing = git('hash-object', 'art.png')
	git('update-index', '--add', '--cacheinfo', `100644,${missing},art.png`)
	const tree = git('write-tree', '--missing-ok')
	const head = git('commit-tree', tree, '-m', 'partial')
	git('update-ref', 'HEAD', head)
	const sizes = await publishGitSizes(cwd)
	assert.equal(sizes?.head, head)
	assert.ok(sizes && 'unavailable' in sizes)
	assert.equal('depth_one_pack_bytes' in sizes, false)
})

for (const command of ['ls-tree', 'pack-objects']) {
	test(
		`a signal interrupting git ${command} makes the pack estimate unavailable`,
		{ skip: process.platform === 'win32' },
		async (t) => {
			const cwd = mkdtempSync(join(tmpdir(), 'kody-git-signal-'))
			t.after(() => rmSync(cwd, { recursive: true, force: true }))
			const git = gitIn(cwd)
			git('init', '-q')
			writeFileSync(join(cwd, 'file.txt'), 'tracked')
			git('add', 'file.txt')
			git('commit', '-qm', 'fixture')
			const head = git('rev-parse', 'HEAD')
			// Interrupt the listing mid-record or the pack just after its header.
			writeFileSync(
				join(cwd, 'git'),
				`#!/bin/sh
PATH=\${PATH#*:}
if [ "$1" != "${command}" ]; then exec git "$@"; fi
git "$@" | head -c 12
kill -TERM $$
`,
				{ mode: 0o755 },
			)
			const path = process.env.PATH
			assert.ok(path)
			t.after(() => {
				process.env.PATH = path
			})
			process.env.PATH = `${cwd}:${path}`
			const sizes = await publishGitSizes(cwd)
			assert.equal(sizes?.head, head)
			assert.ok(sizes && 'unavailable' in sizes)
			assert.equal('depth_one_pack_bytes' in sizes, false)
		},
	)
}

test('a missing root tree preserves HEAD in the Git size report', async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'kody-git-missing-tree-'))
	t.after(() => rmSync(cwd, { recursive: true, force: true }))
	const git = gitIn(cwd)
	git('init', '-q')
	writeFileSync(join(cwd, 'package.json'), '{}')
	git('add', 'package.json')
	git('commit', '-qm', 'tree absent locally')
	const head = git('rev-parse', 'HEAD')
	const tree = git('rev-parse', 'HEAD^{tree}')
	rmSync(join(cwd, '.git', 'objects', tree.slice(0, 2), tree.slice(2)))
	const sizes = await publishGitSizes(cwd)
	assert.equal(sizes?.head, head)
	assert.ok(sizes && 'unavailable' in sizes)
})

test('Git variables inherited from a different checkout cannot redirect package discovery', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'kody-checkout-env-'))
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const init = (name: string) => {
		const cwd = join(dir, name)
		mkdirSync(cwd)
		const git = gitIn(cwd)
		git('init', '-q')
		writeFileSync(
			join(cwd, 'package.json'),
			JSON.stringify({ name, kody: { app: { assets: './out' } } }),
		)
		mkdirSync(join(cwd, 'out'))
		writeFileSync(join(cwd, 'out/app.js'), 'output')
		if (name === 'target') writeFileSync(join(cwd, '.gitignore'), 'out/\n')
		git('add', '.')
		git('commit', '-qm', name)
		return { cwd, head: git('rev-parse', 'HEAD') }
	}
	const other = init('other')
	const { cwd, head } = init('target')
	for (const [key, value] of Object.entries({
		GIT_DIR: join(other.cwd, '.git'),
		GIT_WORK_TREE: other.cwd,
		GIT_INDEX_FILE: join(other.cwd, '.git/index'),
		GIT_OBJECT_DIRECTORY: join(other.cwd, '.git/objects'),
	})) {
		const previous = process.env[key]
		t.after(() => {
			if (previous === undefined) delete process.env[key]
			else process.env[key] = previous
		})
		process.env[key] = value
	}
	assert.equal((await publishGitSizes(cwd))?.head, head)
	const tree = await collectPackageCheckFiles(cwd)
	assert.ok(!Object.hasOwn(tree.files, 'out/app.js'))
	const assets = await discoverCheckAssets(
		cwd,
		new Set(Object.keys(tree.files)),
	)
	assert.equal(assets?.files[0]?.path, 'app.js')
	assert.equal((await discoverAssets(cwd))?.commit, head)
})

test('a tracked placeholder cannot make an ignored output directory look like a complete source tree', async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'kody-mixed-assets-'))
	t.after(() => rmSync(cwd, { recursive: true, force: true }))
	const git = gitIn(cwd)
	git('init', '-q')
	writeFileSync(
		join(cwd, 'package.json'),
		JSON.stringify({ kody: { app: { assets: './out' } } }),
	)
	mkdirSync(join(cwd, 'out'))
	writeFileSync(join(cwd, 'out/placeholder.txt'), 'tracked')
	git('add', '.')
	writeFileSync(join(cwd, '.gitignore'), '/out/\n')
	git('add', '.gitignore')
	git('commit', '-qm', 'placeholder')
	const trackedPaths = new Set(['out/placeholder.txt'])
	writeFileSync(join(cwd, 'out/.DS_Store'), 'ignored metadata')
	assert.equal(await discoverCheckAssets(cwd, trackedPaths), undefined)
	assert.equal(await discoverAssets(cwd), null)
	for (const pattern of ['/out/', '/out/*.js']) {
		writeFileSync(join(cwd, '.gitignore'), pattern + '\n')
		assert.equal(await discoverCheckAssets(cwd, trackedPaths), undefined)
		writeFileSync(join(cwd, 'out/app.js'), 'generated')
		await assert.rejects(
			discoverCheckAssets(cwd, trackedPaths),
			/also contains tracked files/,
		)
		await assert.rejects(discoverAssets(cwd), /also contains tracked files/)
		await assert.rejects(discoverAssetSizes(cwd), /also contains tracked files/)
		rmSync(join(cwd, 'out/app.js'))
	}
	// dev check also includes unstaged files in the working tree.
	git('rm', '-q', '--cached', 'out/placeholder.txt')
	writeFileSync(join(cwd, 'out/app.js'), 'generated')
	await assert.rejects(
		discoverCheckAssets(cwd, trackedPaths),
		/mixes source files and Git-ignored output/,
	)
})

test('an unborn checkout can check generated files and cannot follow symlinks', async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'kody-generated-assets-'))
	t.after(() => rmSync(cwd, { recursive: true, force: true }))
	execFileSync('git', ['init', '-q'], { cwd })
	writeFileSync(join(cwd, '.gitignore'), 'out/\n')
	writeFileSync(
		join(cwd, 'package.json'),
		JSON.stringify({ kody: { app: { assets: './out' } } }),
	)
	mkdirSync(join(cwd, 'out'))
	writeFileSync(join(cwd, 'out/index.html'), 'ok')
	assert.equal((await discoverCheckAssets(cwd, new Set()))?.files[0]?.bytes, 2)
	assert.equal((await discoverAssetSizes(cwd))?.total, 2)
	if (process.platform !== 'win32') {
		symlinkSync('../package.json', join(cwd, 'out/leak'))
		await assert.rejects(
			discoverCheckAssets(cwd, new Set()),
			/regular build files/,
		)
	}
})

for (const large of [false, true])
	test(
		'ignored Vite output resumes and reuses objects ' +
			(large ? '101 MiB' : 'small'),
		{ skip: large && !process.env.KODY_LARGE_ASSET_TEST },
		async (t) => {
			const cwd = mkdtempSync(join(tmpdir(), 'kody-assets-'))
			t.after(() => rmSync(cwd, { recursive: true, force: true }))
			const git = gitIn(cwd)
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
				assert.equal((await discoverAssetSizes(cwd))?.total, 96 * 1024 * 1024)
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
