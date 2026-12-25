import type { RepoReadTrace } from '#worker/usage/workload-trace.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	isSnapshotOnlyArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import { collectArtifactPublishFiles } from './artifact-publish-source.ts'
import { cloneExternalPublishWorkspace } from './external-publish-clone.ts'
import { omitKodyIgnoredFiles } from './kodyignore.ts'
import {
	artifactListingEntries,
	artifactTreeEntries,
	readArtifactObject,
	readPinnedArtifactCommit,
	type ArtifactObjectReader,
	type ArtifactTreeItem,
} from './artifact-objects.ts'
import { readArtifactSourceSnapshot } from './artifact-source-snapshot.ts'
import {
	isIsomorphicGitPackfileCorruptionError,
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import {
	bytesToSnapshotString,
	classifyPackageFileMedia,
	snapshotStringToBytes,
} from '#universal/package-file-media.ts'
import {
	buildPackageFilesViewFromPaths,
	findDirectoryReadmePathFromPaths,
	type PackageFilesView,
} from '#universal/package-files.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export async function readArtifactFileAtCommit(input: {
	onGitFetch?: () => void
	env: Env
	repoId: string
	commit: string
	filePath: string
}): Promise<Uint8Array | null> {
	const found = await readFirstArtifactFileAtCommit({
		onGitFetch: input.onGitFetch,
		env: input.env,
		repoId: input.repoId,
		commit: input.commit,
		filePaths: [input.filePath],
	})
	return found?.bytes ?? null
}

/** Probe well-known files (manifests, icons) without downloading the rest of the commit. */
export async function readFirstArtifactFileAtCommit(input: {
	onGitFetch?: () => void
	env: Env
	repoId: string
	commit: string
	filePaths: ReadonlyArray<string>
}): Promise<{ path: string; bytes: Uint8Array } | null> {
	const repo = await resolveExistingArtifactSourceRepo(
		input.env,
		input.repoId,
		{ objects: true },
	)
	if (!repo) {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
		throw new Error(`Artifact repo "${input.repoId}" was not found.`)
	}
	if (repo.objects) {
		using objects = repo.objects
		for (const path of input.filePaths) {
			const file = await readArtifactObject(() =>
				objects.readFile({ ref: input.commit, path }),
			)
			if (file) return { path, bytes: new Uint8Array(await file.arrayBuffer()) }
		}
		return null
	}
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote) {
		throw new Error('Artifact repo remote URL is unavailable.')
	}

	if (isSnapshotOnlyArtifactsRemote(input.env, info.remote)) {
		const snapshot = await readArtifactSourceSnapshot({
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

	const token = await withDeadline(
		{ label: 'artifacts.create_token', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.createToken('read', 300),
	)
	const remote = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token: token.plaintext,
	})
	const auth = buildArtifactsGitAuth({ token: token.plaintext })
	const { git, http } = await loadIsomorphicGit()
	// isomorphic-git verifies pack checksums on first readObjectPacked (during
	// readBlob), not during fetch — so fetch+read must share one retry scope.
	// Fresh ephemeral workspace per attempt: a corrupt pack may leave partial
	// objects that would poison a retry on the same Map store.
	// (KODY-CLOUDFLARE-56: #1475 retried fetch only; corruption still escaped.)
	try {
		return await runArtifactsGitWithRetry(async () => {
			const workspace = createEphemeralGitWorkspace()
			await git.init({
				fs: workspace.fs,
				dir: workspace.dir,
			})
			await git.addRemote({
				fs: workspace.fs,
				dir: workspace.dir,
				remote: 'origin',
				url: remote,
			})
			input.onGitFetch?.()
			await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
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
			)

			for (const filePath of input.filePaths) {
				try {
					const result = await git.readBlob({
						fs: workspace.fs,
						dir: workspace.dir,
						oid: input.commit,
						filepath: filePath,
					})
					return { path: filePath, bytes: result.blob }
				} catch (error) {
					// Pack corruption → bubble so runArtifactsGitWithRetry re-fetches.
					if (isIsomorphicGitPackfileCorruptionError(error)) throw error
					if (!isMissingArtifactFileError(error)) throw error
				}
			}
			return null
		})
	} catch (error) {
		throw wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: info.remote,
			error,
		})
	}
}

