import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	kv as kvCall,
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { repoRelativeSourceFiles } from '#worker/repo/published-source-files.ts'
import {
	hydrateWasmModuleRecords,
	wasmModuleRecordsForTemplate,
	writeWasmModuleRecord,
	type SerializedWasmModuleRef,
	type WasmModuleRecords,
} from './package-wasm-modules.ts'
import {
	restoreLinkedArtifactGroups,
	storeLinkedArtifactGroups,
} from './linked-artifact-store.ts'
import { repairInlinedFacadeBindingsInArtifact } from './inlined-facade-binding-repair.ts'
import {
	isRepairableArtifactKind,
	repairGlobalObjectFetchReadsInArtifact,
	repairPreBindingPublishedArtifact,
} from './pre-binding-artifact-repair.ts'

const sourceSnapshotVersion = 1
const sourceManifestSnapshotVersion = 1
export const bundleArtifactVersion = 1
const sourceSnapshotPrefix = 'source-snapshot'
const sourceManifestSnapshotPrefix = 'source-manifest-snapshot'
const bundleArtifactPrefix = 'bundle-artifact'
const credentialNeedsVersion = 1
const credentialNeedsPrefix = 'credential-needs'
const credentialStampVersion = 1
const credentialStampPrefix = 'credential-stamp'
const packageAppTemplateVersion = 1
const packageAppTemplatePrefix = 'package-app-template'
const packageAppClientPointerPrefix = 'package-app-client'
// Bump when the credential-use scanner changes so stale answers are recomputed.
/**
 * Authoring publish check / stamp-scanner semantics version. Bump when a
 * same-commit republish must re-run checks (for example a stamp false-positive
 * fix). Missing or mismatched stored versions force a re-check instead of a
 * pure `already_published` short-circuit. v2: checks and snapshots honor
 * `.kodyignore`.
 */
export const publishChecksVersion = 2 as const
const publishChecksPrefix = 'publish-checks'

/**
 * `app` is the Worker fetch bundle loaded into the package-app isolate;
 * `app-client` is the browser ESM built from `kody.app.client` and served
 * as a fingerprinted static module (never loaded into an isolate).
 */
export type BundleArtifactKind =
	| 'app'
	| 'app-client'
	| 'importable-module'
	| 'job'
	| 'module'

export type BundleArtifactDependency = {
	sourceId: string
	publishedCommit: string
	kodyId: string
	packageName?: string
	/**
	 * Immutable saved-package UUID of the dependency, recorded at bundle time
	 * from the resolved saved-package row. This is bundler-controlled
	 * provenance: `packageStorage()` grants (see `createPackageStorageKodyTools`
	 * in `#worker/storage-runner.ts`) are derived from it, never from strings in
	 * module source. Absent on artifacts persisted before the field existed;
	 * those bundles carry no package-runtime stamps either, so nothing can
	 * claim the missing grant.
	 */
	packageId?: string
	/**
	 * True when the entry does not import this package directly: another
	 * dependency's reachable source statically imports it, so its stamped
	 * modules are inlined here too. Transitive ids join `packageStorage()` /
	 * secret-authority grants and static-call metering (innermost re-export
	 * layers). Popularity and republish staleness use direct dependencies
	 * only. Absent on artifacts persisted before the field existed; those
	 * recorded direct imports only.
	 */
	transitive?: true
	/**
	 * The dependency's own capability declaration at `publishedCommit`,
	 * recorded at bundle time. The app's effective capabilities include it
	 * (ADR 0089). Absent on artifacts persisted before the field existed.
	 */
	capabilities?: Array<string>
}

export function isDirectBundleDependency(
	dependency: BundleArtifactDependency,
): boolean {
	return dependency.transitive !== true
}

export type BundleArtifactDynamicDependency = {
	specifier: string
	packageName: string
	exportName: string
}

type SerializedWorkerLoaderModule =
	| string
	| {
			js?: string
			cjs?: string
			text?: string
			dataBase64?: string
			json?: object
			wasm?: SerializedWasmModuleRef
	  }

