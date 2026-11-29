// effect-edge: Artifacts retry helper expects a Promise callback
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	hasArtifactsAccess,
	isSnapshotOnlyArtifactsRemote,
	resolveArtifactSourceRepo,
	kodyPublishedBranchName,
	kodyPublishedRef,
} from './artifacts.ts'
import { writeArtifactSourceSnapshot } from './artifact-source-snapshot.ts'
import {
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { getEntitySourceById } from './entity-sources.ts'
import { finalizePublishedEntitySource } from './external-publish.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	attachPublishGitNoteBestEffort,
	buildPublishGitNote,
} from './publish-git-notes.ts'
export { kodyPublishedBranchName, kodyPublishedRef }

const publishedOnlyCommitAuthor = {
	name: 'Kody Package Codemod',
	email: 'package-codemod@local.invalid',
}

export type SyncPublishedSourceOnlyInput = {
	env: Env
	userId: OwnerId
	baseUrl: string
	sourceId: string
	files: Record<string, string>
	/** Git commit message for the published-only commit. */
	commitMessage: string
	/**
	 * Published commit the caller transformed. Refuse if
	 * `entity_sources.published_commit` moved (owner published concurrently).
	 */
	expectedPublishedCommit: string
	/** Website or platform-owned rewrites may promote a locked package. */
	allowLockedPublish?: boolean
	/**
	 * When false, push the durable ref but do not advance published_commit.
	 * Published-only fleet apply always promotes (including locked packages
	 * via {@link allowLockedPublish}) so migrations never leave a pending tip.
	 * Kept for callers that intentionally stage without promoting.
	 */
	promotePublished?: boolean
}

function canSyncPublishedSource(env: Env) {
	const runtimeEnv = env as Env & {
		APP_DB?: D1Database | undefined
		BUNDLE_ARTIFACTS_KV?: KVNamespace | undefined
	}
	return (
		hasArtifactsAccess(env) &&
		typeof runtimeEnv.APP_DB?.prepare === 'function' &&
		runtimeEnv.BUNDLE_ARTIFACTS_KV != null
	)
}

const publishedGitIo = <A>(operation: string, work: () => PromiseLike<A>) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

const ensureWriteAccess = Effect.fn('published-source-sync.ensureWriteAccess')(
	function* (input: { env: Env; repoId: string }) {
		const repo = yield* legacy('resolveArtifactSourceRepo', () =>
			resolveArtifactSourceRepo(input.env, input.repoId),
		)
		const info = yield* publishedGitIo('ArtifactRepo.info', () => repo.info())
		if (!info?.remote) {
			return yield* Effect.fail(
				new Error('Artifact repo remote URL is unavailable.'),
			)
		}
		const token = yield* publishedGitIo('ArtifactRepo.createToken', () =>
			repo.createToken('write', 3600),
		)
		if (typeof token.plaintext !== 'string' || token.plaintext.length === 0) {
			return yield* Effect.fail(
				new Error('Artifacts createToken result is missing plaintext.'),
			)
		}
		return { remote: info.remote, token: token.plaintext }
	},
)

