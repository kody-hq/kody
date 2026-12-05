import {
	isGitObjectNotFoundError,
	isMissingFileError,
} from './isomorphic-git-fs.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { shellQuote } from '#worker/identity/git-author-identity.ts'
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
import {
	createSourceRootKodyIgnoreMatcher,
	kodyIgnoreFilePath,
} from './kodyignore.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	createUploadPackScanner,
	publishCloneLimitPhrase,
	type TrackedFileSize,
} from './publish-clone-pack-scan.ts'
import { formatBytes, formatHintList } from './publish-size-hints.ts'
import type { RepoPublishWorkspace } from './external-publish.ts'
import type { PublishGitNoteFileSystem } from './publish-git-notes.ts'
import { unknownRequestedCommitError } from './requested-commit-error.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Clone / checkout for `packagePublishExternalPush` must not use the
 * RepoSession Durable Object SQL workspace. isomorphic-git writes the whole
 * packfile as one blob. Interactive RepoSession workspaces spill those
 * objects to `REPO_SESSION_BLOBS`. External publish stays on an ephemeral
 * in-memory FS so it never depends on that Durable Object workspace
 * (Artifacts packs are already capped ~32 MiB).
 */
export const externalPublishWorkspaceDir = '/repo'

/**
 * First deepen round. Later rounds double up to `maxShallowDeepenDepth`, so a
 * publish a few dozen commits ahead fetches at most twice that gap of history
 * (each round brings those commits' trees and blobs), then the rest.
 */
const firstShallowDeepenDepth = 16
const maxShallowDeepenDepth = 4096
/** git's "infinite" depth. */
const fullHistoryDepth = 2_147_483_647

/**
 * Published-source snapshot collected from the ephemeral clone. Matches the
 * Artifacts pack ceiling so collectFiles fails closed with an actionable
 * message instead of buffering a tree that will OOM the isolate.
 */
export const externalPublishSnapshotMaxTotalBytes = 32 * 1024 * 1024

/**
 * isomorphic-git holds several copies of the pack while it indexes a clone,
 * so a pack much past this resets the isolate before checkout. The clone
 * stops receiving data at this limit. The
 * {@link createUploadPackScanner} can read farther to collect file-size hints.
 */
export const externalPublishCloneMaxResponseBytes = 20 * 1024 * 1024
/** Bytes read past the clone limit to finish listing tracked file sizes. */
const cloneSizeScanMaxBytes = 128 * 1024 * 1024
const largestFileHintCount = 6

export type ExternalPublishCloneResult = {
	workspace: RepoPublishWorkspace
	headCommit: string | null
	isAncestorCommit: (input: {
		ancestor: string
		descendant: string
	}) => Promise<boolean>
	/**
	 * Drop `.git` objects from the ephemeral FS after ancestry is resolved so
	 * checks/rebuild staging do not keep the pack + inflated objects beside
	 * the worktree and snapshot strings.
	 */
	releaseGitObjects(): Promise<void>
	filesystem: PublishGitNoteFileSystem
	dir: string
	/**
	 * Flattens the checked-out tree. With `sourceRoot`, files the package's
	 * `.kodyignore` drops are never read or counted toward the snapshot
	 * limit; their source-root-relative paths come back in `ignoredPaths`.
	 */
	collectFiles(options?: { sourceRoot?: string }): Promise<{
		files: Record<string, string>
		ignoredPaths: Array<string>
	}>
}

export function buildExternalPublishSnapshotTooLargeMessage(input: {
	totalBytes: number
	limitBytes: number
	fileCount: number
	largest?: Array<TrackedFileSize>
}) {
	const totalMiB = (input.totalBytes / (1024 * 1024)).toFixed(1)
	const limitMiB = (input.limitBytes / (1024 * 1024)).toFixed(0)
	const largest = input.largest?.length
		? ` The largest files in it: ${formatHintList(input.largest)}.`
		: ''
	return (
		`packagePublishExternalPush refused to materialize this package tip: ` +
		`the checked-out tree is ${totalMiB} MiB across ${input.fileCount} file(s), ` +
		`over the ${limitMiB} MiB publish snapshot limit (same ceiling as Artifacts ` +
		`packs).${largest} List files publish does not need in \`.kodyignore\` ` +
		`next to package.json, or remove them from git, then push and publish again.`
	)
}

