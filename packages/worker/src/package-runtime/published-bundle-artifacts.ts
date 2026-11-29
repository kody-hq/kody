import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	deleteLinkedArtifactGroups,
	linkedArtifactSourceKvPrefix,
} from './linked-artifact-store.ts'
import {
	isPublishedArtifactRefusedByLoadSites,
	isUnrepairablePreBindingArtifact,
} from './pre-binding-artifact-repair.ts'
import type {
	AuthoredPackageJson,
	SavedPackageRecord,
} from '#worker/package-registry/types.ts'
import {
	type BundleArtifactDependency,
	type BundleArtifactKind,
	type PublishedBundleArtifact,
	type PublishedSourceSnapshot,
	buildPublishedBundleArtifactKvKey,
	deletePublishedBundleArtifact,
	hasPublishedRuntimeArtifacts,
	isDirectBundleDependency,
	readPublishedBundleArtifact,
	readPublishedSourceSnapshot,
	writePublishedBundleArtifact,
} from './published-runtime-artifacts.ts'
import {
	deletePublishedBundleArtifactRowsBySourceId,
	getPublishedBundleArtifactByIdentity,
	listPublishedBundleArtifactsByIdentities,
	listPublishedBundleArtifactsBySourceId,
	publishedBundleArtifactIdentityKey,
	type PublishedBundleArtifactIdentity,
	type PublishedBundleArtifactRecord,
	updatePublishedBundleArtifactRow,
} from '#worker/repo/published-bundle-artifacts-repo.ts'
import { listEntitySourcesByIds } from '#worker/repo/entity-sources.ts'
import {
	advanceServingCommit,
	type ServingAdvanceActor,
} from '#worker/package-capabilities/serving-commit-advance.ts'
import { normalizeRepoWorkspacePath } from '#worker/repo/manifest.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	collectPublishedPackageArtifactTargets,
	type PublishedPackageArtifactBuildTarget,
} from './package-artifact-targets.ts'
import type { ModuleImportNodesCache } from './import-specifiers.ts'
import { publishedPackageArtifactTargetInputsChanged } from './published-bundle-artifact-inputs.ts'
import {
	matchesPublishedBundleArtifactIdentity,
	normalizeArtifactName,
	normalizeEntryPoint,
	preparePublishedBundleArtifactPersist,
	type PreparedPublishedBundleArtifactPersist,
	type PublishedPackageArtifactBuilders,
	buildPublishedPackageArtifactTargetBundle,
	bundleArtifactSha256,
	toDbRowInput,
	toPersistPublishedPackageArtifactInput,
	upsertPreparedPublishedBundleArtifactRows,
	writePreparedPublishedBundleArtifact,
} from './published-bundle-artifact-persist.ts'

export type LoadedPublishedBundleArtifact = {
	row: PublishedBundleArtifactRecord
	artifact: PublishedBundleArtifact | null
}

/**
 * Cap concurrent rebuilds and KV hydrations so a many-export package cannot
 * stack isolate heap. Two at a time cuts typical 4-target publishes roughly in
 * half without reopening the session-DO memory failure in kody-hq/kody#987.
 */
const publishedPackageArtifactRebuildConcurrency = 2

export function publishedBundleLoadIdentityKey(input: {
	sourceId: string
	kind: BundleArtifactKind
	artifactName?: string | null
	entryPoint: string
}) {
	return publishedBundleArtifactIdentityKey({
		sourceId: input.sourceId,
		artifactKind: input.kind,
		artifactName: normalizeArtifactName(input.artifactName),
		entryPoint: normalizeEntryPoint(input.entryPoint),
	})
}

