import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	collectChangedForkFiles,
	rewriteForkedPackageSelfReferences,
	rewritePackageManifestForFork,
	scanLeftoverOriginReferences,
} from '#worker/community/fork-scan.ts'
import type { LeftoverOriginReference } from '#worker/community/types.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	readArtifactFileAtCommit,
	readArtifactTreeAtCommit,
} from './artifact-file.ts'
import { writeArtifactSourceSnapshot } from './artifact-source-snapshot.ts'
import {
	getArtifactsBinding,
	isArtifactRepoNotFoundError,
	isSnapshotOnlyArtifactsRemote,
	resolveArtifactSourceHead,
	resolveExistingArtifactSourceRepo,
	type ArtifactBootstrapAccess,
} from './artifacts.ts'
import {
	getArtifactsGitHttpStatus,
	isArtifactsGitMissingObjectError,
	isArtifactsGitTransientRemapError,
	isArtifactsGitWrappedFailureError,
	isIsomorphicGitPackfileCorruptionError,
} from './artifacts-git-retry.ts'
import { updateEntitySource } from './entity-sources.ts'
import { syncArtifactSourceSnapshot } from './source-sync.ts'
import type { EntitySourceRow } from './types.ts'
import {
	recordServerTimingPhase,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'

function withServerTiming<A, E, R>(
	timings: Array<ServerTimingEntry> | undefined,
	name: string,
	effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
	if (!timings) return effect
	return Effect.gen(function* () {
		const startedAt = yield* Clock.currentTimeMillis
		return yield* effect.pipe(
			Effect.ensuring(
				Clock.currentTimeMillis.pipe(
					Effect.map((endedAt) => {
						recordServerTimingPhase(timings, { name, startedAt, endedAt })
					}),
				),
			),
		)
	})
}

export const forkArtifactRepo = Effect.fn('repo.forkArtifactRepo')(
	function* (input: { env: Env; sourceRepoId: string; targetRepoId: string }) {
		const binding = getArtifactsBinding(input.env)
		return yield* binding.fork(input.sourceRepoId, input.targetRepoId, {
			readOnly: false,
			defaultBranchOnly: true,
		})
	},
)

export type PersistForkedArtifactRepoResult = {
	copiedOriginCommit: string
	destCommit: string | null
	/**
	 * Leftover origin references in the tree persist rewrote from dest HEAD.
	 * Absent when persist wrote the prepared tree, whose scan still holds.
	 */
	leftoverOriginReferences?: Array<LeftoverOriginReference>
}

/**
 * After a storage-layer Artifacts fork, stamp dest HEAD and rewrite only
 * what is safe against that tip.
 *
 * Loopback remotes (local mock) have no real git object store: the copied
 * mock snapshot is overwritten with the already-rewritten Worker tree so
 * dest contents match production's "fork + small commit" outcome without
 * opening a RepoSession.
 *
 * Production remotes apply the rewrite as a first publish from dest HEAD
 * (the default-branch tip Artifacts copied). They must not stamp
 * `published_commit` before that rewrite: doing so opens the existing-source
 * session path and `publishSession({ force: true })`, which the overwrite
 * gate correctly rejects for a brand-new fork. When dest HEAD matches the
 * listing pin used in prepare, `changedFiles` apply. When dest HEAD is
 * ahead of that pin, the rewrite is derived again from dest HEAD's tree so
 * pin-relative edits cannot revert later origin commits.
 */
export const persistForkedArtifactRepoContents = Effect.fn(
	'repo.persistForkedArtifactRepoContents',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	source: EntitySourceRow
	originCommit: string
	expectedPackageScope: string
	targetKodyId: string
	changedFiles: Record<string, string>
	files: Record<string, string>
	bootstrapAccess?: ArtifactBootstrapAccess | null
	serverTiming?: Array<ServerTimingEntry>
}) {
	const destRepo = yield* resolveExistingArtifactSourceRepo(
		input.env,
		input.source.repo_id,
	)
	const info = destRepo ? yield* destRepo.info() : null
	if (info?.remote && isSnapshotOnlyArtifactsRemote(input.env, info.remote)) {
		return yield* withServerTiming(
			input.serverTiming,
			'fork-loopback-snapshot',
			Effect.gen(function* () {
				const snapshot = yield* writeArtifactSourceSnapshot({
					env: input.env,
					repoId: input.source.repo_id,
					files: input.files,
				})
				yield* legacy('package-runtime.writePublishedSourceSnapshot', () =>
					writePublishedSourceSnapshot({
						env: input.env,
						source: {
							...input.source,
							published_commit: snapshot.published_commit,
						},
						files: input.files,
					}),
				)
				const marked = yield* updateEntitySource(input.env.APP_DB, {
					id: input.source.id,
					userId: input.source.user_id,
					publishedCommit: snapshot.published_commit,
				})
				if (!marked) {
					return yield* Effect.fail(
						new Error(
							`Forked source "${input.source.id}" could not be marked at dest commit ${snapshot.published_commit}.`,
						),
					)
				}
				return {
					copiedOriginCommit: input.originCommit,
					destCommit: snapshot.published_commit,
				} satisfies PersistForkedArtifactRepoResult
			}),
		)
	}

	const destHead = yield* resolveArtifactSourceHead(
		input.env,
		input.source.repo_id,
	)
	if (!destHead.commit) {
		return yield* Effect.fail(
			new Error(
				`Forked artifact repo "${input.source.repo_id}" default branch has no HEAD.`,
			),
		)
	}

	const destHeadRewrite =
		destHead.commit === input.originCommit
			? null
			: yield* buildDestHeadRewrite({
					env: input.env,
					repoId: input.source.repo_id,
					destHead: destHead.commit,
					expectedPackageScope: input.expectedPackageScope,
					targetKodyId: input.targetKodyId,
				})
	const filesToSync = destHeadRewrite?.files ?? input.changedFiles
	const leftovers = destHeadRewrite?.leftoverOriginReferences
		? { leftoverOriginReferences: destHeadRewrite.leftoverOriginReferences }
		: {}
	if (Object.keys(filesToSync).length === 0) {
		// No rewrite diff means dest HEAD already has the forked tree, but
		// published_commit must still have a matching KV snapshot. Writing
		// the tip without a snapshot leaves package loads permanently broken
		// in production (#3497).
		const treeFiles = yield* readArtifactTreeAtCommit({
			env: input.env,
			repoId: input.source.repo_id,
			commit: destHead.commit,
		})
		const files =
			treeFiles ?? (destHead.commit === input.originCommit ? input.files : null)
		if (!files || Object.keys(files).length === 0) {
			return yield* Effect.fail(
				new Error(
					`Forked source "${input.source.id}" has no rewrite diff at dest HEAD ${destHead.commit}, but the artifact tree could not be read to build a published snapshot.`,
				),
			)
		}
		yield* legacy('package-runtime.writePublishedSourceSnapshot', () =>
			writePublishedSourceSnapshot({
				env: input.env,
				source: {
					...input.source,
					published_commit: destHead.commit,
				},
				files,
			}),
		)
		const marked = yield* updateEntitySource(input.env.APP_DB, {
			id: input.source.id,
			userId: input.source.user_id,
			publishedCommit: destHead.commit,
		})
		if (!marked) {
			return yield* Effect.fail(
				new Error(
					`Forked source "${input.source.id}" could not be marked at dest HEAD ${destHead.commit}.`,
				),
			)
		}
		return {
			copiedOriginCommit: destHead.commit,
			destCommit: destHead.commit,
			...leftovers,
		} satisfies PersistForkedArtifactRepoResult
	}
	const destCommit = yield* legacy('repo.syncArtifactSourceSnapshot', () =>
		syncArtifactSourceSnapshot({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			sourceId: input.source.id,
			files: filesToSync as Record<string, string>,
			existingHeadCommit: destHead.commit ?? undefined,
			bootstrapAccess: input.bootstrapAccess ?? null,
			serverTiming: input.serverTiming,
			// Same as ordinary community persist: installer checks decide live vs
			// adaptation_required after the fork source is stamped.
			runPublishChecks: false,
		}),
	)
	return {
		copiedOriginCommit: destHead.commit,
		destCommit,
		...leftovers,
	} satisfies PersistForkedArtifactRepoResult
})