export function buildExternalPublishCloneTooLargeMessage(input: {
	branch: string
	commit: string
	responseBytes: number
	limitBytes: number
	largest: Array<TrackedFileSize>
}) {
	const largest = input.largest.length
		? ` Large tracked files in the download: ${formatHintList(input.largest)}.`
		: ''
	return (
		`packagePublishExternalPush stopped cloning ${input.branch} for commit ` +
		`${input.commit.slice(0, 7)}: the tracked files at the tip of ${input.branch} ` +
		`download as more than ${formatBytes(input.responseBytes)}, ` +
		`${publishCloneLimitPhrase} of ${formatBytes(input.limitBytes)}. The clone ` +
		`downloads every file git tracks at the branch tip, and \`.kodyignore\` applies ` +
		`only after the clone, so remove large files from git to shrink it.${largest} ` +
		`List the largest tracked files on ${input.branch} with ` +
		`\`git ls-tree -r -l ${shellQuote(input.branch)} | sort -k4 -n | tail\`. ` +
		`Run \`git rm --cached <path>\` for files the package does not need, add them ` +
		`to \`.gitignore\`, and host large media outside the repo, then push and ` +
		`publish again.`
	)
}

async function describeUnreadableCloneFile(input: {
	filesystem: PublishGitNoteFileSystem
	dirPrefix: string
	relative: string
	absolute: string
}) {
	let target: string
	try {
		if ((await input.filesystem.lstat(input.absolute)).type !== 'symlink') {
			return null
		}
		target = await input.filesystem.readlink(input.absolute)
	} catch (error) {
		reportHandledError('describe-unreadable-clone-file-readlink', error)
		return null
	}
	const resolved = new URL(target, `file://${input.absolute}`).pathname
	const where = !resolved.startsWith(`${input.dirPrefix}/`)
		? 'outside the repo'
		: (
					await input.filesystem.stat(resolved).catch((error: unknown) => {
						if (!isMissingFileError(error)) {
							reportHandledError('describe-unreadable-clone-file-stat', error)
						}
						return null
					})
			  )?.type === 'directory'
			? 'a directory (publish snapshots files, not linked folders)'
			: 'missing from the commit (publish clones only files git tracks)'
	return new McpCallerError(
		`Tracked symlink \`${input.relative}\` points to \`${target}\`, which is ` +
			`${where}. Commit the files it points to in its place, remove the ` +
			`symlink from git, or list it in \`.kodyignore\` next to package.json, ` +
			`then push and publish again.`,
	)
}

function normalizePublishPath(path: string) {
	const trimmed = path.trim()
	if (trimmed === '' || trimmed === '/') return '/'
	return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

async function collectPublishWorkspaceFiles(input: {
	filesystem: PublishGitNoteFileSystem
	dir: string
	listFiles: () => Promise<Array<string>>
	trackedFileSizes: Array<TrackedFileSize>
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
					ignoreFileContent: await readOptionalText(
						input.filesystem,
						absolutePath(kodyIgnoreFilePath(input.sourceRoot)),
					),
					sourceRoot: input.sourceRoot,
				})
	const files: Record<string, string> = {}
	const ignoredPaths: Array<string> = []
	let totalBytes = 0
	for (const relative of await input.listFiles()) {
		if (relative.split('/').includes('.git')) continue
		const ignored = ignoredPath?.(relative) ?? null
		if (ignored !== null) {
			ignoredPaths.push(ignored)
			continue
		}
		const absolute = absolutePath(relative)
		let bytes: Uint8Array
		try {
			// Raw bytes — UTF-8 `readFile` replaces invalid sequences with
			// U+FFFD (PNG `0x89` → `0xFD`), which then poisons `/_assets`.
			bytes = await input.filesystem.readFileBytes(absolute)
		} catch {
			throw (
				(await describeUnreadableCloneFile({
					filesystem: input.filesystem,
					dirPrefix,
					relative,
					absolute,
				})) ??
				new Error(
					`Failed to read published clone file "${absolute}" while refreshing the source snapshot.`,
				)
			)
		}
		totalBytes += bytes.byteLength
		// The owner's package is too big: a caller refusal, not a platform fault.
		if (totalBytes > maxTotalBytes) {
			throw new McpCallerError(
				buildExternalPublishSnapshotTooLargeMessage({
					totalBytes,
					limitBytes: maxTotalBytes,
					fileCount: Object.keys(files).length + 1,
					largest: input.trackedFileSizes
						.filter((file) => ignoredPath?.(file.path) == null)
						.slice(0, largestFileHintCount),
				}),
			)
		}
		files[relative] = bytesToSnapshotString(bytes, relative)
	}
	return { files, ignoredPaths }
}

