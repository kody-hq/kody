import type { IsomorphicGit } from '#worker/isomorphic-git-load.ts'
import { mergeSourceIntoSessionBranch } from './repo-session-rebase-merge.ts'

type Git = IsomorphicGit['git']

export async function createPackageMergeCandidate(input: {
	git: Pick<Git, 'writeRef' | 'checkout' | 'merge'>
	fs: Parameters<Git['merge']>[0]['fs']
	dir: string
	defaultBranch: string
	baseCommit: string
	branch: string
	headCommit: string
	requestId: string
	title: string
	author: { name: string; email: string }
}) {
	const mergeBranch = `kody/merge/${input.requestId}`
	await input.git.writeRef({
		fs: input.fs,
		dir: input.dir,
		ref: `refs/heads/${input.defaultBranch}`,
		value: input.baseCommit,
		force: true,
	})
	await input.git.writeRef({
		fs: input.fs,
		dir: input.dir,
		ref: `refs/heads/${input.branch}`,
		value: input.headCommit,
		force: true,
	})
	await input.git.writeRef({
		fs: input.fs,
		dir: input.dir,
		ref: `refs/heads/${mergeBranch}`,
		value: input.baseCommit,
		force: true,
	})
	await input.git.checkout({
		fs: input.fs,
		dir: input.dir,
		ref: mergeBranch,
		force: true,
	})
	const commit = await mergeSourceIntoSessionBranch({
		git: input.git,
		fs: input.fs,
		dir: input.dir,
		sessionBranch: mergeBranch,
		sourceBranch: input.branch,
		sourceCommit: input.headCommit,
		author: input.author,
		message: `Merge ${input.branch}: ${input.title}`,
	})
	return { branch: mergeBranch, commit }
}