const materializePublishedCommitWorkspace = Effect.fn(
	'published-source-sync.materializePublishedCommitWorkspace',
)(function* (input: {
	remote: string
	token: string
	publishedCommit: string
}) {
	const auth = buildArtifactsGitAuth({ token: input.token })
	const authenticatedRemote = buildAuthenticatedArtifactsRemote({
		remote: input.remote,
		token: input.token,
	})
	const { git, http } = yield* legacy('loadIsomorphicGit', loadIsomorphicGit)
	const onAuth = () => auth

	const workspace = yield* legacy('runArtifactsGitWithRetry', () =>
		runArtifactsGitWithRetry(() =>
			runEdge(
				Effect.gen(function* () {
					const next = createEphemeralGitWorkspace()
					yield* publishedGitIo('Git.init', () =>
						git.init({
							fs: next.fs,
							dir: next.dir,
						}),
					)
					yield* publishedGitIo('Git.addRemote', () =>
						git.addRemote({
							fs: next.fs,
							dir: next.dir,
							remote: 'origin',
							url: authenticatedRemote,
						}),
					)
					// Prefer the durable published tip (keeps prior published-only OIDs
					// fetchable after default-branch drift). Fall back to fetching the
					// published commit OID directly when the ref does not exist yet.
					yield* publishedGitIo('Git.fetch.publishedRef', () =>
						git.fetch({
							fs: next.fs,
							http,
							dir: next.dir,
							remote: 'origin',
							ref: kodyPublishedRef,
							singleBranch: true,
							tags: false,
							onAuth,
						}),
					).pipe(Effect.ignore)
					yield* publishedGitIo('Git.fetch.publishedCommit', () =>
						git.fetch({
							fs: next.fs,
							http,
							dir: next.dir,
							remote: 'origin',
							ref: input.publishedCommit,
							depth: 1,
							singleBranch: true,
							tags: false,
							onAuth,
						}),
					).pipe(
						Effect.mapError((error) =>
							wrapArtifactsGitHttpError({
								operation: 'git fetch',
								remote: input.remote,
								error,
							}),
						),
					)
					yield* Effect.gen(function* () {
						// Point a local branch at the OID before checkout. Some Artifacts
						// fetches leave the commit reachable as an object without a named
						// ref; checkout-by-OID alone then fails looking up `.git/refs`.
						yield* publishedGitIo('Git.branch', () =>
							git.branch({
								fs: next.fs,
								dir: next.dir,
								ref: 'kody-published-checkout',
								object: input.publishedCommit,
								force: true,
							}),
						)
						yield* publishedGitIo('Git.checkout', () =>
							git.checkout({
								fs: next.fs,
								dir: next.dir,
								ref: 'kody-published-checkout',
								force: true,
							}),
						)
					}).pipe(
						Effect.mapError(
							(error) =>
								new Error(
									`Published commit checkout failed for "${input.publishedCommit}": ${getErrorMessage(error)}`,
									{ cause: error },
								),
						),
					)
					return next
				}),
			),
		),
	)

	return { git, http, workspace, onAuth, authenticatedRemote }
})

export const syncWorkspaceFiles = Effect.fn(
	'published-source-sync.syncWorkspaceFiles',
)(function* (input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	filesystem: ReturnType<typeof createEphemeralGitWorkspace>['filesystem']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	files: Record<string, string>
}) {
	const existing = yield* publishedGitIo('Git.listFiles', () =>
		input.git.listFiles({
			fs: input.fs,
			dir: input.dir,
		}),
	)
	const nextPaths = new Set(Object.keys(input.files))
	for (const relative of existing) {
		if (relative.split('/').includes('.git')) continue
		if (nextPaths.has(relative)) continue
		const absolute = `${input.dir}/${relative}`.replace(/\/+/g, '/')
		yield* publishedGitIo('Workspace.rm', () => input.filesystem.rm(absolute))
		yield* publishedGitIo('Git.remove', () =>
			input.git.remove({
				fs: input.fs,
				dir: input.dir,
				filepath: relative,
			}),
		)
	}
	for (const [relative, content] of Object.entries(input.files)) {
		const absolute = `${input.dir}/${relative}`.replace(/\/+/g, '/')
		const parent = absolute.slice(0, absolute.lastIndexOf('/'))
		if (parent && parent !== input.dir) {
			yield* publishedGitIo('Workspace.mkdir', () =>
				input.filesystem.mkdir(parent, { recursive: true }),
			)
		}
		yield* publishedGitIo('Workspace.writeFileBytes', () =>
			input.filesystem.writeFileBytes(
				absolute,
				snapshotStringToBytes(content, relative),
			),
		)
	}
	yield* publishedGitIo('Git.add', () =>
		input.git.add({
			fs: input.fs,
			dir: input.dir,
			filepath: '.',
		}),
	)
})

const commitPublishedOnlyTree = Effect.fn(
	'published-source-sync.commitPublishedOnlyTree',
)(function* (input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	message: string
	parentCommit: string
}) {
	const statusEntries = yield* publishedGitIo('Git.statusMatrix', () =>
		input.git.statusMatrix({
			fs: input.fs,
			dir: input.dir,
		}),
	)
	const hasChanges = statusEntries.some(
		([, headStatus, workdirStatus, stageStatus]) =>
			!(headStatus === 1 && workdirStatus === 1 && stageStatus === 1),
	)
	if (!hasChanges) {
		return input.parentCommit
	}
	return yield* publishedGitIo('Git.commit', () =>
		input.git.commit({
			fs: input.fs,
			dir: input.dir,
			message: input.message,
			author: publishedOnlyCommitAuthor,
			committer: publishedOnlyCommitAuthor,
		}),
	)
})

