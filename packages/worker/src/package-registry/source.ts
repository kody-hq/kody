import {
	toPinnedSourceView,
	toServingSourceView,
	toUnheldSourceView,
} from '#worker/repo/serving-commit.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	getEntitySourceById,
	listEntitySourcesByIds,
	listEntitySourcesWithArtifactPublicationForUser,
} from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	loadPublishedEntityManifest,
	loadPublishedEntitySource,
} from '#worker/repo/published-source.ts'
import { loadPublishedSourceManifestSnapshots } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	createPublishedPackageCacheKey,
	packageArtifactCacheBudget,
	PromiseLruCache,
} from './published-package-cache.ts'
import { stagedTransferPackageBySource } from '#worker/package-runtime/staged-transfer-overlay.ts'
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
const packageManifestCache = new PromiseLruCache<AuthoredPackageJson>()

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
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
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

type PendingPackageSourceRowRequest = {
	sourceId: string
	userId: string
	resolve: (source: EntitySourceRow) => void
	reject: (error: unknown) => void
}

const pendingPackageSourceRowBatches = new WeakMap<
	D1Database,
	Array<PendingPackageSourceRowRequest>
>()

/**
 * Fresh D1 read of the entity-source rows for `sourceIds`, omitting ids that
 * are missing or owned by a different user. Queue subscription discovery
 * (`loadMatchingPackageSubscriptions`) and the publish/refresh topic-map
 * scan (`scanPackageSubscriptionTopicMap`) prefetch every saved package's
 * source with this helper before chunked manifest loads, so one `IN (…)`
 * (chunked by `maxD1BoundParameters`) replaces ceil(N/5) sequential
 * batched lookups from the per-call microtask batcher alone.
 */
export async function loadPackageSourceRowsForUser(input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	sourceIds: ReadonlyArray<string>
}): Promise<Map<string, EntitySourceRow>> {
	const uniqueIds = [...new Set(input.sourceIds)]
	if (uniqueIds.length === 0) return new Map()
	const [singleId] = uniqueIds
	const rows = await runD1WithRetry(async () => {
		if (uniqueIds.length === 1 && singleId) {
			const row = await getEntitySourceById(input.env.APP_DB, singleId)
			return row ? [row] : []
		}
		return await listEntitySourcesByIds(input.env.APP_DB, uniqueIds, {
			includeArtifactPublication: true,
		})
	})
	const byId = new Map<string, EntitySourceRow>()
	for (const row of rows) {
		if (row.user_id === input.userId) byId.set(row.id, row)
	}
	return byId
}

/**
 * Loads the entity-source row for a saved package, rejecting rows owned by a
 * different user. A staged transfer row takes precedence inside its overlay.
 * Otherwise this is a fresh D1 read: publish and rebuild flows depend on
 * observing the current `published_commit`. Invocation hot paths that can
 * tolerate a bounded-staleness row wrap this in the invoke contract cache
 * instead (see `#worker/package-invocations/invoke-contract-cache.ts`).
 *
 * Concurrent calls against the same `APP_DB` in one isolate turn share one
 * batched `IN (…)` read (KODY-7H). A lone lookup still uses
 * {@link getEntitySourceById}.
 */
export async function loadPackageSourceRowForUser(input: {
	env: Env
	userId: string
	sourceId: string
}) {
	const staged = stagedTransferPackageBySource(input.userId, input.sourceId)
	if (staged) return staged.source
	const db = input.env.APP_DB
	return await new Promise<EntitySourceRow>((resolve, reject) => {
		const pending = pendingPackageSourceRowBatches.get(db)
		if (pending) {
			pending.push({
				sourceId: input.sourceId,
				userId: input.userId,
				resolve,
				reject,
			})
			return
		}
		pendingPackageSourceRowBatches.set(db, [
			{
				sourceId: input.sourceId,
				userId: input.userId,
				resolve,
				reject,
			},
		])
		queueMicrotask(() => {
			deferWork('package-source-row-batch-failed', () =>
				flushPackageSourceRowBatch(db),
			)
		})
	})
}