const hydratePublishedBundleArtifactRow = Effect.fnUntraced(function* (input: {
	env: Env
	row: PublishedBundleArtifactRecord
	kind: BundleArtifactKind
	artifactName: string | null
	entryPoint: string
	commit?: string | null
}): Effect.fn.Return<LoadedPublishedBundleArtifact, unknown> {
	// The identity row tracks the newest saved build. A runtime reader pinned
	// to an older serving commit reads that commit's payload instead: payloads
	// are commit-keyed and outlive the row moving on.
	const row =
		input.commit != null && input.commit !== input.row.publishedCommit
			? {
					...input.row,
					publishedCommit: input.commit,
					kvKey: buildPublishedBundleArtifactKvKey({
						sourceId: input.row.sourceId,
						publishedCommit: input.commit,
						kind: input.kind,
						artifactName: input.artifactName,
						entryPoint: input.entryPoint,
					}),
				}
			: input.row
	const artifact = yield* readPublishedBundleArtifact({
		env: input.env,
		kvKey: row.kvKey,
	})
	if (!artifact) {
		return {
			row: row,
			artifact: null,
		}
	}
	if (
		!matchesPublishedBundleArtifactIdentity({
			artifact,
			sourceId: row.sourceId,
			publishedCommit: row.publishedCommit,
			kind: input.kind,
			artifactName: input.artifactName,
			entryPoint: input.entryPoint,
		})
	) {
		return {
			row: row,
			artifact: null,
		}
	}
	return {
		row: row,
		artifact,
	}
})

export const loadPublishedBundleArtifactByIdentity = Effect.fn(
	'published-bundle-artifacts.loadPublishedBundleArtifactByIdentity',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	kind: BundleArtifactKind
	artifactName?: string | null
	entryPoint: string
	/**
	 * Load this commit's payload (runtime readers pass the serving commit)
	 * even when the identity row already names a newer build.
	 */
	commit?: string | null
}): Effect.fn.Return<LoadedPublishedBundleArtifact | null, unknown> {
	const artifactName = normalizeArtifactName(input.artifactName)
	const entryPoint = normalizeEntryPoint(input.entryPoint)
	const row = yield* legacy('getPublishedBundleArtifactByIdentity', () =>
		getPublishedBundleArtifactByIdentity(input.env.APP_DB, {
			userId: input.userId,
			sourceId: input.sourceId,
			artifactKind: input.kind,
			artifactName,
			entryPoint,
		}),
	)
	if (!row) return null
	return yield* hydratePublishedBundleArtifactRow({
		env: input.env,
		row,
		kind: input.kind,
		artifactName,
		entryPoint,
		commit: input.commit,
	})
})

/**
 * Batch form of {@link loadPublishedBundleArtifactByIdentity}: one D1 identity
 * SELECT (chunked only at the D1 bind cap), then parallel KV hydrations.
 * Keys use {@link publishedBundleLoadIdentityKey}.
 */
export const loadPublishedBundleArtifactsByIdentities = Effect.fn(
	'published-bundle-artifacts.loadPublishedBundleArtifactsByIdentities',
)(function* (input: {
	env: Env
	userId: string
	identities: ReadonlyArray<{
		sourceId: string
		kind: BundleArtifactKind
		artifactName?: string | null
		entryPoint: string
		/** See {@link loadPublishedBundleArtifactByIdentity}. */
		commit?: string | null
	}>
}): Effect.fn.Return<
	Map<string, LoadedPublishedBundleArtifact | null>,
	unknown
> {
	const normalized = new Map<
		string,
		{
			identity: PublishedBundleArtifactIdentity
			kind: BundleArtifactKind
			artifactName: string | null
			entryPoint: string
			commit: string | null
		}
	>()
	for (const identity of input.identities) {
		const artifactName = normalizeArtifactName(identity.artifactName)
		const entryPoint = normalizeEntryPoint(identity.entryPoint)
		const key = publishedBundleArtifactIdentityKey({
			sourceId: identity.sourceId,
			artifactKind: identity.kind,
			artifactName,
			entryPoint,
		})
		if (!normalized.has(key)) {
			normalized.set(key, {
				identity: {
					sourceId: identity.sourceId,
					artifactKind: identity.kind,
					artifactName,
					entryPoint,
				},
				kind: identity.kind,
				artifactName,
				entryPoint,
				commit: identity.commit ?? null,
			})
		}
	}
	const loaded = new Map<string, LoadedPublishedBundleArtifact | null>()
	if (normalized.size === 0) return loaded

	const rowsByKey = yield* legacy(
		'listPublishedBundleArtifactsByIdentities',
		() =>
			listPublishedBundleArtifactsByIdentities(input.env.APP_DB, {
				userId: input.userId,
				identities: [...normalized.values()].map((entry) => entry.identity),
			}),
	)
	yield* Effect.forEach(
		[...normalized.entries()],
		Effect.fnUntraced(function* ([key, entry]) {
			const row = rowsByKey.get(key) ?? null
			if (!row) {
				loaded.set(key, null)
				return
			}
			loaded.set(
				key,
				yield* hydratePublishedBundleArtifactRow({
					env: input.env,
					row,
					kind: entry.kind,
					artifactName: entry.artifactName,
					entryPoint: entry.entryPoint,
					commit: entry.commit,
				}),
			)
		}),
		{ concurrency: publishedPackageArtifactRebuildConcurrency, discard: true },
	)
	return loaded
})

