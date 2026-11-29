import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getErrorCauseChain } from '@kody-internal/shared/error-message.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { readArtifactTreeAtCommit } from '#worker/repo/artifact-file.ts'
import { artifactsBindingErrorCode } from '#worker/repo/artifacts.ts'
import {
	isArtifactsGitMissingObjectError,
	isArtifactsGitTransientRemapError,
	toArtifactsGitUnavailableError,
} from '#worker/repo/artifacts-git-retry.ts'
import { readArtifactSourceSnapshot } from '#worker/repo/artifact-source-snapshot.ts'
import {
	isCommunityForkResourceLimitCause,
	rethrowCommunityForkFailure,
} from './fork-resource-limit.ts'

export type ForkOriginSourceFiles = {
	files: Record<string, string>
	commit: string
	/** Where the tree came from. Never writes owner KV on recovery. */
	source: 'published-snapshot' | 'artifact-snapshot-api' | 'artifact-git-tree'
}

/**
 * Unique non-empty commits to try when resolving fork origin files.
 * Preferred (usually default-branch HEAD) first, then pinned / published
 * fallbacks so a missing HEAD snapshot can still use the listing pin's.
 */
export function forkOriginCommitCandidates(input: {
	preferredCommit: string | null | undefined
	fallbackCommits?: Array<string | null | undefined>
}): string[] {
	const seen = new Set<string>()
	const out: string[] = []
	for (const raw of [input.preferredCommit, ...(input.fallbackCommits ?? [])]) {
		const commit = typeof raw === 'string' ? raw.trim() : ''
		if (!commit || seen.has(commit)) continue
		seen.add(commit)
		out.push(commit)
	}
	return out
}

const readPublishedAtCommit = Effect.fn(
	'community.fork-origin-source.readPublishedAtCommit',
)(function* (input: { env: Env; sourceId: string; commit: string }) {
	const attempt48 = yield* Effect.gen(function* () {
		const published = yield* legacy('readPublishedSourceSnapshot', () =>
			readPublishedSourceSnapshot({
				env: input.env,
				sourceId: input.sourceId,
				publishedCommit: input.commit,
			}),
		)
		if (published?.files && Object.keys(published.files).length > 0) {
			return { value: published.files }
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				// Try the next source for this commit, unless the isolate ran out.
				if (isCommunityForkResourceLimitCause(error)) {
					rethrowCommunityForkFailure(error)
				}
			}),
		),
	)
	if (attempt48) return attempt48.value
	return null
})

const readMockSnapshotAtCommit = Effect.fn(
	'community.fork-origin-source.readMockSnapshotAtCommit',
)(function* (input: { env: Env; repoId: string; commit: string }) {
	const attempt71 = yield* Effect.gen(function* () {
		const treeSnapshot = yield* legacy('readArtifactSourceSnapshot', () =>
			readArtifactSourceSnapshot({
				env: input.env,
				repoId: input.repoId,
				commit: input.commit,
			}),
		)
		if (treeSnapshot?.files && Object.keys(treeSnapshot.files).length > 0) {
			return { value: treeSnapshot.files }
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				// Fall through to git for this commit, unless the isolate ran out.
				if (isCommunityForkResourceLimitCause(error)) {
					rethrowCommunityForkFailure(error)
				}
			}),
		),
	)
	if (attempt71) return attempt71.value
	return null
})

function isMissingOriginObjectError(error: unknown) {
	if (isArtifactsGitMissingObjectError(error)) return true
	return getErrorCauseChain(error).some((entry) => {
		if (artifactsBindingErrorCode(entry) === 'NOT_FOUND') return true
		if (!(entry instanceof Error)) return false
		const code = (entry as { code?: unknown }).code
		if (
			typeof code === 'string' &&
			['NotFoundError', 'ResolveTreeError', 'CommitNotFetchedError'].includes(
				code,
			)
		) {
			return true
		}
		return /(could not find|not found|no such|resolve.*tree)/i.test(
			entry.message,
		)
	})
}