const buildDestHeadRewrite = Effect.fn('repo.buildDestHeadRewrite')(
	function* (input: {
		env: Env
		repoId: string
		destHead: string
		expectedPackageScope: string
		targetKodyId: string
	}) {
		const bytes = yield* readArtifactFileAtCommit({
			env: input.env,
			repoId: input.repoId,
			commit: input.destHead,
			filePath: 'package.json',
		})
		if (!bytes) {
			return yield* Effect.fail(
				new Error(
					`Forked artifact repo "${input.repoId}" is missing package.json at ${input.destHead}.`,
				),
			)
		}
		const manifestContent = new TextDecoder().decode(bytes)
		const rewritten = rewritePackageManifestForFork({
			manifestContent,
			expectedPackageScope: input.expectedPackageScope,
			targetKodyId: input.targetKodyId,
		})
		const originPackageName = rewritten.originName ?? ''
		if (originPackageName !== rewritten.targetName) {
			// The fork's own name and renamed emits topics must follow into source
			// files, or the fork keeps matching the origin. Re-derive from dest
			// HEAD's tree so later origin commits are kept.
			const tree = yield* readDestHeadTree(input)
			if (tree) {
				const originFiles = { ...tree, 'package.json': manifestContent }
				const rewrittenFiles = rewriteForkedPackageSelfReferences({
					files: { ...originFiles, 'package.json': rewritten.content },
					originPackageName,
					nextPackageName: rewritten.targetName,
					topicRenames: rewritten.topicRenames,
				})
				return {
					files: collectChangedForkFiles({ originFiles, rewrittenFiles }),
					leftoverOriginReferences: scanLeftoverOriginReferences({
						files: rewrittenFiles,
						originPackageName,
						nextPackageName: rewritten.targetName,
					}),
				}
			}
		}
		return {
			files:
				rewritten.content === manifestContent
					? {}
					: { 'package.json': rewritten.content },
			leftoverOriginReferences:
				originPackageName === rewritten.targetName ? [] : null,
		}
	},
)