/** Whole-tree read, or the filtered publish snapshot when recovering a published source. */
export async function readArtifactTreeAtCommit(input: {
	env: Env
	repoId: string
	commit: string
	publishSourceRoot?: string
	allowTokenMint?: boolean
	trace?: Pick<RepoReadTrace, 'phase' | 'decoded'>
}): Promise<Record<string, string> | null> {
	const repo = await resolveExistingArtifactSourceRepo(
		input.env,
		input.repoId,
		{ objects: input.publishSourceRoot !== undefined },
	)
	if (!repo) {
		throw new ArtifactTreeRepoNotFoundError(
			`Artifact repo "${input.repoId}" was not found.`,
		)
	}
	if (repo.objects && input.publishSourceRoot !== undefined) {
		using objects = repo.objects
		const commit = await readPinnedArtifactCommit(objects, input.commit)
		const { files } = await collectArtifactPublishFiles({
			objects,
			commit,
			sourceRoot: input.publishSourceRoot,
		})
		return files
	}
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote) {
		throw new Error('Artifact repo remote URL is unavailable.')
	}

	if (isSnapshotOnlyArtifactsRemote(input.env, info.remote)) {
		const snapshot = await readArtifactSourceSnapshot({
			env: input.env,
			repoId: input.repoId,
			commit: input.commit,
		})
		if (!snapshot) return null
		return input.publishSourceRoot === undefined
			? snapshot.files
			: omitKodyIgnoredFiles(snapshot.files, input.publishSourceRoot)
	}

	if (input.allowTokenMint === false) return null
	const token = await withDeadline(
		{ label: 'artifacts.create_token', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.createToken('read', 300),
	)
	if (input.publishSourceRoot !== undefined) {
		// Git-only remotes use the same bounded clone and ignore rules as
		// publish. A general repository browser still needs the full tree.
		const clone = await cloneExternalPublishWorkspace({
			remote: info.remote,
			token: token.plaintext,
			branch: info.defaultBranch ?? 'main',
			checkoutCommit: input.commit,
		})
		await clone.releaseGitObjects()
		return (await clone.collectFiles({ sourceRoot: input.publishSourceRoot }))
			.files
	}
	const remote = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token: token.plaintext,
	})
	const auth = buildArtifactsGitAuth({ token: token.plaintext })
	const { git, http } = await loadIsomorphicGit()
	try {
		return await runArtifactsGitWithRetry(async () => {
			const workspace = createEphemeralGitWorkspace()
			await git.init({
				fs: workspace.fs,
				dir: workspace.dir,
			})
			await git.addRemote({
				fs: workspace.fs,
				dir: workspace.dir,
				remote: 'origin',
				url: remote,
			})
			input.trace?.phase('git_fetch')
			await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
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
			)
			const files = Object.create(null) as Record<string, string>
			input.trace?.phase('git_walk')
			await git.walk({
				fs: workspace.fs,
				dir: workspace.dir,
				trees: [git.TREE({ ref: input.commit })],
				map: async (filepath, [entry]) => {
					if (!entry || filepath === '.') return
					if ((await entry.type()) !== 'blob') return
					const content = await entry.content()
					if (content == null) return
					input.trace?.decoded(content.byteLength)
					files[filepath] = decodeArtifactBlob(content, filepath)
				},
			})
			return files
		})
	} catch (error) {
		throw wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: info.remote,
			error,
		})
	}
}

export class ArtifactTreeRepoNotFoundError extends Error {}

const fullArtifactCommitShaPattern = /^[0-9a-f]{40}$/

function isReadableArtifactBlobEntry(entry: ArtifactTreeItem) {
	return (
		entry.type === 'blob' || entry.type === 'exec' || entry.type === 'symlink'
	)
}

// Count the actual binding calls, including retries. Keep disposal on the
// original handle. Expose only the method used by both tree iterators.
function nativeTrees(
	objects: ArtifactObjectReader,
	trace?: RepoReadTrace,
): Pick<ArtifactObjectReader, 'readTree'> {
	if (!trace) return objects
	return {
		readTree(hash) {
			trace.treeRead()
			return objects.readTree(hash)
		},
	}
}

async function readVerifiedArtifactBlob(
	objects: ArtifactObjectReader,
	entry: ArtifactTreeItem,
	trace?: RepoReadTrace,
) {
	trace?.phase('native_blob')
	const blob = await readArtifactObject(() => objects.readBlob(entry.hash))
	if (blob) trace?.blob(blob.size)
	if (!blob || (entry.size !== undefined && blob.size !== entry.size)) {
		throw new Error(`Missing or inconsistent Git blob for "${entry.path}".`)
	}
	return blob
}