/**
 * True when a loaded identity artifact may keep serving for the source tip.
 * Rejects a prior-commit leftover while `published_commit` has already
 * advanced (publish rebuild still in flight). Jobs already enforced this;
 * apps must too so run records naming the new tip do not serve old modules.
 */
export function isPublishedBundleArtifactCurrentForCommit(input: {
	artifact: Pick<PublishedBundleArtifact, 'publishedCommit'> | null | undefined
	rowPublishedCommit?: string | null
	currentPublishedCommit: string | null | undefined
}) {
	return (
		input.currentPublishedCommit != null &&
		input.artifact?.publishedCommit === input.currentPublishedCommit &&
		(input.rowPublishedCommit == null ||
			input.rowPublishedCommit === input.currentPublishedCommit)
	)
}

/**
 * Batch-load identity rows + KV payloads for every rebuild target. Multi-target
 * rebuild pre-checks should call this once and pass each result as `preloaded`
 * so D1 does not repeat the per-identity SELECT (Sentry KODY-B2).
 */
export const loadPublishedBundleArtifactsForPackageTargets = Effect.fn(
	'published-bundle-artifacts.loadPublishedBundleArtifactsForPackageTargets',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
}): Effect.fn.Return<
	Map<string, LoadedPublishedBundleArtifact | null>,
	unknown
> {
	return yield* loadPublishedBundleArtifactsByIdentities({
		env: input.env,
		userId: input.userId,
		identities: input.targets.map((target) => ({
			sourceId: input.sourceId,
			kind: target.kind,
			artifactName: target.artifactName,
			entryPoint: target.entryPoint,
		})),
	})
})

export function publishedBundleArtifactForPackageTarget(input: {
	sourceId: string
	target: PublishedPackageArtifactBuildTarget
	loadedByIdentity: ReadonlyMap<string, LoadedPublishedBundleArtifact | null>
}): LoadedPublishedBundleArtifact | null {
	return (
		input.loadedByIdentity.get(
			publishedBundleLoadIdentityKey({
				sourceId: input.sourceId,
				kind: input.target.kind,
				artifactName: input.target.artifactName,
				entryPoint: input.target.entryPoint,
			}),
		) ?? null
	)
}

const resolvePublishedBundleArtifactForTarget = Effect.fnUntraced(
	function* (input: {
		env: Env
		userId: string
		sourceId: string
		target: PublishedPackageArtifactBuildTarget
		/**
		 * When the property is present (including `null`), skip the identity load.
		 */
		preloaded?: LoadedPublishedBundleArtifact | null
		preloadedProvided: boolean
	}): Effect.fn.Return<LoadedPublishedBundleArtifact | null, unknown> {
		if (input.preloadedProvided) {
			return input.preloaded ?? null
		}
		return yield* loadPublishedBundleArtifactByIdentity({
			env: input.env,
			userId: input.userId,
			sourceId: input.sourceId,
			kind: input.target.kind,
			artifactName: input.target.artifactName,
			entryPoint: input.target.entryPoint,
		})
	},
)

/**
 * True when a published bundle artifact already exists for this target
 * identity at `publishedCommit` (row + KV payload) and the artifact is not
 * older than the snapshot's `invalidateArtifactsBefore` cutoff. Used to
 * skip rebuild work that would only rewrite the same commit's artifact,
 * while still repairing leftovers after a mismatched already_published
 * snapshot rewrite.
 */