const readDestHeadTree = Effect.fn('repo.readDestHeadTree')(function* (input: {
	env: Env
	repoId: string
	destHead: string
}) {
	return yield* readArtifactTreeAtCommit({
		env: input.env,
		repoId: input.repoId,
		commit: input.destHead,
	}).pipe(
		Effect.catch((error) => {
			// Permanent: an unreadable tree must not fail the fork. The user loses
			// the source-side rewrite and fixes those references before the fork's
			// first publish.
			console.warn(
				JSON.stringify({
					message: 'fork dest head tree unreadable',
					repoId: input.repoId,
					destHead: input.destHead,
					impact: 'fork rewrite applied to package.json only',
					error: error instanceof Error ? error.message : String(error),
				}),
			)
			return Effect.succeed(null)
		}),
	)
})

export function shouldFallbackFromArtifactFork(error: unknown) {
	return isArtifactRepoNotFoundError(error)
}

/**
 * After a storage-layer Artifacts fork, rewriting dest HEAD opens a RepoSession
 * git clone of the forked dest. Cloudflare sometimes returns persistent HTTP
 * 5xx / corrupt packs for that dest even when the origin remote is healthy
 * (KODY-8P / @kody/discord). Fall back to writing the already-prepared full
 * tree into a fresh empty repo — same outcome as the origin-not-found path.
 */
export function shouldFallbackFromForkedArtifactPersist(error: unknown) {
	if (isArtifactsGitTransientRemapError(error)) return true
	if (isIsomorphicGitPackfileCorruptionError(error)) return true
	if (isArtifactsGitMissingObjectError(error)) return true
	if (!isArtifactsGitWrappedFailureError(error)) return false
	const status = getArtifactsGitHttpStatus(error)
	if (status == null) return true
	if (status === 404 || status === 429) return true
	return status >= 500 && status <= 599
}

/**
 * Build the file tree for a storage-fork → full-tree fallback.
 *
 * Storage fork copies origin HEAD. `preparedFiles` may still be the listing
 * pin when no KV snapshot exists for HEAD. Prefer reading the copied dest HEAD
 * tree from origin before deleting the broken dest; refuse to publish a stale
 * prepared tree when dest HEAD is ahead of the prepared commit, and abort when
 * dest HEAD cannot be resolved.
 */
export const resolveCommunityForkArtifactsGitFallbackTree = Effect.fn(
	'repo.resolveCommunityForkArtifactsGitFallbackTree',
)(function* (input: {
	env: Env
	destRepoId: string
	originRepoId: string | null
	preparedOriginCommit: string
	preparedFiles: Record<string, string>
	expectedPackageScope: string
	targetKodyId: string
	listingName: string
	targetName: string
}) {
	const destHeadResult = yield* resolveArtifactSourceHead(
		input.env,
		input.destRepoId,
	).pipe(
		Effect.map((destHead) => ({ ok: true as const, commit: destHead.commit })),
		Effect.catch(() =>
			// Cannot tell whether preparedFiles match the copied dest HEAD. Abort
			// rather than risk publishing a stale listing-pin tree.
			Effect.succeed({ ok: false as const, commit: null }),
		),
	)
	if (!destHeadResult.ok) return null
	const destHeadCommit = destHeadResult.commit

	if (!destHeadCommit || destHeadCommit === input.preparedOriginCommit) {
		return {
			files: input.preparedFiles,
			originCommit: destHeadCommit ?? input.preparedOriginCommit,
		}
	}

	if (!input.originRepoId) return null

	const originTree = yield* readArtifactTreeAtCommit({
		env: input.env,
		repoId: input.originRepoId,
		commit: destHeadCommit,
	}).pipe(Effect.catch(() => Effect.succeed(null)))
	const packageJson = originTree?.['package.json']
	if (!originTree || typeof packageJson !== 'string') return null

	const rewrittenManifest = rewritePackageManifestForFork({
		manifestContent: packageJson,
		expectedPackageScope: input.expectedPackageScope,
		targetKodyId: input.targetKodyId,
	})
	return {
		originCommit: destHeadCommit,
		files: rewriteForkedPackageSelfReferences({
			files: {
				...originTree,
				'package.json': rewrittenManifest.content,
			},
			originPackageName: input.listingName,
			nextPackageName: input.targetName,
			topicRenames: rewrittenManifest.topicRenames,
		}),
	}
})
