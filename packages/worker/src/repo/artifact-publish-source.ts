import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { isTypeDeclarationFilePath } from '#worker/package-runtime/static-kody-imports.ts'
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
	publishSourceLimitMessage,
} from './publish-source-limits.ts'

type PinnedTree = {
	objects: ArtifactObjectReader
	commit: ArtifactsCommitMetadata
}

async function findEntry(tree: PinnedTree, path: string) {
	const directory = path.slice(0, Math.max(0, path.lastIndexOf('/')))
	for await (const entry of artifactTreeEntries(tree.objects, tree.commit, {
		directory,
	})) {
		if (entry.path === path) return entry
	}
	return null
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

/** Match checkout's file symlinks without ever reading outside this commit. */
async function resolveFile(tree: PinnedTree, entry: ArtifactTreeItem) {
	const seen = new Set<string>()
	let current = entry
	while (current.type === 'symlink') {
		if (seen.has(current.path) || (current.size ?? 0) > 4096) {
			throw new McpCallerError(
				`Tracked symlink "${entry.path}" has a circular or invalid target.`,
			)
		}
		seen.add(current.path)
		const target = await (await readBlob(tree.objects, current)).text()
		const parts = current.path.split('/').slice(0, -1)
		let outside = target.startsWith('/')
		for (const part of target.split('/')) {
			if (!part || part === '.') continue
			if (part === '..') {
				if (!parts.pop()) outside = true
			} else parts.push(part)
		}
		const next =
			outside || parts.includes('.git') || !target || !parts.length
				? null
				: await findEntry(tree, parts.join('/'))
		if (!next || next.type === 'tree' || next.type === 'gitlink') {
			const reason = outside
				? 'outside the repo'
				: next
					? 'a directory'
					: 'missing from the commit'
			throw new McpCallerError(
				`Tracked symlink "${entry.path}" points to "${target}", which is ${reason}. Commit the file it points to or list the symlink in .kodyignore.`,
			)
		}
		current = next
	}
	return { ...current, path: entry.path }
}

const maxBatchBytes = 1024 * 1024
const maxBatchFiles = 6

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

	const ignore = await findEntry(input, ignorePath)
	if (ignore && ignore.type !== 'tree' && ignore.type !== 'gitlink') {
		const entry = await resolveFile(input, ignore)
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
			if (isTypeDeclarationFilePath(ignored)) ignoredPaths.push(ignored)
			continue
		}
		const entry = await resolveFile(input, item)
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
	if (batch.length) await flush()
	return { files, ignoredPaths }
}