export const isPublishedPackageArtifactBuiltForCommit = Effect.fn(
	'published-bundle-artifacts.isPublishedPackageArtifactBuiltForCommit',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	publishedCommit: string
	target: PublishedPackageArtifactBuildTarget
	snapshotCache?: PublishedPackageArtifactReuseSnapshotCache
	/**
	 * Snapshot already loaded for this rebuild's `publishedCommit`.
	 * `null` means that load found none. Omit to read it here.
	 */
	publishedSnapshot?: PublishedSourceSnapshot | null
	/**
	 * When present (including `null`), skips the identity D1/KV load.
	 * Prefer {@link loadPublishedBundleArtifactsForPackageTargets} for
	 * multi-target rebuilds.
	 */
	preloaded?: LoadedPublishedBundleArtifact | null
}) {
	if (!hasPublishedRuntimeArtifacts(input.env)) return false
	const loaded = yield* resolvePublishedBundleArtifactForTarget({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
		target: input.target,
		preloaded: input.preloaded,
		preloadedProvided: 'preloaded' in input,
	})
	if (!loaded?.artifact) return false
	if (
		loaded.row.publishedCommit !== input.publishedCommit ||
		loaded.artifact.publishedCommit !== input.publishedCommit
	) {
		return false
	}
	const snapshot = yield* currentPublishedSnapshot(input)
	const cutoff = snapshot?.invalidateArtifactsBefore
	if (
		cutoff &&
		!publishedArtifactCreatedAtIsAtLeast(loaded.artifact.createdAt, cutoff)
	) {
		return false
	}
	// A row + KV payload at this commit is not enough: a bundle the load
	// sites refuse (built before lexical package identity and inlining other
	// packages) is a gap. Local execute has no source fallback and reports it
	// as a missing importable artifact, so publish repair must rebuild it.
	if (
		yield* isPublishedArtifactRefusedByLoadSites({
			artifact: loaded.artifact,
			sourceFiles: snapshot?.files ?? null,
		})
	) {
		return false
	}
	return true
})

export type PublishedPackageArtifactReuseSnapshotCache = Map<
	string,
	Effect.Effect<PublishedSourceSnapshot | null, unknown>
>

export type PublishedPackageArtifactDependencySourceCache = Map<
	string,
	Effect.Effect<{
		id: string
		user_id: string
		published_commit: string | null
	} | null>
>

const readPublishedSourceSnapshotCached = Effect.fnUntraced(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
	snapshotCache?: PublishedPackageArtifactReuseSnapshotCache
}) {
	const cache = input.snapshotCache
	const read = readPublishedSourceSnapshot({
		env: input.env,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	})
	if (!cache) return yield* read
	const cached = cache.get(input.publishedCommit)
	if (cached) return yield* cached
	const pending = yield* Effect.cached(read)
	cache.set(input.publishedCommit, pending)
	return yield* pending
})

/**
 * `publishedSnapshot` is the snapshot loaded for this rebuild. Callers pass
 * that same value to every target. A later rebuild loads again.
 */
const currentPublishedSnapshot = Effect.fnUntraced(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
	snapshotCache?: PublishedPackageArtifactReuseSnapshotCache
	publishedSnapshot?: PublishedSourceSnapshot | null
}) {
	if (input.publishedSnapshot !== undefined) {
		if (
			input.publishedSnapshot &&
			(input.publishedSnapshot.sourceId !== input.sourceId ||
				input.publishedSnapshot.publishedCommit !== input.publishedCommit)
		) {
			return yield* Effect.fail(
				new Error(
					`Published snapshot for source "${input.publishedSnapshot.sourceId}" at commit "${input.publishedSnapshot.publishedCommit}" does not match rebuild source "${input.sourceId}" at commit "${input.publishedCommit}".`,
				),
			)
		}
		return input.publishedSnapshot
	}
	return yield* readPublishedSourceSnapshotCached({
		env: input.env,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		snapshotCache: input.snapshotCache,
	})
})

/**
 * Copy a prior-commit artifact onto `publishedCommit` when the target's
 * bundler inputs are unchanged and captured `kody:@` dependency commits
 * still match those sources' current `published_commit`. Artifacts are
 * keyed by commit, so reuse writes the same modules under the new commit
 * key and retargets the identity row. Returns false (rebuild) when prior
 * artifacts or snapshots are missing, inputs changed, bundled dependency
 * snapshots are stale, or the copy fails.
 */
