import * as Exit from 'effect/Exit'
import * as Request from 'effect/Request'
import * as RequestResolver from 'effect/RequestResolver'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import {
	d1LockRetryBaseDelayMs,
	d1LockRetryMaxAttempts,
	isRetryableD1LockError,
} from '#worker/d1-retry.ts'
import {
	toPinnedSourceView,
	toServingSourceView,
	toUnheldSourceView,
} from '#worker/repo/serving-commit.ts'
import {
	getEntitySourceById,
	listEntitySourcesByIds,
} from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	loadPublishedEntityManifest,
	loadPublishedEntitySource,
} from '#worker/repo/published-source.ts'
import {
	createPublishedPackageCacheKey,
	packageArtifactCacheBudget,
	PromiseLruCache,
} from './published-package-cache.ts'
import { parseAuthoredPackageJson } from './manifest.ts'
import type { AuthoredPackageJson } from './types.ts'

export type LoadedPackageSource = {
	source: EntitySourceRow
	manifest: AuthoredPackageJson
	files: Record<string, string>
	/** KV snapshot `createdAt` when finalize wrote this commit; null on artifact backfill. */
	snapshotCreatedAt?: string | null
}

export type LoadedPackageManifest = {
	source: EntitySourceRow
	manifest: AuthoredPackageJson
}

const packageSourceCache = new PromiseLruCache<LoadedPackageSource>({
	byteBudget: packageArtifactCacheBudget,
})
const packageManifestCache = new PromiseLruCache<LoadedPackageManifest>()

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
	if (value && typeof value === 'object') {
		const objectValue = value as object
		if (seen.has(objectValue)) {
			return value
		}
		seen.add(objectValue)
		for (const child of Object.values(value as Record<string, unknown>)) {
			deepFreeze(child, seen)
		}
		Object.freeze(objectValue)
	}
	return value
}

function freezeFiles(files: Record<string, string>) {
	return Object.freeze({ ...files }) as Record<string, string>
}

function finalizeLoadedSource(input: {
	source: EntitySourceRow
	manifest: AuthoredPackageJson
	files: Record<string, string>
	snapshotCreatedAt?: string | null
}) {
	return Object.freeze({
		source: deepFreeze({ ...input.source }),
		manifest: deepFreeze(structuredClone(input.manifest)),
		files: freezeFiles(input.files),
		snapshotCreatedAt: input.snapshotCreatedAt ?? null,
	}) as LoadedPackageSource
}

function parsePackageManifest(input: {
	source: EntitySourceRow
	content: string
}) {
	return parseAuthoredPackageJson({
		content: input.content,
		manifestPath: input.source.manifest_path,
		mode: 'published',
	})
}

function getManifestContent(input: {
	source: EntitySourceRow
	files: Record<string, string>
}) {
	const manifestContent = input.files[input.source.manifest_path]
	if (!manifestContent) {
		throw new Error(
			`Saved package manifest "${input.source.manifest_path}" was not found in the repo source.`,
		)
	}
	return manifestContent
}

function canResolveRepoBackedPackageSource(env: Env) {
	const anyEnv = env as Env & {
		APP_DB?: unknown
		BUNDLE_ARTIFACTS_KV?: unknown
	}
	return (
		anyEnv.APP_DB != null &&
		typeof anyEnv.APP_DB === 'object' &&
		anyEnv.BUNDLE_ARTIFACTS_KV != null &&
		typeof anyEnv.BUNDLE_ARTIFACTS_KV === 'object'
	)
}

class PackageSourceRowRequest extends Request.Class<
	{
		sourceId: string
		userId: string
	},
	EntitySourceRow,
	unknown
> {}

const retrySourceRowRead = <A>(read: Effect.Effect<A, unknown>) =>
	read.pipe(
		Effect.retry({
			schedule: Schedule.exponential(d1LockRetryBaseDelayMs),
			times: d1LockRetryMaxAttempts - 1,
			while: isRetryableD1LockError,
		}),
	)

const listPackageSourceRows = (
	db: D1Database,
	sourceIds: ReadonlyArray<string>,
) => retrySourceRowRead(listEntitySourcesByIds(db, sourceIds))

// Batch by binding identity. Grouping by the D1 object in Effect would
// structurally hash it, including Workers RPC proxies such as its fetcher.
const packageSourceRowResolvers = new WeakMap<
	D1Database,
	RequestResolver.RequestResolver<PackageSourceRowRequest>
>()