async function resolveNativePinnedCommit(input: {
	env: Env
	repoId: string
	commit: string
}): Promise<
	| { kind: 'unavailable' }
	| { kind: 'not-found' }
	| {
			kind: 'ready'
			objects: ArtifactObjectReader & Disposable
			commit: ArtifactsCommitMetadata
	  }
> {
	// Permanent: native readCommit requires a canonical 40-char lowercase SHA-1;
	// abbreviated or non-canonical SHAs stay on the Git fetch path.
	if (!fullArtifactCommitShaPattern.test(input.commit)) {
		return { kind: 'unavailable' }
	}
	const repo = await resolveExistingArtifactSourceRepo(
		input.env,
		input.repoId,
		{ objects: true },
	)
	if (!repo) {
		return { kind: 'not-found' }
	}
	if (!repo.objects) {
		return { kind: 'unavailable' }
	}
	const objects = repo.objects
	try {
		const commit = await readArtifactObject(() =>
			objects.readCommit(input.commit),
		)
		if (!commit) {
			objects[Symbol.dispose]()
			return { kind: 'not-found' }
		}
		if (commit.hash !== input.commit) {
			throw new Error('Artifacts returned a different commit than requested.')
		}
		return { kind: 'ready', objects, commit }
	} catch (error) {
		objects[Symbol.dispose]()
		throw error
	}
}

export type NativeArtifactRawFileResult =
	| { kind: 'unavailable' }
	| { kind: 'not-found' }
	| { kind: 'too-large' }
	| { kind: 'ok'; bytes: Uint8Array }

/**
 * Read a single file at an exact 40-char commit via the native Artifacts
 * object API without downloading a pack or touching unrelated blobs.
 * Bounds oversized blobs before materializing bytes when metadata permits.
 */
export async function readNativeArtifactRawFileAtCommit(input: {
	trace?: RepoReadTrace
	env: Env
	repoId: string
	commit: string
	filePath: string
	maxBytes: number
}): Promise<NativeArtifactRawFileResult> {
	const segments = input.filePath.split('/')
	if (
		!input.filePath ||
		segments.some(
			(segment) =>
				!segment ||
				segment === '.' ||
				segment === '..' ||
				segment === '.git' ||
				segment.includes('\0'),
		)
	) {
		return { kind: 'not-found' }
	}
	const pinned = await resolveNativePinnedCommit(input)
	if (pinned.kind !== 'ready') return pinned
	using objects = pinned.objects
	const trees = nativeTrees(objects, input.trace)
	const directory = segments.slice(0, -1).join('/')
	const leafName = segments.at(-1)!
	let target: ArtifactTreeItem | null = null
	for await (const entry of artifactTreeEntries(trees, pinned.commit, {
		directory,
	})) {
		if (entry.name === leafName) {
			target = entry
			break
		}
	}
	if (!target || !isReadableArtifactBlobEntry(target)) {
		return { kind: 'not-found' }
	}
	if (target.size !== undefined && target.size > input.maxBytes) {
		return { kind: 'too-large' }
	}
	const blob = await readVerifiedArtifactBlob(objects, target, input.trace)
	if (blob.size > input.maxBytes) {
		return { kind: 'too-large' }
	}
	const bytes = new Uint8Array(await blob.arrayBuffer())
	if (bytes.byteLength > input.maxBytes) {
		return { kind: 'too-large' }
	}
	return { kind: 'ok', bytes }
}

export type NativeArtifactFilesViewResult =
	| { kind: 'unavailable' }
	| { kind: 'not-found' }
	| { kind: 'ok'; view: PackageFilesView | null }

// The workspace already has a tree listing. A file preview needs only the
// selected entry. Directory views still use the full listing and README rules.
async function* previewEntries(
	objects: Pick<ArtifactObjectReader, 'readTree'>,
	commit: ArtifactsCommitMetadata,
	selectedPath: string,
) {
	const directory = selectedPath.split('/').slice(0, -1).join('/')
	for await (const item of artifactTreeEntries(objects, commit, {
		directory,
	})) {
		if (item.path !== selectedPath) continue
		if (item.type === 'tree') {
			yield* artifactListingEntries(objects, commit)
			return
		}
		yield item
	}
}

/**
 * Build a plain-repo explorer view from pinned tree metadata and at most one
 * blob read (the selected file or the selected directory's README).
 */
