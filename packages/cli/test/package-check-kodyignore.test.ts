import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'node:test'
import {
	collectPackageCheckFiles,
	createKodyIgnoreMatcher,
	listPackageCheckPaths,
} from '../src/package-check-files.js'

const execFileAsync = promisify(execFile)
const packageCheckBodyLimitBytes = 5 * 1024 * 1024

async function writeTree(root: string, files: Record<string, string>) {
	for (const [path, content] of Object.entries(files)) {
		await mkdir(join(root, path, '..'), { recursive: true })
		await writeFile(join(root, path), content)
	}
}

const baseTree = {
	'package.json': JSON.stringify({
		name: '@example/notes-demo',
		exports: { '.': './src/index.ts' },
		kody: { id: 'notes-demo', description: 'Synthetic notes package.' },
	}),
	'README.md': '# notes-demo\n',
	'AGENTS.md': '# Agents\n',
	'src/index.ts': 'export default async () => null\n',
}

for (const useGit of [false, true]) {
	test(`dev check upload omits a .kodyignore'd file over 5 MiB (${useGit ? 'git checkout' : 'plain folder'})`, async () => {
		const root = await mkdtemp(join(tmpdir(), 'kody-kodyignore-'))
		try {
			await writeTree(root, {
				...baseTree,
				'.kodyignore': 'notes/\n',
				'notes/research.md': 'n'.repeat(Math.round(9.4 * 1024 * 1024)),
			})
			if (useGit) await execFileAsync('git', ['init', '-q', root])
			const tree = await collectPackageCheckFiles(root)

			assert.deepEqual(Object.keys(tree.files).sort(), [
				'.kodyignore',
				'AGENTS.md',
				'README.md',
				'package.json',
				'src/index.ts',
			])
			const body = JSON.stringify({ files: tree.files })
			assert.ok(Buffer.byteLength(body) < packageCheckBodyLimitBytes)
			assert.ok(
				!(await listPackageCheckPaths(root)).includes('notes/research.md'),
			)
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
}

test('without .kodyignore the large notes file is still uploaded (no silent drop)', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-kodyignore-'))
	try {
		await writeTree(root, { ...baseTree, 'notes/research.md': 'notes\n' })
		const tree = await collectPackageCheckFiles(root)
		assert.equal(tree.files['notes/research.md'], 'notes\n')
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})

test('CLI .kodyignore matcher matches the server semantics', () => {
	assert.equal(createKodyIgnoreMatcher(null), null)
	assert.equal(createKodyIgnoreMatcher('  \n'), null)
	const matches = createKodyIgnoreMatcher(
		'*\n!src/\n!src/**\n**/__tests__/\n!types/__tests__/\n',
	)!
	// package.json and .kodyignore are always kept, even under `*`.
	assert.equal(matches('package.json'), false)
	assert.equal(matches('.kodyignore'), false)
	assert.equal(matches('/package.json'), false)
	assert.equal(matches('notes/research.md'), true)
	assert.equal(matches('src/index.ts'), false)
	assert.equal(matches('src/__tests__/case.ts'), true)
	for (let i = 0; i < 2500; i++) assert.equal(matches(`art/${i}.png`), true)
	assert.equal(matches('src/index.ts'), false)
	assert.equal(matches('src/__tests__/case.ts'), true)
	const negated = createKodyIgnoreMatcher('**/__tests__/\n!types/__tests__/\n')!
	assert.equal(negated('src/__tests__/case.ts'), true)
	assert.equal(negated('types/__tests__/runtime.d.ts'), false)
	assert.equal(negated(''), false)
})

test('a Git listing failure cannot turn an ignored output directory into uploaded source', async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-index-'))
	t.after(() => rm(root, { recursive: true, force: true }))
	await execFileAsync('git', ['init', '-q', root])
	await writeTree(root, {
		...baseTree,
		'.gitignore': 'public/\n',
		'public/local.txt': 'ignored',
		'.git/index': 'unreadable test index',
	})
	await assert.rejects(listPackageCheckPaths(root), /Git could not list/)
	await assert.rejects(collectPackageCheckFiles(root), /Git could not list/)
})

test('a broken worktree pointer cannot turn a nested package into an unfiltered directory walk', async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-worktree-'))
	t.after(() => rm(root, { recursive: true, force: true }))
	const pkg = join(root, 'pkg')
	await writeFile(join(root, '.git'), 'gitdir: ./missing-worktree\n')
	await writeTree(pkg, {
		...baseTree,
		'.gitignore': 'public/\n',
		'public/local.txt': 'ignored',
	})
	await assert.rejects(listPackageCheckPaths(pkg), /Git could not list/)
	await assert.rejects(collectPackageCheckFiles(pkg), /Git could not list/)
})

test('tracked dangling or escaping symlinks are rejected unless .kodyignore excludes them', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-symlink-check-'))
	const outside = await mkdtemp(join(tmpdir(), 'kody-symlink-outside-'))
	try {
		await writeTree(root, {
			...baseTree,
			'.kodyignore': 'video/\n',
		})
		await mkdir(join(root, 'video'), { recursive: true })
		await symlink('../media/clips', join(root, 'video/media'))
		await execFileAsync('git', ['init', '-q', root])
		await execFileAsync('git', ['add', '.'], { cwd: root })

		// Ignored dangling symlink under video/ is cleanly skipped.
		const ignoredTree = await collectPackageCheckFiles(root)
		assert.equal('video/media' in ignoredTree.files, false)

		// Unignored dangling symlink is rejected with a clear message naming the path and target.
		await symlink('../missing-target', join(root, 'src/dangling'))
		await execFileAsync('git', ['add', 'src/dangling'], { cwd: root })
		await assert.rejects(
			() => collectPackageCheckFiles(root),
			(error: unknown) => {
				assert.ok(error instanceof Error)
				assert.equal(
					error.message,
					'Tracked symlink `src/dangling` points to `../missing-target`, which is missing from the package (publish clones only files git tracks). Commit the files it points to in its place, remove the symlink from git, or list it in `.kodyignore` next to package.json.',
				)
				return true
			},
		)

		await rm(join(root, 'src/dangling'))
		const outsideTarget = join(outside, 'secret.txt')
		await writeFile(outsideTarget, 'outside\n')
		await symlink(outsideTarget, join(root, 'src/escaping'))
		await execFileAsync('git', ['add', '-A'], { cwd: root })
		await assert.rejects(
			() => collectPackageCheckFiles(root),
			(error: unknown) => {
				assert.ok(error instanceof Error)
				assert.equal(
					error.message,
					`Tracked symlink \`src/escaping\` points to \`${outsideTarget}\`, which is outside the repo (publish clones only files git tracks). Commit the files it points to in its place, remove the symlink from git, or list it in \`.kodyignore\` next to package.json.`,
				)
				return true
			},
		)
	} finally {
		await rm(root, { recursive: true, force: true })
		await rm(outside, { recursive: true, force: true })
	}
})