export const reusePublishedPackageArtifactIfUnchanged = Effect.fn(
	'published-bundle-artifacts.reusePublishedPackageArtifactIfUnchanged',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	publishedCommit: string
	target: PublishedPackageArtifactBuildTarget
	snapshotCache?: PublishedPackageArtifactReuseSnapshotCache
	dependencySourceCache?: PublishedPackageArtifactDependencySourceCache
	/** Share across a rebuild's targets so each source is parsed once. */
	importNodesCache?: ModuleImportNodesCache
	/**
	 * Snapshot already loaded for this rebuild's `publishedCommit`.
	 * `null` means that load found none. Omit to read it here.
	 * Prior-commit snapshots still go through `snapshotCache`.
	 */
	publishedSnapshot?: PublishedSourceSnapshot | null
	/**
	 * When present (including `null`), skips the identity D1/KV load.
	 * Prefer {@link loadPublishedBundleArtifactsForPackageTargets} for
	 * multi-target rebuilds.
	 */
	preloaded?: LoadedPublishedBundleArtifact | null
}) {
	if (!hasPublishedRuntimeArtifacts(input.env)) return false
	const loaded = yield* resolvePublishedBundleArtifactForTarget({
		env: input.env,
		userId: input.userId,
		sourceId: input.sourceId,
		target: input.target,
		preloaded: input.preloaded,
		preloadedProvided: 'preloaded' in input,
	})
	if (!loaded?.artifact) return false
	if (
		loaded.row.publishedCommit === input.publishedCommit ||
		loaded.artifact.publishedCommit === input.publishedCommit
	) {
		return false
	}
	const priorCommit = loaded.artifact.publishedCommit
	if (loaded.row.publishedCommit !== priorCommit) {
		return false
	}
	// Never carry a bundle the current builder would not produce onto the new
	// commit. A pre-binding bundle that inlines other packages cannot be bound
	// in place, so copying it forward would keep the gap at every later
	// commit. Rebuild it from source instead.
	if (yield* isUnrepairablePreBindingArtifact(loaded.artifact)) {
		return false
	}
	const [previousSnapshot, nextSnapshot] = yield* Effect.all(
		[
			readPublishedSourceSnapshotCached({
				env: input.env,
				sourceId: input.sourceId,
				publishedCommit: priorCommit,
				snapshotCache: input.snapshotCache,
			}),
			currentPublishedSnapshot(input),
		],
		{ concurrency: 'unbounded' },
	)
	if (!previousSnapshot?.files || !nextSnapshot?.files) return false
	if (
		yield* publishedPackageArtifactTargetInputsChanged({
			entryPoint: input.target.entryPoint,
			previousFiles: previousSnapshot.files,
			nextFiles: nextSnapshot.files,
			...(input.importNodesCache
				? { importNodesCache: input.importNodesCache }
				: {}),
		})
	) {
		return false
	}
	if (
		!(yield* publishedPackageArtifactDependenciesMatchCurrent({
			env: input.env,
			userId: input.userId,
			dependencies: loaded.artifact.dependencies,
			dependencySourceCache: input.dependencySourceCache,
		}))
	) {
		return false
	}
	const artifactName = normalizeArtifactName(input.target.artifactName)
	const entryPoint = normalizeEntryPoint(input.target.entryPoint)
	const kvKey = buildPublishedBundleArtifactKvKey({
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		kind: input.target.kind,
		artifactName,
		entryPoint,
	})
	const artifact: PublishedBundleArtifact = {
		...loaded.artifact,
		publishedCommit: input.publishedCommit,
		createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
	}
	const rowInput = toDbRowInput({
		userId: input.userId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		kind: input.target.kind,
		artifactName,
		entryPoint,
		kvKey,
		dependencies: loaded.artifact.dependencies,
		// Same modules as the earlier commit's artifact, so same build origin.
		builtIn: loaded.row.builtIn
			? {
					origin: loaded.row.builtIn,
					contextName: loaded.row.builtContextName,
				}
			: null,
		bundleSha256: yield* bundleArtifactSha256(artifact),
	})
	return yield* Effect.gen(function* () {
		yield* writePublishedBundleArtifact({
			env: input.env,
			artifact,
			kvKey,
		})
		const updated = yield* legacy('updatePublishedBundleArtifactRow', () =>
			updatePublishedBundleArtifactRow(input.env.APP_DB, {
				id: loaded.row.id,
				...rowInput,
			}),
		)
		if (!updated) {
			return yield* Effect.fail(
				new Error('Published bundle artifact identity row was not updated.'),
			)
		}
		return true
	}).pipe(
		Effect.catchCause(() =>
			deletePublishedBundleArtifact({
				env: input.env,
				kvKey,
			}).pipe(
				// Best effort; fall back to a real rebuild for this target.
				Effect.catchCause(() => Effect.void),
				Effect.as(false),
			),
		),
	)
})