function packageSourceRowResolver(db: D1Database) {
	const existing = packageSourceRowResolvers.get(db)
	if (existing) return existing
	const resolver = RequestResolver.make<PackageSourceRowRequest>((entries) =>
		Effect.gen(function* () {
			const sourceIds = [
				...new Set(entries.map(({ request }) => request.sourceId)),
			]
			const userIds = [...new Set(entries.map(({ request }) => request.userId))]
			const [userId] = userIds
			const lookup =
				userIds.length === 1 && userId
					? loadPackageSourceRowsForUser({
							env: { APP_DB: db },
							userId,
							sourceIds,
						})
					: listPackageSourceRows(db, sourceIds).pipe(
							Effect.map((rows) => new Map(rows.map((row) => [row.id, row]))),
						)
			const result = yield* Effect.exit(lookup)
			for (const entry of entries) {
				if (Exit.isFailure(result)) {
					yield* Request.failCause(entry, result.cause)
					continue
				}
				const { sourceId, userId } = entry.request
				const source = result.value.get(sourceId)
				if (source?.user_id === userId) {
					yield* Request.succeed(entry, source)
				} else {
					yield* Request.fail(
						entry,
						new Error(`Saved package source "${sourceId}" was not found.`),
					)
				}
			}
		}),
	).pipe(
		RequestResolver.setDelayEffect(
			Effect.callback<void>((resume) => {
				queueMicrotask(() => resume(Effect.void))
			}),
		),
	)
	packageSourceRowResolvers.set(db, resolver)
	return resolver
}

/**
 * Fresh D1 read of the entity-source rows for `sourceIds`, omitting ids that
 * are missing or owned by a different user. Queue subscription discovery
 * (`loadMatchingPackageSubscriptions`) and the publish/refresh topic-map
 * scan (`scanPackageSubscriptionTopicMap`) prefetch every saved package's
 * source with this helper before chunked manifest loads, so one `IN (…)`
 * (chunked by `maxD1BoundParameters`) replaces ceil(N/5) sequential
 * batched lookups from the per-call microtask batcher alone.
 */
export const loadPackageSourceRowsForUser = Effect.fn(
	'source.loadPackageSourceRowsForUser',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	sourceIds: ReadonlyArray<string>
}): Effect.fn.Return<Map<string, EntitySourceRow>, unknown> {
	const uniqueIds = [...new Set(input.sourceIds)]
	if (uniqueIds.length === 0) return new Map()
	const [singleId] = uniqueIds
	const rows =
		uniqueIds.length === 1 && singleId
			? yield* retrySourceRowRead(
					getEntitySourceById(input.env.APP_DB, singleId),
				).pipe(Effect.map((row) => (row ? [row] : [])))
			: yield* listPackageSourceRows(input.env.APP_DB, uniqueIds)
	const byId = new Map<string, EntitySourceRow>()
	for (const row of rows) {
		if (row.user_id === input.userId) byId.set(row.id, row)
	}
	return byId
})

/**
 * Loads the entity-source row for a saved package, rejecting rows owned by a
 * different user. Always a fresh D1 read: publish and rebuild flows depend on
 * observing the current `published_commit`. Invocation hot paths that can
 * tolerate a bounded-staleness row wrap this in the invoke contract cache
 * instead (see `#worker/package-invocations/invoke-contract-cache.ts`).
 *
 * Concurrent calls against the same `APP_DB` in one isolate turn share one
 * batched `IN (…)` read (KODY-7H). A lone lookup still uses
 * {@link getEntitySourceById}.
 */
export const loadPackageSourceRowForUser = Effect.fn(
	'source.loadPackageSourceRowForUser',
)(function* (input: { env: Env; userId: string; sourceId: string }) {
	return yield* Effect.request(
		new PackageSourceRowRequest({
			sourceId: input.sourceId,
			userId: input.userId,
		}),
		packageSourceRowResolver(input.env.APP_DB),
	)
})

function createPackageSourceCacheKey(input: {
	userId: string
	source: EntitySourceRow
}) {
	return createPublishedPackageCacheKey({
		userId: input.userId,
		source: input.source,
	})
}

const loadPackageSourceUncached = Effect.fn('source.loadPackageSourceUncached')(
	function* (input: {
		env: Env
		baseUrl: string
		userId: string
		source: EntitySourceRow
	}): Effect.fn.Return<LoadedPackageSource, unknown> {
		void input.baseUrl
		const published = yield* loadPublishedEntitySource({
			env: input.env,
			userId: input.userId,
			sourceId: input.source.id,
			source: input.source,
		})
		return finalizeLoadedSource({
			source: input.source,
			manifest: parsePackageManifest({
				source: input.source,
				content: getManifestContent({
					source: input.source,
					files: published.files,
				}),
			}),
			files: published.files,
			snapshotCreatedAt: published.snapshotCreatedAt,
		})
	},
)

export const loadPackageSourceFromFiles = Effect.fn(
	'source.loadPackageSourceFromFiles',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	files: Record<string, string>
}): Effect.fn.Return<LoadedPackageSource, unknown> {
	const source = yield* loadPackageSourceRowForUser({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
	})
	return finalizeLoadedSource({
		source,
		manifest: parsePackageManifest({
			source,
			content: getManifestContent({
				source,
				files: input.files,
			}),
		}),
		files: input.files,
	})
})

