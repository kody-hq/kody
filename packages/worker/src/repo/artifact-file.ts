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
	readArtifactObject,
	readPinnedArtifactCommit,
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
	snapshotStringToBytes,
} from '#universal/package-file-media.ts'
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
	const repo = await resolveExistingArtifactSourceRepo(input.env, input.repoId)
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
	trace?: RepoReadTrace
}): Promise<Record<string, string> | null> {
	const repo = await resolveExistingArtifactSourceRepo(input.env, input.repoId)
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