async function readOptionalText(
	filesystem: PublishGitNoteFileSystem,
	path: string,
) {
	try {
		return await filesystem.readFile(path)
	} catch (error) {
		if (!isMissingFileError(error)) {
			reportHandledError('read-optional-text-read', error)
		}
		return null
	}
}

function buildPublishWorkspaceFromCheckout(input: {
	filesystem: PublishGitNoteFileSystem
	listFiles: () => Promise<Array<string>>
	dir: string
}): RepoPublishWorkspace {
	const dirPrefix = input.dir.endsWith('/') ? input.dir.slice(0, -1) : input.dir
	const dirName = dirPrefix.replace(/^\/+/, '')
	return {
		async readFile(path) {
			const absolute = normalizePublishPath(path)
			try {
				return await input.filesystem.readFile(absolute)
			} catch (error) {
				if (isMissingFileError(error)) return null
				throw error
			}
		},
		// readFile UTF-8-decodes binaries lossily; size limits need real bytes.
		async stat(path) {
			try {
				const stats = await input.filesystem.stat(normalizePublishPath(path))
				return { size: stats.size }
			} catch (error) {
				if (!isMissingFileError(error)) {
					reportHandledError('publish-workspace-stat', error)
				}
				return null
			}
		},
		async glob(pattern) {
			const files = await input.listFiles()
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
				relativeRoot = normalizedPattern.replace(/^\/+/, '').replace(/\/+$/, '')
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
		},
	}
}