export type PublishedSourceSnapshot = {
	version: typeof sourceSnapshotVersion
	sourceId: string
	repoId: string
	entityKind: EntitySourceRow['entity_kind']
	entityId: string
	publishedCommit: string
	manifestPath: string
	sourceRoot: string
	/**
	 * Keyed from the repo root, like `manifestPath` (see
	 * `repoRelativeSourceFiles`). Entries written before #3569 may be
	 * keyed from `sourceRoot`; `packageSourceFiles` reads both.
	 */
	files: Record<string, string>
	createdAt: string
	/**
	 * When set, same-commit artifacts older than this timestamp are treated
	 * as leftovers from a prior snapshot rewrite. Used so an interrupted
	 * already_published rebuild cannot keep serving stale bundles after the
	 * snapshot now matches HEAD.
	 */
	invalidateArtifactsBefore?: string
	/**
	 * True when this KV entry was rebuilt from Artifacts git (or the local
	 * mock API) after a miss — not written by a real publish finalize.
	 * Loaders must not treat `createdAt` as the publish clock for npm-bundle
	 * rebuild windows (#3497).
	 */
	recoveredFromArtifacts?: true
}

export type PublishedSourceManifestSnapshot = {
	version: typeof sourceManifestSnapshotVersion
	sourceId: string
	publishedCommit: string
	manifestPath: string
	manifestContent: string
	createdAt: string
}

export type PublishedBundleArtifact = {
	version: typeof bundleArtifactVersion
	kind: BundleArtifactKind
	artifactName: string | null
	sourceId: string
	publishedCommit: string
	entryPoint: string
	mainModule: string
	modules: WorkerLoaderModules
	dependencies: Array<BundleArtifactDependency>
	dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	packageContext: {
		packageId: string
		kodyId: string
		sourceId: string
	} | null
	createdAt: string
	/**
	 * Set on bundles built with lexical package `fetch` (GHSA-5fv3-qv7j-rqf5).
	 * See `pre-binding-artifact-repair.ts`.
	 */
	packageBindingRewrite?: number
}

type StoredPublishedBundleArtifact = Omit<
	PublishedBundleArtifact,
	'modules'
> & {
	modules: Record<string, SerializedWorkerLoaderModule>
	/** Bytes or pointers for every `{ wasm: { sha256 } }` module entry. */
	wasmModules?: WasmModuleRecords
	/**
	 * Present on platform-injection-built artifacts from before decision
	 * 0057. Readers reject those payloads so Remix-injected modules stop
	 * serving without orphaning ordinary npm-backed v1 artifacts.
	 */
	remixVersion?: string
	remixUiVersion?: string
}

/**
 * True when a stored bundle artifact may keep serving. Rejects wrong
 * versions, missing modules, and platform-injection-built payloads that
 * stamped `remixVersion` / `remixUiVersion`.
 */
export function isUsableStoredPublishedBundleArtifact(artifact: {
	version?: unknown
	modules?: unknown
	remixVersion?: unknown
	remixUiVersion?: unknown
}) {
	if (artifact.version !== bundleArtifactVersion) return false
	if (typeof artifact.remixVersion === 'string') return false
	if (typeof artifact.remixUiVersion === 'string') return false
	return typeof artifact.modules === 'object' && artifact.modules != null
}

const bundleArtifactsKv = (env: Env) =>
	Effect.try({ try: () => getBundleArtifactsKv(env), catch: (error) => error })

