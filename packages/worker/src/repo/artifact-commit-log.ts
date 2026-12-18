import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	isSnapshotOnlyArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import {
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import {
	readArtifactObject,
	readPinnedArtifactCommit,
	type ArtifactObjectReader,
} from './artifact-objects.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

type ArtifactCommitSummary = {
	commit: string
	subject: string
	authoredAt: string | null
}

export type ArtifactCommitsAfter = {
	/** Newest first, at most `limit`. */
	commits: Array<ArtifactCommitSummary>
	/** True when more than `limit` commits are newer than `after`. */
	truncated: boolean
}

/**
 * Commits reachable from `head` that are newer than `after` (the published
 * commit), newest first. A null `after` lists from the root. Null if the
 * repo is unavailable or the optional picker cannot establish the range
 * with a bounded number of metadata reads.
 */
export async function listArtifactCommitsAfter(input: {
	env: Env
	repoId: string
	head: string
	after: string | null
	limit: number
}): Promise<ArtifactCommitsAfter | null> {
	const repo = await resolveExistingArtifactSourceRepo(input.env, input.repoId)
	if (!repo) return null
	if (repo.objects) {
		using objects = repo.objects
		return await readCommitSummaries(objects, input)
	}
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote || isSnapshotOnlyArtifactsRemote(input.env, info.remote))
		return null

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
	const depth = input.limit + 1
	try {
		return await runArtifactsGitWithRetry(async () => {
			const workspace = createEphemeralGitWorkspace()
			await git.init({ fs: workspace.fs, dir: workspace.dir })
			await git.addRemote({
				fs: workspace.fs,
				dir: workspace.dir,
				remote: 'origin',
				url: remote,
			})
			await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
				() =>
					git.fetch({
						fs: workspace.fs,
						http,
						dir: workspace.dir,
						remote: 'origin',
						ref: input.head,
						depth,
						singleBranch: true,
						tags: false,
						onAuth() {
							return auth
						},
					}),
			)
			const log = await git.log({
				fs: workspace.fs,
				dir: workspace.dir,
				ref: input.head,
				depth,
			})
			// Include the other side of a merge even when its tip predates
			// the published commit. Use parent edges, not a timestamp cutoff.
			return commitsAfter(log, input.after, input.limit)
		})
	} catch (error) {
		throw wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: info.remote,
			error,
		})
	}
}

/** The commit picker only needs metadata. Artifacts log follows first parents,
 * so include merge parents and visit the newest available tip like git.log. */
