import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { runDevCheck } from '../src/dev-command.js'
import { discoverAssets } from '../src/publish-assets.js'
import {
	formatUnpublishedBundleInputMessage,
	listPackageCheckPaths,
	unpublishedBundleInputPaths,
} from '../src/package-check-files.js'

const execFileAsync = promisify(execFile)

async function git(root: string, ...args: Array<string>) {
	await execFileAsync('git', ['-C', root, ...args], {
		env: {
			...process.env,
			GIT_AUTHOR_NAME: 'kody-test',
			GIT_AUTHOR_EMAIL: 'kody-test@example.com',
			GIT_COMMITTER_NAME: 'kody-test',
			GIT_COMMITTER_EMAIL: 'kody-test@example.com',
		},
	})
}

async function writeGeneratedImportPackage(
	root: string,
	options?: { prebuild?: boolean },
) {
	await writeFile(
		join(root, 'package.json'),
		JSON.stringify({
			name: '@local/gen-export',
			type: 'module',
			exports: { './run': './src/index.ts' },
			kody: {
				id: 'gen-export',
				...(options?.prebuild
					? { dev: { prebuild: 'node scripts/gen.mjs' } }
					: {}),
			},
		}),
	)
	await writeFile(join(root, 'README.md'), '# gen-export\n')
	await writeFile(join(root, 'AGENTS.md'), '# Agents\n')
	await writeFile(join(root, '.gitignore'), 'src/generated.js\n')
	await mkdir(join(root, 'src'), { recursive: true })
	await writeFile(
		join(root, 'src/index.ts'),
		`import { value } from './generated.js'\nexport default async () => value\n`,
	)
	await writeFile(join(root, 'src/generated.js'), `export const value = 42\n`)
}

function capture() {
	let stdout = ''
	return {
		io: {
			stdout: (text: string) => {
				stdout += text
			},
			stderr: () => {},
		},
		get stdout() {
			return stdout
		},
	}
}

for (const directory of ['public', 'kody/public', '.output/public']) {
	test(`dev check sends only a manifest for ignored ${directory} in the working tree`, async (t) => {
		const root = await mkdtemp(join(tmpdir(), 'kody-check-assets-'))
		t.after(() => rm(root, { recursive: true, force: true }))
		await git(root, 'init')
		await writeFile(join(root, '.gitignore'), `/${directory}/\n`)
		await writeFile(join(root, 'README.md'), '# App')
		await writeFile(join(root, 'AGENTS.md'), '# Guide')
		await writeFile(
			join(root, 'app.ts'),
			'export default {fetch(){return new Response("ok")}}',
		)
		await writeFile(join(root, 'package.json'), '{}')
		await git(root, 'add', '.')
		await git(root, 'commit', '-m', 'base')
		const nested = directory.includes('/')
		await writeFile(
			join(root, 'package.json'),
			JSON.stringify({
				name: '@local/game',
				kody: {
					id: 'game',
					app: {
						entry: './app.ts',
						assets: nested
							? { directory: './' + directory + '/', immutable: ['./images/'] }
							: './public',
					},
				},
			}),
		)
		const output = join(root, directory)
		const check = async (failure?: RegExp) => {
			const out = capture()
			let calls = 0
			const code = await runDevCheck({
				target: 'mock',
				cwd: root,
				io: out.io,
				runPublishChecks: async ({
					files,
					binaryFiles,
					binaryContents,
					externalAssets,
				}) => {
					calls++
					assert.ok(
						!Object.keys(files).some((path) =>
							path.startsWith(directory + '/'),
						),
					)
					assert.deepEqual(binaryFiles, {})
					assert.deepEqual(binaryContents, {})
					assert.deepEqual(externalAssets, {
						directory,
						immutable: nested ? ['images'] : [],
						files: [
							{
								path: 'images/game.png',
								bytes: png.length,
								sha256: createHash('sha256').update(png).digest('hex'),
							},
						],
					})
					return {
						ok: true,
						checks: [{ kind: 'bundle', ok: true, message: 'ok' }],
					}
				},
			})
			assert.equal(code, failure ? 1 : 0, out.stdout)
			assert.equal(calls, failure ? 0 : 1)
			if (failure) assert.match(out.stdout, failure)
		}
		const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff])
		await check(/No publishable files/)
		await mkdir(join(output, 'images'), { recursive: true })
		await check(/No publishable files/)
		await writeFile(join(output, 'images/game.png'), png)
		await check()
		await assert.rejects(discoverAssets(root), /Commit package.json/)
		for (const file of ['__version.json', 'client.1234567890123456.js']) {
			await writeFile(join(output, file), 'bad')
			await check(/Reserved or unsafe/)
			await rm(join(output, file))
		}
		await git(root, 'add', '-f', directory)
		await writeFile(join(root, '.kodyignore'), directory + '/\n')
		await check(/also contains tracked files|No publishable files/)
	})
}