async function flushPackageSourceRowBatch(db: D1Database) {
	const pending = pendingPackageSourceRowBatches.get(db)
	pendingPackageSourceRowBatches.delete(db)
	if (!pending || pending.length === 0) return

	const uniqueIds = [...new Set(pending.map((request) => request.sourceId))]
	const uniqueUserIds = [...new Set(pending.map((request) => request.userId))]
	const [singleUserId] = uniqueUserIds
	const loaded = await (async () =>
		uniqueUserIds.length === 1 && singleUserId
			? await loadPackageSourceRowsForUser({
					env: { APP_DB: db },
					userId: singleUserId,
					sourceIds: uniqueIds,
				})
			: new Map(
					(
						await runD1WithRetry(() =>
							listEntitySourcesByIds(db, uniqueIds, {
								includeArtifactPublication: true,
							}),
						)
					).map((row) => [row.id, row]),
				))().then(
		(rowsById) => ({ ok: true as const, rowsById }),
		(error: unknown) => ({ ok: false as const, error }),
	)
	if (!loaded.ok) {
		for (const request of pending) request.reject(loaded.error)
		return
	}
	const { rowsById } = loaded
	for (const request of pending) {
		const source = rowsById.get(request.sourceId)
		if (!source || source.user_id !== request.userId) {
			request.reject(
				// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
				new Error(`Saved package source "${request.sourceId}" was not found.`),
			)
			continue
		}
		request.resolve(source)
	}
}

function createPackageSourceCacheKey(input: {
	userId: string
	source: EntitySourceRow
}) {
	return createPublishedPackageCacheKey({
		userId: input.userId,
		source: input.source,
	})
}

async function loadPackageSourceUncached(input: {
	env: Env
	baseUrl: string
	userId: string
	source: EntitySourceRow
}): Promise<LoadedPackageSource> {
	void input.baseUrl
	const published = await loadPublishedEntitySource({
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
}

export async function loadPackageSourceFromFiles(input: {
	env: Env
	userId: string
	sourceId: string
	files: Record<string, string>
}): Promise<LoadedPackageSource> {
	const source = await loadPackageSourceRowForUser({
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
}

export async function loadPackageSourceBySourceId(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
}): Promise<LoadedPackageSource> {
	return await loadPackageSourceForView(input, (row) => row)
}

/**
 * {@link loadPackageSourceBySourceId} at the serving commit: what runtime
 * readers (apps, modules, `kody:@` imports) run while a publish still builds.
 * `commit` pins an earlier published commit instead.
 */
export async function loadServingPackageSourceBySourceId(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
	commit?: string | null
}): Promise<LoadedPackageSource> {
	const { commit } = input
	return await loadPackageSourceForView(
		input,
		commit ? (row) => toPinnedSourceView(row, commit) : toServingSourceView,
	)
}

/** Outside a transfer overlay, read the unheld snapshot only if it matches the expected commit. */
export async function loadUnheldPackageSourceBySourceId(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
	expectedCommit: string
}): Promise<LoadedPackageSource> {
	return await loadPackageSourceForView(input, (row) => {
		const source = toUnheldSourceView(row)
		if (
			source.published_commit !== input.expectedCommit ||
			source.held_commit === input.expectedCommit
		) {
			throw new Error('The live package snapshot changed.')
		}
		return source
	})
}

async function loadPackageSourceForView(
	input: {
		env: Env
		baseUrl: string
		userId: string
		sourceId: string
	},
	view: (row: EntitySourceRow) => EntitySourceRow,
): Promise<LoadedPackageSource> {
	const staged = stagedTransferPackageBySource(input.userId, input.sourceId)
	if (staged)
		return finalizeLoadedSource({
			source: staged.source,
			manifest: parsePackageManifest({
				source: staged.source,
				content: getManifestContent({
					source: staged.source,
					files: staged.files,
				}),
			}),
			files: staged.files,
		})
	if (!canResolveRepoBackedPackageSource(input.env)) {
		throw new Error('Saved package source bindings are not available.')
	}
	const source = view(
		await loadPackageSourceRowForUser({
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
		return await loadPackageSourceUncached({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			source,
		})
	}
	return await packageSourceCache.getOrCreate({
		cacheKey,
		create: async () =>
			await loadPackageSourceUncached({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				source,
			}),
	})
}

/**
 * The manifest an app's definitions follow: the published commit, or the
 * serving commit while the published one is held for approval
 * (`toUnheldSourceView`). `commit` pins one published commit instead, for
 * code that inspects that exact commit (such as its capability approval).
 */
export async function loadPackageManifestBySourceId(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
	commit?: string | null
}): Promise<LoadedPackageManifest> {
	if (!canResolveRepoBackedPackageSource(input.env)) {
		throw new Error('Saved package source bindings are not available.')
	}
	const source = await loadPackageSourceRowForUser({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
	})
	const { commit } = input
	return await loadPackageManifestForSource({
		env: input.env,
		userId: input.userId,
		source: commit
			? toPinnedSourceView(source, commit)
			: toUnheldSourceView(source),
	})
}

/**
 * {@link loadPackageManifestBySourceId} for many of one owner's packages, for
 * listing what they declare. The source rows come from one D1 read whatever
 * the number of packages, and the stored manifests not already cached from one
 * KV bulk read per 100 (one at a time for any a bulk read does not answer). A
 * package that fails is a rejected entry beside the others. When the shared
 * source read fails, each package is loaded on its own instead, so the answer
 * is never worse than one load per package.
 */
export async function loadPackageManifestsBySourceIds(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceIds: ReadonlyArray<string>
}): Promise<Map<string, PromiseSettledResult<LoadedPackageManifest>>> {
	const sourceIds = [...new Set(input.sourceIds)]
	const settle = async (
		load: (sourceId: string, index: number) => Promise<LoadedPackageManifest>,
	) => {
		const settled = await Promise.allSettled(sourceIds.map(load))
		return new Map(
			sourceIds.map((sourceId, index) => [sourceId, settled[index]!]),
		)
	}
	const oneByOne = () =>
		settle((sourceId) =>
			loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceId,
			}),
		)
	if (!canResolveRepoBackedPackageSource(input.env)) return await oneByOne()
	const read = await runD1WithRetry(() =>
		listEntitySourcesWithArtifactPublicationForUser(input.env.APP_DB, {
			userId: input.userId,
			ids: sourceIds.filter(
				(sourceId) => !stagedTransferPackageBySource(input.userId, sourceId),
			),
		}),
	).then(
		(sources) => ({ ok: true as const, sources }),
		(error: unknown) => ({ ok: false as const, error }),
	)
	if (!read.ok) {
		reportHandledError('package-manifests-shared-source-read', read.error)
		return await oneByOne()
	}
	const rows = new Map(read.sources.map((row) => [row.id, row]))
	const pending = sourceIds.map((sourceId) => {
		const row =
			stagedTransferPackageBySource(input.userId, sourceId)?.source ??
			rows.get(sourceId)
		if (!row) return null
		const source = toUnheldSourceView(row)
		const cacheKey = createPackageSourceCacheKey({
			userId: input.userId,
			source,
		})
		// Taken now: loading the others can evict it before its turn.
		const cached = cacheKey ? packageManifestCache.get(cacheKey) : null
		return { source, cached }
	})
	const snapshots = await loadPublishedSourceManifestSnapshots({
		env: input.env,
		sources: pending.flatMap((entry) =>
			entry && !entry.cached && entry.source.user_id === input.userId
				? [entry.source]
				: [],
		),
	})
	return await settle(async (sourceId, index) => {
		const entry = pending[index]
		if (!entry) {
			// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
			throw new Error(`Saved package source "${sourceId}" was not found.`)
		}
		const { source, cached } = entry
		if (cached) return Object.freeze({ source, manifest: await cached })
		return await loadPackageManifestForSource({
			env: input.env,
			userId: input.userId,
			source,
			manifestContent: snapshots.get(source.id)?.manifestContent,
		})
	})
}