function getBundleArtifactsKv(env: Env) {
	const kv = (env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	if (!kv) {
		throw new Error(
			'Missing BUNDLE_ARTIFACTS_KV binding for published runtime artifacts.',
		)
	}
	return kv
}

const serializeWorkerLoaderModules = Effect.fnUntraced(function* (input: {
	env: Env
	modules: WorkerLoaderModules
}): Effect.fn.Return<
	{
		modules: Record<string, SerializedWorkerLoaderModule>
		wasmModules: WasmModuleRecords
	},
	unknown
> {
	const wasmModules: WasmModuleRecords = {}
	const entries: Array<[string, SerializedWorkerLoaderModule]> = []
	for (const [path, module] of Object.entries(input.modules)) {
		if (typeof module === 'string') {
			entries.push([path, module])
			continue
		}
		let wasm: SerializedWasmModuleRef | undefined
		if (module.wasm !== undefined) {
			wasm = yield* writeWasmModuleRecord({
				env: input.env,
				bytes: module.wasm,
				records: wasmModules,
			})
		}
		entries.push([
			path,
			{
				...(module.js !== undefined ? { js: module.js } : {}),
				...(module.cjs !== undefined ? { cjs: module.cjs } : {}),
				...(module.text !== undefined ? { text: module.text } : {}),
				...(module.data !== undefined
					? { dataBase64: bytesToBase64(new Uint8Array(module.data)) }
					: {}),
				...(module.json !== undefined ? { json: module.json } : {}),
				...(wasm ? { wasm } : {}),
			} satisfies SerializedWorkerLoaderModule,
		])
	}
	return { modules: Object.fromEntries(entries), wasmModules }
})

const deserializeWorkerLoaderModules = Effect.fnUntraced(function* (input: {
	env: Env
	modules: Record<string, SerializedWorkerLoaderModule>
	wasmModules: WasmModuleRecords | undefined
}): Effect.fn.Return<WorkerLoaderModules, unknown> {
	const wasmShas = Object.values(input.modules).flatMap((module) =>
		typeof module !== 'string' && module.wasm ? [module.wasm.sha256] : [],
	)
	const artifactRecordReads = new Map<
		string,
		Promise<WasmModuleRecords | null>
	>()
	const wasmBytes =
		wasmShas.length > 0
			? yield* hydrateWasmModuleRecords({
					env: input.env,
					records: input.wasmModules,
					shas: wasmShas,
					readArtifactRecords: (kvKey) => {
						let read = artifactRecordReads.get(kvKey)
						if (!read) {
							read = getBundleArtifactsKv(input.env)
								.get<{ wasmModules?: WasmModuleRecords }>(kvKey, 'json')
								.then((stored) => stored?.wasmModules ?? null)
							artifactRecordReads.set(kvKey, read)
						}
						return read
					},
				})
			: null
	return Object.fromEntries(
		Object.entries(input.modules).map(([path, module]) => {
			if (typeof module === 'string') {
				return [path, module]
			}
			return [
				path,
				{
					...(module.js !== undefined ? { js: module.js } : {}),
					...(module.cjs !== undefined ? { cjs: module.cjs } : {}),
					...(module.text !== undefined ? { text: module.text } : {}),
					...(module.dataBase64 !== undefined
						? { data: base64ToBytes(module.dataBase64).buffer }
						: {}),
					...(module.json !== undefined ? { json: module.json } : {}),
					...(module.wasm !== undefined
						? { wasm: wasmBytes!.get(module.wasm.sha256)! }
						: {}),
				},
			]
		}),
	)
})

function normalizeArtifactName(artifactName: string | null | undefined) {
	return artifactName?.trim() || '_'
}

function normalizeEntryPoint(entryPoint: string) {
	return entryPoint.trim().replace(/^\.?\//, '')
}

export function buildPublishedSourceSnapshotKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${sourceSnapshotPrefix}:v${sourceSnapshotVersion}:${input.sourceId}:${input.publishedCommit}`
}

export function buildPublishedSourceManifestSnapshotKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${sourceManifestSnapshotPrefix}:v${sourceManifestSnapshotVersion}:${input.sourceId}:${input.publishedCommit}`
}

/** A package's credential needs closure at one publish (ADR 0068). */
export function buildPublishedCredentialNeedsKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${credentialNeedsPrefix}:v${credentialNeedsVersion}:${input.sourceId}:${input.publishedCommit}`
}

export const writePublishedCredentialNeeds = Effect.fn(
	'published-runtime-artifacts.writePublishedCredentialNeeds',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
	needs: unknown
}) {
	yield* kvCall('bundle_artifacts.put', () =>
		getBundleArtifactsKv(input.env).put(
			buildPublishedCredentialNeedsKvKey(input),
			JSON.stringify(input.needs),
		),
	)
})

/** The stored closure as written, or null when that publish stored none. */
export const readPublishedCredentialNeeds = Effect.fn(
	'published-runtime-artifacts.readPublishedCredentialNeeds',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Effect.fn.Return<unknown, unknown> {
	return yield* kvCall('bundle_artifacts.get', () =>
		getBundleArtifactsKv(input.env).get(
			buildPublishedCredentialNeedsKvKey(input),
			'json',
		),
	)
})

/** A package's sealed credential stamp at one publish (issue #3836). */
export function buildPublishedCredentialStampKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${credentialStampPrefix}:v${credentialStampVersion}:${input.sourceId}:${input.publishedCommit}`
}

export const writePublishedCredentialStamp = Effect.fn(
	'published-runtime-artifacts.writePublishedCredentialStamp',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
	stamp: unknown
}) {
	yield* kvCall('bundle_artifacts.put', () =>
		getBundleArtifactsKv(input.env).put(
			buildPublishedCredentialStampKvKey(input),
			JSON.stringify(input.stamp),
		),
	)
})

