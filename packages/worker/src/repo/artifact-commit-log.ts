import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	isSnapshotOnlyArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import {
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'

const gitOperationTimeout = Duration.seconds(30)

export type ArtifactCommitSummary = {
	commit: string
	subject: string
	authoredAt: string | null
}

export type ArtifactCommitsAfter = {
	/** Newest first, at most `limit`. */
	commits: Array<ArtifactCommitSummary>
	/** True when more than `limit` commits are newer than `after`. */
	truncated: boolean
}

/**
 * Commits reachable from `head` that are newer than `after` (the published
 * commit), newest first. A null `after` lists from the root. Null when the
 * repo has no git remote to read (local loopback Artifacts).
 */
export const listArtifactCommitsAfter = Effect.fn(
	'repo.listArtifactCommitsAfter',
)(function* (input: {
	env: Env
	repoId: string
	head: string
	after: string | null
	limit: number
}) {
	const repo = yield* resolveExistingArtifactSourceRepo(input.env, input.repoId)
	if (!repo) return null
	const info = yield* repo.info()
	if (!info?.remote || isSnapshotOnlyArtifactsRemote(input.env, info.remote))
		return null

	const token = yield* repo.createToken('read', 300)
	const remote = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token: token.plaintext,
	})
	const auth = buildArtifactsGitAuth({ token: token.plaintext })
	const { git, http } = yield* legacy('worker.loadIsomorphicGit', () =>
		loadIsomorphicGit(),
	)
	const depth = input.limit + 1
	return yield* runArtifactsGitWithRetry(() =>
		Effect.gen(function* () {
			const workspace = createEphemeralGitWorkspace()
			yield* outbound(
				'git.init',
				() => git.init({ fs: workspace.fs, dir: workspace.dir }),
				{ timeout: gitOperationTimeout },
			).pipe(Effect.mapError(outboundCause))
			yield* outbound(
				'git.addRemote',
				() =>
					git.addRemote({
						fs: workspace.fs,
						dir: workspace.dir,
						remote: 'origin',
						url: remote,
					}),
				{ timeout: gitOperationTimeout },
			).pipe(Effect.mapError(outboundCause))
			yield* outbound(
				'git.fetch',
				() =>
					git.fetch({
						fs: workspace.fs,
						http,
						dir: workspace.dir,
						remote: 'origin',
						ref: input.head,
						depth,
						singleBranch: true,
						tags: false,
						onAuth() {
							return auth
						},
					}),
				{ timeout: gitOperationTimeout },
			).pipe(Effect.mapError(outboundCause))
			const log = yield* outbound(
				'git.log',
				() =>
					git.log({
						fs: workspace.fs,
						dir: workspace.dir,
						ref: input.head,
						depth,
					}),
				{ timeout: gitOperationTimeout },
			).pipe(Effect.mapError(outboundCause))
			return commitsAfter(log, input.after, input.limit)
		}),
	).pipe(
		Effect.catch((error) =>
			Effect.fail(
				wrapArtifactsGitHttpError({
					operation: 'git fetch',
					remote: info.remote,
					error,
				}),
			),
		),
	)
})

export function commitsAfter(
	log: ReadonlyArray<{
		oid: string
		commit: { message: string; author: { timestamp: number } }
	}>,
	after: string | null,
	limit: number,
): ArtifactCommitsAfter | null {
	const commits: Array<ArtifactCommitSummary> = []
	const stop = after?.toLowerCase() ?? null
	for (const entry of log) {
		if (stop && entry.oid.toLowerCase() === stop) {
			return { commits, truncated: false }
		}
		if (commits.length === limit) return { commits, truncated: true }
		commits.push({
			commit: entry.oid,
			subject: entry.commit.message.split('\n')[0]?.trim() ?? '',
			authoredAt: Number.isFinite(entry.commit.author.timestamp)
				? new Date(entry.commit.author.timestamp * 1000).toISOString()
				: null,
		})
	}
	// A published commit missing from head's full history means head is not
	// ahead of it (e.g. a stale pending head), so there is no honest count.
	if (stop) return null
	return { commits, truncated: false }
}
