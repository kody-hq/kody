import rawGit from 'isomorphic-git'
import { expect, test } from 'vitest'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { buildHistoryRepairMerge } from './history-repair-grafts.ts'

type GitFs = Parameters<typeof rawGit.init>[0]['fs']
const author = { name: 'Kody Test', email: 'test@local.invalid' }

async function setupRepo() {
	const workspace = createEphemeralGitWorkspace()
	const fs = workspace.fs as GitFs
	const dir = workspace.dir
	await rawGit.init({ fs, dir, defaultBranch: 'main' })
	let clock = 1_700_000_000
	async function commit(content: string, parent: Array<string>) {
		await workspace.fs.promises.writeFile(
			`${dir}/package.json`,
			new TextEncoder().encode(content),
		)
		await rawGit.add({ fs, dir, filepath: 'package.json' })
		clock += 60
		return await rawGit.commit({
			fs,
			dir,
			message: content,
			author: { ...author, timestamp: clock, timezoneOffset: 0 },
			parent,
			noUpdateBranch: true,
		})
	}
	async function repair(tip: string, cuts: Record<string, string>) {
		return await buildHistoryRepairMerge({
			git: rawGit as never,
			fs,
			dir,
			tip,
			cuts: new Map(Object.entries(cuts)),
			loadHistory: async () => {},
			message: 'Reconnect history',
			author,
		})
	}
	const isAncestor = async (ancestor: string, descendant: string) =>
		await rawGit.isDescendent({
			fs,
			dir,
			oid: descendant,
			ancestor,
			depth: -1,
		})
	const tree = async (oid: string) =>
		(await rawGit.readCommit({ fs, dir, oid })).commit.tree
	return { fs, dir, commit, repair, isAncestor, tree }
}

test('a merge reconnects history a parentless codemod commit cut, so the old origin commit is an ancestor of the pin', async () => {
	const repo = await setupRepo()
	const first = await repo.commit('v1', [])
	const absorbed = await repo.commit('v2', [first])
	const codemodRoot = await repo.commit('v2 codemod', [])
	const pin = await repo.commit('v3', [codemodRoot])
	expect(await repo.isAncestor(absorbed, pin)).toBe(false)

	const repaired = await repo.repair(pin, { [codemodRoot]: absorbed })

	expect(repaired.grafts).toEqual([absorbed])
	const merge = repaired.commit!
	const { commit } = await rawGit.readCommit({
		fs: repo.fs,
		dir: repo.dir,
		oid: merge,
	})
	expect(commit.parent).toEqual([pin, absorbed])
	expect(commit.tree).toBe(await repo.tree(pin))
	expect(await repo.isAncestor(pin, merge)).toBe(true)
	expect(await repo.isAncestor(absorbed, merge)).toBe(true)
	expect(await repo.isAncestor(first, merge)).toBe(true)

	await expect(
		repo.repair(merge, { [codemodRoot]: absorbed }),
	).resolves.toEqual({ grafts: [], commit: null })
})

test('chained pre-fix codemods reconnect every cut', async () => {
	const repo = await setupRepo()
	const absorbed = await repo.commit('v1', [])
	const firstRoot = await repo.commit('v1 codemod a', [])
	const secondRoot = await repo.commit('v1 codemod b', [])
	const pin = await repo.commit('v2', [secondRoot])

	const repaired = await repo.repair(pin, {
		[firstRoot]: absorbed,
		[secondRoot]: firstRoot,
	})

	expect(repaired.grafts).toEqual([firstRoot, absorbed])
	expect(await repo.isAncestor(absorbed, repaired.commit!)).toBe(true)
})

test('history an owner replaced with a destructive overwrite after the codemod stays cut', async () => {
	const repo = await setupRepo()
	const absorbed = await repo.commit('v1', [])
	const codemodRoot = await repo.commit('v1 codemod', [])
	await repo.commit('v2', [codemodRoot])
	const ownerRoot = await repo.commit('rewritten', [])
	const pin = await repo.commit('v3', [ownerRoot])

	await expect(repo.repair(pin, { [codemodRoot]: absorbed })).resolves.toEqual({
		grafts: [],
		commit: null,
	})
})

test('history the owner already merged back needs no repair', async () => {
	const repo = await setupRepo()
	const absorbed = await repo.commit('v1', [])
	const codemodRoot = await repo.commit('v1 codemod', [])
	const pin = await repo.commit('v2', [codemodRoot, absorbed])

	await expect(repo.repair(pin, { [codemodRoot]: absorbed })).resolves.toEqual({
		grafts: [],
		commit: null,
	})
})