async function readCommitSummaries(
	objects: ArtifactObjectReader,
	input: { head: string; after: string | null; limit: number },
) {
	const depth = input.limit + 1
	const firstParents = await readArtifactObject(() =>
		objects.log({ ref: input.head, limit: depth }),
	)
	const byHash = new Map(firstParents.map((entry) => [entry.hash, entry]))
	const head = byHash.get(input.head)
	if (!head) throw new Error('Artifacts could not resolve the requested head.')
	const stop = input.after?.toLowerCase()
	const extraParents = new Map<string, ReadonlyArray<string>>()
	const parents = (oid: string) =>
		byHash.get(oid)?.parents ?? extraParents.get(oid)
	// This optional list should never require downloading the full history.
	// If a large fork needs more proof, omit the picker instead of guessing.
	let remainingReads = Math.max(32, depth * 4)
	// Page long first-parent runs. Beyond the picker window only parent
	// hashes are needed, never commit messages or file contents.
	async function extend(oid: string) {
		if (!remainingReads) return false
		remainingReads--
		const page = await readArtifactObject(() =>
			objects.log({ ref: oid, limit: 100 }),
		)
		if (page[0]?.hash !== oid) return false
		for (const item of page) extraParents.set(item.hash, item.parents)
		return true
	}
	async function read(oid: string) {
		const known = byHash.get(oid)
		if (known) return known
		if (!remainingReads) return null
		remainingReads--
		const next = await readPinnedArtifactCommit(objects, oid)
		byHash.set(oid, next)
		return next
	}
	// A force push can leave a stale pending head, even when it has
	// enough commits to fill the picker. Prove the range before applying
	// the limit. A page records edges to all parents, including merges.
	if (stop) {
		for (;;) {
			const ancestors = ancestorHashes(input.head, parents)
			if (ancestors.has(stop)) break
			const boundary = [...ancestors].find((oid) => !parents(oid))
			if (!boundary || !(await extend(boundary))) return null
		}
		if (!parents(stop) && !(await read(stop))) return null
	}

	const seen = new Set([input.head])
	const tips = [head]
	const log: Array<CommitLogEntry> = []

	// Check reachability before counting a commit toward the display limit.
	// A published merge can have unseen parents. Follow only those not
	// already known to be ancestors of this candidate. Nothing behind a
	// shared ancestor can be the candidate itself.
	async function isPublished(oid: string) {
		if (!stop) return false
		for (;;) {
			const published = ancestorHashes(stop, parents)
			if (published.has(oid)) return true
			const ancestors = ancestorHashes(oid, parents)
			if (ancestors.has(stop)) return false
			const publishedBoundary = [...published].find(
				(id) => !parents(id) && !ancestors.has(id),
			)
			if (!publishedBoundary) return false
			const candidateBoundary = [...ancestors].find(
				(id) => !parents(id) && !published.has(id),
			)
			if (candidateBoundary) {
				if (!(await extend(candidateBoundary))) return null
				if (ancestorHashes(oid, parents).has(stop)) continue
			}
			if (!(await extend(publishedBoundary))) return null
		}
	}
	while (tips.length) {
		const commit = tips.pop()!
		const excluded = await isPublished(commit.hash)
		if (excluded === null) return null
		if (excluded) continue
		log.push({
			oid: commit.hash,
			commit: {
				parent: commit.parents,
				message: commit.message,
				author: { timestamp: commit.authoredAt },
			},
		})
		if (log.length === depth) break
		for (const oid of commit.parents) {
			if (seen.has(oid)) continue
			seen.add(oid)
			const parent = await read(oid)
			if (!parent) return null
			tips.push(parent)
		}
		tips.sort((a, b) => a.committedAt - b.committedAt)
	}
	return commitsAfter(log, null, input.limit)
}

type CommitLogEntry = {
	oid: string
	commit: {
		parent: ReadonlyArray<string>
		message: string
		author: { timestamp: number }
	}
}

function ancestorHashes(
	stop: string,
	parents: (oid: string) => ReadonlyArray<string> | undefined,
) {
	const excluded = new Set([stop])
	for (const hash of excluded) {
		for (const parent of parents(hash) ?? []) excluded.add(parent)
	}
	return excluded
}

export function commitsAfter(
	log: ReadonlyArray<CommitLogEntry>,
	after: string | null,
	limit: number,
): ArtifactCommitsAfter | null {
	const commits: Array<ArtifactCommitSummary> = []
	const stop = after?.toLowerCase() ?? null
	const byHash = new Map(log.map((entry) => [entry.oid.toLowerCase(), entry]))
	const excluded =
		stop && byHash.has(stop)
			? ancestorHashes(stop, (oid) => byHash.get(oid)?.commit.parent)
			: null
	// The Git-only fallback may not have enough history to prove the
	// range. Never report a count for an unverified or stale pending head.
	if (stop && !excluded) return null
	for (const entry of log) {
		if (excluded?.has(entry.oid.toLowerCase())) continue
		if (commits.length === limit) return { commits, truncated: true }
		commits.push({
			commit: entry.oid,
			subject: entry.commit.message.split('\n')[0]?.trim() ?? '',
			authoredAt: Number.isFinite(entry.commit.author.timestamp)
				? new Date(entry.commit.author.timestamp * 1000).toISOString()
				: null,
		})
	}
	return { commits, truncated: false }
}
