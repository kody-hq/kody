import { InMemoryFs } from '@cloudflare/shell'
import { createGit } from '@cloudflare/shell/git'
import rawGit from 'isomorphic-git'
import { expect, test, vi } from 'vitest'
import {
	createIsomorphicGitFs,
	DeferredWriteConflictError,
} from './isomorphic-git-fs.ts'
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
		stage: (): Promise<boolean> => stage(repo),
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
		/** Write a file, first removing any file or directory in its way. */
		async replace(path: string, content: string) {
			const parts = path.split('/')
			for (let depth = 1; depth <= parts.length; depth += 1) {
				const full = `${dir}/${parts.slice(0, depth).join('/')}`
				const type = await fileSystem.lstat(full).then(
					(stat) => stat.type,
					() => null,
				)
				const wanted = depth === parts.length ? 'file' : 'directory'
				if (type && type !== wanted) {
					await fileSystem.rm(full, { recursive: true, force: true })
				}
			}
			await this.write(path, content)
		},
		symlink: (target: string, path: string) =>
			fileSystem.symlink(target, `${dir}/${path}`),
		readBytes: (path: string) => fileSystem.readFileBytes(`${dir}/${path}`),
		/** `git rm --cached`: drop a path from the index, outside any commit. */
		unstage: (path: string) =>
			rawGit.remove({
				fs: createIsomorphicGitFs(fileSystem) as RawFs,
				dir,
				filepath: path,
			}),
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

async function seedThreeFiles(workspace: Workspace) {
	await workspace.write('a.txt', 'a\n')
	await workspace.write('dir/b.txt', 'b\n')
	await workspace.write('dir/c.txt', 'c\n')
}

async function removeTwoFiles(workspace: Workspace) {
	await workspace.rm('a.txt')
	await workspace.rm('dir/c.txt')
}

test('batched staging falls back to git.remove when the rewritten index does not verify', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const remove = vi.fn(rawGit.remove)
	let reads = 0
	// The second read of the staged paths is the check of the rewritten index.
	const git = {
		...rawGit,
		remove,
		listFiles: (async (input) => {
			const files = await rawGit.listFiles(input)
			reads += 1
			return reads === 2 ? [...files, 'not-expected.txt'] : files
		}) as typeof rawGit.listFiles,
	} as Git
	try {
		await expectSameCommits([seedThreeFiles, removeTwoFiles], git)
		expect(remove).toHaveBeenCalledTimes(2)
		expect(warn).toHaveBeenCalledWith(
			'repo session staged deletions one path at a time',
			expect.objectContaining({ reason: 'verification-failed', deletions: 2 }),
		)
	} finally {
		warn.mockRestore()
	}
})

test('batched staging falls back to git.remove for an index with an extension', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const remove = vi.fn(rawGit.remove)
	try {
		await expectSameCommits(
			[
				seedThreeFiles,
				// Git itself appends extensions such as a cached tree. isomorphic-git
				// reads past them and drops them on its next write.
				async (workspace) => {
					const index = await workspace.readBytes('.git/index')
					const body = new Uint8Array([
						...index.subarray(0, -20),
						...Buffer.from('TREE\0\0\0\0'),
					])
					const sum = await crypto.subtle.digest('SHA-1', body)
					await workspace.write(
						'.git/index',
						new Uint8Array([...body, ...new Uint8Array(sum)]),
					)
					await removeTwoFiles(workspace)
				},
			],
			{ ...rawGit, remove } as Git,
		)
		expect(remove).toHaveBeenCalledTimes(2)
		expect(warn).toHaveBeenCalledWith(
			'repo session staged deletions one path at a time',
			expect.objectContaining({ reason: 'unsupported-index', deletions: 2 }),
		)
	} finally {
		warn.mockRestore()
	}
})

test('batched staging matches add(".") when a staged deletion is replaced by a directory', async () => {
	// `git.remove` of a path with no index entry drops every entry below it.
	// Deletions run last here, so that must not undo the additions.
	const { batched } = await expectSameCommits([
		async (workspace) => {
			await workspace.write('swap', 'a file\n')
			await workspace.write('keep.txt', 'kept\n')
		},
		async (workspace) => {
			await workspace.rm('swap')
			await workspace.unstage('swap')
			await workspace.write('swap/inner.txt', 'now a directory\n')
			await workspace.write('swap/deep/leaf.txt', 'leaf\n')
		},
		async (workspace) => {
			await workspace.rm('swap')
			await workspace.unstage('swap/inner.txt')
			await workspace.write('swap', 'a file again\n')
		},
	])
	expect(await rawGit.listFiles({ fs: batched.fs, dir, ref: 'HEAD' })).toEqual([
		'keep.txt',
		'swap',
	])
})

