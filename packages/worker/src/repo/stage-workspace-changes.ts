import { removeGitIndexEntries } from './git-index-file.ts'
import {
	createDeferredWriteGitFs,
	DeferredWriteConflictError,
	type IsomorphicGitSourceFileSystem,
} from './isomorphic-git-fs.ts'
import type { IsomorphicGit } from './isomorphic-git-lazy.ts'

type Git = IsomorphicGit['git']
type GitFs = Parameters<Git['statusMatrix']>[0]['fs']
type DeferredIndex = ReturnType<typeof createDeferredWriteGitFs>
type StageInput = {
	git: Git
	fileSystem: IsomorphicGitSourceFileSystem
	dir: string
}

// One `git.add` reads every path it is given at the same time, and holds
// about five times a file's size while it hashes and compresses it. A batch is
// capped by count and by bytes so it holds little more than adding the files
// one at a time would. A file over the byte cap is added alone, as before.
const maxAddBatchFiles = 256
const maxAddBatchBytes = 2 * 1024 * 1024
const maxStageAttempts = 3

function samePaths(left: Array<string>, right: Array<string>) {
	return (
		left.length === right.length &&
		left.every((path, index) => path === right[index])
	)
}

/**
 * Unstage `removed` in one index rewrite. `git.remove` takes one path and
 * serializes and hashes the whole index each time, even when the write is held
 * in memory (about 10 ms a call at 3,000 entries), so the entries are dropped
 * from the index file instead. isomorphic-git then parses the result, and
 * anything but the expected staged paths puts the old bytes back and uses
 * `git.remove`.
 */
async function removeFromIndex(
	{ git, dir }: StageInput,
	index: DeferredIndex,
	indexPath: string,
	removed: Array<string>,
) {
	const fs = index.fs as GitFs
	const files = index.fs.promises
	const gone = new Set(removed)
	const staged = await git.listFiles({ fs, dir, cache: {} })
	const expected = staged.filter((path) => !gone.has(path))
	if (expected.length === staged.length) return
	const before = (await files.readFile(indexPath)) as Uint8Array
	const after = await removeGitIndexEntries(before, gone)
	if (after) {
		await files.writeFile(indexPath, after)
		try {
			const result = await git.listFiles({ fs, dir, cache: {} })
			if (samePaths(result, expected)) return
		} catch (error) {
			console.warn('repo session rewritten index did not parse', {
				scope: 'repo.stage-workspace-changes.slow-remove',
				error,
			})
		}
		await files.writeFile(indexPath, before)
	}
	console.warn('repo session staged deletions one path at a time', {
		scope: 'repo.stage-workspace-changes.slow-remove',
		reason: after ? 'verification-failed' : 'unsupported-index',
		deletions: staged.length - expected.length,
	})
	const cache = {}
	// Only paths with an entry: `git.remove` of any other path drops every
	// entry below it.
	for (const filepath of staged) {
		if (gone.has(filepath)) await git.remove({ fs, dir, filepath, cache })
	}
}

async function stageOnce(input: StageInput) {
	const { git, fileSystem, dir } = input
	const indexPath = `${dir}/.git/index`
	const index = createDeferredWriteGitFs(fileSystem, indexPath)
	const fs = index.fs as GitFs
	// A shared cache lets isomorphic-git reuse the parsed index across calls.
	const cache = {}
	const changes = (await git.statusMatrix({ fs, dir, cache })).filter(
		([, head, workdir, stage]) => `${head}${workdir}${stage}` !== '111',
	)

	let batch: Array<string> = []
	let batchBytes = 0
	async function addBatch() {
		if (batch.length === 0) return
		const filepath = batch
		batch = []
		batchBytes = 0
		await git.add({ fs, dir, filepath, cache })
	}
	// Additions go first and deletions last. `add('.')` staged in status order,
	// and the result is the same: an add skips .gitignore when the index holds
	// the path or anything below it, and status lists a path before the paths
	// below it, so no add ever ran after a deletion that could change that.
	const removed: Array<string> = []
	for (const [filepath, , workdir] of changes) {
		if (workdir === 0) {
			removed.push(filepath)
			continue
		}
		const { size } = await fileSystem.lstat(`${dir}/${filepath}`)
		if (
			batch.length >= maxAddBatchFiles ||
			(batch.length > 0 && batchBytes + size > maxAddBatchBytes)
		) {
			await addBatch()
		}
		batch.push(filepath)
		batchBytes += size
	}
	await addBatch()
	if (removed.length > 0)
		await removeFromIndex(input, index, indexPath, removed)
	// With no changes this still writes stats the status pass refreshed for
	// files that were touched but not changed.
	await index.flush(() => git.listFiles({ fs, dir, cache: {} }))
	return changes.length > 0
}

/**
 * Stage every change in the working tree, like `git add -A`. Resolves to
 * whether anything changed.
 *
 * The shell library's `add('.')` stages one path per call, and each call reads,
 * serializes and rewrites the whole index, so its cost grows with changed files
 * times tracked files. Here one status pass feeds batched adds, and the index
 * is written once, at the end. Until then the stored index is untouched.
 *
 * If another git call rewrites the stored index in the meantime, nothing is
 * written over it: staging starts again from the new index, and throws
 * {@link DeferredWriteConflictError} when that keeps happening.
 */
export async function stageWorkspaceChanges(input: StageInput) {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await stageOnce(input)
		} catch (error) {
			if (
				!(error instanceof DeferredWriteConflictError) ||
				attempt >= maxStageAttempts
			) {
				throw error
			}
		}
	}
}