/** The stored stamp as written, or null when that publish stored none. */
export const readPublishedCredentialStamp = Effect.fn(
	'published-runtime-artifacts.readPublishedCredentialStamp',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Effect.fn.Return<unknown, unknown> {
	return yield* kvCall('bundle_artifacts.get', () =>
		getBundleArtifactsKv(input.env).get(
			buildPublishedCredentialStampKvKey(input),
			'json',
		),
	)
})

export function buildPublishedPublishChecksKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${publishChecksPrefix}:v1:${input.sourceId}:${input.publishedCommit}`
}

export type StoredPublishChecksRecord = {
	version: number
}

function bundleArtifactsKvSupportsGetPut(env: Env) {
	if (!hasPublishedRuntimeArtifacts(env)) return false
	const kv = (env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
	return (
		kv != null && typeof kv.get === 'function' && typeof kv.put === 'function'
	)
}

export const writePublishedPublishChecksVersion = Effect.fn(
	'published-runtime-artifacts.writePublishedPublishChecksVersion',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
	version?: typeof publishChecksVersion
}) {
	// Best-effort: unit stubs may set a truthy BUNDLE_ARTIFACTS_KV without
	// get/put, and a KV put must never unwind finalize after tip advance.
	if (!bundleArtifactsKvSupportsGetPut(input.env)) return
	const record: StoredPublishChecksRecord = {
		version: input.version ?? publishChecksVersion,
	}
	yield* kvCall('bundle_artifacts.put', () =>
		getBundleArtifactsKv(input.env).put(
			buildPublishedPublishChecksKvKey(input),
			JSON.stringify(record),
		),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('publish-checks-version write failed', {
					sourceId: input.sourceId,
					publishedCommit: input.publishedCommit,
					error: outboundCause(error),
				})
			}),
		),
	)
})

/**
 * Drop this tip's publish-checks seal so a retry of the same commit re-runs
 * checks instead of returning a sealed no-op. Used when a publish advanced the
 * tip but its artifact rebuild failed, so the publish did not succeed.
 */
export const clearPublishedPublishChecksVersion = Effect.fn(
	'published-runtime-artifacts.clearPublishedPublishChecksVersion',
)(function* (input: { env: Env; sourceId: string; publishedCommit: string }) {
	if (!bundleArtifactsKvSupportsGetPut(input.env)) return
	yield* kvCall('bundle_artifacts.delete', () =>
		getBundleArtifactsKv(input.env).delete(
			buildPublishedPublishChecksKvKey(input),
		),
	)
})

/**
 * Stored authoring-check version for this tip, or null when never recorded
 * (pre-version publishes and failed attempts).
 */
export const readPublishedPublishChecksVersion = Effect.fn(
	'published-runtime-artifacts.readPublishedPublishChecksVersion',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Effect.fn.Return<number | null, unknown> {
	if (!bundleArtifactsKvSupportsGetPut(input.env)) return null
	const raw = yield* kvCall('bundle_artifacts.get', () =>
		getBundleArtifactsKv(input.env).get(
			buildPublishedPublishChecksKvKey(input),
			'json',
		),
	)
	if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
		return null
	}
	const version = (raw as Record<string, unknown>).version
	return typeof version === 'number' && Number.isFinite(version)
		? version
		: null
})

/** True when this tip was sealed under the current publish-checks semantics. */
export const publishedPublishChecksAreCurrent = Effect.fn(
	'published-runtime-artifacts.publishedPublishChecksAreCurrent',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Effect.fn.Return<boolean, unknown> {
	if (!bundleArtifactsKvSupportsGetPut(input.env)) {
		// Local / test envs without a real KV cannot store a version; treat
		// matching tip as current so unit tests keep a true no-op short-circuit.
		return true
	}
	return yield* readPublishedPublishChecksVersion(input).pipe(
		Effect.map((stored) => stored === publishChecksVersion),
		// Fail open to re-check rather than skipping checks on a KV read error.
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('publish-checks-version read failed', {
					sourceId: input.sourceId,
					publishedCommit: input.publishedCommit,
					error:
						error instanceof OutboundCallError ? outboundCause(error) : error,
				})
				return false
			}),
		),
	)
})

export function buildPublishedBundleArtifactKvKey(input: {
	sourceId: string
	publishedCommit: string
	kind: BundleArtifactKind
	artifactName?: string | null
	entryPoint: string
}) {
	return [
		bundleArtifactPrefix,
		`v${bundleArtifactVersion}`,
		input.sourceId,
		input.publishedCommit,
		input.kind,
		normalizeArtifactName(input.artifactName),
		normalizeEntryPoint(input.entryPoint),
	].join(':')
}

export function hasPublishedRuntimeArtifacts(env: Env) {
	return (
		(env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace | undefined })
			.BUNDLE_ARTIFACTS_KV != null
	)
}

export const writePublishedSourceSnapshot = Effect.fn(
	'published-runtime-artifacts.writePublishedSourceSnapshot',
)(function* (input: {
	env: Env
	source: EntitySourceRow
	files: Record<string, string>
	invalidateExistingArtifacts?: boolean
	/** Mark this write as a heal/backfill, not a publish finalize. */
	recoveredFromArtifacts?: boolean
}) {
	if (!input.source.published_commit) {
		return null
	}
	const files = repoRelativeSourceFiles({
		source: input.source,
		files: input.files,
	})
	const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	const snapshot: PublishedSourceSnapshot = {
		version: sourceSnapshotVersion,
		sourceId: input.source.id,
		repoId: input.source.repo_id,
		entityKind: input.source.entity_kind,
		entityId: input.source.entity_id,
		publishedCommit: input.source.published_commit,
		manifestPath: input.source.manifest_path,
		sourceRoot: input.source.source_root,
		files,
		createdAt,
		...(input.invalidateExistingArtifacts
			? { invalidateArtifactsBefore: createdAt }
			: {}),
		...(input.recoveredFromArtifacts ? { recoveredFromArtifacts: true } : {}),
	}
	const key = buildPublishedSourceSnapshotKvKey({
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	})
	const manifestContent = files[input.source.manifest_path]
	if (typeof manifestContent !== 'string') {
		return yield* Effect.fail(
			new Error(
				`Published source snapshot is missing manifest "${input.source.manifest_path}".`,
			),
		)
	}
	const manifestKey = buildPublishedSourceManifestSnapshotKvKey({
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	})
	const manifestSnapshot: PublishedSourceManifestSnapshot = {
		version: sourceManifestSnapshotVersion,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		manifestPath: input.source.manifest_path,
		manifestContent,
		createdAt: snapshot.createdAt,
	}
	const identity = {
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	}
	yield* Effect.all(
		[
			kvCall('bundle_artifacts.put', () =>
				getBundleArtifactsKv(input.env).put(key, JSON.stringify(snapshot)),
			),
			kvCall('bundle_artifacts.put', () =>
				getBundleArtifactsKv(input.env).put(
					manifestKey,
					JSON.stringify(manifestSnapshot),
				),
			),
			// Same-commit repair: drop the publish-time template so cold builds take
			// the identity-row path until the rebuild writes a fresh one.
			...(input.invalidateExistingArtifacts
				? [
						kvCall('bundle_artifacts.delete', () =>
							getBundleArtifactsKv(input.env).delete(
								buildPackageAppWorkerTemplateKvKey(identity),
							),
						),
						kvCall('bundle_artifacts.delete', () =>
							getBundleArtifactsKv(input.env).delete(
								buildPackageAppClientPointerKvKey(identity),
							),
						),
					]
				: []),
		],
		{ concurrency: 'unbounded' },
	)
	return key
})

export const readPublishedSourceSnapshot = Effect.fn(
	'published-runtime-artifacts.readPublishedSourceSnapshot',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string | null
}) {
	if (!input.publishedCommit) return null
	const key = buildPublishedSourceSnapshotKvKey({
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	})
	const stored = yield* kvCall('bundle_artifacts.get', () =>
		getBundleArtifactsKv(input.env).get(key, 'json'),
	)
	if (!stored || typeof stored !== 'object') return null
	const snapshot = stored as PublishedSourceSnapshot
	if (
		snapshot.version !== sourceSnapshotVersion ||
		snapshot.sourceId !== input.sourceId ||
		snapshot.publishedCommit !== input.publishedCommit
	) {
		return null
	}
	return snapshot
})

export const loadPublishedSourceSnapshot = Effect.fn(
	'published-runtime-artifacts.loadPublishedSourceSnapshot',
)(function* (input: { env: Env; userId: string; source: EntitySourceRow }) {
	void input.userId
	return yield* readPublishedSourceSnapshot({
		env: input.env,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	})
})

/**
 * True when the stored snapshot file map is the same set of paths and
 * contents as `files`. Missing snapshots never match, so callers can decide
 * whether an already_published refresh must rewrite KV.
 */
export function publishedSourceSnapshotFilesMatch(
	existing: PublishedSourceSnapshot | null | undefined,
	files: Record<string, string>,
) {
	if (!existing?.files) return false
	const existingKeys = Object.keys(existing.files)
	const nextKeys = Object.keys(files)
	if (existingKeys.length !== nextKeys.length) return false
	for (const key of nextKeys) {
		if (existing.files[key] !== files[key]) return false
	}
	return true
}

export const readPublishedSourceManifestSnapshot = Effect.fn(
	'published-runtime-artifacts.readPublishedSourceManifestSnapshot',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string | null
}) {
	if (!input.publishedCommit) return null
	const key = buildPublishedSourceManifestSnapshotKvKey({
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	})
	const stored = yield* kvCall('bundle_artifacts.get', () =>
		getBundleArtifactsKv(input.env).get(key, 'json'),
	)
	if (!stored || typeof stored !== 'object') return null
	const snapshot = stored as PublishedSourceManifestSnapshot
	if (
		snapshot.version !== sourceManifestSnapshotVersion ||
		snapshot.sourceId !== input.sourceId ||
		snapshot.publishedCommit !== input.publishedCommit
	) {
		return null
	}
	return snapshot
})

export const loadPublishedSourceManifestSnapshot = Effect.fn(
	'published-runtime-artifacts.loadPublishedSourceManifestSnapshot',
)(function* (input: { env: Env; userId: string; source: EntitySourceRow }) {
	void input.userId
	return yield* readPublishedSourceManifestSnapshot({
		env: input.env,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	})
})

export const persistPublishedSourceSnapshot = Effect.fn(
	'published-runtime-artifacts.persistPublishedSourceSnapshot',
)(function* (input: {
	env: Env
	userId: string
	source: EntitySourceRow
	snapshot: Pick<PublishedSourceSnapshot, 'files'>
	recoveredFromArtifacts?: boolean
}) {
	void input.userId
	return yield* writePublishedSourceSnapshot({
		env: input.env,
		source: input.source,
		files: input.snapshot.files,
		recoveredFromArtifacts: input.recoveredFromArtifacts,
	})
})

/** Publish clock for npm-bundle rebuild windows; recovered heals are not publishes. */
export function publishedSourceSnapshotCreatedAt(
	snapshot: Pick<
		PublishedSourceSnapshot,
		'createdAt' | 'recoveredFromArtifacts'
	> | null,
) {
	if (!snapshot || snapshot.recoveredFromArtifacts) return null
	return snapshot.createdAt
}

export const persistPublishedSourceManifestSnapshot = Effect.fn(
	'published-runtime-artifacts.persistPublishedSourceManifestSnapshot',
)(function* (input: {
	env: Env
	userId: string
	source: EntitySourceRow
	snapshot: Pick<PublishedSourceManifestSnapshot, 'manifestContent'>
}) {
	void input.userId
	if (!input.source.published_commit) return null
	const manifestSnapshot: PublishedSourceManifestSnapshot = {
		version: sourceManifestSnapshotVersion,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		manifestPath: input.source.manifest_path,
		manifestContent: input.snapshot.manifestContent,
		createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
	}
	const key = buildPublishedSourceManifestSnapshotKvKey({
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
	})
	yield* kvCall('bundle_artifacts.put', () =>
		getBundleArtifactsKv(input.env).put(key, JSON.stringify(manifestSnapshot)),
	)
	return key
})

export const deletePublishedSourceSnapshot = Effect.fn(
	'published-runtime-artifacts.deletePublishedSourceSnapshot',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string | null
}) {
	if (!input.publishedCommit) return
	const publishedCommit = input.publishedCommit
	yield* Effect.all(
		[
			kvCall('bundle_artifacts.delete', () =>
				getBundleArtifactsKv(input.env).delete(
					buildPublishedSourceSnapshotKvKey({
						sourceId: input.sourceId,
						publishedCommit,
					}),
				),
			),
			kvCall('bundle_artifacts.delete', () =>
				getBundleArtifactsKv(input.env).delete(
					buildPublishedSourceManifestSnapshotKvKey({
						sourceId: input.sourceId,
						publishedCommit,
					}),
				),
			),
		],
		{ concurrency: 'unbounded' },
	)
})

export const writePublishedBundleArtifact = Effect.fn(
	'published-runtime-artifacts.writePublishedBundleArtifact',
)(function* (input: {
	env: Env
	artifact: PublishedBundleArtifact
	kvKey?: string
}) {
	const kvKey =
		input.kvKey ??
		buildPublishedBundleArtifactKvKey({
			sourceId: input.artifact.sourceId,
			publishedCommit: input.artifact.publishedCommit,
			kind: input.artifact.kind,
			artifactName: input.artifact.artifactName,
			entryPoint: input.artifact.entryPoint,
		})
	const kv = yield* bundleArtifactsKv(input.env)
	const serializedModules = yield* serializeWorkerLoaderModules({
		env: input.env,
		modules: input.artifact.modules,
	})
	const { modules, linkedArtifacts } = yield* legacy(
		'storeLinkedArtifactGroups',
		() =>
			storeLinkedArtifactGroups({
				kv,
				sourceId: input.artifact.sourceId,
				publishedCommit: input.artifact.publishedCommit,
				modules: serializedModules.modules,
			}),
	)
	const hasWasmModules = Object.keys(serializedModules.wasmModules).length > 0
	const stored = {
		...input.artifact,
		modules,
		...(linkedArtifacts.length > 0 ? { linkedArtifacts } : {}),
	}
	const serialized = JSON.stringify(
		hasWasmModules
			? { ...stored, wasmModules: serializedModules.wasmModules }
			: stored,
	)
	yield* Effect.all(
		[
			kvCall('bundle_artifacts.put', () => kv.put(kvKey, serialized)),
			writePackageAppWorkerTemplatePart({
				kv,
				artifact: input.artifact,
				serialized: hasWasmModules
					? JSON.stringify({
							...stored,
							wasmModules: wasmModuleRecordsForTemplate({
								records: serializedModules.wasmModules,
								artifactKvKey: kvKey,
							}),
						})
					: serialized,
			}),
		],
		{ concurrency: 'unbounded' },
	)
	return kvKey
})

/** Publish-time worker template for the package app at one commit. */
export function buildPackageAppWorkerTemplateKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${packageAppTemplatePrefix}:v${packageAppTemplateVersion}:${input.sourceId}:${input.publishedCommit}`
}

