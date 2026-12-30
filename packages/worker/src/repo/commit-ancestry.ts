import { isGitObjectNotFoundError } from './isomorphic-git-fs.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { IsomorphicGit } from '#worker/isomorphic-git-load.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import { isArtifactAncestor, readArtifactObject } from './artifact-objects.ts'
import { runArtifactsGitWithRetry } from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export type CommitAncestryResult = {
	ancestor: string
	descendant: string
	/**
	 * `unknown_commit`: one or both SHAs are not in the repository.
	 * `repo_unavailable`: the repository could not be read.
	 */
	result: 'ancestor' | 'not_ancestor' | 'unknown_commit' | 'repo_unavailable'
	isAncestor: boolean | null
	unknownCommits: Array<string>
}

type EphemeralGitWorkspace = ReturnType<typeof createEphemeralGitWorkspace>

/** A commit is its own ancestor, matching `git merge-base --is-ancestor`. */
export async function checkCommitAncestryInWorkspace(input: {
	git: IsomorphicGit['git']
	workspace: EphemeralGitWorkspace
	ancestor: string
	descendant: string
}): Promise<CommitAncestryResult> {
	const ancestor = input.ancestor.toLowerCase()
	const descendant = input.descendant.toLowerCase()
	const unknownCommits: Array<string> = []
	for (const oid of new Set([ancestor, descendant])) {
		try {
			await input.git.readCommit({
				fs: input.workspace.fs,
				dir: input.workspace.dir,
				oid,
			})
		} catch (error) {
			if (!isGitObjectNotFoundError(error)) {
				reportHandledError(
					'check-commit-ancestry-in-workspace-read-commit',
					error,
				)
			}
			unknownCommits.push(oid)
		}
	}
	if (unknownCommits.length > 0) {
		return {
			ancestor,
			descendant,
			result: 'unknown_commit',
			isAncestor: null,
			unknownCommits,
		}
	}
	const isAncestor =
		ancestor === descendant ||
		(await input.git.isDescendent({
			fs: input.workspace.fs,
			dir: input.workspace.dir,
			oid: descendant,
			ancestor,
		}))
	return {
		ancestor,
		descendant,
		result: isAncestor ? 'ancestor' : 'not_ancestor',
		isAncestor,
		unknownCommits: [],
	}
}

/**
 * Platform-side ancestry check in a package source's Artifacts repo. The
 * short-lived read token stays inside this function: it is never returned,
 * and fetch failures collapse to `repo_unavailable` so a message that could
 * carry the authenticated remote URL never leaves.
 */
export async function checkSourceRepoCommitAncestry(input: {
	env: Env
	repoId: string
	ancestor: string
	descendant: string
}): Promise<CommitAncestryResult> {
	const unavailable: CommitAncestryResult = {
		ancestor: input.ancestor.toLowerCase(),
		descendant: input.descendant.toLowerCase(),
		result: 'repo_unavailable',
		isAncestor: null,
		unknownCommits: [],
	}
	try {
		const repo = await resolveExistingArtifactSourceRepo(
			input.env,
			input.repoId,
			{ objects: true },
		)
		if (repo?.objects) {
			using objects = repo.objects
			const { ancestor, descendant } = unavailable
			const unknownCommits: Array<string> = []
			const commits = new Map<string, ArtifactsCommitMetadata>()
			for (const oid of new Set([ancestor, descendant])) {
				const commit = await readArtifactObject(() => objects.readCommit(oid))
				if (commit?.hash === oid) commits.set(oid, commit)
				else unknownCommits.push(oid)
			}
			if (unknownCommits.length)
				return { ...unavailable, result: 'unknown_commit', unknownCommits }
			const isAncestor = await isArtifactAncestor(
				objects,
				commits.get(descendant)!,
				ancestor,
			)
			return {
				...unavailable,
				result: isAncestor ? 'ancestor' : 'not_ancestor',
				isAncestor,
			}
		}
		const info = repo
			? await withDeadline(
					{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
					() => repo.info(),
				)
			: null
		if (!repo || !info?.remote) return unavailable
		const remote = info.remote
		const token = (
			await withDeadline(
				{
					label: 'artifacts.create_token',
					timeoutMs: outboundTimeoutMs.artifacts,
				},
				() => repo.createToken('read', 300),
			)
		).plaintext
		const { git, http } = await loadIsomorphicGit()
		const auth = buildArtifactsGitAuth({ token })
		const workspace = await runArtifactsGitWithRetry(async () => {
			const next = createEphemeralGitWorkspace()
			await git.init({ fs: next.fs, dir: next.dir })
			await git.addRemote({
				fs: next.fs,
				dir: next.dir,
				remote: 'origin',
				url: buildAuthenticatedArtifactsRemote({ remote, token }),
			})
			await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
				() =>
					git.fetch({
						fs: next.fs,
						http,
						dir: next.dir,
						remote: 'origin',
						singleBranch: false,
						tags: false,
						onAuth: () => auth,
					}),
			)
			return next
		})
		return await checkCommitAncestryInWorkspace({
			git,
			workspace,
			ancestor: input.ancestor,
			descendant: input.descendant,
		})
	} catch (error) {
		reportHandledError('check-commit-ancestry-workspace', error)
		return unavailable
	}
}
