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
 * commit), newest first. A null `after` lists from the root. Null when the
 * repo has no git remote to read (local loopback Artifacts).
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
	const parents = (oid: string) => byHash.get(oid)?.parents
	const seen = new Set([input.head])
	const tips = [head]
	const log: Array<CommitLogEntry> = []
	let published =
		stop && byHash.has(stop) ? ancestorHashes(stop, parents) : new Set<string>()
	while (tips.length) {
		const commit = tips.pop()!
		if (published.has(commit.hash)) continue
		if (commit.hash === stop) {
			// Stop this lineage, but keep walking queued merge parents. A
			// merged branch may be older than the published commit.
			published = ancestorHashes(stop, parents)
			continue
		}
		log.push({
			oid: commit.hash,
			commit: {
				parent: commit.parents,
				message: commit.message,
				author: { timestamp: commit.authoredAt },
			},
		})
		if (
			log.length >= depth &&
			log.filter((item) => !published.has(item.oid)).length >= depth
		)
			break
		for (const oid of commit.parents) {
			if (published.has(oid) || seen.has(oid)) continue
			seen.add(oid)
			const parent =
				byHash.get(oid) ?? (await readPinnedArtifactCommit(objects, oid))
			byHash.set(oid, parent)
			tips.push(parent)
		}
		tips.sort((a, b) => a.committedAt - b.committedAt)
	}
	if (!published.size || !stop)
		return commitsAfter(log, input.after, input.limit)

	// A merge in the published history may have a parent outside the
	// first-parent page. Resolve it only if it could contain a candidate.
	// Once it is an ancestor of the candidate, none of its own ancestors
	// can be that candidate. Keep this optional picker bounded on long forks.
	for (let extra = 0; ; extra++) {
		const visible = log.filter((item) => !published.has(item.oid))
		const boundary = [...published].filter((oid) => !byHash.has(oid))
		if (!boundary.length) return commitsAfter(visible, null, input.limit)
		const unresolved = visible
			.map((item) => {
				const ancestors = ancestorHashes(item.oid, parents)
				return boundary.find((oid) => !ancestors.has(oid))
			})
			.find((oid) => oid !== undefined)
		if (!unresolved) return commitsAfter(visible, null, input.limit)
		if (extra === depth) return null
		byHash.set(unresolved, await readPinnedArtifactCommit(objects, unresolved))
		published = ancestorHashes(stop, parents)
	}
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
	// A published commit missing from head's full history means head is not
	// ahead of it (e.g. a stale pending head), so there is no honest count.
	if (stop && !excluded) return null
	return { commits, truncated: false }
}
