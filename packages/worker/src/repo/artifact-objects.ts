import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	buildArtifactsTreeReadError,
	runArtifactsGitWithRetry,
} from './artifacts-git-retry.ts'
import { buildUnknownRequestedCommitMessage } from './requested-commit-error.ts'

export type ArtifactTreeItem = ArtifactsTreeEntry & {
	path: string
	size?: number
}

// The generated worker types describe readTree(hash) and omit listRefs.
// The path/ref overload supplies paginated, recursive listings with blob sizes.
// https://developers.cloudflare.com/artifacts/api/workers-api/
export type ArtifactObjectReader = Pick<
	ArtifactsRepo,
	'readBlob' | 'readFile' | 'readCommit' | 'log'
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
	readTree(options: {
		ref: string
		path: string
		recursive: boolean
		maxDepth?: number
		limit: number
		cursor?: string
	}): Promise<{
		treeHash: string
		path: string
		entries: Array<ArtifactTreeItem>
		truncated: boolean
		incomplete?: boolean
		cursor?: string
	} | null>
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

const maxDepth = 64

/** Keep one page of tree metadata in memory. Resume at each depth boundary. */
export async function* artifactTreeEntries(
	objects: ArtifactObjectReader,
	commit: ArtifactsCommitMetadata,
	options: { directory?: string; recursive?: boolean } = {},
) {
	const root = options.directory ?? ''
	const pending = [
		{ directory: root, hash: root ? undefined : commit.treeHash },
	]
	while (pending.length) {
		const { directory, hash } = pending.pop()!
		for await (const { entry, boundary } of listArtifactSubtree(
			objects,
			commit.hash,
			directory,
			hash,
			options.recursive ?? false,
		)) {
			if (boundary) pending.push({ directory: entry.path, hash: entry.hash })
			yield entry
		}
	}
}

async function* listArtifactSubtree(
	objects: ArtifactObjectReader,
	ref: string,
	directory: string,
	expectedTreeHash: string | undefined,
	recursive: boolean,
) {
	let cursor: string | undefined
	let reachedDepthLimit = false
	const cursors = new Set<string>()
	const depth = directory ? directory.split('/').length : 0
	do {
		const page = await readArtifactObject(async () => {
			const page = await objects.readTree({
				ref,
				path: directory,
				recursive,
				...(recursive ? { maxDepth } : {}),
				limit: 1000,
				...(cursor ? { cursor } : {}),
			})
			if (!page && directory && expectedTreeHash === undefined && !cursor)
				return null
			const diagnostics = { recursive, depth, continuation: Boolean(cursor) }
			if (!page)
				throw buildArtifactsTreeReadError({
					...diagnostics,
					reason: 'missing_page',
				})
			if (page.path !== directory)
				throw buildArtifactsTreeReadError({
					...diagnostics,
					reason: 'path_mismatch',
				})
			if (expectedTreeHash !== undefined && expectedTreeHash !== page.treeHash)
				throw buildArtifactsTreeReadError({
					...diagnostics,
					reason: 'tree_hash_mismatch',
				})
			if (page.incomplete === true)
				throw buildArtifactsTreeReadError({
					...diagnostics,
					reason: 'incomplete_tree',
				})
			return page
		})
		if (!page) return
		expectedTreeHash = page.treeHash
		for (const entry of page.entries) {
			const parts = entry.path.split('/')
			if (
				parts.some((part) => !part || part === '.' || part === '..') ||
				entry.path.includes('\0') ||
				entry.name !== parts.at(-1) ||
				(entry.size !== undefined &&
					(!Number.isSafeInteger(entry.size) || entry.size < 0))
			) {
				throw new Error('Artifacts returned invalid tree metadata.')
			}
			const boundary =
				recursive && entry.type === 'tree' && parts.length === maxDepth
			if (boundary) reachedDepthLimit = true
			if (parts.includes('.git')) continue
			yield {
				entry: directory
					? { ...entry, path: directory + '/' + entry.path }
					: entry,
				boundary,
			}
		}
		if (!page.truncated) return
		cursor = page.cursor
		// Depth truncation has no cursor. The caller visits those trees
		// separately, verifying each subtree hash against this listing.
		if (!cursor && reachedDepthLimit) return
		if (!cursor || cursors.has(cursor))
			throw new Error('Artifacts returned an incomplete Git tree page.')
		cursors.add(cursor)
	} while (cursor)
}
