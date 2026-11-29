// effect-edge: RepoPublishWorkspace methods return Promise for the Workspace interface
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { McpCallerError } from '#mcp/caller-error.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
} from './artifacts.ts'
import {
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import type { RepoPublishWorkspace } from './external-publish.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	createSourceRootKodyIgnoreMatcher,
	kodyIgnoreFilePath,
} from './kodyignore.ts'
import type { PublishGitNoteFileSystem } from './publish-git-notes.ts'
import { unknownRequestedCommitError } from './requested-commit-error.ts'

/**
 * Clone / checkout for `packagePublishExternalPush` must not use the
 * RepoSession Durable Object SQL workspace. isomorphic-git writes the whole
 * packfile as one blob. Interactive RepoSession workspaces spill those
 * objects to `REPO_SESSION_BLOBS`. External publish stays on an ephemeral
 * in-memory FS so it never depends on that Durable Object workspace
 * (Artifacts packs are already capped ~32 MiB).
 */
export const externalPublishWorkspaceDir = '/repo'

/** Deepen x16 per round up to this, then fetch the rest of the history. */
const maxShallowDeepenDepth = 4096
/** git's "infinite" depth. */
const fullHistoryDepth = 2_147_483_647

const externalPublishGitTimeout = Duration.seconds(60)
const externalPublishFsTimeout = Duration.seconds(30)

/**
 * Published-source snapshot collected from the ephemeral clone. Matches the
 * Artifacts pack ceiling so collectFiles fails closed with an actionable
 * message instead of buffering a tree that will OOM the isolate.
 */
export const externalPublishSnapshotMaxTotalBytes = 32 * 1024 * 1024

export type ExternalPublishCloneResult = {
	workspace: RepoPublishWorkspace
	headCommit: string | null
	isAncestorCommit: (input: {
		ancestor: string
		descendant: string
	}) => Effect.Effect<boolean, unknown>
	/**
	 * Drop `.git` objects from the ephemeral FS after ancestry is resolved so
	 * checks/rebuild staging do not keep the pack + inflated objects beside
	 * the worktree and snapshot strings.
	 */
	releaseGitObjects(): Effect.Effect<void, unknown>
	filesystem: PublishGitNoteFileSystem
	dir: string
	/**
	 * Flattens the checked-out tree. With `sourceRoot`, files the package's
	 * `.kodyignore` drops are never read or counted toward the snapshot
	 * limit; their source-root-relative paths come back in `ignoredPaths`.
	 */
	collectFiles(options?: { sourceRoot?: string }): Effect.Effect<
		{
			files: Record<string, string>
			ignoredPaths: Array<string>
		},
		unknown
	>
}

export function buildExternalPublishSnapshotTooLargeMessage(input: {
	totalBytes: number
	limitBytes: number
	fileCount: number
}) {
	const totalMiB = (input.totalBytes / (1024 * 1024)).toFixed(1)
	const limitMiB = (input.limitBytes / (1024 * 1024)).toFixed(0)
	return (
		`packagePublishExternalPush refused to materialize this package tip: ` +
		`the checked-out tree is ${totalMiB} MiB across ${input.fileCount} file(s), ` +
		`over the ${limitMiB} MiB publish snapshot limit (same ceiling as Artifacts ` +
		`packs). Shrink the package source or move large assets out of the ` +
		`published tree, then push and publish again.`
	)
}