const resolveRemoteKodyPublishedTip = Effect.fn(
	'published-source-sync.resolveRemoteKodyPublishedTip',
)(function* (input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	http: Awaited<ReturnType<typeof loadIsomorphicGit>>['http']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	onAuth: () => { username: string; password: string }
}) {
	const fetched = yield* Effect.result(
		publishedGitIo('Git.fetch.publishedTip', () =>
			input.git.fetch({
				fs: input.fs,
				http: input.http,
				dir: input.dir,
				remote: 'origin',
				ref: kodyPublishedRef,
				singleBranch: true,
				tags: false,
				onAuth: input.onAuth,
			}),
		),
	)
	if (Result.isFailure(fetched)) return null
	return yield* publishedGitIo('Git.resolveRef.remote', () =>
		input.git.resolveRef({
			fs: input.fs,
			dir: input.dir,
			ref: `refs/remotes/origin/${kodyPublishedBranchName}`,
		}),
	).pipe(
		Effect.catch(() =>
			publishedGitIo('Git.resolveRef.local', () =>
				input.git.resolveRef({
					fs: input.fs,
					dir: input.dir,
					ref: kodyPublishedRef,
				}),
			),
		),
		Effect.orElseSucceed(() => null),
	)
})

const pushKodyPublishedRef = Effect.fn(
	'published-source-sync.pushKodyPublishedRef',
)(function* (input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	http: Awaited<ReturnType<typeof loadIsomorphicGit>>['http']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	remote: string
	token: string
	commitOid: string
	expectedPublishedCommit: string
	/**
	 * Re-read durable published_commit on non-fast-forward. When it still
	 * matches expected, force-updating recovers leftover tips after a push that
	 * never finalized. When it moved, a concurrent winner already finalized.
	 */
	readPublishedCommit: () => Effect.Effect<string | null, unknown>
	onAuth: () => { username: string; password: string }
}) {
	// Point a local branch at the new commit, then push only that ref so the
	// default-branch tip (owner unpublished work) is never updated.
	yield* publishedGitIo('Git.branch', () =>
		input.git.branch({
			fs: input.fs,
			dir: input.dir,
			ref: kodyPublishedBranchName,
			object: input.commitOid,
			force: true,
		}),
	)
	const pushed = yield* Effect.result(
		publishedGitIo('Git.push.publishedRef', () =>
			input.git.push({
				fs: input.fs,
				http: input.http,
				dir: input.dir,
				remote: 'origin',
				ref: kodyPublishedBranchName,
				remoteRef: kodyPublishedRef,
				onAuth: input.onAuth,
			}),
		),
	)
	if (Result.isSuccess(pushed)) return
	const error = pushed.failure
	const remoteTip = yield* resolveRemoteKodyPublishedTip({
		git: input.git,
		http: input.http,
		fs: input.fs,
		dir: input.dir,
		onAuth: input.onAuth,
	})
	if (remoteTip == null) {
		return yield* Effect.fail(
			new Error(
				`Artifacts git push failed for ${input.remote} (${kodyPublishedRef}): ${getErrorMessage(error)}`,
				{ cause: error },
			),
		)
	}
	// TOCTOU: a concurrent apply may have pushed + finalized since the
	// caller's expectedPublishedCommit check. Re-read before force.
	const livePublishedCommit = yield* input.readPublishedCommit()
	if (livePublishedCommit !== input.expectedPublishedCommit) {
		return yield* Effect.fail(
			new Error(
				`Artifacts git push non-fast-forward for ${input.remote} (${kodyPublishedRef}): concurrent published-only update (published_commit moved from ${input.expectedPublishedCommit} to ${livePublishedCommit ?? 'null'}; remote tip ${remoteTip}).`,
				{ cause: error },
			),
		)
	}
	// published_commit still at expected: remote tip is a leftover after a
	// push that never finalized, a mid-flight sibling, or a stale tip from
	// a prior published era. Force so retries can recover.
	yield* publishedGitIo('Git.push.publishedRef.force', () =>
		input.git.push({
			fs: input.fs,
			http: input.http,
			dir: input.dir,
			remote: 'origin',
			ref: kodyPublishedBranchName,
			remoteRef: kodyPublishedRef,
			force: true,
			onAuth: input.onAuth,
		}),
	).pipe(
		Effect.mapError(
			(forceError) =>
				new Error(
					`Artifacts git push failed for ${input.remote} (${kodyPublishedRef}): ${getErrorMessage(forceError instanceof Error ? forceError : error)}`,
					{ cause: forceError instanceof Error ? forceError : error },
				),
		),
	)
})