/** A small seeded generator (mulberry32), so every run sees the same cases. */
function seededRandom(seed: number) {
	let state = seed
	return () => {
		state = (state + 0x6d2b79f5) | 0
		let value = Math.imul(state ^ (state >>> 15), 1 | state)
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296
	}
}

test('batched staging matches add(".") for 40 random histories of writes, deletions, swaps and ignore rules', async () => {
	const random = seededRandom(6881)
	const pick = <T>(items: Array<T>) =>
		items[Math.floor(random() * items.length)]!
	// Few names, so files and directories keep replacing each other.
	const names = ['a', 'b', 'c', 'd.log']
	const randomPath = () =>
		Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
			pick(names),
		).join('/')
	let commitsMade = 0
	for (let history = 0; history < 40; history += 1) {
		const steps = Array.from({ length: 5 }, (): Step => {
			const operations = Array.from(
				{ length: 1 + Math.floor(random() * 8) },
				() => ({
					kind: pick(['write', 'write', 'write', 'rm', 'rm', 'ignore']),
					path: randomPath(),
					content: `${Math.floor(random() * 4)}\n`,
					rule: pick(['*.log\n', 'a\n', 'b/\n', 'c/a\n!c/a/b\n', '']),
				}),
			)
			return async (workspace) => {
				for (const { kind, path, content, rule } of operations) {
					if (kind === 'write') await workspace.replace(path, content)
					if (kind === 'rm') await workspace.rm(path)
					if (kind === 'ignore') await workspace.write('.gitignore', rule)
				}
			}
		})
		const { commits } = await expectSameCommits(steps)
		commitsMade += commits.filter((commit) => commit !== null).length
	}
	expect(commitsMade).toBeGreaterThan(100)
})

/** A repo with one commit, ready for a change that adds, edits and deletes. */
async function createChangedRepo(stage: (repo: Repo) => Promise<boolean>) {
	const repo = await createRepo(stage)
	const workspace = createWorkspace(repo.fileSystem)
	await workspace.write('.gitignore', '*.log\n')
	await workspace.write('base/edit.txt', 'v1\n')
	await workspace.write('base/delete.txt', 'bye\n')
	await workspace.write('base/keep.txt', 'kept\n')
	await repo.shell.add({ dir, filepath: '.' })
	await repo.shell.commit({ dir, message: 'base', author })
	await workspace.write('base/edit.txt', 'v2 longer\n')
	await workspace.rm('base/delete.txt')
	for (let index = 0; index < 12; index += 1) {
		await workspace.write(`new/file${index}.txt`, `new ${index}\n`)
	}
	return { repo, workspace }
}

const stagedAfterChange = [
	'.gitignore',
	'base/edit.txt',
	'base/keep.txt',
	...Array.from({ length: 12 }, (_, index) => `new/file${index}.txt`).sort(),
]

/**
 * Staging whose adds are each preceded by another git call that force-adds an
 * ignored file. Staging never adds an ignored file itself, so only that call
 * can have staged it.
 */
function stageWithOtherIndexWrites(limit: number) {
	const calls = { statusPasses: 0, otherWrites: 0 }
	const stage = (repo: Repo) =>
		stageWorkspaceChanges({
			git: {
				...rawGit,
				statusMatrix: ((input) => {
					calls.statusPasses += 1
					return rawGit.statusMatrix(input)
				}) as typeof rawGit.statusMatrix,
				add: (async (input) => {
					if (calls.otherWrites < limit) {
						calls.otherWrites += 1
						const filepath = `late${calls.otherWrites}.log`
						await createWorkspace(repo.fileSystem).write(filepath, 'late\n')
						await rawGit.add({ fs: repo.fs, dir, filepath, force: true })
					}
					return rawGit.add(input)
				}) as typeof rawGit.add,
			} as Git,
			fileSystem: repo.fileSystem,
			dir,
		})
	return { calls, stage }
}

test('an index write that lands while staging is in flight is kept, and staging starts again', async () => {
	const { calls, stage } = stageWithOtherIndexWrites(1)
	const { repo } = await createChangedRepo(stage)

	repo.counts.indexWrites = 0
	const commit = await repo.commit('change')

	expect(calls).toEqual({ statusPasses: 2, otherWrites: 1 })
	// The other call's write, then one for the second staging pass.
	expect(repo.counts.indexWrites).toBe(2)
	expect(await rawGit.listFiles({ fs: repo.fs, dir, ref: commit! })).toEqual(
		[...stagedAfterChange, 'late1.log'].sort(),
	)
	expect(await repo.shell.status({ dir })).toEqual([])
})

