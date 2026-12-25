import { InMemoryFs } from '@cloudflare/shell'
import { createGit } from '@cloudflare/shell/git'
import rawGit from 'isomorphic-git'
import { expect, test, vi } from 'vitest'
import { createIsomorphicGitFs } from './isomorphic-git-fs.ts'
import { stageWorkspaceChanges } from './stage-workspace-changes.ts'

const dir = '/session'
const indexPath = `${dir}/.git/index`
const author = { name: 'Kody Test', email: 'test@local.invalid' }

type Git = Parameters<typeof stageWorkspaceChanges>[0]['git']
type RawFs = Parameters<typeof rawGit.init>[0]['fs']
type Step = (workspace: Workspace) => Promise<void>

/** A repo whose commits stage with `stage`, plus counters for index work. */
async function createRepo(stage: (repo: Repo) => Promise<boolean>) {
	const fileSystem = new InMemoryFs()
	await fileSystem.mkdir(dir, { recursive: true })
	const fs = createIsomorphicGitFs(fileSystem) as RawFs
	await rawGit.init({ fs, dir, defaultBranch: 'main' })
	const counts = { indexWrites: 0 }
	const writeFileBytes = fileSystem.writeFileBytes.bind(fileSystem)
	fileSystem.writeFileBytes = async (path, content) => {
		if (path === indexPath) counts.indexWrites += 1
		await writeFileBytes(path, content)
	}
	const repo = {
		fileSystem,
		fs,
		shell: createGit(fileSystem, dir),
		counts,
		async commit(message: string) {
			if (!(await stage(repo))) return null
			return (await repo.shell.commit({ dir, message, author })).oid
		},
	}
	return repo
}

type Repo = Awaited<ReturnType<typeof createRepo>>

/** The staging `commitIfDirty` used before: a status pass, then `add('.')`. */
async function stageWithShellAdd(repo: Repo) {
	const changed = (await repo.shell.status({ dir })).length > 0
	if (changed) await repo.shell.add({ dir, filepath: '.' })
	return changed
}

function stageBatched(git: Git = rawGit) {
	return (repo: Repo) =>
		stageWorkspaceChanges({ git, fileSystem: repo.fileSystem, dir })
}

function createWorkspace(fileSystem: InMemoryFs) {
	return {
		async write(path: string, content: string | Uint8Array) {
			const full = `${dir}/${path}`
			await fileSystem.mkdir(full.slice(0, full.lastIndexOf('/')), {
				recursive: true,
			})
			if (typeof content === 'string') {
				await fileSystem.writeFile(full, content)
			} else {
				await fileSystem.writeFileBytes(full, content)
			}
		},
		rm: (path: string) =>
			fileSystem.rm(`${dir}/${path}`, { recursive: true, force: true }),
		symlink: (target: string, path: string) =>
			fileSystem.symlink(target, `${dir}/${path}`),
	}
}

type Workspace = ReturnType<typeof createWorkspace>

async function describeRepo(repo: Repo, commit: string | null) {
	return {
		commit,
		head: await rawGit
			.resolveRef({ fs: repo.fs, dir, ref: 'HEAD' })
			.catch(() => null),
		tree: commit
			? (await rawGit.readCommit({ fs: repo.fs, dir, oid: commit })).commit.tree
			: null,
		files: await rawGit
			.listFiles({ fs: repo.fs, dir, ref: 'HEAD' })
			.catch(() => []),
		// Absent until something is staged.
		index: await repo.fileSystem.readFileBytes(indexPath).then(
			(bytes) => Buffer.from(bytes).toString('hex'),
			() => null,
		),
		status: await repo.shell.status({ dir }),
	}
}

/**
 * Apply each step to two identical repos, commit one the old way and one with
 * `stageWorkspaceChanges`, and require the same commit, tree, index bytes and
 * status after every step. Time is frozen and stepped so both repos stamp the
 * same file times and commit dates.
 */
async function expectSameCommits(
	steps: Array<Step>,
	git: Git = rawGit,
): Promise<{ batched: Repo; commits: Array<string | null> }> {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		let now = Date.parse('2026-01-01T00:00:00Z')
		vi.setSystemTime(now)
		const legacy = await createRepo(stageWithShellAdd)
		const batched = await createRepo(stageBatched(git))
		const commits: Array<string | null> = []
		for (const [index, step] of steps.entries()) {
			// Two seconds apart: git compares file times by the second.
			now += 2_000
			vi.setSystemTime(now)
			await step(createWorkspace(legacy.fileSystem))
			await step(createWorkspace(batched.fileSystem))
			now += 2_000
			vi.setSystemTime(now)
			const expected = await describeRepo(
				legacy,
				await legacy.commit(`step ${index}`),
			)
			const actual = await describeRepo(
				batched,
				await batched.commit(`step ${index}`),
			)
			expect(actual).toEqual(expected)
			expect(actual.status).toEqual([])
			commits.push(actual.commit)
		}
		return { batched, commits }
	} finally {
		vi.useRealTimers()
	}
}