type GitTreeRead =
	| { files: Record<string, string> }
	| { files: null; failure?: unknown }

const readGitTreeAtCommit = Effect.fn(
	'community.fork-origin-source.readGitTreeAtCommit',
)(function* (input: { env: Env; repoId: string; commit: string }) {
	return yield* Effect.gen(function* () {
		const files = yield* legacy('readArtifactTreeAtCommit', () =>
			readArtifactTreeAtCommit({
				env: input.env,
				repoId: input.repoId,
				commit: input.commit,
			}),
		)
		if (files && Object.keys(files).length > 0) {
			return { files } satisfies GitTreeRead
		}
		return { files: null } satisfies GitTreeRead
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				// Transient Artifacts HTTP and isolate memory limits must stay 503 /
				// resource errors — do not mask them as a missing snapshot.
				if (
					isCommunityForkResourceLimitCause(error) ||
					isArtifactsGitTransientRemapError(error)
				) {
					rethrowCommunityForkFailure(error)
				}
				// Missing commit / repo: try the next candidate. Anything else (REST
				// info/token failures, unexpected fetch errors) also tries the next
				// candidate, but is surfaced as unavailable if nothing resolves.
				if (isMissingOriginObjectError(error))
					return { files: null } satisfies GitTreeRead
				return { files: null, failure: error } satisfies GitTreeRead
			}),
		),
	)
})

/**
 * Resolve the file tree a fork will copy. For each candidate commit (HEAD /
 * preferred first), try published KV, then the mock snapshot API, then a
 * shallow Artifacts git walk before moving on. That way a pin-keyed snapshot
 * never wins over a recoverable HEAD tree (website installs bind
 * `expectedPinnedCommit` to HEAD). Does not persist recovered trees into
 * another account's published-source KV.
 */
export const resolveForkOriginSourceFiles = Effect.fn(
	'community.fork-origin-source.resolveForkOriginSourceFiles',
)(function* (input: {
	env: Env
	sourceId: string | null | undefined
	repoId: string | null | undefined
	preferredCommit: string | null | undefined
	fallbackCommits?: Array<string | null | undefined>
}) {
	const commits = forkOriginCommitCandidates({
		preferredCommit: input.preferredCommit,
		fallbackCommits: input.fallbackCommits,
	})
	const sourceId = input.sourceId?.trim() || null
	const repoId = input.repoId?.trim() || null
	let gitFailure: unknown = null

	for (const commit of commits) {
		if (sourceId) {
			const published = yield* readPublishedAtCommit({
				env: input.env,
				sourceId,
				commit,
			})
			if (published) {
				return {
					files: published,
					commit,
					source: 'published-snapshot',
				} satisfies ForkOriginSourceFiles | null
			}
		}

		if (repoId) {
			const mock = yield* readMockSnapshotAtCommit({
				env: input.env,
				repoId,
				commit,
			})
			if (mock) {
				return {
					files: mock,
					commit,
					source: 'artifact-snapshot-api',
				} satisfies ForkOriginSourceFiles | null
			}

			const git = yield* readGitTreeAtCommit({
				env: input.env,
				repoId,
				commit,
			})
			if (git.files) {
				return {
					files: git.files,
					commit,
					source: 'artifact-git-tree',
				} satisfies ForkOriginSourceFiles | null
			}
			if ('failure' in git && gitFailure === null) gitFailure = git.failure
		}
	}

	if (gitFailure !== null)
		return yield* Effect.fail(toArtifactsGitUnavailableError(gitFailure))
	return null
})

export function missingCommunityForkSnapshotMessage(listingId: string) {
	return `Catalog entry snapshot for "${listingId}" was not found and could not be recovered from the origin repository.`
}

export function missingPrivateForkSnapshotMessage(input: {
	packageId: string
	commit: string
}) {
	return `Source snapshot for package "${input.packageId}" at ${input.commit} was not found and could not be recovered from the origin repository.`
}