/** The app's client module name at one commit (the template's other half). */
export function buildPackageAppClientPointerKvKey(input: {
	sourceId: string
	publishedCommit: string
}) {
	return `${packageAppClientPointerPrefix}:v${packageAppTemplateVersion}:${input.sourceId}:${input.publishedCommit}`
}

type StoredPackageAppClientPointer = {
	version: typeof packageAppTemplateVersion
	sourceId: string
	publishedCommit: string
	entryPoint: string
	mainModule: string
}

/**
 * Publish writes the package-app worker template next to the bundle it
 * serves: the `app` bundle keyed by source + commit (no D1 identity row to
 * read first), and a pointer naming the `app-client` module. Request-time
 * work that must stay current (runtime module refresh, dynamic `kody:@…`
 * imports, mount, binding token, visitor) still runs per build.
 */
const writePackageAppWorkerTemplatePart = Effect.fnUntraced(function* (input: {
	kv: KVNamespace
	artifact: PublishedBundleArtifact
	serialized: string
}) {
	const { artifact } = input
	if (artifact.artifactName !== null) return
	const identity = {
		sourceId: artifact.sourceId,
		publishedCommit: artifact.publishedCommit,
	}
	if (artifact.kind === 'app') {
		yield* kvCall('bundle_artifacts.put', () =>
			input.kv.put(
				buildPackageAppWorkerTemplateKvKey(identity),
				input.serialized,
			),
		)
		return
	}
	if (artifact.kind === 'app-client') {
		const pointer: StoredPackageAppClientPointer = {
			version: packageAppTemplateVersion,
			...identity,
			entryPoint: artifact.entryPoint,
			mainModule: artifact.mainModule,
		}
		yield* kvCall('bundle_artifacts.put', () =>
			input.kv.put(
				buildPackageAppClientPointerKvKey(identity),
				JSON.stringify(pointer),
			),
		)
	}
})