const unusualNames = [
	'with space/file name.txt',
	'ünï/çødé-😀.md',
	'-leading-dash',
	'quote\'s "double".txt',
	'hash#percent%20&amp.ts',
	'.hidden/.dotfile',
	'deep/a/b/c/d/e/f/g/leaf.txt',
	'[brackets]/{braces}/(parens).js',
	'trailing.dot.',
	'UPPER/lower/MiXeD.Ts',
]

test('batched staging commits additions, edits, deletions and renames exactly like add(".")', async () => {
	const { commits } = await expectSameCommits([
		async (workspace) => {
			await workspace.write('README.md', 'hello\n')
			await workspace.write('src/index.ts', 'export const a = 1\n')
			await workspace.write('src/lib/util.ts', 'export const b = 2\n')
			await workspace.write('src/lib/empty.ts', '')
			await workspace.write('docs/guide/intro.md', '# Intro\n')
			await workspace.write('docs/guide/old.md', '# Old\n')
			await workspace.write('bin/data.bin', new Uint8Array([0, 255, 1, 254]))
		},
		// Edits: same size, different size, and emptied.
		async (workspace) => {
			await workspace.write('src/index.ts', 'export const a = 9\n')
			await workspace.write('src/lib/util.ts', 'export const longer = 22\n')
			await workspace.write('README.md', '')
		},
		// Deletions: one file, and a whole directory.
		async (workspace) => {
			await workspace.rm('src/lib/empty.ts')
			await workspace.rm('docs')
		},
		// Renames: same content at a new path, and a moved directory.
		async (workspace) => {
			await workspace.rm('src/index.ts')
			await workspace.write('src/main.ts', 'export const a = 9\n')
			await workspace.rm('src/lib/util.ts')
			await workspace.write('lib/util.ts', 'export const longer = 22\n')
		},
	])
	expect(commits.every((commit) => commit !== null)).toBe(true)
})

test('batched staging matches add(".") for unusual names, links and file-directory swaps', async () => {
	const { batched } = await expectSameCommits([
		async (workspace) => {
			for (const name of unusualNames) await workspace.write(name, `${name}\n`)
			await workspace.write('swap-to-dir', 'file first\n')
			await workspace.write('swap-to-file/inner/a.txt', 'dir first\n')
			await workspace.write('swap-to-file/b.txt', 'dir first\n')
			await workspace.symlink('with space/file name.txt', 'link')
		},
		async (workspace) => {
			await workspace.rm('swap-to-dir')
			await workspace.write('swap-to-dir/now/nested.txt', 'now a directory\n')
			await workspace.rm('swap-to-file')
			await workspace.write('swap-to-file', 'now a file\n')
			await workspace.rm('link')
			await workspace.symlink('trailing.dot.', 'link')
			for (const name of unusualNames.slice(0, 5)) await workspace.rm(name)
		},
	])
	expect(await rawGit.listFiles({ fs: batched.fs, dir, ref: 'HEAD' })).toEqual([
		'.hidden/.dotfile',
		'UPPER/lower/MiXeD.Ts',
		'[brackets]/{braces}/(parens).js',
		'deep/a/b/c/d/e/f/g/leaf.txt',
		'link',
		'swap-to-dir/now/nested.txt',
		'swap-to-file',
		'trailing.dot.',
	])
})

test('batched staging respects ignore rules exactly like add(".")', async () => {
	const { batched } = await expectSameCommits([
		async (workspace) => {
			await workspace.write('.gitignore', '*.log\nbuild/\n!keep.log\n')
			await workspace.write('nested/.gitignore', 'secret.txt\n')
			await workspace.write('app.ts', 'app\n')
			await workspace.write('debug.log', 'ignored\n')
			await workspace.write('keep.log', 'kept by negation\n')
			await workspace.write('build/out.js', 'ignored directory\n')
			await workspace.write('nested/secret.txt', 'ignored by nested rule\n')
			await workspace.write('nested/public.txt', 'tracked\n')
			await workspace.write('tracked-then-ignored.txt', 'v1\n')
			await workspace.write('swap/inner.txt', 'tracked directory\n')
		},
		// A tracked path that a new rule matches still stages its edits, and an
		// ignored file that replaces a tracked directory is staged as well.
		async (workspace) => {
			await workspace.write(
				'.gitignore',
				'*.log\nbuild/\n!keep.log\ntracked-then-ignored.txt\nswap\n',
			)
			await workspace.write('tracked-then-ignored.txt', 'v2 edited\n')
			await workspace.write('other.log', 'ignored\n')
			await workspace.rm('swap')
			await workspace.write('swap', 'file now\n')
		},
		// Only ignored files changed: nothing to commit.
		async (workspace) => {
			await workspace.write('debug.log', 'still ignored\n')
			await workspace.write('build/more.js', 'still ignored\n')
		},
	])
	const committed = await rawGit.listFiles({ fs: batched.fs, dir, ref: 'HEAD' })
	expect(committed).toEqual([
		'.gitignore',
		'app.ts',
		'keep.log',
		'nested/.gitignore',
		'nested/public.txt',
		'swap',
		'tracked-then-ignored.txt',
	])
})

