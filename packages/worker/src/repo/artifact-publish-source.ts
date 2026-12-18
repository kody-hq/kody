import { resolvePinnedGitFiles } from '@kody-internal/shared/pinned-git-file.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	artifactTreeEntries,
	readArtifactObject,
	type ArtifactObjectReader,
	type ArtifactTreeItem,
} from './artifact-objects.ts'
import {
	createSourceRootKodyIgnoreMatcher,
	kodyIgnoreFilePath,
	kodyIgnoreFileName,
} from './kodyignore.ts'
import {
	buildExternalPublishSnapshotTooLargeMessage,
	externalPublishSnapshotMaxTotalBytes,
	noteIgnoredDeclaration,
	publishSourceLimitMessage,
} from './publish-source-limits.ts'

type PinnedTree = {
	objects: ArtifactObjectReader
	commit: ArtifactsCommitMetadata
}

/** Look up only the requested paths, sharing one directory scan across
 * distinct targets. Keep a small cache for repeated components like a/../a. */
function createLookup({ objects, commit }: PinnedTree) {
	const cache = new Map<string, ArtifactTreeItem>()
	return async (paths: ReadonlySet<string>) => {
		const found = new Map<string, ArtifactTreeItem>()
		const directories = new Map<string, Set<string>>()
		for (const path of paths) {
			const cached = cache.get(path)
			if (cached) {
				found.set(path, cached)
				continue
			}
			const directory = path.slice(0, Math.max(0, path.lastIndexOf('/')))
			const names = directories.get(directory) ?? new Set<string>()
			names.add(path)
			directories.set(directory, names)
		}
		for (const [directory, names] of directories) {
			for await (const entry of artifactTreeEntries(objects, commit, {
				directory,
			})) {
				if (!names.delete(entry.path)) continue
				found.set(entry.path, entry)
				if (entry.path.length <= 4096) {
					if (cache.size >= 128) cache.delete(cache.keys().next().value!)
					cache.set(entry.path, entry)
				}
				if (!names.size) break
			}
		}
		return found
	}
}

async function readBlob(
	objects: ArtifactObjectReader,
	entry: ArtifactTreeItem,
) {
	const blob = await readArtifactObject(() => objects.readBlob(entry.hash))
	if (!blob || (entry.size !== undefined && blob.size !== entry.size)) {
		throw new Error(`Missing or inconsistent Git blob for "${entry.path}".`)
	}
	return blob
}

const maxBatchBytes = 1024 * 1024
const maxBatchFiles = 6
const maxMetadataBatch = 64

/**
 * Publish a pinned tree without downloading a pack. Resolve .kodyignore before
 * reading any ordinary blob. Keep only the retained snapshot, one metadata
 * page and a small batch of reads live, regardless of Git history or art size.
 */
export async function collectArtifactPublishFiles(
	input: PinnedTree & { sourceRoot: string },
) {
	const { objects, commit, sourceRoot } = input
	const ignorePath = kodyIgnoreFilePath(sourceRoot)
	const prefix = ignorePath.slice(0, -kodyIgnoreFileName.length)
	const files: Record<string, string> = Object.create(null)
	const ignoredPaths: Array<string> = []
	const links = {
		lookup: createLookup(input),
		readTarget: (link: ArtifactTreeItem) => readBlob(objects, link),
		invalid: (message: string) => new McpCallerError(message),
	}
	let sourceBytes = 0
	let sourceFiles = 0
	let totalBytes = 0
	let fileCount = 0
	function count(path: string, bytes: number) {
		if (path.startsWith(prefix)) {
			sourceBytes += bytes
			const message = publishSourceLimitMessage({
				sourceRoot,
				path: path.slice(prefix.length),
				fileCount: ++sourceFiles,
				fileBytes: bytes,
				totalBytes: sourceBytes,
			})
			if (message) throw new McpCallerError(message)
		}
		fileCount++
		totalBytes += bytes
		if (totalBytes > externalPublishSnapshotMaxTotalBytes) {
			throw new McpCallerError(
				buildExternalPublishSnapshotTooLargeMessage({
					totalBytes,
					limitBytes: externalPublishSnapshotMaxTotalBytes,
					fileCount,
				}),
			)
		}
	}

	async function load(entry: ArtifactTreeItem) {
		const blob = await readBlob(objects, entry)
		if (entry.size === undefined) count(entry.path, blob.size)
		return bytesToSnapshotString(
			new Uint8Array(await blob.arrayBuffer()),
			entry.path,
		)
	}

	const ignore = (await links.lookup(new Set([ignorePath]))).get(ignorePath)
	if (ignore && ignore.type !== 'tree' && ignore.type !== 'gitlink') {
		const [target] = await resolvePinnedGitFiles([ignore], links)
		const entry = { ...target!, path: ignorePath }
		if (entry.size !== undefined) count(ignorePath, entry.size)
		files[ignorePath] = await load(entry)
	}
	const ignoredPath = createSourceRootKodyIgnoreMatcher({
		sourceRoot,
		ignoreFileContent: files[ignorePath],
	})
	const batch: Array<ArtifactTreeItem> = []
	let batchBytes = 0
	async function flush() {
		const contents = await Promise.all(batch.map(load))
		for (const [index, entry] of batch.entries()) {
			if (Object.hasOwn(files, entry.path))
				throw new Error('Artifacts returned duplicate Git tree entries.')
			files[entry.path] = contents[index]!
		}
		batch.length = 0
		batchBytes = 0
	}
	const metadata: Array<ArtifactTreeItem> = []
	async function flushMetadata() {
		const resolved = await resolvePinnedGitFiles(metadata, links)
		for (const [index, target] of resolved.entries()) {
			const entry = { ...target, path: metadata[index]!.path }
			// A large file or one with unknown size gets its own read.
			const bytes = entry.size ?? maxBatchBytes
			if (
				batch.length &&
				(batch.length >= maxBatchFiles || batchBytes + bytes > maxBatchBytes)
			)
				await flush()
			if (entry.size !== undefined) count(entry.path, entry.size)
			batch.push(entry)
			batchBytes += bytes
			if (batchBytes >= maxBatchBytes) await flush()
		}
		metadata.length = 0
	}
	for await (const item of artifactTreeEntries(objects, commit, {
		recursive: true,
	})) {
		if (item.type === 'tree' || item.type === 'gitlink') continue
		if (item.path === ignorePath) {
			if (item.hash !== ignore?.hash)
				throw new Error('Inconsistent .kodyignore at the requested commit.')
			continue
		}
		const ignored = ignoredPath?.(item.path)
		if (ignored != null) {
			noteIgnoredDeclaration(ignoredPaths, ignored)
			continue
		}
		metadata.push(item)
		if (metadata.length === maxMetadataBatch) await flushMetadata()
	}
	if (metadata.length) await flushMetadata()
	if (batch.length) await flush()
	return { files, ignoredPaths }
}