export const loadPackageSourceBySourceId = Effect.fn(
	'source.loadPackageSourceBySourceId',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
}): Effect.fn.Return<LoadedPackageSource, unknown> {
	return yield* loadPackageSourceForView(input, (row) => row)
})

/**
 * {@link loadPackageSourceBySourceId} at the serving commit: what runtime
 * readers (apps, modules, `kody:@` imports) run while a publish still builds.
 * `commit` pins an earlier published commit instead.
 */
export const loadServingPackageSourceBySourceId = Effect.fn(
	'source.loadServingPackageSourceBySourceId',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
	commit?: string | null
}): Effect.fn.Return<LoadedPackageSource, unknown> {
	const { commit } = input
	return yield* loadPackageSourceForView(
		input,
		commit ? (row) => toPinnedSourceView(row, commit) : toServingSourceView,
	)
})

const loadPackageSourceForView = Effect.fn('source.loadPackageSourceForView')(
	function* (
		input: {
			env: Env
			baseUrl: string
			userId: string
			sourceId: string
		},
		view: (row: EntitySourceRow) => EntitySourceRow,
	): Effect.fn.Return<LoadedPackageSource, unknown> {
		if (!canResolveRepoBackedPackageSource(input.env)) {
			return yield* Effect.fail(
				new Error('Saved package source bindings are not available.'),
			)
		}
		const source = view(
			yield* loadPackageSourceRowForUser({
				env: input.env,
				userId: input.userId,
				sourceId: input.sourceId,
			}),
		)
		const cacheKey = createPackageSourceCacheKey({
			userId: input.userId,
			source,
		})
		if (!cacheKey) {
			return yield* loadPackageSourceUncached({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				source,
			})
		}
		return yield* packageSourceCache.getOrCreate({
			cacheKey,
			create: () =>
				Effect.gen(function* () {
					return yield* loadPackageSourceUncached({
						env: input.env,
						baseUrl: input.baseUrl,
						userId: input.userId,
						source,
					})
				}),
		})
	},
)

/**
 * The manifest an app's definitions follow: the published commit, or the
 * serving commit while the published one is held for approval
 * (`toUnheldSourceView`). `commit` pins one published commit instead, for
 * code that inspects that exact commit (such as its capability approval).
 */
export const loadPackageManifestBySourceId = Effect.fn(
	'source.loadPackageManifestBySourceId',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
	commit?: string | null
}): Effect.fn.Return<LoadedPackageManifest, unknown> {
	if (!canResolveRepoBackedPackageSource(input.env)) {
		return yield* Effect.fail(
			new Error('Saved package source bindings are not available.'),
		)
	}
	const source = yield* loadPackageSourceRowForUser({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
	})
	const { commit } = input
	return yield* loadPackageManifestForSource({
		env: input.env,
		userId: input.userId,
		source: commit
			? toPinnedSourceView(source, commit)
			: toUnheldSourceView(source),
	})
})

/** {@link loadPackageManifestBySourceId} at the serving commit. */
export const loadServingPackageManifestBySourceId = Effect.fn(
	'source.loadServingPackageManifestBySourceId',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
}): Effect.fn.Return<LoadedPackageManifest, unknown> {
	if (!canResolveRepoBackedPackageSource(input.env)) {
		return yield* Effect.fail(
			new Error('Saved package source bindings are not available.'),
		)
	}
	const source = yield* loadPackageSourceRowForUser({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
	})
	return yield* loadPackageManifestForSource({
		env: input.env,
		userId: input.userId,
		source: toServingSourceView(source),
	})
})

/**
 * Manifest load for a caller that already holds the entity-source row (e.g.
 * the invoke contract check, which resolves the row through its own
 * freshness-bounded cache). Shares the commit-keyed manifest cache with
 * {@link loadPackageManifestBySourceId}, so the KV snapshot is read at most
 * once per published commit per isolate.
 */
export const loadPackageManifestForSource = Effect.fn(
	'source.loadPackageManifestForSource',
)(function* (input: {
	env: Env
	userId: string
	source: EntitySourceRow
}): Effect.fn.Return<LoadedPackageManifest, unknown> {
	const source = input.source
	const cacheKey = createPackageSourceCacheKey({
		userId: input.userId,
		source,
	})
	if (!cacheKey) {
		const published = yield* loadPublishedEntityManifest({
			env: input.env,
			userId: input.userId,
			sourceId: source.id,
			source,
		})
		return Object.freeze({
			source,
			manifest: parsePackageManifest({
				source,
				content: published.content,
			}),
		}) as LoadedPackageManifest
	}
	return yield* packageManifestCache.getOrCreate({
		cacheKey,
		create: () =>
			Effect.gen(function* () {
				const published = yield* loadPublishedEntityManifest({
					env: input.env,
					userId: input.userId,
					sourceId: source.id,
					source,
				})
				return Object.freeze({
					source,
					manifest: parsePackageManifest({
						source,
						content: published.content,
					}),
				}) as LoadedPackageManifest
			}),
	})
})