test('listPackageCheckPaths omits gitignored files', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-paths-'))
	try {
		await writeGeneratedImportPackage(root)
		await git(root, 'init')
		await git(
			root,
			'add',
			'package.json',
			'README.md',
			'AGENTS.md',
			'.gitignore',
			'src/index.ts',
		)
		await git(root, 'commit', '-m', 'init')
		const paths = await listPackageCheckPaths(root)
		assert.ok(paths.includes('src/index.ts'))
		assert.ok(!paths.includes('src/generated.js'))
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
})

test('unpublishedBundleInputPaths flags inputs outside the snapshot set', () => {
	assert.deepEqual(
		unpublishedBundleInputPaths({
			absoluteInputs: [
				join('/pkg', 'src/index.ts'),
				join('/pkg', 'src/generated.js'),
			],
			packageRoot: '/pkg',
			snapshotPaths: new Set(['src/index.ts']),
		}),
		['src/generated.js'],
	)
})

test('formatUnpublishedBundleInputMessage mentions prebuild only when declared', () => {
	assert.match(
		formatUnpublishedBundleInputMessage('src/generated.js'),
		/will not be in the published snapshot/,
	)
	assert.doesNotMatch(
		formatUnpublishedBundleInputMessage('src/generated.js'),
		/prebuild/,
	)
	assert.match(
		formatUnpublishedBundleInputMessage('src/generated.js', {
			hasPrebuild: true,
		}),
		/kody\.dev\.prebuild runs only in `kody dev`/,
	)
})

test('formatUnpublishedBundleInputMessage says to move a file imported from outside the package folder', () => {
	assert.equal(
		formatUnpublishedBundleInputMessage('../shared/greet.ts'),
		'../shared/greet.ts is imported from outside the package folder, and a package only bundles files inside its own folder (the one with its package.json). Move or copy it into the package and import it from there.',
	)
})

test('check bundles a retained file link by its published path but never uploads untracked Git-ignored targets', async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-link-'))
	t.after(() => rm(root, { recursive: true, force: true }))
	await writeGeneratedImportPackage(root)
	await git(root, 'init')
	await writeFile(join(root, '.gitignore'), 'local.js\n')
	await writeFile(join(root, '.kodyignore'), 'art/\n')
	await mkdir(join(root, 'art'))
	await writeFile(join(root, 'art/value.js'), 'export const value = 5\n')
	await rm(join(root, 'src/generated.js'))
	await symlink('../art/value.js', join(root, 'src/generated.js'))
	await git(root, 'add', '.')
	const out = capture()
	const code = await runDevCheck({
		target: 'mock',
		cwd: root,
		io: out.io,
		runPublishChecks: async ({ files }) => {
			assert.equal(files['src/generated.js'], 'export const value = 5\n')
			assert.ok(!Object.hasOwn(files, 'art/value.js'))
			return { ok: true, checks: [] }
		},
	})
	assert.equal(code, 0, out.stdout)
	await writeFile(join(root, 'local.js'), 'private\n')
	await rm(join(root, 'src/generated.js'))
	await symlink('../local.js', join(root, 'src/generated.js'))
	await assert.rejects(
		listPackageCheckPaths(root),
		/Tracked symlink .* is missing from the package/,
	)
})

test('kody dev check --offline fails when an export imports a gitignored file', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-gitignore-'))
	try {
		await writeGeneratedImportPackage(root)
		await git(root, 'init')
		await git(
			root,
			'add',
			'package.json',
			'README.md',
			'AGENTS.md',
			'.gitignore',
			'src/index.ts',
		)
		await git(root, 'commit', '-m', 'init')
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			offline: true,
			io: out.io,
			runPublishChecks: async () => {
				throw new Error('must not be called offline')
			},
		})
		assert.equal(code, 1)
		assert.match(out.stdout, /^FAIL\s+export:\.\/run/m)
		assert.match(
			out.stdout,
			/src\/generated\.js is imported but will not be in the published snapshot/,
		)
		assert.doesNotMatch(out.stdout, /kody\.dev\.prebuild/)
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
})

test('kody dev check --offline hints that prebuild is serve-only when declared', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-prebuild-hint-'))
	try {
		await writeGeneratedImportPackage(root, { prebuild: true })
		await git(root, 'init')
		await git(
			root,
			'add',
			'package.json',
			'README.md',
			'AGENTS.md',
			'.gitignore',
			'src/index.ts',
		)
		await git(root, 'commit', '-m', 'init')
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			offline: true,
			io: out.io,
		})
		assert.equal(code, 1)
		assert.match(out.stdout, /kody\.dev\.prebuild runs only in `kody dev`/)
		assert.match(out.stdout, /commit generated output/)
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
})

test('kody dev check --offline passes when the generated import is committed', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-committed-gen-'))
	try {
		await writeGeneratedImportPackage(root)
		await writeFile(join(root, '.gitignore'), 'node_modules/\n')
		await git(root, 'init')
		await git(
			root,
			'add',
			'package.json',
			'README.md',
			'AGENTS.md',
			'.gitignore',
			'src/index.ts',
			'src/generated.js',
		)
		await git(root, 'commit', '-m', 'init')
		const out = capture()
		const code = await runDevCheck({
			target: 'mock',
			cwd: root,
			offline: true,
			io: out.io,
		})
		assert.equal(code, 0)
		assert.match(out.stdout, /kody dev check passed/)
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
})