export type PackageAppWorkerTemplateParts = {
	/** The published `app` bundle, or null when publish stored no template. */
	app: PublishedBundleArtifact | null
	/**
	 * The client module name; null when the app declares no client, and
	 * undefined when the pointer is missing (resolve it the old way).
	 */
	client: { mainModule: string } | null | undefined
}

/**
 * Read the publish-time template for `publishedCommit` in one KV round trip
 * (both halves in parallel). Packages published before templates existed
 * read nothing here, and callers fall back to the identity-row path.
 */
export const readPackageAppWorkerTemplate = Effect.fn(
	'published-runtime-artifacts.readPackageAppWorkerTemplate',
)(function* (input: {
	env: Env
	sourceId: string
	publishedCommit: string
	appEntry: string
	clientEntry: string | null
}): Effect.fn.Return<PackageAppWorkerTemplateParts, unknown> {
	const kv = yield* bundleArtifactsKv(input.env)
	const identity = {
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
	}
	const [storedApp, storedClient] = yield* Effect.all(
		[
			kvCall('bundle_artifacts.get', () =>
				kv.get(buildPackageAppWorkerTemplateKvKey(identity), 'json'),
			).pipe(
				Effect.flatMap((stored) =>
					legacy('restoreLinkedArtifactGroups', () =>
						restoreLinkedArtifactGroups({ kv, stored }),
					),
				),
			),
			input.clientEntry
				? kvCall('bundle_artifacts.get', () =>
						kv.get(buildPackageAppClientPointerKvKey(identity), 'json'),
					)
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	const app = yield* parseStoredPublishedBundleArtifact(input.env, storedApp)
	const appMatches =
		app?.kind === 'app' &&
		app.sourceId === input.sourceId &&
		app.publishedCommit === input.publishedCommit &&
		app.entryPoint === normalizeEntryPoint(input.appEntry)
	let client: PackageAppWorkerTemplateParts['client'] = undefined
	if (!input.clientEntry) client = null
	else if (storedClient && typeof storedClient === 'object') {
		const pointer = storedClient as Partial<StoredPackageAppClientPointer>
		if (
			pointer.version === packageAppTemplateVersion &&
			pointer.sourceId === input.sourceId &&
			pointer.publishedCommit === input.publishedCommit &&
			pointer.entryPoint === normalizeEntryPoint(input.clientEntry) &&
			typeof pointer.mainModule === 'string'
		) {
			client = { mainModule: pointer.mainModule }
		}
	}
	return { app: appMatches ? app : null, client }
})

export const readPublishedBundleArtifact = Effect.fn(
	'published-runtime-artifacts.readPublishedBundleArtifact',
)(function* (input: { env: Env; kvKey: string }) {
	const kv = yield* bundleArtifactsKv(input.env)
	const stored = yield* kvCall('bundle_artifacts.get', () =>
		kv.get(input.kvKey, 'json'),
	)
	const restored = yield* legacy('restoreLinkedArtifactGroups', () =>
		restoreLinkedArtifactGroups({ kv, stored }),
	)
	return yield* parseStoredPublishedBundleArtifact(input.env, restored)
})

const parseStoredPublishedBundleArtifact = Effect.fnUntraced(function* (
	env: Env,
	stored: unknown,
): Effect.fn.Return<PublishedBundleArtifact | null, unknown> {
	if (!stored || typeof stored !== 'object') return null
	const artifact = stored as StoredPublishedBundleArtifact
	if (!isUsableStoredPublishedBundleArtifact(artifact)) {
		return null
	}
	const loaded: PublishedBundleArtifact = {
		version: artifact.version,
		kind: artifact.kind,
		artifactName: artifact.artifactName,
		sourceId: artifact.sourceId,
		publishedCommit: artifact.publishedCommit,
		entryPoint: artifact.entryPoint,
		mainModule: artifact.mainModule,
		dynamicDependencies: artifact.dynamicDependencies ?? [],
		dependencies: artifact.dependencies,
		packageContext: artifact.packageContext
			? {
					...artifact.packageContext,
					sourceId: artifact.packageContext.sourceId ?? artifact.sourceId,
				}
			: null,
		modules: yield* deserializeWorkerLoaderModules({
			env,
			modules: artifact.modules,
			wasmModules: artifact.wasmModules,
		}),
		createdAt: artifact.createdAt,
		...(artifact.packageBindingRewrite === undefined
			? {}
			: { packageBindingRewrite: artifact.packageBindingRewrite }),
	}
	// Browser bundles (`app-client`) are served byte-identical: the pre-binding
	// repair imports the shared runtime module, which only resolves inside a
	// Worker isolate. Only isolate-loaded kinds get the read-time repair.
	if (!isRepairableArtifactKind(loaded.kind)) return loaded
	return repairInlinedFacadeBindingsInArtifact(
		yield* repairGlobalObjectFetchReadsInArtifact(
			yield* repairPreBindingPublishedArtifact(loaded),
		),
	)
})

export const deletePublishedBundleArtifact = Effect.fn(
	'published-runtime-artifacts.deletePublishedBundleArtifact',
)(function* (input: { env: Env; kvKey: string }) {
	yield* kvCall('bundle_artifacts.delete', () =>
		getBundleArtifactsKv(input.env).delete(input.kvKey),
	)
})