/**
 * Commit `files` as a child of the current `published_commit`, push that
 * commit to {@link kodyPublishedRef} (never the default branch), and optionally
 * advance `published_commit` + KV via {@link finalizePublishedEntitySource}.
 *
 * Used by fleet codemods with `applyMode: 'published-only'` when Artifacts
 * HEAD has drifted from the published snapshot.
 */
export const syncPublishedSourceSnapshotOnly = Effect.fn(
	'published-source-sync.syncPublishedSourceSnapshotOnly',
)(function* (
	input: SyncPublishedSourceOnlyInput,
): Effect.fn.Return<string | null, unknown> {
	if (!input.sourceId || !canSyncPublishedSource(input.env)) {
		return null
	}
	const source = yield* legacy('getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	if (!source) return null
	if (source.user_id !== input.userId) {
		return yield* Effect.fail(
			new Error(
				'Entity source ownership mismatch: refusing to sync a published-only snapshot for another user.',
			),
		)
	}
	const publishedCommit = source.published_commit
	if (publishedCommit == null) {
		return yield* Effect.fail(
			new Error(
				`Source "${source.id}" has no published commit; published-only sync requires an existing published snapshot.`,
			),
		)
	}
	if (publishedCommit !== input.expectedPublishedCommit) {
		return yield* Effect.fail(
			new Error(
				`Published commit moved for source "${source.id}" (expected ${input.expectedPublishedCommit}, found ${publishedCommit}). Refusing published-only sync so a concurrent owner publish is not overwritten.`,
			),
		)
	}
	if (source.entity_kind !== 'package') {
		return yield* Effect.fail(
			new Error(
				`Published-only sync is only supported for packages (got "${source.entity_kind}").`,
			),
		)
	}

	const access = yield* ensureWriteAccess({
		env: input.env,
		repoId: source.repo_id,
	})

	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		const snapshot = yield* legacy('writeArtifactSourceSnapshot', () =>
			writeArtifactSourceSnapshot({
				env: input.env,
				repoId: source.repo_id,
				files: input.files,
			}),
		)
		if (input.promotePublished === false) {
			return snapshot.published_commit
		}
		yield* legacy('finalizePublishedEntitySource', () =>
			finalizePublishedEntitySource({
				env: input.env,
				source,
				publishedCommit: snapshot.published_commit,
				files: input.files,
				baseUrl: input.baseUrl,
				allowLockedPublish: input.allowLockedPublish,
			}),
		)
		return snapshot.published_commit
	}

	const { git, http, workspace, onAuth } =
		yield* materializePublishedCommitWorkspace({
			remote: access.remote,
			token: access.token,
			publishedCommit,
		})

	yield* syncWorkspaceFiles({
		git,
		filesystem: workspace.filesystem,
		fs: workspace.fs,
		dir: workspace.dir,
		files: input.files,
	})

	const newCommit = yield* commitPublishedOnlyTree({
		git,
		fs: workspace.fs,
		dir: workspace.dir,
		message: input.commitMessage,
		parentCommit: publishedCommit,
	})

	if (newCommit !== publishedCommit) {
		yield* pushKodyPublishedRef({
			git,
			http,
			fs: workspace.fs,
			dir: workspace.dir,
			remote: access.remote,
			token: access.token,
			commitOid: newCommit,
			expectedPublishedCommit: input.expectedPublishedCommit,
			readPublishedCommit: () =>
				legacy('getEntitySourceById', () =>
					getEntitySourceById(input.env.APP_DB, input.sourceId),
				).pipe(Effect.map((latest) => latest?.published_commit ?? null)),
			onAuth,
		})
	}

	if (input.promotePublished === false) {
		return newCommit
	}

	yield* legacy('finalizePublishedEntitySource', () =>
		finalizePublishedEntitySource({
			env: input.env,
			source,
			publishedCommit: newCommit,
			files: input.files,
			baseUrl: input.baseUrl,
			allowLockedPublish: input.allowLockedPublish,
		}),
	)

	yield* attachPublishGitNoteBestEffort({
		filesystem: workspace.filesystem,
		dir: workspace.dir,
		commitOid: newCommit,
		remote: access.remote,
		token: access.token,
		remoteName: 'origin',
		note: buildPublishGitNote({
			publishedBy: 'external_push',
			source: {
				id: source.id,
				entity_kind: source.entity_kind,
				entity_id: source.entity_id,
				repo_id: source.repo_id,
				published_commit: publishedCommit,
			},
			commit: newCommit,
			previousPublishedCommit: publishedCommit,
			baseCommit: publishedCommit,
		}),
		scope: 'repo.syncPublishedSourceSnapshotOnly.publish-git-note',
	})

	return newCommit
})
