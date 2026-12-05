import type { IsomorphicGit as LoadedIsomorphicGit } from './isomorphic-git-lazy.ts'

/**
 * Codemod commits written before the parent fix are parentless roots that
 * cut the published history. `cuts` maps each such root to the published
 * commit it replaced. Walking the history reachable from `tip`, every cut
 * root whose replaced commit is not already reachable yields that commit as
 * a graft parent for one additive merge commit, so plain git sees the old
 * history again without rewriting any commit.
 *
 * A root that is not in `cuts` (the first commit, or an owner-confirmed
 * destructive overwrite) ends the walk on that path, so history the owner
 * replaced on purpose is never reconnected.
 */
export async function collectHistoryRepairGrafts(input: {
	tip: string
	cuts: ReadonlyMap<string, string>
	loadHistory: (commit: string) => Promise<void>
	readParents: (commit: string) => Promise<ReadonlyArray<string>>
}): Promise<Array<string>> {
	const reachable = new Set<string>()
	async function walk(start: string) {
		const roots: Array<string> = []
		const pending = [start]
		while (pending.length > 0) {
			const commit = pending.pop()!
			if (reachable.has(commit)) continue
			reachable.add(commit)
			const parents = await input.readParents(commit)
			if (parents.length === 0) roots.push(commit)
			else pending.push(...parents)
		}
		return roots
	}
	await input.loadHistory(input.tip)
	const grafts: Array<string> = []
	let roots = await walk(input.tip)
	while (roots.length > 0) {
		const next: Array<string> = []
		for (const root of roots) {
			const replaced = input.cuts.get(root)
			if (!replaced || reachable.has(replaced)) continue
			await input.loadHistory(replaced)
			grafts.push(replaced)
			next.push(...(await walk(replaced)))
		}
		roots = next
	}
	return grafts
}

type IsomorphicGit = LoadedIsomorphicGit['git']

/**
 * Reads the tip's ancestry, and each replaced commit's ancestry as it is
 * reached, from an isomorphic-git workspace. Returns the grafts and, when
 * there are any, an unpublished merge commit that keeps the tip's tree with
 * the tip as its first parent, so publishing it is a fast-forward.
 */
export async function buildHistoryRepairMerge(input: {
	git: IsomorphicGit
	fs: Parameters<IsomorphicGit['readCommit']>[0]['fs']
	dir: string
	tip: string
	cuts: ReadonlyMap<string, string>
	loadHistory: (commit: string) => Promise<void>
	message: string
	author: { name: string; email: string }
}): Promise<{ grafts: Array<string>; commit: string | null }> {
	const grafts = await collectHistoryRepairGrafts({
		tip: input.tip,
		cuts: input.cuts,
		loadHistory: input.loadHistory,
		readParents: async (oid) =>
			(await input.git.readCommit({ fs: input.fs, dir: input.dir, oid })).commit
				.parent,
	})
	if (grafts.length === 0) return { grafts, commit: null }
	const tip = await input.git.readCommit({
		fs: input.fs,
		dir: input.dir,
		oid: input.tip,
	})
	const commit = await input.git.commit({
		fs: input.fs,
		dir: input.dir,
		message: input.message,
		author: input.author,
		committer: input.author,
		tree: tip.commit.tree,
		parent: [input.tip, ...grafts],
		noUpdateBranch: true,
	})
	return { grafts, commit }
}
