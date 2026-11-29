import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	isSnapshotOnlyArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import { readArtifactSourceSnapshot } from './artifact-source-snapshot.ts'
import {
	isIsomorphicGitPackfileCorruptionError,
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import {
	bytesToSnapshotString,
	snapshotStringToBytes,
} from '#universal/package-file-media.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'

const gitOperationTimeout = Duration.seconds(30)

export const readArtifactFileAtCommit = Effect.fn(
	'repo.readArtifactFileAtCommit',
)(function* (input: {
	env: Env
	repoId: string
	commit: string
	filePath: string
}) {
	const found = yield* readFirstArtifactFileAtCommit({
		env: input.env,
		repoId: input.repoId,
		commit: input.commit,
		filePaths: [input.filePath],
	})
	return found?.bytes ?? null
})

/**
 * Reads the first candidate path that exists at the given commit using a
 * single shallow fetch, so callers probing a small set of well-known paths
 * (for example `community-icon.*`) do not pay one fetch per candidate.
 */
export const readFirstArtifactFileAtCommit = Effect.fn(
	'repo.readFirstArtifactFileAtCommit',
)(function* (input: {
	env: Env
	repoId: string
	commit: string
	filePaths: ReadonlyArray<string>
}) {
	const repo = yield* resolveExistingArtifactSourceRepo(input.env, input.repoId)
	if (!repo) {
		return yield* Effect.fail(
			new Error(`Artifact repo "${input.repoId}" was not found.`),
		)
	}
	const info = yield* repo.info()
	if (!info?.remote) {
		return yield* Effect.fail(
			new Error('Artifact repo remote URL is unavailable.'),
		)
	}

	if (isSnapshotOnlyArtifactsRemote(input.env, info.remote)) {
		const snapshot = yield* readArtifactSourceSnapshot({
			env: input.env,
			repoId: input.repoId,
			commit: input.commit,
		})
		for (const filePath of input.filePaths) {
			const content = snapshot?.files[filePath]
			if (content != null) {
				return {
					path: filePath,
					bytes: snapshotStringToBytes(content, filePath),
				}
			}
		}
		return null
	}

	const token = yield* repo.createToken('read', 300)
	const remote = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token: token.plaintext,
	})
	const auth = buildArtifactsGitAuth({ token: token.plaintext })
	const { git, http } = yield* legacy('worker.loadIsomorphicGit', () =>
		loadIsomorphicGit(),
	)
	// isomorphic-git verifies pack checksums on first readObjectPacked (during
	// readBlob), not during fetch — so fetch+read must share one retry scope.
	// Fresh ephemeral workspace per attempt: a corrupt pack may leave partial
	// objects that would poison a retry on the same Map store.
	// (KODY-CLOUDFLARE-56: #1475 retried fetch only; corruption still escaped.)
	return yield* runArtifactsGitWithRetry(() =>
		Effect.gen(function* () {
			const workspace = createEphemeralGitWorkspace()
			yield* outbound(
				'git.init',
				() =>
					git.init({
						fs: workspace.fs,
						dir: workspace.dir,
					}),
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
						ref: input.commit,
						depth: 1,
						singleBranch: true,
						tags: false,
						onAuth() {
							return auth
						},
					}),
				{ timeout: gitOperationTimeout },
			).pipe(Effect.mapError(outboundCause))

			for (const filePath of input.filePaths) {
				const exit = yield* Effect.exit(
					outbound(
						'git.readBlob',
						() =>
							git.readBlob({
								fs: workspace.fs,
								dir: workspace.dir,
								oid: input.commit,
								filepath: filePath,
							}),
						{ timeout: gitOperationTimeout },
					).pipe(Effect.mapError(outboundCause)),
				)
				if (Exit.isSuccess(exit)) {
					return { path: filePath, bytes: exit.value.blob }
				}
				const error = Cause.squash(exit.cause)
				// Pack corruption → bubble so runArtifactsGitWithRetry re-fetches.
				if (isIsomorphicGitPackfileCorruptionError(error)) {
					return yield* Effect.fail(error)
				}
				if (!isMissingArtifactFileError(error)) {
					return yield* Effect.fail(error)
				}
			}
			return null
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

/**
 * Whole-tree read of one Artifacts commit. Production has no KV snapshot for
 * unpublished HEAD, so approve-publish uses this shallow fetch + walk.
 */
export const readArtifactTreeAtCommit = Effect.fn(
	'repo.readArtifactTreeAtCommit',
)(function* (input: { env: Env; repoId: string; commit: string }) {
	const repo = yield* resolveExistingArtifactSourceRepo(input.env, input.repoId)
	if (!repo) {
		return yield* Effect.fail(
			new Error(`Artifact repo "${input.repoId}" was not found.`),
		)
	}
	const info = yield* repo.info()
	if (!info?.remote) {
		return yield* Effect.fail(
			new Error('Artifact repo remote URL is unavailable.'),
		)
	}

	if (isSnapshotOnlyArtifactsRemote(input.env, info.remote)) {
		const snapshot = yield* readArtifactSourceSnapshot({
			env: input.env,
			repoId: input.repoId,
			commit: input.commit,
		})
		return snapshot?.files ?? null
	}

	const token = yield* repo.createToken('read', 300)
	const remote = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token: token.plaintext,
	})
	const auth = buildArtifactsGitAuth({ token: token.plaintext })
	const { git, http } = yield* legacy('worker.loadIsomorphicGit', () =>
		loadIsomorphicGit(),
	)
	return yield* runArtifactsGitWithRetry(() =>
		Effect.gen(function* () {
			const workspace = createEphemeralGitWorkspace()
			yield* outbound(
				'git.init',
				() =>
					git.init({
						fs: workspace.fs,
						dir: workspace.dir,
					}),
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
						ref: input.commit,
						depth: 1,
						singleBranch: true,
						tags: false,
						onAuth() {
							return auth
						},
					}),
				{ timeout: gitOperationTimeout },
			).pipe(Effect.mapError(outboundCause))
			const files = Object.create(null) as Record<string, string>
			yield* outbound(
				'git.walk',
				() =>
					git.walk({
						fs: workspace.fs,
						dir: workspace.dir,
						trees: [git.TREE({ ref: input.commit })],
						map: (filepath, [entry]) => {
							if (!entry || filepath === '.') return Promise.resolve(undefined)
							return entry.type().then((type) => {
								if (type !== 'blob') return
								return entry.content().then((content) => {
									if (content == null) return
									files[filepath] = decodeArtifactBlob(content, filepath)
								})
							})
						},
					}),
				{ timeout: gitOperationTimeout },
			).pipe(Effect.mapError(outboundCause))
			return files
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

function decodeArtifactBlob(content: Uint8Array | string, filePath: string) {
	if (typeof content === 'string') return content
	// Null-byte blobs and allowlisted media/binaries stay byte-for-byte
	// (latin1) so a later `/raw/` preview can recover the original bytes.
	// The publish diff still skips a text patch when the decoded string
	// includes `\0`.
	return bytesToSnapshotString(content, filePath)
}

function isMissingArtifactFileError(error: unknown) {
	if (
		error instanceof Error &&
		'code' in error &&
		typeof error.code === 'string' &&
		['NotFoundError', 'ResolveTreeError'].includes(error.code)
	) {
		return true
	}
	return (
		error instanceof Error &&
		/(could not find|not found|no such file|resolve.*tree)/i.test(error.message)
	)
}