/** Clone and check out a publish commit in an ephemeral, in-memory workspace. */
export async function cloneExternalPublishWorkspace(input: {
	remote: string
	token: string
	branch: string
	checkoutCommit: string
}): Promise<ExternalPublishCloneResult> {
	const auth = buildArtifactsGitAuth({ token: input.token })
	const authenticatedRemote = buildAuthenticatedArtifactsRemote({
		remote: input.remote,
		token: input.token,
	})
	const dir = externalPublishWorkspaceDir
	const { git, http, Inflate } = await loadIsomorphicGit()

	let workspace: ReturnType<typeof createEphemeralGitWorkspace>
	let cloneRefusal: McpCallerError | null = null
	let trackedFileSizes: Array<TrackedFileSize> = []
	try {
		workspace = await runArtifactsGitWithRetry(async () => {
			const next = createEphemeralGitWorkspace()
			const scanner = createUploadPackScanner({ Inflate })
			const scanningHttp: typeof http = {
				async request(request) {
					const response = await http.request(request)
					const body = response.body
					if (
						!body ||
						!new URL(request.url).pathname.endsWith('/git-upload-pack')
					) {
						return response
					}
					// One pass over the body: on Workers it is the response
					// ReadableStream, and a second `for await` asks it for another
					// reader while the first still holds the lock.
					response.body = (async function* () {
						for await (const chunk of body) {
							scanner.push(chunk)
							if (scanner.responseBytes > cloneSizeScanMaxBytes) break
							if (
								scanner.responseBytes <= externalPublishCloneMaxResponseBytes
							) {
								yield chunk
							}
						}
						if (scanner.responseBytes > externalPublishCloneMaxResponseBytes) {
							cloneRefusal = new McpCallerError(
								buildExternalPublishCloneTooLargeMessage({
									branch: input.branch,
									commit: input.checkoutCommit,
									responseBytes: externalPublishCloneMaxResponseBytes,
									limitBytes: externalPublishCloneMaxResponseBytes,
									largest: scanner.largestFiles(largestFileHintCount),
								}),
							)
							throw cloneRefusal
						}
					})()
					return response
				},
			}
			await git.clone({
				fs: next.fs,
				http: scanningHttp,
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
			})
			trackedFileSizes = scanner.largestFiles(Number.POSITIVE_INFINITY)
			return next
		})
	} catch (error) {
		if (cloneRefusal) throw cloneRefusal
		throw wrapArtifactsGitHttpError({
			operation: 'git clone',
			remote: input.remote,
			error,
		})
	}

	const shallowFile = `${dir}/.git/shallow`
	const isShallow = async () => {
		try {
			return (await workspace.filesystem.readFile(shallowFile)).trim() !== ''
		} catch (error) {
			if (!isMissingFileError(error)) {
				reportHandledError(
					'clone-external-publish-workspace-read-shallow',
					error,
				)
			}
			return false
		}
	}
	let fetchedDepth = 1
	/** Fetch more history; false once the clone already has all of it. */
	const deepen = async () => {
		// A full-history fetch is the last round. A shallow source repo keeps
		// advertising its own boundary, so `.git/shallow` may never empty.
		if (fetchedDepth === fullHistoryDepth) return false
		if (!(await isShallow())) return false
		fetchedDepth =
			fetchedDepth >= maxShallowDeepenDepth
				? fullHistoryDepth
				: Math.min(
						Math.max(fetchedDepth * 2, firstShallowDeepenDepth),
						maxShallowDeepenDepth,
					)
		try {
			await runArtifactsGitWithRetry(
				async () =>
					await withDeadline(
						{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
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
					),
			)
		} catch (error) {
			throw wrapArtifactsGitHttpError({
				operation: 'git fetch',
				remote: input.remote,
				error,
			})
		}
		return true
	}
	const hasCommit = async (oid: string) => {
		try {
			await git.readCommit({ fs: workspace.fs, dir, oid })
			return true
		} catch (error) {
			if (!isGitObjectNotFoundError(error)) {
				reportHandledError(
					'clone-external-publish-workspace-read-commit',
					error,
				)
			}
			return false
		}
	}

	let headCommit: string | null = null
	try {
		const log = await git.log({
			fs: workspace.fs,
			dir,
			depth: 1,
		})
		headCommit = log[0]?.oid ?? null
	} catch (error) {
		throw new Error(
			`Failed to resolve cloned HEAD after Artifacts clone: ${getErrorMessage(error)}`,
			{ cause: error },
		)
	}

	if (input.checkoutCommit !== headCommit) {
		while (!(await hasCommit(input.checkoutCommit)) && (await deepen())) {
			// Deepen until the requested commit arrives or history runs out.
		}
	}

	try {
		await git.checkout({
			fs: workspace.fs,
			dir,
			ref: input.checkoutCommit,
			force: true,
		})
	} catch (error) {
		// Storage failures stay storage failures. A missing requested commit
		// is not a clone failure and must not be labeled as one.
		if (isWorkspaceSqliteTooBigMessage(getErrorMessage(error))) {
			throw error
		}
		const unknownCommit = unknownRequestedCommitError(
			error,
			input.checkoutCommit,
		)
		if (unknownCommit) throw unknownCommit
		throw new Error(`commit checkout failed: ${getErrorMessage(error)}`, {
			cause: error,
		})
	}

	// Cache the worktree paths while `.git` still exists. `releaseGitObjects`
	// drops the index/pack, but checks still glob via this list + worktree reads.
	let cachedRelativeFiles: Array<string> | null = null
	const listFiles = async () => {
		if (cachedRelativeFiles !== null) return cachedRelativeFiles
		cachedRelativeFiles = await git.listFiles({
			fs: workspace.fs,
			dir,
		})
		return cachedRelativeFiles
	}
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
		collectFiles: async (options) =>
			await collectPublishWorkspaceFiles({
				filesystem: workspace.filesystem,
				dir,
				listFiles,
				trackedFileSizes,
				...(options?.sourceRoot !== undefined
					? { sourceRoot: options.sourceRoot }
					: {}),
			}),
		releaseGitObjects: async () => {
			// Warm the path cache before deleting the index so glob/collectFiles
			// keep working for publish checks after pack memory is freed.
			await listFiles()
			try {
				await workspace.filesystem.rm(`${dir}/.git`, { recursive: true })
			} catch (error) {
				// Best effort: missing `.git` after a prior release is fine.
				if (!isMissingFileError(error)) {
					reportHandledError('release-git-objects-remove', error)
				}
			}
		},
		isAncestorCommit: async ({ ancestor, descendant }) => {
			if (ancestor === descendant) return true
			// Walk parents via isDescendent instead of materializing the full
			// `git.log` array for long histories (peak memory during publish).
			// A shallow walk stops at the boundary, so deepen and walk again.
			for (;;) {
				const found = await git.isDescendent({
					fs: workspace.fs,
					dir,
					oid: descendant,
					ancestor,
				})
				if (found || !(await deepen())) return found
			}
		},
	}
}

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
