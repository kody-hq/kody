// effect-edge: Cache, deferred work, and Git retry callbacks require Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createCacheEntry } from '@epic-web/cachified'
import { deferWork } from '#worker/deferred-work.ts'
import { createKvCachifiedCache } from '#worker/kv-cachified.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	isSnapshotOnlyArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from '#worker/repo/artifacts.ts'
import { runArtifactsGitWithRetry } from '#worker/repo/artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from '#worker/repo/ephemeral-git-workspace.ts'
import { loadIsomorphicGit } from '#worker/repo/isomorphic-git-lazy.ts'

/**
 * Commit ids hash their parents, so whether one SHA is in another's history
 * never changes and does not depend on which repo holds the commits. Definite
 * answers are cached per isolate and in KV, keyed by the SHA pair alone; the
 * TTLs only bound storage. `null` (graph unreadable) is never cached.
 */
const listingPinAncestryCache = new PromiseLruCache<boolean | null>({
	ttlMs: 24 * 60 * 60 * 1000,
})
const storedAncestryTtlMs = 30 * 24 * 60 * 60 * 1000

export function buildForkAncestryCacheKey(input: {
	ancestor: string
	descendant: string
}) {
	return `fork-ancestry:v1:${input.ancestor}:${input.descendant}`
}

function readAncestryKv(env: Env): KVNamespace | null {
	return (
		(env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace | undefined })
			.BUNDLE_ARTIFACTS_KV ?? null
	)
}

const readStoredAncestry = Effect.fn(
	'community.fork-listing-ancestry.readStoredAncestry',
)(function* (env: Env, key: string) {
	const kv = readAncestryKv(env)
	if (!kv) return null
	const entry = yield* outbound(
		'community.fork-listing-ancestry.readStoredAncestry.get',
		() => createKvCachifiedCache(kv).get(key),
		{ timeout: '30 seconds' },
	)
	return typeof entry?.value === 'boolean' ? entry.value : null
})

function storeAncestry(env: Env, key: string, value: boolean) {
	const kv = readAncestryKv(env)
	if (!kv) return
	void deferWork('fork-ancestry-store-failed', () =>
		runEdge(
			Effect.gen(function* () {
				yield* outbound(
					'community.fork-listing-ancestry.module.set',
					() =>
						createKvCachifiedCache(kv).set(
							key,
							createCacheEntry(value, { ttl: storedAncestryTtlMs }),
						),
					{ timeout: '30 seconds' },
				)
			}),
		),
	)
}

/**
 * Whether the listing pin is the fork's absorb marker (`origin_commit`) or in
 * its history. Both SHAs live in the listing origin graph — the fork is a new
 * Artifacts repo and never contains the listing pin. Returns true when the pin
 * is the tip or an ancestor, false when the walk completes without it, and
 * null when the graph cannot be read (missing repo, loopback snapshot, or
 * fetch failure). `resolveOriginRepoId` only runs when no answer is cached.
 */
export const listingPinIsAncestorOfForkTip = Effect.fn(
	'community.fork-listing-ancestry.listingPinIsAncestorOfForkTip',
)(function* (input: {
	env: Env
	listingPinnedCommit: string
	forkTip: string
	resolveOriginRepoId: () => Effect.Effect<string | null, unknown>
}) {
	const ancestor = input.listingPinnedCommit.trim()
	const descendant = input.forkTip.trim()
	if (ancestor.length === 0 || descendant.length === 0) return null
	if (ancestor === descendant) return true

	const cacheKey = buildForkAncestryCacheKey({ ancestor, descendant })
	const result = yield* legacy('getOrCreate', () =>
		listingPinAncestryCache.getOrCreate({
			cacheKey,
			create: () =>
				runEdge(
					Effect.gen(function* () {
						const stored = yield* readStoredAncestry(input.env, cacheKey)
						if (stored !== null) return stored
						const repoId = yield* input.resolveOriginRepoId()
						if (!repoId) return null
						const walked = yield* walkOriginRepoAncestry({
							env: input.env,
							repoId,
							ancestor,
							descendant,
						})
						if (walked !== null) storeAncestry(input.env, cacheKey, walked)
						return walked
					}),
				),
		}),
	)
	if (result === null) listingPinAncestryCache.delete(cacheKey)
	return result
})

const walkOriginRepoAncestry = Effect.fn(
	'community.fork-listing-ancestry.walkOriginRepoAncestry',
)(function* (input: {
	env: Env
	repoId: string
	ancestor: string
	descendant: string
}) {
	const repo = yield* legacy('resolveExistingArtifactSourceRepo', () =>
		resolveExistingArtifactSourceRepo(input.env, input.repoId),
	)
	if (!repo) return null
	const info = yield* legacy('info', () => repo.info())
	if (!info?.remote) return null
	if (isSnapshotOnlyArtifactsRemote(input.env, info.remote)) return null

	const token = yield* legacy('createToken', () =>
		repo.createToken('read', 300),
	)
	const remote = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token: token.plaintext,
	})
	const auth = buildArtifactsGitAuth({ token: token.plaintext })
	const { git, http } = yield* legacy('loadIsomorphicGit', () =>
		loadIsomorphicGit(),
	)
	return yield* Effect.gen(function* () {
		return yield* legacy('runArtifactsGitWithRetry', () =>
			runArtifactsGitWithRetry(() =>
				runEdge(
					Effect.gen(function* () {
						const workspace = createEphemeralGitWorkspace()
						yield* outbound(
							'community.fork-listing-ancestry.walkOriginRepoAncestry.init',
							() =>
								git.init({
									fs: workspace.fs,
									dir: workspace.dir,
								}),
							{ timeout: '30 seconds' },
						)
						yield* outbound(
							'community.fork-listing-ancestry.walkOriginRepoAncestry.addRemote',
							() =>
								git.addRemote({
									fs: workspace.fs,
									dir: workspace.dir,
									remote: 'origin',
									url: remote,
								}),
							{ timeout: '30 seconds' },
						)
						yield* outbound(
							'community.fork-listing-ancestry.walkOriginRepoAncestry.fetch',
							() =>
								git.fetch({
									fs: workspace.fs,
									http,
									dir: workspace.dir,
									remote: 'origin',
									ref: input.descendant,
									depth: Number.POSITIVE_INFINITY,
									singleBranch: true,
									tags: false,
									onAuth() {
										return auth
									},
								}),
							{ timeout: '30 seconds' },
						)
						const commits = yield* outbound(
							'community.fork-listing-ancestry.walkOriginRepoAncestry.log',
							() =>
								git.log({
									fs: workspace.fs,
									dir: workspace.dir,
									ref: input.descendant,
									depth: Number.POSITIVE_INFINITY,
								}),
							{ timeout: '30 seconds' },
						)
						return commits.some((commit) => commit.oid === input.ancestor)
					}),
				),
			),
		)
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return null
			}),
		),
	)
})