/**
 * Read-only twin of {@link reusePublishedPackageArtifactIfUnchanged} for a
 * tree that is not published yet (`packageCheck`): the targets whose current
 * artifact the publish rebuild would copy instead of building, because their
 * bundler inputs in `files` match the snapshot that artifact was built from
 * and its bundled `kody:@` dependencies are still current. `files` are keyed
 * from the package root. Writes nothing.
 */
export const publishedPackageArtifactTargetsReusableForFiles = Effect.fn(
	'published-bundle-artifacts.publishedPackageArtifactTargetsReusableForFiles',
)(function* (input: {
	env: Env
	userId: string
	source: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
	targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
	files: Record<string, string>
}): Effect.fn.Return<Set<PublishedPackageArtifactBuildTarget>, unknown> {
	const reusable = new Set<PublishedPackageArtifactBuildTarget>()
	if (!hasPublishedRuntimeArtifacts(input.env) || input.targets.length === 0) {
		return reusable
	}
	const loadedByIdentity = yield* loadPublishedBundleArtifactsForPackageTargets(
		{
			env: input.env,
			userId: input.userId,
			sourceId: input.source.id,
			targets: input.targets,
		},
	)
	const snapshotCache: PublishedPackageArtifactReuseSnapshotCache = new Map()
	const dependencySourceCache: PublishedPackageArtifactDependencySourceCache =
		new Map()
	// Most files are identical in both snapshots and shared across targets, so
	// parse each source once for the whole scan, not twice per target.
	const importNodesCache: ModuleImportNodesCache = new Map()
	for (const target of input.targets) {
		const loaded = publishedBundleArtifactForPackageTarget({
			sourceId: input.source.id,
			target,
			loadedByIdentity,
		})
		if (!loaded?.artifact) continue
		const priorCommit = loaded.artifact.publishedCommit
		if (loaded.row.publishedCommit !== priorCommit) continue
		if (yield* isUnrepairablePreBindingArtifact(loaded.artifact)) continue
		const previousSnapshot = yield* readPublishedSourceSnapshotCached({
			env: input.env,
			sourceId: input.source.id,
			publishedCommit: priorCommit,
			snapshotCache,
		})
		if (!previousSnapshot?.files) continue
		const previousFiles = packageRootFiles(input.source, previousSnapshot.files)
		if (
			yield* publishedPackageArtifactTargetInputsChanged({
				entryPoint: target.entryPoint,
				previousFiles,
				nextFiles: input.files,
				importNodesCache,
			})
		) {
			continue
		}
		if (
			!(yield* publishedPackageArtifactDependenciesMatchCurrent({
				env: input.env,
				userId: input.userId,
				dependencies: loaded.artifact.dependencies,
				dependencySourceCache,
			}))
		) {
			continue
		}
		reusable.add(target)
	}
	return reusable
})

/** Snapshot files (keyed from the repo root) re-keyed from the package root. */
function packageRootFiles(
	source: Pick<EntitySourceRow, 'manifest_path' | 'source_root'>,
	files: Record<string, string>,
) {
	const root = normalizeRepoWorkspacePath(source.source_root).replace(
		/\/+$/,
		'',
	)
	if (!root || root === '.') return files
	const prefix = `${root}/`
	// Older snapshots were keyed from the source root already.
	if (typeof files[source.manifest_path] !== 'string') return files
	const rekeyed: Record<string, string> = {}
	for (const [path, content] of Object.entries(files)) {
		const normalized = normalizeRepoWorkspacePath(path)
		if (normalized.startsWith(prefix)) {
			rekeyed[normalized.slice(prefix.length)] = content
		}
	}
	return rekeyed
}