test('a Git-ignored directory symlink cannot redirect tracked check inputs', async (t) => {
	const directory = await mkdtemp(join(tmpdir(), 'kody-check-directory-'))
	t.after(() => rm(directory, { recursive: true, force: true }))
	const root = join(directory, 'repo')
	await writeTree(root, baseTree)
	await execFileAsync('git', ['init', '-q', root])
	await execFileAsync('git', ['add', '.'], { cwd: root })
	await rm(join(root, 'src'), { recursive: true })
	await writeTree(directory, { 'local/index.ts': 'not a publish input' })
	await writeFile(join(root, '.gitignore'), 'src\n')
	await symlink('../local', join(root, 'src'))
	await assert.rejects(listPackageCheckPaths(root), /directory symlink/)
	await assert.rejects(collectPackageCheckFiles(root), /directory symlink/)
})

test('a tracked file named __proto__ survives text and binary check uploads', async (t) => {
	const root = await mkdtemp(join(tmpdir(), 'kody-check-special-path-'))
	t.after(() => rm(root, { recursive: true, force: true }))
	await execFileAsync('git', ['init', '-q', root])
	await writeFile(join(root, '__proto__'), 'tracked text')
	await execFileAsync('git', ['add', '.'], { cwd: root })
	const text = await collectPackageCheckFiles(root)
	assert.equal(text.files['__proto__'], 'tracked text')
	const bytes = Buffer.from([0xff, 0xfe])
	await writeFile(join(root, '__proto__'), bytes)
	const binary = await collectPackageCheckFiles(root)
	assert.equal(binary.binaryFiles['__proto__'], bytes.length)
	assert.equal(binary.binaryContents['__proto__'], bytes.toString('base64'))
})

test('a nested package may link to files tracked elsewhere in its repo', async () => {
	const repo = await mkdtemp(join(tmpdir(), 'kody-symlink-repo-'))
	try {
		const root = join(repo, 'packages/app')
		await writeTree(root, baseTree)
		await mkdir(join(repo, 'shared'), { recursive: true })
		await writeFile(join(repo, 'shared/notes.txt'), 'shared notes\n')
		await symlink('../../../shared/notes.txt', join(root, 'src/notes.txt'))
		await execFileAsync('git', ['init', '-q', repo])
		await execFileAsync('git', ['add', '.'], { cwd: repo })
		const tree = await collectPackageCheckFiles(root)
		assert.equal(tree.files['src/notes.txt'], 'shared notes\n')
	} finally {
		await rm(repo, { recursive: true, force: true })
	}
})

test('includeBinaryContents: false records binaryFiles sizes without base64-encoding bytes', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-binary-opt-'))
	try {
		await writeTree(root, baseTree)
		await mkdir(join(root, 'public'), { recursive: true })
		await writeFile(
			join(root, 'public/clip.mp4'),
			Buffer.from([0xff, 0xfe, 0x00, 0x01]),
		)
		const tree = await collectPackageCheckFiles(root, {
			includeBinaryContents: false,
		})
		assert.equal(tree.binaryFiles['public/clip.mp4'], 4)
		assert.deepEqual(tree.binaryContents, {})
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})

test('preview collection preserves BOM and non-UTF-8 file bytes', async () => {
	const root = await mkdtemp(join(tmpdir(), 'kody-preview-bytes-'))
	try {
		const bom = Buffer.from('\uFEFFname\n')
		const csv = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
		await writeFile(join(root, 'bom.csv'), bom)
		await writeFile(join(root, 'windows.csv'), csv)
		const preview = await collectPackageCheckFiles(root, {
			preserveByteOrderMark: true,
		})
		assert.deepEqual(Buffer.from(preview.files['bom.csv']!), bom)
		assert.deepEqual(
			Buffer.from(preview.binaryContents['windows.csv']!, 'base64'),
			csv,
		)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
})