function normalizePublishPath(path: string) {
	const trimmed = path.trim()
	if (trimmed === '' || trimmed === '/') return '/'
	return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

const collectPublishWorkspaceFiles = Effect.fn(
	'repo.collectPublishWorkspaceFiles',
)(function* (input: {
	filesystem: PublishGitNoteFileSystem
	dir: string
	listFiles: () => Effect.Effect<Array<string>, unknown>
	sourceRoot?: string
	maxTotalBytes?: number
}) {
	const dirPrefix = input.dir.endsWith('/') ? input.dir.slice(0, -1) : input.dir
	const maxTotalBytes =
		input.maxTotalBytes ?? externalPublishSnapshotMaxTotalBytes
	const absolutePath = (relative: string) =>
		`${dirPrefix}/${relative}`.replace(/\/+/g, '/')
	const ignoredPath =
		input.sourceRoot === undefined
			? null
			: createSourceRootKodyIgnoreMatcher({
					ignoreFileContent: yield* readOptionalText(
						input.filesystem,
						absolutePath(kodyIgnoreFilePath(input.sourceRoot)),
					),
					sourceRoot: input.sourceRoot,
				})
	const files: Record<string, string> = {}
	const ignoredPaths: Array<string> = []
	let totalBytes = 0
	const relativeFiles = yield* input.listFiles()
	for (const relative of relativeFiles) {
		if (relative.split('/').includes('.git')) continue
		const ignored = ignoredPath?.(relative) ?? null
		if (ignored !== null) {
			ignoredPaths.push(ignored)
			continue
		}
		const absolute = absolutePath(relative)
		// Raw bytes — UTF-8 `readFile` replaces invalid sequences with
		// U+FFFD (PNG `0x89` → `0xFD`), which then poisons `/_assets`.
		const bytes = yield* outbound(
			'repo.externalPublishClone.readFileBytes',
			() => input.filesystem.readFileBytes(absolute),
			{ timeout: externalPublishFsTimeout },
		).pipe(
			Effect.catch(() =>
				Effect.fail(
					new Error(
						`Failed to read published clone file "${absolute}" while refreshing the source snapshot.`,
					),
				),
			),
		)
		totalBytes += bytes.byteLength
		// The owner's package is too big: a caller refusal, not a platform fault.
		if (totalBytes > maxTotalBytes) {
			return yield* Effect.fail(
				new McpCallerError(
					buildExternalPublishSnapshotTooLargeMessage({
						totalBytes,
						limitBytes: maxTotalBytes,
						fileCount: Object.keys(files).length + 1,
					}),
				),
			)
		}
		files[relative] = bytesToSnapshotString(bytes, relative)
	}
	return { files, ignoredPaths }
})

const readOptionalText = Effect.fn(
	'repo.externalPublishClone.readOptionalText',
)(function* (filesystem: PublishGitNoteFileSystem, path: string) {
	return yield* outbound(
		'repo.externalPublishClone.readFile',
		() => filesystem.readFile(path),
		{ timeout: externalPublishFsTimeout },
	).pipe(Effect.catch(() => Effect.succeed(null)))
})

function buildPublishWorkspaceFromCheckout(input: {
	filesystem: PublishGitNoteFileSystem
	listFiles: () => Effect.Effect<Array<string>, unknown>
	dir: string
}): RepoPublishWorkspace {
	const dirPrefix = input.dir.endsWith('/') ? input.dir.slice(0, -1) : input.dir
	const dirName = dirPrefix.replace(/^\/+/, '')
	return {
		readFile(path) {
			const absolute = normalizePublishPath(path)
			return runEdge(
				outbound(
					'repo.externalPublishClone.workspaceReadFile',
					() => input.filesystem.readFile(absolute),
					{ timeout: externalPublishFsTimeout },
				).pipe(Effect.catch(() => Effect.succeed(null))),
			)
		},
		// readFile UTF-8-decodes binaries lossily; size limits need real bytes.
		stat(path) {
			return runEdge(
				outbound(
					'repo.externalPublishClone.workspaceStat',
					() => input.filesystem.stat(normalizePublishPath(path)),
					{ timeout: externalPublishFsTimeout },
				).pipe(
					Effect.map((stats) => ({ size: stats.size })),
					Effect.catch(() => Effect.succeed(null)),
				),
			)
		},
		glob(pattern) {
			return runEdge(
				Effect.gen(function* () {
					const files = yield* input.listFiles()
					// runRepoChecks builds patterns from normalizeRepoWorkspacePath(sourceRoot),
					// so `/repo` (or `/repo/subdir`) becomes `repo/**/*` / `repo/subdir/**/*`.
					// git.listFiles paths are relative to the worktree root — strip the
					// workspace dir segment before filtering or every file is dropped.
					const normalizedPattern = pattern.replace(/^\.\//, '')
					let relativeRoot = ''
					if (
						normalizedPattern === '**/*' ||
						normalizedPattern === '*' ||
						normalizedPattern === ''
					) {
						relativeRoot = ''
					} else if (normalizedPattern.endsWith('/**/*')) {
						relativeRoot = normalizedPattern
							.slice(0, -'/**/*'.length)
							.replace(/^\/+/, '')
					} else {
						relativeRoot = normalizedPattern
							.replace(/^\/+/, '')
							.replace(/\/+$/, '')
					}
					if (relativeRoot === dirName) {
						relativeRoot = ''
					} else if (relativeRoot.startsWith(`${dirName}/`)) {
						relativeRoot = relativeRoot.slice(dirName.length + 1)
					}
					const entries: Array<{ path: string; type: string }> = []
					for (const relative of files) {
						if (relative.split('/').includes('.git')) continue
						if (
							relativeRoot !== '' &&
							relative !== relativeRoot &&
							!relative.startsWith(`${relativeRoot}/`)
						) {
							continue
						}
						entries.push({
							path: `${dirPrefix}/${relative}`.replace(/\/+/g, '/'),
							type: 'file',
						})
					}
					return entries
				}),
			)
		},
	}
}

export const cloneExternalPublishWorkspace = Effect.fn(
	'repo.cloneExternalPublishWorkspace',
)(function* (input: {
	remote: string
	token: string
	branch: string
	checkoutCommit: string
}): Effect.fn.Return<ExternalPublishCloneResult, unknown> {
	const auth = buildArtifactsGitAuth({ token: input.token })
	const authenticatedRemote = buildAuthenticatedArtifactsRemote({
		remote: input.remote,
		token: input.token,
	})
	const dir = externalPublishWorkspaceDir
	const { git, http } = yield* legacy('repo.loadIsomorphicGit', () =>
		loadIsomorphicGit(),
	)

	const workspace = yield* runArtifactsGitWithRetry(() =>
		Effect.gen(function* () {
			const next = createEphemeralGitWorkspace()
			yield* outbound(
				'repo.externalPublishClone.clone',
				() =>
					git.clone({
						fs: next.fs,
						http,
						dir,
						url: authenticatedRemote,
						ref: input.branch,
						singleBranch: true,
						// Only the tip's tree is published. History is fetched on demand
						// (see `deepen`) so memory does not grow with the repo's age.
						depth: 1,
						onAuth() {
							return auth
						},
					}),
				{ timeout: externalPublishGitTimeout },
			).pipe(Effect.mapError(outboundCause))
			return next
		}),
	).pipe(
		Effect.catch((error) =>
			Effect.fail(
				wrapArtifactsGitHttpError({
					operation: 'git clone',
					remote: input.remote,
					error,
				}),
			),
		),
	)

	const shallowFile = `${dir}/.git/shallow`
	const isShallow = () =>
		outbound(
			'repo.externalPublishClone.readShallow',
			() => workspace.filesystem.readFile(shallowFile),
			{ timeout: externalPublishFsTimeout },
		).pipe(
			Effect.map((content) => content.trim() !== ''),
			Effect.catch(() => Effect.succeed(false)),
		)
	let fetchedDepth = 1
	/** Fetch more history; false once the clone already has all of it. */
	const deepen = (): Effect.Effect<boolean, unknown> =>
		Effect.gen(function* () {
			// A full-history fetch is the last round. A shallow source repo keeps
			// advertising its own boundary, so `.git/shallow` may never empty.
			if (fetchedDepth === fullHistoryDepth) return false
			if (!(yield* isShallow())) return false
			fetchedDepth =
				fetchedDepth >= maxShallowDeepenDepth
					? fullHistoryDepth
					: Math.min(fetchedDepth * 16, maxShallowDeepenDepth)
			yield* runArtifactsGitWithRetry(() =>
				outbound(
					'repo.externalPublishClone.fetch',
					() =>
						git.fetch({
							fs: workspace.fs,
							http,
							dir,
							url: authenticatedRemote,
							ref: input.branch,
							singleBranch: true,
							depth: fetchedDepth,
							onAuth() {
								return auth
							},
						}),
					{ timeout: externalPublishGitTimeout },
				).pipe(Effect.mapError(outboundCause)),
			).pipe(
				Effect.catch((error) =>
					Effect.fail(
						wrapArtifactsGitHttpError({
							operation: 'git fetch',
							remote: input.remote,
							error,
						}),
					),
				),
			)
			return true
		})
	const hasCommit = (oid: string) =>
		outbound(
			'repo.externalPublishClone.readCommit',
			() => git.readCommit({ fs: workspace.fs, dir, oid }),
			{ timeout: externalPublishFsTimeout },
		).pipe(
			Effect.as(true),
			Effect.catch(() => Effect.succeed(false)),
		)

	const log = yield* outbound(
		'repo.externalPublishClone.log',
		() =>
			git.log({
				fs: workspace.fs,
				dir,
				depth: 1,
			}),
		{ timeout: externalPublishFsTimeout },
	).pipe(
		Effect.mapError(outboundCause),
		Effect.catch((error) =>
			Effect.fail(
				new Error(
					`Failed to resolve cloned HEAD after Artifacts clone: ${getErrorMessage(error)}`,
					{ cause: error },
				),
			),
		),
	)
	const headCommit = log[0]?.oid ?? null

	if (input.checkoutCommit !== headCommit) {
		while (!(yield* hasCommit(input.checkoutCommit)) && (yield* deepen())) {
			// Deepen until the requested commit arrives or history runs out.
		}
	}

	yield* outbound(
		'repo.externalPublishClone.checkout',
		() =>
			git.checkout({
				fs: workspace.fs,
				dir,
				ref: input.checkoutCommit,
				force: true,
			}),
		{ timeout: externalPublishGitTimeout },
	).pipe(
		Effect.mapError(outboundCause),
		Effect.catch((error) => {
			// Storage failures stay storage failures. A missing requested commit
			// is not a clone failure and must not be labeled as one.
			if (isWorkspaceSqliteTooBigMessage(getErrorMessage(error))) {
				return Effect.fail(error)
			}
			const unknownCommit = unknownRequestedCommitError(
				error,
				input.checkoutCommit,
			)
			if (unknownCommit) return Effect.fail(unknownCommit)
			return Effect.fail(
				new Error(`commit checkout failed: ${getErrorMessage(error)}`, {
					cause: error,
				}),
			)
		}),
	)

	// Cache the worktree paths while `.git` still exists. `releaseGitObjects`
	// drops the index/pack, but checks still glob via this list + worktree reads.
	let cachedRelativeFiles: Array<string> | null = null
	const listFiles = (): Effect.Effect<Array<string>, unknown> =>
		Effect.gen(function* () {
			if (cachedRelativeFiles !== null) return cachedRelativeFiles
			cachedRelativeFiles = yield* outbound(
				'repo.externalPublishClone.listFiles',
				() =>
					git.listFiles({
						fs: workspace.fs,
						dir,
					}),
				{ timeout: externalPublishFsTimeout },
			).pipe(Effect.mapError(outboundCause))
			return cachedRelativeFiles
		})
	const publishWorkspace = buildPublishWorkspaceFromCheckout({
		dir,
		filesystem: workspace.filesystem,
		listFiles,
	})

	return {
		workspace: publishWorkspace,
		headCommit,
		dir,
		filesystem: workspace.filesystem,
		collectFiles: (options) =>
			collectPublishWorkspaceFiles({
				filesystem: workspace.filesystem,
				dir,
				listFiles,
				...(options?.sourceRoot !== undefined
					? { sourceRoot: options.sourceRoot }
					: {}),
			}),
		releaseGitObjects: () =>
			Effect.gen(function* () {
				// Warm the path cache before deleting the index so glob/collectFiles
				// keep working for publish checks after pack memory is freed.
				yield* listFiles()
				yield* outbound(
					'repo.externalPublishClone.rmGit',
					() => workspace.filesystem.rm(`${dir}/.git`, { recursive: true }),
					{ timeout: externalPublishFsTimeout },
				).pipe(
					Effect.catch(
						() =>
							// Best effort: missing `.git` after a prior release is fine.
							Effect.void,
					),
				)
			}),
		isAncestorCommit: ({ ancestor, descendant }) =>
			Effect.gen(function* () {
				if (ancestor === descendant) return true
				// Walk parents via isDescendent instead of materializing the full
				// `git.log` array for long histories (peak memory during publish).
				// A shallow walk stops at the boundary, so deepen and walk again.
				for (;;) {
					const found = yield* outbound(
						'repo.externalPublishClone.isDescendent',
						() =>
							git.isDescendent({
								fs: workspace.fs,
								dir,
								oid: descendant,
								ancestor,
							}),
						{ timeout: externalPublishFsTimeout },
					).pipe(Effect.mapError(outboundCause))
					if (found || !(yield* deepen())) return found
				}
			}),
	}
})

/**
 * Stable phrase for DO SQL Workspace writes that exceed Cloudflare's 2 MiB
 * string/BLOB row limit. Interactive sessions spill objects above the
 * Workspace inline threshold to `REPO_SESSION_BLOBS`; this still matches
 * residual inline writes that never reached R2.
 */
export function isWorkspaceSqliteTooBigMessage(message: string) {
	return (
		message.includes('SQLITE_TOOBIG') || /string or blob too big/i.test(message)
	)
}

export function buildWorkspaceSqliteTooBigCallerMessage(operation: string) {
	return (
		`${operation} failed because a git object exceeded the Durable Object ` +
		`SQLite 2 MiB row limit while materializing the repo session workspace ` +
		`(string or blob too big: SQLITE_TOOBIG). Session workspaces spill ` +
		`objects above the inline threshold to REPO_SESSION_BLOBS; this error ` +
		`means the write stayed inline. Shrink the object or retry. ` +
		`packagePublishExternalPush uses an in-memory clone and is not limited ` +
		`by this row ceiling.`
	)
}