/** {@link loadPackageManifestBySourceId} at the serving commit. */
export async function loadServingPackageManifestBySourceId(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceId: string
}): Promise<LoadedPackageManifest> {
	if (!canResolveRepoBackedPackageSource(input.env)) {
		throw new Error('Saved package source bindings are not available.')
	}
	const source = await loadPackageSourceRowForUser({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
	})
	return await loadPackageManifestForSource({
		env: input.env,
		userId: input.userId,
		source: toServingSourceView(source),
	})
}

/**
 * Manifest load for a caller that already holds the entity-source row (e.g.
 * the invoke contract check, which resolves the row through its own
 * freshness-bounded cache). Shares the commit-keyed manifest cache with
 * {@link loadPackageManifestBySourceId}, so the KV snapshot is read at most
 * once per published commit per isolate.
 */
export async function loadPackageManifestForSource(input: {
	env: Env
	userId: string
	source: EntitySourceRow
	/** The stored manifest, when the caller already read it for this commit. */
	manifestContent?: string
}): Promise<LoadedPackageManifest> {
	const source = input.source
	const cacheKey = createPackageSourceCacheKey({
		userId: input.userId,
		source,
	})
	const loadManifest = async () => {
		if (input.manifestContent !== undefined) {
			return parsePackageManifest({ source, content: input.manifestContent })
		}
		const published = await loadPublishedEntityManifest({
			env: input.env,
			userId: input.userId,
			sourceId: source.id,
			source,
		})
		return parsePackageManifest({ source, content: published.content })
	}
	const manifest = cacheKey
		? await packageManifestCache.getOrCreate({ cacheKey, create: loadManifest })
		: await loadManifest()
	return Object.freeze({ source, manifest })
}
