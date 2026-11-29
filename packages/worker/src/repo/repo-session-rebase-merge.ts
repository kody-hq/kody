import {
	outbound,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import type { IsomorphicGit } from '#worker/isomorphic-git-load.ts'
import * as Effect from 'effect/Effect'
import { toRepoSessionRebaseCallerError } from './repo-session-caller-error.ts'

type Git = IsomorphicGit['git']

/**
 * Merge a fetched source commit into the session branch and update the
 * working tree. The branch ref moves only after checkout succeeds, so a merge
 * or checkout conflict leaves HEAD, index, and working tree untouched.
 * Conflicts surface as caller errors that name the files.
 */
export const mergeSourceIntoSessionBranch = Effect.fn(
	'repo-session-rebase-merge.mergeSourceIntoSessionBranch',
)(function* (input: {
	git: Pick<Git, 'merge' | 'checkout' | 'writeRef'>
	fs: Parameters<Git['merge']>[0]['fs']
	dir: string
	sessionBranch: string
	sourceBranch: string
	sourceCommit: string
	author: { name: string; email: string }
}) {
	const { git, fs, dir } = input
	const mergeArgs = {
		fs,
		dir,
		ours: input.sessionBranch,
		theirs: input.sourceCommit,
		noUpdateBranch: true,
		message: `Merge branch '${input.sourceBranch}' into ${input.sessionBranch}`,
		author: input.author,
	}
	return yield* Effect.gen(function* () {
		// isomorphic-git decodes blobs changed on both sides as UTF-8 and
		// text-merges them, which corrupts binary bytes. A dry run first reports
		// those files as conflicts instead, using git's NUL byte heuristic plus
		// invalid UTF-8.
		yield* outbound(
			'Git.merge.dryRun',
			() =>
				git.merge({
					...mergeArgs,
					dryRun: true,
					mergeDriver: ({ contents }) => ({
						cleanMerge: !contents.some(
							(text) => text.includes('\uFFFD') || text.includes('\0'),
						),
						mergedText: contents[1] ?? '',
					}),
				}),
			{ timeout: Number.POSITIVE_INFINITY },
		)
		const merge = yield* outbound('Git.merge', () => git.merge(mergeArgs), {
			timeout: Number.POSITIVE_INFINITY,
		})
		const oid = merge.oid
		if (!oid) {
			return yield* Effect.fail(
				new Error(
					`Merging "${input.sourceBranch}" into "${input.sessionBranch}" returned no commit.`,
				),
			)
		}
		if (merge.alreadyMerged) return oid
		yield* outbound(
			'Git.checkout',
			() => git.checkout({ fs, dir, ref: oid, noUpdateHead: true }),
			{ timeout: Number.POSITIVE_INFINITY },
		)
		yield* outbound(
			'Git.writeRef',
			() =>
				git.writeRef({
					fs,
					dir,
					ref: `refs/heads/${input.sessionBranch}`,
					value: oid,
					force: true,
				}),
			{ timeout: Number.POSITIVE_INFINITY },
		)
		return oid
	}).pipe(
		Effect.mapError((error) => {
			const cause =
				error instanceof OutboundCallError ? outboundCause(error) : error
			return toRepoSessionRebaseCallerError(cause) ?? cause
		}),
	)
})
