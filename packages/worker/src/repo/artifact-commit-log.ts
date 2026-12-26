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
import { externalPublishCloneMaxResponseBytes } from './external-publish-clone.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import {
	readArtifactObject,
	readPinnedArtifactCommit,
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
	const repo = await resolveExistingArtifactSourceRepo(
		input.env,
		input.repoId,
		{ objects: true },
	)
	if (!repo) return null
	if (repo.objects) {
		using objects = repo.objects
		return await readCommitSummaries(
			{
				log: (ref, limit) =>
					readArtifactObject(() => objects.log({ ref, limit })),
				read: (ref) => readPinnedArtifactCommit(objects, ref),
			},
			input,
		)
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
	// Git-only remotes cannot read individual objects. Use a fresh, capped
	// shallow fetch for each missing page so previous packs can be released.
	const cappedHttp: typeof http = {
		async request(request) {
			const response = await http.request(request)
			if (response.body) response.body = limitHistoryResponse(response.body)
			return response
		},
	}
	async function log(ref: string, limit: number) {
		return runArtifactsGitWithRetry(async () => {
			const { fs, dir } = createEphemeralGitWorkspace()
			await git.init({ fs, dir })
			await git.addRemote({ fs, dir, remote: 'origin', url: remote })
			await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
				() =>
					git.fetch({
						fs,
						dir,
						http: cappedHttp,
						remote: 'origin',
						ref,
						depth: limit,
						singleBranch: true,
						tags: false,
						onAuth: () => auth,
					}),
			)
			const entries = await git.log({ fs, dir, ref, depth: limit })
			return entries.map(({ oid, commit }) => ({
				hash: oid,
				parents: commit.parent,
				message: commit.message,
				authoredAt: commit.author.timestamp,
				committedAt: commit.committer.timestamp,
			}))
		})
	}
	try {
		return await readCommitSummaries(
			{
				log,
				read: async (ref) => (await log(ref, 1))[0],
			},
			input,
		)
	} catch (error) {
		throw wrapArtifactsGitHttpError({
			operation: 'git fetch',
			remote: info.remote,
			error,
		})
	}
}

async function* limitHistoryResponse(body: AsyncIterable<Uint8Array>) {
	let bytes = 0
	for await (const chunk of body) {
		bytes += chunk.byteLength
		if (bytes > externalPublishCloneMaxResponseBytes)
			throw new Error('Git history exceeds the in-memory fetch budget.')
		yield chunk
	}
}

type HistoryCommit = Pick<
	ArtifactsCommitMetadata,
	'hash' | 'parents' | 'message' | 'authoredAt' | 'committedAt'
>
type CommitHistory = {
	log(ref: string, limit: number): Promise<ReadonlyArray<HistoryCommit>>
	read(ref: string): Promise<HistoryCommit | undefined>
}

/** Artifacts log only follows first parents. Walk all merge parents, using
 * the same reachability and display rules for both sources of metadata. */
async function readCommitSummaries(
	history: CommitHistory,
	input: { head: string; after: string | null; limit: number },
): Promise<ArtifactCommitsAfter | null> {
	const depth = input.limit + 1
	const firstPage = await history.log(input.head, depth)
	const byHash = new Map(firstPage.map((entry) => [entry.hash, entry]))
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
		const page = await history.log(oid, 100)
		if (page[0]?.hash !== oid) return false
		for (const item of page) extraParents.set(item.hash, item.parents)
		return true
	}
	async function read(oid: string) {
		const known = byHash.get(oid)
		if (known) return known
		if (!remainingReads) return null
		remainingReads--
		const next = await history.read(oid)
		if (next?.hash !== oid) return null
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
	const commits: Array<ArtifactCommitSummary> = []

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
		if (commits.length === input.limit) return { commits, truncated: true }
		commits.push({
			commit: commit.hash,
			subject: commit.message.split('\n', 1)[0]?.trim() ?? '',
			authoredAt: Number.isFinite(commit.authoredAt)
				? new Date(commit.authoredAt * 1000).toISOString()
				: null,
		})
		for (const oid of commit.parents) {
			if (seen.has(oid)) continue
			seen.add(oid)
			const parent = await read(oid)
			if (!parent) return null
			tips.push(parent)
		}
		tips.sort((a, b) => a.committedAt - b.committedAt)
	}
	return { commits, truncated: false }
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