test('batched staging reports a clean tree, and a touched but unchanged file, like add(".")', async () => {
	const { commits } = await expectSameCommits([
		// Nothing at all: an unborn repo with an empty tree.
		async () => {},
		async (workspace) => {
			await workspace.write('a.txt', 'same\n')
			await workspace.write('dir/b.txt', 'same\n')
		},
		async () => {},
		// Rewritten with the same bytes: new file times, no change to commit.
		async (workspace) => {
			await workspace.write('a.txt', 'same\n')
		},
		async () => {},
	])
	expect(commits.map((commit) => commit !== null)).toEqual([
		false,
		true,
		false,
		false,
		false,
	])
})

test('batched staging matches add(".") for a mixed change that spans several add batches', async () => {
	const big = (seed: number) => new Uint8Array(5 * 1024 * 1024).fill(seed)
	const { batched } = await expectSameCommits([
		async (workspace) => {
			await workspace.write('.gitignore', 'tmp/\n')
			for (let index = 0; index < 600; index += 1) {
				await workspace.write(
					`src/dir${index % 7}/file${index}.ts`,
					`export const value = ${index}\n`,
				)
			}
			await workspace.write('assets/one.bin', big(1))
			await workspace.write('assets/two.bin', big(2))
			await workspace.write('assets/three.bin', big(3))
		},
		async (workspace) => {
			for (let index = 0; index < 600; index += 1) {
				const path = `src/dir${index % 7}/file${index}.ts`
				if (index % 3 === 0) await workspace.rm(path)
				if (index % 3 === 1) await workspace.write(path, `edited ${index}\n`)
			}
			await workspace.rm('src/dir6')
			for (let index = 0; index < 300; index += 1) {
				await workspace.write(`added/file${index}.ts`, `added ${index}\n`)
			}
			await workspace.rm('assets/two.bin')
			await workspace.write('assets/renamed.bin', big(2))
			await workspace.write('tmp/scratch.txt', 'ignored\n')
		},
	])
	// One index write for each commit above, whatever the number of batches.
	expect(batched.counts.indexWrites).toBe(2)
})

test('batched staging falls back to git.remove when the cached index is not found', async () => {
	const remove = vi.fn(rawGit.remove)
	// Dropping the cache on the status pass leaves no parsed index to edit
	// before the first deletion.
	const git = {
		...rawGit,
		remove,
		statusMatrix: (({ cache: _cache, ...input }) =>
			rawGit.statusMatrix(input)) as typeof rawGit.statusMatrix,
	} as Git
	await expectSameCommits(
		[
			async (workspace) => {
				await workspace.write('a.txt', 'a\n')
				await workspace.write('dir/b.txt', 'b\n')
				await workspace.write('dir/c.txt', 'c\n')
			},
			async (workspace) => {
				await workspace.rm('a.txt')
				await workspace.rm('dir')
			},
		],
		git,
	)
	expect(remove).toHaveBeenCalledTimes(1)
})

test('staging work does not grow with changed files times tracked files', async () => {
	const remove = vi.fn(rawGit.remove)
	const repo = await createRepo(stageBatched({ ...rawGit, remove } as Git))
	const workspace = createWorkspace(repo.fileSystem)
	const files = 400
	for (let index = 0; index < files; index += 1) {
		await workspace.write(`src/dir${index % 10}/file${index}.ts`, `${index}\n`)
	}
	// add('.') wrote the index once for every changed file: 400 writes here.
	await repo.commit('add many')
	expect(repo.counts.indexWrites).toBe(1)

	// Scattered deletions, so no directory disappears as a whole.
	repo.counts.indexWrites = 0
	for (let index = 0; index < files; index += 2) {
		await workspace.rm(`src/dir${index % 10}/file${index}.ts`)
	}
	await repo.commit('delete half')
	expect(repo.counts.indexWrites).toBe(1)
	expect(remove).not.toHaveBeenCalled()

	expect(
		await rawGit.listFiles({ fs: repo.fs, dir, ref: 'HEAD' }),
	).toHaveLength(files / 2)
	expect(await repo.shell.status({ dir })).toEqual([])
})
