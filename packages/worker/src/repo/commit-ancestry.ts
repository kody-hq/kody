import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import type { IsomorphicGit } from '#worker/isomorphic-git-load.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import { runArtifactsGitWithRetry } from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'

const gitOperationTimeout = Duration.seconds(30)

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
export const checkCommitAncestryInWorkspace = Effect.fn(
	'repo.checkCommitAncestryInWorkspace',
)(function* (input: {
	git: IsomorphicGit['git']
	workspace: EphemeralGitWorkspace
	ancestor: string
	descendant: string
}) {
	const ancestor = input.ancestor.toLowerCase()
	const descendant = input.descendant.toLowerCase()
	const unknownCommits: Array<string> = []
	for (const oid of new Set([ancestor, descendant])) {
		const exit = yield* Effect.exit(
			outbound(
				'git.readCommit',
				() =>
					input.git.readCommit({
						fs: input.workspace.fs,
						dir: input.workspace.dir,
						oid,
					}),
				{ timeout: gitOperationTimeout },
			),
		)
		if (Exit.isFailure(exit)) {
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
		} satisfies CommitAncestryResult
	}
	const isAncestor =
		ancestor === descendant ||
		(yield* outbound(
			'git.isDescendent',
			() =>
				input.git.isDescendent({
					fs: input.workspace.fs,
					dir: input.workspace.dir,
					oid: descendant,
					ancestor,
				}),
			{ timeout: gitOperationTimeout },
		))
	return {
		ancestor,
		descendant,
		result: isAncestor ? 'ancestor' : 'not_ancestor',
		isAncestor,
		unknownCommits: [],
	} satisfies CommitAncestryResult
})

/**
 * Platform-side ancestry check in a package source's Artifacts repo. The
 * short-lived read token stays inside this function: it is never returned,
 * and fetch failures collapse to `repo_unavailable` so a message that could
 * carry the authenticated remote URL never leaves.
 */
export const checkSourceRepoCommitAncestry = Effect.fn(
	'repo.checkSourceRepoCommitAncestry',
)(function* (input: {
	env: Env
	repoId: string
	ancestor: string
	descendant: string
}) {
	const unavailable: CommitAncestryResult = {
		ancestor: input.ancestor.toLowerCase(),
		descendant: input.descendant.toLowerCase(),
		result: 'repo_unavailable',
		isAncestor: null,
		unknownCommits: [],
	}
	return yield* Effect.gen(function* () {
		const repo = yield* resolveExistingArtifactSourceRepo(
			input.env,
			input.repoId,
		)
		const info = repo ? yield* repo.info() : null
		if (!repo || !info?.remote) return unavailable
		const remote = info.remote
		const token = (yield* repo.createToken('read', 300)).plaintext
		const { git, http } = yield* legacy('worker.loadIsomorphicGit', () =>
			loadIsomorphicGit(),
		)
		const auth = buildArtifactsGitAuth({ token })
		const workspace = yield* runArtifactsGitWithRetry(() =>
			Effect.gen(function* () {
				const next = createEphemeralGitWorkspace()
				yield* outbound(
					'git.init',
					() => git.init({ fs: next.fs, dir: next.dir }),
					{ timeout: gitOperationTimeout },
				)
				yield* outbound(
					'git.addRemote',
					() =>
						git.addRemote({
							fs: next.fs,
							dir: next.dir,
							remote: 'origin',
							url: buildAuthenticatedArtifactsRemote({ remote, token }),
						}),
					{ timeout: gitOperationTimeout },
				)
				yield* outbound(
					'git.fetch',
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
					{ timeout: gitOperationTimeout },
				).pipe(Effect.mapError(outboundCause))
				return next
			}),
		)
		return yield* checkCommitAncestryInWorkspace({
			git,
			workspace,
			ancestor: input.ancestor,
			descendant: input.descendant,
		})
	}).pipe(Effect.catch(() => Effect.succeed(unavailable)))
})
