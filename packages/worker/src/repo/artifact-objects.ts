import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	buildArtifactsTreeReadError,
	runArtifactsGitWithRetry,
} from './artifacts-git-retry.ts'
import { buildUnknownRequestedCommitMessage } from './requested-commit-error.ts'

type ArtifactTreeChild = ArtifactsTreeEntry & {
	size?: number
}

export type ArtifactTreeItem = ArtifactTreeChild & { path: string }

// The generated worker types omit the paginated listRefs overload.
// https://developers.cloudflare.com/artifacts/api/workers-api/
export type ArtifactObjectReader = Pick<
	ArtifactsRepo,
	'readBlob' | 'readFile' | 'readCommit' | 'readTree' | 'log'
> & {
	listRefs(options: {
		prefix: string
		limit: number
		cursor?: string
	}): Promise<{
		head: { target: string; hash: string } | null
		refs: Array<{ name: string; hash: string }>
		cursor?: string
	}>
}

export function readArtifactObject<T>(operation: () => Promise<T>) {
	return runArtifactsGitWithRetry(() =>
		withDeadline(
			{
				label: 'artifacts.read_object',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			operation,
		),
	)
}

/** A full ref cannot be confused with a tag, a SHA, or another branch with the same prefix. */
export async function readArtifactBranchHead(
	objects: ArtifactObjectReader,
	branch?: string,
) {
	const ref = branch ? `refs/heads/${branch}` : null
	// Artifacts accepts at most 256 UTF-8 bytes in a ref filter. A full
	// match sorts first, so a one-entry result normally suffices.
	const prefix =
		ref && new TextEncoder().encode(ref).length <= 256 ? ref : 'refs/heads/'
	let cursor: string | undefined
	do {
		const page = await readArtifactObject(() =>
			objects.listRefs({
				prefix,
				limit: !ref || prefix === ref ? 1 : 100,
				...(cursor ? { cursor } : {}),
			}),
		)
		if (!ref) return page.head?.hash ?? null
		const match = page.refs.find((entry) => entry.name === ref)
		if (match || prefix === ref) return match?.hash ?? null
		cursor = page.cursor
	} while (cursor)
	return null
}

export async function readPinnedArtifactCommit(
	objects: ArtifactObjectReader,
	ref: string,
) {
	const commit = /^[0-9a-f]{40}$/.test(ref)
		? await readArtifactObject(() => objects.readCommit(ref))
		: null
	if (!commit) throw new Error(buildUnknownRequestedCommitMessage(ref))
	if (commit.hash !== ref)
		throw new Error('Artifacts returned a different commit than requested.')
	return commit
}

/** Walk every parent, including merged branches. log() only follows the first parent. */
export async function isArtifactAncestor(
	objects: ArtifactObjectReader,
	commit: ArtifactsCommitMetadata,
	ancestor: string,
) {
	if (commit.hash === ancestor || commit.parents.includes(ancestor)) return true
	const seen = new Set([commit.hash])
	const pending = [...commit.parents].reverse()
	while (pending.length) {
		const ref = pending.pop()!
		if (seen.has(ref)) continue
		const history = await readArtifactObject(() =>
			objects.log({ ref, limit: 100 }),
		)
		if (history[0]?.hash !== ref)
			throw new Error(
				'Artifacts could not resolve a parent of the requested commit.',
			)
		// Queue merged branches and the next first-parent page. Don't keep
		// the full history (including every commit message) in memory.
		for (const [index, entry] of history.entries()) {
			if (seen.has(entry.hash)) continue
			seen.add(entry.hash)
			for (const parent of entry.parents) {
				if (parent === ancestor) return true
				if (history[index + 1]?.hash !== parent && !seen.has(parent))
					pending.push(parent)
			}
		}
	}
	return false
}

const maxTreeDepth = 256

export async function* artifactTreeEntries(
	objects: Pick<ArtifactObjectReader, 'readTree'>,
	commit: ArtifactsCommitMetadata,
	options: { directory?: string; recursive?: boolean } = {},
) {
	const recursive = options.recursive ?? false
	const segments = options.directory ? options.directory.split('/') : []
	let hash = commit.treeHash
	for (const [depth, segment] of segments.entries()) {
		if (segment === '.git') return
		const entries = await readKnownArtifactTree(objects, hash, recursive, depth)
		const child = entries.find((entry) => entry.name === segment)
		if (child?.type !== 'tree') return
		hash = child.hash
	}
	yield* walkArtifactTree(
		objects,
		hash,
		options.directory ?? '',
		recursive,
		segments.length,
	)
}

function readKnownArtifactTree(
	objects: Pick<ArtifactObjectReader, 'readTree'>,
	hash: string,
	recursive: boolean,
	depth: number,
) {
	if (depth > maxTreeDepth)
		throw new Error('Artifacts Git tree exceeds the traversal depth limit.')
	return readArtifactObject(async () => {
		const entries: Array<ArtifactTreeChild> | null =
			await objects.readTree(hash)
		if (!entries)
			throw buildArtifactsTreeReadError({
				reason: 'missing_page',
				recursive,
				depth,
				continuation: false,
			})
		for (const { name, size } of entries) {
			if (
				!name ||
				name === '.' ||
				name === '..' ||
				name.includes('/') ||
				name.includes('\0') ||
				(size !== undefined && (!Number.isSafeInteger(size) || size < 0))
			) {
				throw new Error('Artifacts returned invalid tree metadata.')
			}
		}
		return entries
	})
}

// Full explorer listings sort the paths after collection. Read a few
// directories together without changing the ordered, lazy walk for callers
// that may stop early (including publish size checks and file previews).
const listingTreeConcurrency = 6

export async function* artifactListingEntries(
	objects: Pick<ArtifactObjectReader, 'readTree'>,
	commit: ArtifactsCommitMetadata,
): AsyncGenerator<ArtifactTreeItem> {
	const pending = [{ hash: commit.treeHash, directory: '', depth: 0 }]
	while (pending.length) {
		const batch = pending.splice(-listingTreeConcurrency)
		// All calls use one disposable handle. Settle the entire batch before
		// propagating errors or yielding to a consumer that could stop early.
		const reads = await Promise.allSettled(
			batch.map(async ({ hash, depth }) =>
				readKnownArtifactTree(objects, hash, true, depth),
			),
		)
		for (const [index, read] of reads.entries()) {
			if (read.status === 'rejected') throw read.reason
			const { directory, depth } = batch[index]!
			for (const entry of read.value) {
				if (entry.name === '.git') continue
				const path = directory ? `${directory}/${entry.name}` : entry.name
				if (entry.type === 'tree') {
					pending.push({ hash: entry.hash, directory: path, depth: depth + 1 })
				} else {
					yield { ...entry, path }
				}
			}
		}
	}
}

async function* walkArtifactTree(
	objects: Pick<ArtifactObjectReader, 'readTree'>,
	hash: string,
	directory: string,
	recursive: boolean,
	depth: number,
): AsyncGenerator<ArtifactTreeItem> {
	for (const entry of await readKnownArtifactTree(
		objects,
		hash,
		recursive,
		depth,
	)) {
		if (entry.name === '.git') continue
		const path = directory ? directory + '/' + entry.name : entry.name
		yield { ...entry, path }
		if (recursive && entry.type === 'tree')
			yield* walkArtifactTree(objects, entry.hash, path, recursive, depth + 1)
	}
}