test('an index update that starts during the final index write waits for it and builds on it', async () => {
	let stagedPathReads = 0
	let writing = false
	const { repo, workspace } = await createChangedRepo(
		stageBatched({
			...rawGit,
			// The change has a deletion, so the staged paths are read twice to
			// rewrite and check the index. The third read is the one that writes.
			listFiles: (async (input) => {
				stagedPathReads += 1
				writing = stagedPathReads === 3
				try {
					return await rawGit.listFiles(input)
				} finally {
					writing = false
				}
			}) as typeof rawGit.listFiles,
		} as Git),
	)
	let other: Promise<unknown> | null = null
	const readFileBytes = repo.fileSystem.readFileBytes.bind(repo.fileSystem)
	repo.fileSystem.readFileBytes = async (path) => {
		if (path === indexPath && writing) {
			// Start, without waiting, an index update from another caller at the
			// moment staging compares the stored index, just before it writes.
			other ??= workspace
				.write('late.log', 'ignored, added by force\n')
				.then(() =>
					rawGit.add({ fs: repo.fs, dir, filepath: 'late.log', force: true }),
				)
		}
		return readFileBytes(path)
	}

	repo.counts.indexWrites = 0
	await repo.stage()

	expect(stagedPathReads).toBe(3)
	expect(other).not.toBeNull()
	await other
	// Staging wrote first and the other update second. Had the other update
	// read the index before staging wrote it, its write would have dropped
	// everything staged here.
	expect(repo.counts.indexWrites).toBe(2)
	expect(await rawGit.listFiles({ fs: repo.fs, dir })).toEqual(
		[...stagedAfterChange, 'late.log'].sort(),
	)
})

test('staging gives up, and leaves the stored index valid, when the index changes on every pass', async () => {
	const { calls, stage } = stageWithOtherIndexWrites(Infinity)
	const { repo } = await createChangedRepo(stage)

	await expect(repo.commit('change')).rejects.toBeInstanceOf(
		DeferredWriteConflictError,
	)
	expect(calls).toEqual({ statusPasses: 3, otherWrites: 3 })
	// Only the other caller's writes are stored: nothing from staging.
	expect(await rawGit.listFiles({ fs: repo.fs, dir })).toEqual([
		'.gitignore',
		'base/delete.txt',
		'base/edit.txt',
		'base/keep.txt',
		'late1.log',
		'late2.log',
		'late3.log',
	])
})

test('a read error part way through staging leaves the stored index untouched, and a retry commits everything', async () => {
	async function failOnce(stage: (repo: Repo) => Promise<boolean>) {
		const { repo } = await createChangedRepo(stage)
		const readFileBytes = repo.fileSystem.readFileBytes.bind(repo.fileSystem)
		let failed = false
		repo.fileSystem.readFileBytes = async (path) => {
			if (!failed && path === `${dir}/new/file5.txt`) {
				failed = true
				throw new Error('EIO: storage read failed')
			}
			return readFileBytes(path)
		}
		const read = async () => ({
			index: Buffer.from(await readFileBytes(indexPath)).toString('hex'),
			head: await rawGit.resolveRef({ fs: repo.fs, dir, ref: 'HEAD' }),
			staged: await rawGit.listFiles({ fs: repo.fs, dir }),
			changed: (await repo.shell.status({ dir })).length,
		})
		const before = await read()
		await expect(repo.commit('change')).rejects.toThrow(
			'EIO: storage read failed',
		)
		const afterFailure = await read()
		const retried = await repo.commit('change')
		return {
			before,
			afterFailure,
			tree: (await rawGit.readCommit({ fs: repo.fs, dir, oid: retried! }))
				.commit.tree,
			files: await rawGit.listFiles({ fs: repo.fs, dir, ref: retried! }),
			status: await repo.shell.status({ dir }),
		}
	}

	const batched = await failOnce(stageBatched())
	// Nothing stored changed: same index bytes, same HEAD, and status still
	// reports every change, so the repo reads exactly as before the attempt.
	expect(batched.afterFailure).toEqual(batched.before)
	expect(batched.before.changed).toBe(14)
	expect(batched.files).toEqual(stagedAfterChange)
	expect(batched.status).toEqual([])

	// The old staging stopped at the same error with the paths before it
	// already staged, and a retry reached the same tree.
	const legacy = await failOnce(stageWithShellAdd)
	expect(legacy.afterFailure.head).toBe(legacy.before.head)
	expect(legacy.afterFailure.index).not.toBe(legacy.before.index)
	expect(legacy.afterFailure.staged).toContain('new/file0.txt')
	expect(legacy.afterFailure.staged).not.toContain('new/file5.txt')
	expect(legacy.tree).toBe(batched.tree)
	expect(legacy.files).toEqual(batched.files)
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