const publishedPackageArtifactDependenciesMatchCurrent = Effect.fnUntraced(
	function* (input: {
		env: Env
		userId: string
		dependencies: ReadonlyArray<BundleArtifactDependency>
		dependencySourceCache?: PublishedPackageArtifactDependencySourceCache
	}) {
		const directDependencies: Array<BundleArtifactDependency> = []
		for (const dependency of input.dependencies) {
			if (!isDirectBundleDependency(dependency)) continue
			if (!dependency.publishedCommit) return false
			directDependencies.push(dependency)
		}
		if (directDependencies.length === 0) return true

		const uniqueIds = [
			...new Set(directDependencies.map((dependency) => dependency.sourceId)),
		]
		const byId = new Map<
			string,
			{
				id: string
				user_id: string
				published_commit: string | null
			}
		>()
		const missingIds: Array<string> = []
		for (const sourceId of uniqueIds) {
			const cached = input.dependencySourceCache?.get(sourceId)
			if (cached) {
				const source = yield* cached
				if (source) byId.set(sourceId, source)
				continue
			}
			missingIds.push(sourceId)
		}
		if (missingIds.length > 0) {
			const loaded = yield* legacy('listEntitySourcesByIds', () =>
				listEntitySourcesByIds(input.env.APP_DB, missingIds),
			)
			for (const source of loaded) {
				byId.set(source.id, source)
				input.dependencySourceCache?.set(
					source.id,
					Effect.succeed({
						id: source.id,
						user_id: source.user_id,
						published_commit: source.published_commit,
					}),
				)
			}
			for (const sourceId of missingIds) {
				if (byId.has(sourceId)) continue
				input.dependencySourceCache?.set(sourceId, Effect.succeed(null))
			}
		}

		for (const dependency of directDependencies) {
			const source = byId.get(dependency.sourceId)
			if (!source?.published_commit) return false
			// Deps must belong to the publishing owner (same as
			// getEntitySourceByIdForUser).
			if (source.user_id !== input.userId) return false
			if (source.published_commit !== dependency.publishedCommit) return false
		}
		return true
	},
)

function publishedArtifactCreatedAtIsAtLeast(
	createdAt: string | undefined,
	cutoff: string,
) {
	return typeof createdAt === 'string' && createdAt >= cutoff
}

export const rebuildPublishedPackageArtifacts = Effect.fn(
	'published-bundle-artifacts.rebuildPublishedPackageArtifacts',
)(function* (
	input: {
		env: Env
		userId: string
		source: EntitySourceRow
		savedPackage: SavedPackageRecord
		manifest: AuthoredPackageJson
		/** Who published; the jobs this commit adds are enabled as them. */
		actor?: ServingAdvanceActor
	} & PublishedPackageArtifactBuilders,
) {
	const publishedCommit = input.source.published_commit
	const snapshotCache: PublishedPackageArtifactReuseSnapshotCache = new Map()
	const dependencySourceCache: PublishedPackageArtifactDependencySourceCache =
		new Map()
	const importNodesCache: ModuleImportNodesCache = new Map()
	const targets = collectPublishedPackageArtifactTargets(input.manifest)
	const loadedByIdentity =
		publishedCommit && hasPublishedRuntimeArtifacts(input.env)
			? yield* loadPublishedBundleArtifactsForPackageTargets({
					env: input.env,
					userId: input.userId,
					sourceId: input.source.id,
					targets,
				})
			: null
	const targetsNeedingPersist: Array<PublishedPackageArtifactBuildTarget> = []
	yield* Effect.forEach(
		targets,
		Effect.fnUntraced(function* (target) {
			if (publishedCommit && loadedByIdentity) {
				const preloaded = publishedBundleArtifactForPackageTarget({
					sourceId: input.source.id,
					target,
					loadedByIdentity,
				})
				const alreadyBuilt = yield* isPublishedPackageArtifactBuiltForCommit({
					env: input.env,
					userId: input.userId,
					sourceId: input.source.id,
					publishedCommit,
					target,
					snapshotCache,
					preloaded,
				})
				if (alreadyBuilt) return
				const reused = yield* reusePublishedPackageArtifactIfUnchanged({
					env: input.env,
					userId: input.userId,
					sourceId: input.source.id,
					publishedCommit,
					target,
					snapshotCache,
					dependencySourceCache,
					importNodesCache,
					preloaded,
				})
				if (reused) return
			}
			targetsNeedingPersist.push(target)
		}),
		{ concurrency: publishedPackageArtifactRebuildConcurrency, discard: true },
	)
	if (targetsNeedingPersist.length === 0) {
		yield* advanceServingCommitAfterCompleteRebuild(input)
		return
	}

	// Overlap esbuild (cap 2), batch D1 identity upserts, then write KV only
	// for accepted rows. Build failures are isolated so successful siblings
	// still land (same as the prior per-target persist loop).
	const pending: Array<PreparedPublishedBundleArtifactPersist> = []
	let firstError: unknown = null
	const recordFirstError = (cause: Cause.Cause<unknown>) =>
		Effect.sync(() => {
			firstError ??= Cause.squash(cause)
		})
	yield* Effect.forEach(
		targetsNeedingPersist,
		(target) =>
			Effect.gen(function* () {
				const bundle = yield* buildPublishedPackageArtifactTargetBundle({
					target,
					buildAppBundle: input.buildAppBundle,
					buildAppClientBundle: input.buildAppClientBundle,
					buildModuleBundle: input.buildModuleBundle,
					buildImportableModuleBundle: input.buildImportableModuleBundle,
				})
				const prepared = yield* preparePublishedBundleArtifactPersist(
					toPersistPublishedPackageArtifactInput({
						env: input.env,
						userId: input.userId,
						source: input.source,
						savedPackage: input.savedPackage,
						target,
						bundle,
					}),
				)
				if (!prepared) return
				pending.push(prepared)
			}).pipe(Effect.catchCause(recordFirstError)),
		{ concurrency: publishedPackageArtifactRebuildConcurrency, discard: true },
	)
	if (pending.length > 0) {
		yield* Effect.gen(function* () {
			const written = pending.map((prepared) => ({
				env: prepared.env,
				kvKey: prepared.kvKey,
				rowInput: prepared.rowInput,
			}))
			const rowIds = yield* upsertPreparedPublishedBundleArtifactRows(written)
			for (const [index, prepared] of pending.entries()) {
				if (rowIds[index] == null) continue
				yield* writePreparedPublishedBundleArtifact(prepared)
			}
		}).pipe(Effect.catchCause(recordFirstError))
	}
	if (firstError != null) return yield* Effect.fail(firstError)
	yield* advanceServingCommitAfterCompleteRebuild(input)
})

