import {
	createDeferredWriteGitFs,
	type IsomorphicGitSourceFileSystem,
} from './isomorphic-git-fs.ts'
import type { IsomorphicGit } from './isomorphic-git-lazy.ts'

type Git = IsomorphicGit['git']
type GitFs = Parameters<Git['statusMatrix']>[0]['fs']
type CachedIndex = { delete(entry: { filepath: string }): void }

// One `git.add` reads every path it is given at the same time, so a batch is
// capped by count and by bytes to keep a large first commit within memory.
const maxAddBatchFiles = 256
const maxAddBatchBytes = 8 * 1024 * 1024

/**
 * The parsed index isomorphic-git keeps in a shared cache object after any
 * call that read it. `git.remove` takes one path and serializes the whole
 * index each time (about 6 ms at 3,000 entries), so deletions are applied to
 * this object instead and written by the next call. The cache layout is
 * private to isomorphic-git: when it is not found, callers use `git.remove`.
 */
function findCachedIndex(cache: object, indexPath: string) {
	for (const symbol of Object.getOwnPropertySymbols(cache)) {
		const entry = (cache as Record<symbol, unknown>)[symbol] as
			| { map?: { get?: (path: string) => unknown } }
			| undefined
		const index = entry?.map?.get?.(indexPath) as CachedIndex | undefined
		if (typeof index?.delete === 'function') return index
	}
	return null
}

/**
 * Stage every change in the working tree, like `git add -A`. Resolves to
 * whether anything changed.
 *
 * The shell library's `add('.')` stages one path per call, and each call reads,
 * serializes and rewrites the whole index, so its cost grows with changed files
 * times tracked files. Here one status pass feeds batched adds, and the index
 * is written once.
 */
export async function stageWorkspaceChanges(input: {
	git: Git
	fileSystem: IsomorphicGitSourceFileSystem
	dir: string
}) {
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
	// Keep status order: whether an add consults .gitignore depends on what the
	// index holds at that moment, which an earlier remove can change.
	const removed: Array<string> = []
	for (const [filepath, , workdir] of changes) {
		if (workdir === 0) {
			await addBatch()
			const cachedIndex = findCachedIndex(cache, indexPath)
			if (cachedIndex) cachedIndex.delete({ filepath })
			else await git.remove({ fs, dir, filepath, cache })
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
	if (removed.length > 0) {
		// Reading the staged paths writes the deletions made on the cached index.
		// It also catches any that were lost because isomorphic-git reloaded the
		// index from storage in between.
		const staged = new Set(await git.listFiles({ fs, dir, cache }))
		for (const filepath of removed) {
			if (staged.has(filepath)) await git.remove({ fs, dir, filepath, cache })
		}
	}
	// With no changes this still writes stats the status pass refreshed for
	// files that were touched but not changed.
	await index.flush()
	return changes.length > 0
}