export async function readNativeArtifactFilesViewAtCommit(input: {
	trace?: RepoReadTrace
	env: Env
	repoId: string
	commit: string
	selectedPath: string
	/** File previews can omit unrelated paths. */
	filePreviewOnly?: boolean
}): Promise<NativeArtifactFilesViewResult> {
	const pinned = await resolveNativePinnedCommit(input)
	if (pinned.kind !== 'ready') return pinned
	using objects = pinned.objects
	const trees = nativeTrees(objects, input.trace)
	const paths: Array<string> = []
	const seen = new Set<string>()
	const selectedPath = input.selectedPath
	const directoryPrefix = selectedPath === '' ? '' : `${selectedPath}/`
	let selectedEntry: ArtifactTreeItem | null = null
	const readmeCandidates = new Map<string, ArtifactTreeItem>()
	const entries =
		input.filePreviewOnly && selectedPath
			? previewEntries(trees, pinned.commit, selectedPath)
			: artifactListingEntries(trees, pinned.commit)
	for await (const item of entries) {
		if (!isReadableArtifactBlobEntry(item)) continue
		if (seen.has(item.path)) {
			throw new Error('Artifacts returned duplicate Git tree entries.')
		}
		seen.add(item.path)
		paths.push(item.path)
		if (selectedPath !== '' && item.path === selectedPath) {
			selectedEntry = item
		} else if (
			item.path.startsWith(directoryPrefix) &&
			!item.path.slice(directoryPrefix.length).includes('/') &&
			findDirectoryReadmePathFromPaths([item.path], selectedPath) !== null
		) {
			readmeCandidates.set(item.path, item)
		}
	}
	const readmePath = selectedEntry
		? null
		: findDirectoryReadmePathFromPaths(paths, selectedPath)
	const contentEntry =
		selectedEntry ??
		(readmePath ? (readmeCandidates.get(readmePath) ?? null) : null)
	let content: string | null = null
	let selectedMedia: ReturnType<typeof classifyPackageFileMedia> = null
	if (contentEntry) {
		const blob = await readVerifiedArtifactBlob(
			objects,
			contentEntry,
			input.trace,
		)
		// File previews of known binaries only use their kind and size. Keep
		// the blob check, but skip the byte array and snapshot string copies.
		if (selectedEntry) {
			selectedMedia = classifyPackageFileMedia({
				path: selectedPath,
				byteLength: blob.size,
			})
		}
		if (!selectedMedia) {
			content = decodeArtifactBlob(
				new Uint8Array(await blob.arrayBuffer()),
				contentEntry.path,
			)
		}
	}
	const view = buildPackageFilesViewFromPaths({
		paths,
		selectedPath,
		selectedMedia,
		readContent: (path) => (contentEntry?.path === path ? content : null),
	})
	return { kind: 'ok', view }
}

export type NativeArtifactRootReadmeResult =
	| { kind: 'unavailable' }
	| { kind: 'not-found' }
	| { kind: 'ok'; content: string | null }

/**
 * Read the root directory README at an exact 40-char commit via a single
 * non-recursive root tree read plus at most one blob read.
 */
export async function readNativeArtifactRootReadmeAtCommit(input: {
	trace?: RepoReadTrace
	env: Env
	repoId: string
	commit: string
}): Promise<NativeArtifactRootReadmeResult> {
	const pinned = await resolveNativePinnedCommit(input)
	if (pinned.kind !== 'ready') return pinned
	using objects = pinned.objects
	const trees = nativeTrees(objects, input.trace)
	const rootEntries = new Map<string, ArtifactTreeItem>()
	for await (const item of artifactTreeEntries(trees, pinned.commit, {
		recursive: false,
	})) {
		if (!isReadableArtifactBlobEntry(item)) continue
		if (rootEntries.has(item.path)) {
			throw new Error('Artifacts returned duplicate Git tree entries.')
		}
		rootEntries.set(item.path, item)
	}
	const readmePath = findDirectoryReadmePathFromPaths(
		[...rootEntries.keys()],
		'',
	)
	if (!readmePath) return { kind: 'ok', content: null }
	const entry = rootEntries.get(readmePath)!
	const blob = await readVerifiedArtifactBlob(objects, entry, input.trace)
	const decoded = decodeArtifactBlob(
		new Uint8Array(await blob.arrayBuffer()),
		entry.path,
	).trim()
	return { kind: 'ok', content: decoded ? decoded : null }
}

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