/** Every target for the published commit is saved: start serving it. */
const advanceServingCommitAfterCompleteRebuild = Effect.fnUntraced(
	function* (input: {
		env: Env
		userId: string
		source: EntitySourceRow
		actor?: ServingAdvanceActor
	}) {
		const publishedCommit = input.source.published_commit
		if (!publishedCommit) return
		yield* legacy('advanceServingCommit', () =>
			advanceServingCommit({
				env: input.env,
				sourceId: input.source.id,
				userId: input.source.user_id,
				commit: publishedCommit,
				actor: input.actor,
			}),
		)
	},
)

export const deletePublishedArtifactsForSource = Effect.fn(
	'published-bundle-artifacts.deletePublishedArtifactsForSource',
)(function* (input: { env: Env; userId: string; sourceId: string }) {
	const rows = yield* legacy('listPublishedBundleArtifactsBySourceId', () =>
		listPublishedBundleArtifactsBySourceId(
			input.env.APP_DB,
			input.userId,
			input.sourceId,
		),
	)
	if (hasPublishedRuntimeArtifacts(input.env)) {
		yield* Effect.forEach(
			rows,
			(row: PublishedBundleArtifactRecord) =>
				deletePublishedBundleArtifact({
					env: input.env,
					kvKey: row.kvKey,
				}),
			{ concurrency: 'unbounded', discard: true },
		)
		yield* legacy('deleteLinkedArtifactGroups', () =>
			deleteLinkedArtifactGroups({
				kv: input.env.BUNDLE_ARTIFACTS_KV,
				prefix: linkedArtifactSourceKvPrefix(input.sourceId),
			}),
		)
	}
	yield* legacy('deletePublishedBundleArtifactRowsBySourceId', () =>
		deletePublishedBundleArtifactRowsBySourceId(
			input.env.APP_DB,
			input.userId,
			input.sourceId,
		),
	)
})

export type { PublishedBundleArtifactRecord }
export { collectPublishedPackageArtifactTargets }
export type { PublishedPackageArtifactBuildTarget }
export {
	persistPublishedBundleArtifact,
	persistPublishedBundleArtifacts,
	persistPublishedPackageArtifactTarget,
	persistPublishedPackageArtifactTargets,
	type PersistPublishedPackageArtifactTargetResult,
} from './published-bundle-artifact-persist.ts'
