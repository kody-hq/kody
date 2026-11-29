import * as Effect from 'effect/Effect'
/**
 * Writing published bundle artifacts: identity normalization, the batched
 * D1-first identity upsert, and building + persisting package artifact
 * targets. Loading, reuse, and rebuild live in `published-bundle-artifacts.ts`.
 */
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	publishedBundleArtifactIdentityKey,
	type PublishedBundleArtifactBuiltIn,
	type PublishedBundleArtifactUpsertInput,
	upsertPublishedBundleArtifactRow,
	upsertPublishedBundleArtifactRows,
} from '#worker/repo/published-bundle-artifacts-repo.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import {
	publishedPackageArtifactBuildKey,
	type PublishedPackageArtifactBuildTarget,
} from './package-artifact-targets.ts'
import { packageBindingRewriteVersion } from './pre-binding-artifact-repair.ts'
import {
	type BundleArtifactDependency,
	type BundleArtifactDynamicDependency,
	type BundleArtifactKind,
	type PublishedBundleArtifact,
	bundleArtifactVersion,
	buildPublishedBundleArtifactKvKey,
	hasPublishedRuntimeArtifacts,
	writePublishedBundleArtifact,
} from './published-runtime-artifacts.ts'

const squashCause = (cause: Cause.Cause<unknown>) => {
	const error = Cause.squash(cause)
	return error instanceof OutboundCallError ? outboundCause(error) : error
}

export type PersistPublishedBundleArtifactInput = {
	env: Env
	userId: string
	source: EntitySourceRow
	kind: BundleArtifactKind
	artifactName?: string | null
	entryPoint: string
	mainModule: string
	modules: WorkerLoaderModules
	dependencies: Array<BundleArtifactDependency>
	dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	packageContext?: PublishedBundleArtifact['packageContext']
	/** Where these modules were built. Omitted means Kody cloud. */
	builtIn?: BundleArtifactBuiltIn
}

/** Recorded on the artifact row for information; nothing is decided by it. */
export type BundleArtifactBuiltIn = {
	origin: PublishedBundleArtifactBuiltIn
	contextName?: string | null
}

/**
 * SHA-256 of an artifact's stored modules: each module is hashed on its own
 * (binary data by its bytes, the rest as JSON), then the main module name and
 * the `[path, hash]` pairs in path order are hashed together. Two artifacts
 * with the same hash run the same code.
 */
export const bundleArtifactSha256 = Effect.fn(
	'published-bundle-artifact-persist.bundleArtifactSha256',
)(function* (input: { mainModule: string; modules: WorkerLoaderModules }) {
	const moduleHashes = yield* Effect.forEach(
		Object.keys(input.modules).sort(),
		Effect.fnUntraced(function* (modulePath) {
			const module = input.modules[modulePath]!
			const hashed =
				typeof module === 'string' || module.data === undefined
					? module
					: {
							...module,
							data: yield* legacy('sha256Hex', () => sha256Hex(module.data!)),
						}
			return [
				modulePath,
				yield* legacy('sha256Hex', () => sha256Hex(JSON.stringify(hashed))),
			]
		}),
		{ concurrency: 'unbounded' },
	)
	return yield* legacy('sha256Hex', () =>
		sha256Hex(JSON.stringify([input.mainModule, moduleHashes])),
	)
})

export type PublishedPackageArtifactBuilders = {
	buildAppBundle: (args: { entryPoint: string }) => Promise<{
		mainModule: string
		modules: WorkerLoaderModules
		dependencies: Array<BundleArtifactDependency>
		dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	}>
	buildAppClientBundle: (args: { entryPoint: string }) => Promise<{
		mainModule: string
		modules: WorkerLoaderModules
		dependencies: Array<BundleArtifactDependency>
		dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	}>
	buildModuleBundle: (args: { entryPoint: string }) => Promise<{
		mainModule: string
		modules: WorkerLoaderModules
		dependencies: Array<BundleArtifactDependency>
		dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	}>
	buildImportableModuleBundle: (args: { entryPoint: string }) => Promise<{
		mainModule: string
		modules: WorkerLoaderModules
		dependencies: Array<BundleArtifactDependency>
		dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	}>
}

export function normalizeArtifactName(artifactName: string | null | undefined) {
	const trimmed = artifactName?.trim()
	return trimmed && trimmed.length > 0 ? trimmed : null
}

export function normalizeEntryPoint(entryPoint: string) {
	const trimmed = entryPoint.trim().replace(/^\.?\//, '')
	if (!trimmed) {
		throw new Error('Bundle artifact entrypoint must be non-empty.')
	}
	return trimmed
}

export function toDbRowInput(input: {
	userId: string
	sourceId: string
	publishedCommit: string
	kind: BundleArtifactKind
	artifactName: string | null
	entryPoint: string
	kvKey: string
	dependencies: Array<BundleArtifactDependency>
	/** Omitted means Kody cloud; null means not recorded. */
	builtIn?: BundleArtifactBuiltIn | null
	bundleSha256: string
}): PublishedBundleArtifactUpsertInput {
	return {
		userId: input.userId,
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		artifactKind: input.kind,
		artifactName: input.artifactName,
		entryPoint: input.entryPoint,
		kvKey: input.kvKey,
		dependenciesJson: JSON.stringify(input.dependencies),
		builtIn: input.builtIn === null ? null : (input.builtIn?.origin ?? 'cloud'),
		builtContextName:
			input.builtIn?.origin === 'context'
				? (input.builtIn.contextName ?? null)
				: null,
		bundleSha256: input.bundleSha256,
	}
}

export function matchesPublishedBundleArtifactIdentity(input: {
	artifact: PublishedBundleArtifact
	sourceId: string
	publishedCommit: string
	kind: BundleArtifactKind
	artifactName: string | null
	entryPoint: string
}) {
	const normalizedEntryPoint = Option.liftThrowable(normalizeEntryPoint)(
		input.artifact.entryPoint,
	)
	if (Option.isNone(normalizedEntryPoint)) return false
	const artifactEntryPoint = normalizedEntryPoint.value
	return (
		input.artifact.sourceId === input.sourceId &&
		input.artifact.publishedCommit === input.publishedCommit &&
		input.artifact.kind === input.kind &&
		normalizeArtifactName(input.artifact.artifactName) === input.artifactName &&
		artifactEntryPoint === input.entryPoint &&
		input.artifact.modules[input.artifact.mainModule] != null
	)
}

export type PreparedPublishedBundleArtifactPersist = {
	env: Env
	kvKey: string
	artifact: PublishedBundleArtifact
	rowInput: PublishedBundleArtifactUpsertInput
}

export const preparePublishedBundleArtifactPersist = Effect.fn(
	'published-bundle-artifact-persist.preparePublishedBundleArtifactPersist',
)(function* (
	input: PersistPublishedBundleArtifactInput,
): Effect.fn.Return<PreparedPublishedBundleArtifactPersist | null, unknown> {
	if (
		!input.source.published_commit ||
		!hasPublishedRuntimeArtifacts(input.env)
	) {
		return null
	}
	const artifactName = normalizeArtifactName(input.artifactName)
	const entryPoint = normalizeEntryPoint(input.entryPoint)
	const kvKey = buildPublishedBundleArtifactKvKey({
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		kind: input.kind,
		artifactName,
		entryPoint,
	})
	const artifact: PublishedBundleArtifact = {
		version: bundleArtifactVersion,
		kind: input.kind,
		artifactName,
		sourceId: input.source.id,
		publishedCommit: input.source.published_commit,
		entryPoint,
		mainModule: input.mainModule,
		modules: input.modules,
		dependencies: input.dependencies,
		dynamicDependencies: input.dynamicDependencies ?? [],
		packageContext: input.packageContext ?? null,
		createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
		// Persisted modules come from the current builder, which binds package
		// `fetch` lexically and never inlines an unbound pre-fetch bundle.
		packageBindingRewrite: packageBindingRewriteVersion,
	}
	const bundleSha256 = yield* bundleArtifactSha256(artifact)
	return {
		env: input.env,
		kvKey,
		artifact,
		rowInput: toDbRowInput({
			userId: input.userId,
			sourceId: input.source.id,
			publishedCommit: input.source.published_commit,
			kind: input.kind,
			artifactName,
			entryPoint,
			kvKey,
			dependencies: input.dependencies,
			builtIn: input.builtIn,
			bundleSha256,
		}),
	}
})

type WrittenPublishedBundleArtifactPersist = {
	env: Env
	kvKey: string
	rowInput: PublishedBundleArtifactUpsertInput
}

/** Last write wins per identity — matches upsertPublishedBundleArtifactRows. */
function dedupePreparedPublishedBundleArtifacts(
	prepared: ReadonlyArray<PreparedPublishedBundleArtifactPersist>,
) {
	const byKey = new Map<string, PreparedPublishedBundleArtifactPersist>()
	for (const entry of prepared) {
		byKey.set(
			publishedBundleArtifactIdentityKey({
				sourceId: entry.rowInput.sourceId,
				artifactKind: entry.rowInput.artifactKind,
				artifactName: entry.rowInput.artifactName,
				entryPoint: entry.rowInput.entryPoint,
			}),
			entry,
		)
	}
	return [...byKey.values()]
}

/**
 * Persist many published bundle artifacts with one batched identity upsert
 * (constant D1 round trips for the row writes). D1 is committed first; KV is
 * written only for accepted rows. That avoids same-commit KV overwrites that
 * can skip rebuild or strand committed rows when a later step fails.
 */
export const persistPublishedBundleArtifacts = Effect.fn(
	'published-bundle-artifact-persist.persistPublishedBundleArtifacts',
)(function* (
	inputs: ReadonlyArray<PersistPublishedBundleArtifactInput>,
): Effect.fn.Return<Array<string | null>, unknown> {
	if (inputs.length === 0) return []
	const preparedByIndex: Array<PreparedPublishedBundleArtifactPersist | null> =
		yield* Effect.forEach(
			inputs,
			(input) => preparePublishedBundleArtifactPersist(input),
			{ concurrency: 'unbounded' },
		)
	const prepared = dedupePreparedPublishedBundleArtifacts(
		preparedByIndex.filter(
			(entry): entry is PreparedPublishedBundleArtifactPersist => entry != null,
		),
	)
	if (prepared.length === 0) {
		return preparedByIndex.map(() => null)
	}
	const written = prepared.map((entry) => ({
		env: entry.env,
		kvKey: entry.kvKey,
		rowInput: entry.rowInput,
	}))
	const rowIds = yield* upsertPreparedPublishedBundleArtifactRows(written)
	const accepted: Array<PreparedPublishedBundleArtifactPersist> = []
	for (const [index, entry] of prepared.entries()) {
		if (rowIds[index] == null) continue
		accepted.push(entry)
	}
	const settled = yield* Effect.forEach(
		accepted,
		(entry) =>
			Effect.exit(
				writePublishedBundleArtifact({
					env: entry.env,
					artifact: entry.artifact,
					kvKey: entry.kvKey,
				}),
			),
		{ concurrency: 'unbounded' },
	)
	const rejected = settled.find(Exit.isFailure)
	if (rejected) {
		return yield* Effect.failCause(rejected.cause)
	}
	const kvByIdentity = new Map<string, string>()
	for (const [index, entry] of prepared.entries()) {
		if (rowIds[index] == null) continue
		kvByIdentity.set(
			publishedBundleArtifactIdentityKey({
				sourceId: entry.rowInput.sourceId,
				artifactKind: entry.rowInput.artifactKind,
				artifactName: entry.rowInput.artifactName,
				entryPoint: entry.rowInput.entryPoint,
			}),
			entry.kvKey,
		)
	}
	return preparedByIndex.map((entry) => {
		if (!entry) return null
		return (
			kvByIdentity.get(
				publishedBundleArtifactIdentityKey({
					sourceId: entry.rowInput.sourceId,
					artifactKind: entry.rowInput.artifactKind,
					artifactName: entry.rowInput.artifactName,
					entryPoint: entry.rowInput.entryPoint,
				}),
			) ?? null
		)
	})
})

export const writePreparedPublishedBundleArtifact = Effect.fn(
	'published-bundle-artifact-persist.writePreparedPublishedBundleArtifact',
)(function* (prepared: PreparedPublishedBundleArtifactPersist) {
	yield* writePublishedBundleArtifact({
		env: prepared.env,
		artifact: prepared.artifact,
		kvKey: prepared.kvKey,
	})
})

function writtenPublishedBundleArtifactIdentityKey(
	entry: WrittenPublishedBundleArtifactPersist,
) {
	return publishedBundleArtifactIdentityKey({
		sourceId: entry.rowInput.sourceId,
		artifactKind: entry.rowInput.artifactKind,
		artifactName: entry.rowInput.artifactName,
		entryPoint: entry.rowInput.entryPoint,
	})
}

export const upsertPreparedPublishedBundleArtifactRows = Effect.fn(
	'published-bundle-artifact-persist.upsertPreparedPublishedBundleArtifactRows',
)(function* (
	prepared: ReadonlyArray<WrittenPublishedBundleArtifactPersist>,
): Effect.fn.Return<Array<string | null>, unknown> {
	if (prepared.length === 0) return []
	const unique = new Map<string, WrittenPublishedBundleArtifactPersist>()
	for (const entry of prepared) {
		unique.set(writtenPublishedBundleArtifactIdentityKey(entry), entry)
	}
	const entries = [...unique.values()]
	const db = entries[0]!.env.APP_DB
	const rowInputs = entries.map((entry) => entry.rowInput)
	const uniqueRowIds =
		rowInputs.length === 1
			? [
					yield* legacy('upsertPublishedBundleArtifactRow', () =>
						upsertPublishedBundleArtifactRow(db, rowInputs[0]!),
					),
				]
			: yield* legacy('upsertPublishedBundleArtifactRows', () =>
					upsertPublishedBundleArtifactRows(db, rowInputs),
				)
	const idByIdentity = new Map<string, string | null>()
	for (const [index, entry] of entries.entries()) {
		idByIdentity.set(
			writtenPublishedBundleArtifactIdentityKey(entry),
			uniqueRowIds[index] ?? null,
		)
	}
	// Expand back to the caller’s written order (duplicates share the winner).
	return prepared.map(
		(entry) =>
			idByIdentity.get(writtenPublishedBundleArtifactIdentityKey(entry)) ??
			null,
	)
})

export const persistPublishedBundleArtifact = Effect.fn(
	'published-bundle-artifact-persist.persistPublishedBundleArtifact',
)(function* (input: PersistPublishedBundleArtifactInput) {
	const [kvKey] = yield* persistPublishedBundleArtifacts([input])
	return kvKey ?? null
})

export const buildPublishedPackageArtifactTargetBundle = Effect.fn(
	'published-bundle-artifact-persist.buildPublishedPackageArtifactTargetBundle',
)(function* (
	input: {
		target: PublishedPackageArtifactBuildTarget
	} & PublishedPackageArtifactBuilders,
) {
	const { entryPoint } = input.target
	switch (input.target.bundleKind) {
		case 'app':
			return yield* legacy('buildAppBundle', () =>
				input.buildAppBundle({ entryPoint }),
			)
		case 'app-client':
			return yield* legacy('buildAppClientBundle', () =>
				input.buildAppClientBundle({ entryPoint }),
			)
		case 'importable-module':
			return yield* legacy('buildImportableModuleBundle', () =>
				input.buildImportableModuleBundle({ entryPoint }),
			)
		case 'module':
			return yield* legacy('buildModuleBundle', () =>
				input.buildModuleBundle({ entryPoint }),
			)
		default: {
			const bundleKind: never = input.target.bundleKind
			return yield* Effect.fail(
				new Error(`Unhandled package artifact bundle kind: ${bundleKind}`),
			)
		}
	}
})

/**
 * Builds each distinct bundle once. Five jobs and an export on one entry
 * file are six targets but one `module` bundle, and every build composes the
 * entry's `kody:@` imports, so rebuilding it per target multiplied that cost.
 */
export function memoizePublishedPackageArtifactBuilders(
	builders: PublishedPackageArtifactBuilders,
): PublishedPackageArtifactBuilders {
	type Build = PublishedPackageArtifactBuilders['buildModuleBundle']
	const built = new Map<string, ReturnType<Build>>()
	const once =
		(
			bundleKind: PublishedPackageArtifactBuildTarget['bundleKind'],
			build: Build,
		): Build =>
		(args) => {
			const key = publishedPackageArtifactBuildKey({
				bundleKind,
				entryPoint: args.entryPoint,
			})
			let pending = built.get(key)
			if (!pending) {
				pending = build(args)
				built.set(key, pending)
			}
			return pending
		}
	return {
		buildAppBundle: once('app', builders.buildAppBundle),
		buildAppClientBundle: once('app-client', builders.buildAppClientBundle),
		buildModuleBundle: once('module', builders.buildModuleBundle),
		buildImportableModuleBundle: once(
			'importable-module',
			builders.buildImportableModuleBundle,
		),
	}
}

export function toPersistPublishedPackageArtifactInput(input: {
	env: Env
	userId: string
	source: EntitySourceRow
	savedPackage: SavedPackageRecord
	target: PublishedPackageArtifactBuildTarget
	bundle: {
		mainModule: string
		modules: WorkerLoaderModules
		dependencies: Array<BundleArtifactDependency>
		dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	}
	builtIn?: BundleArtifactBuiltIn
}): PersistPublishedBundleArtifactInput {
	return {
		env: input.env,
		userId: input.userId,
		source: input.source,
		kind: input.target.kind,
		artifactName: input.target.artifactName,
		entryPoint: input.target.entryPoint,
		mainModule: input.bundle.mainModule,
		modules: input.bundle.modules,
		dependencies: input.bundle.dependencies,
		dynamicDependencies: input.bundle.dynamicDependencies,
		packageContext: {
			packageId: input.savedPackage.id,
			kodyId: input.savedPackage.kodyId,
			sourceId: input.savedPackage.sourceId,
		},
		...(input.builtIn ? { builtIn: input.builtIn } : {}),
	}
}

export const persistPublishedPackageArtifactTarget = Effect.fn(
	'published-bundle-artifact-persist.persistPublishedPackageArtifactTarget',
)(function* (
	input: {
		env: Env
		userId: string
		source: EntitySourceRow
		savedPackage: SavedPackageRecord
		target: PublishedPackageArtifactBuildTarget
	} & PublishedPackageArtifactBuilders,
) {
	const bundle = yield* buildPublishedPackageArtifactTargetBundle(input)
	return yield* persistPublishedBundleArtifact(
		toPersistPublishedPackageArtifactInput({ ...input, bundle }),
	)
})

export type PersistPublishedPackageArtifactTargetResult =
	| {
			ok: true
			target: PublishedPackageArtifactBuildTarget
			kvKey: string | null
	  }
	| {
			ok: false
			target: PublishedPackageArtifactBuildTarget
			error: unknown
	  }

/**
 * Build then persist many package artifact targets with one batched D1 upsert.
 * Each successful build writes KV immediately (so heap stays one bundle) and
 * only the identity row writes are batched. Per-target build failures are
 * isolated; a batch upsert failure marks built targets failed but leaves their
 * KV keys (orphan KV is safe; deleting keys identity rows may point at is not).
 */
export const persistPublishedPackageArtifactTargets = Effect.fn(
	'published-bundle-artifact-persist.persistPublishedPackageArtifactTargets',
)(function* (
	input: {
		env: Env
		userId: string
		source: EntitySourceRow
		savedPackage: SavedPackageRecord
		targets: ReadonlyArray<PublishedPackageArtifactBuildTarget>
		/** Where the builders' modules were built. Omitted means Kody cloud. */
		builtIn?: BundleArtifactBuiltIn
	} & PublishedPackageArtifactBuilders,
): Effect.fn.Return<
	Array<PersistPublishedPackageArtifactTargetResult>,
	unknown
> {
	if (input.targets.length === 0) return []
	const results: Array<PersistPublishedPackageArtifactTargetResult | null> =
		input.targets.map(() => null)
	const pending: Array<{
		index: number
		prepared: PreparedPublishedBundleArtifactPersist
	}> = []
	for (const [index, target] of input.targets.entries()) {
		yield* Effect.gen(function* () {
			const bundle = yield* buildPublishedPackageArtifactTargetBundle({
				...input,
				target,
			})
			const prepared = yield* preparePublishedBundleArtifactPersist(
				toPersistPublishedPackageArtifactInput({
					env: input.env,
					userId: input.userId,
					source: input.source,
					savedPackage: input.savedPackage,
					target,
					bundle,
					builtIn: input.builtIn,
				}),
			)
			if (!prepared) {
				results[index] = { ok: true, target, kvKey: null }
				return
			}
			pending.push({ index, prepared })
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					results[index] = { ok: false, target, error: squashCause(cause) }
				}),
			),
		)
	}
	if (pending.length > 0) {
		yield* Effect.gen(function* () {
			const written = pending.map(({ prepared }) => ({
				env: prepared.env,
				kvKey: prepared.kvKey,
				rowInput: prepared.rowInput,
			}))
			const rowIds = yield* upsertPreparedPublishedBundleArtifactRows(written)
			for (const [persistOffset, entry] of pending.entries()) {
				const target = input.targets[entry.index]
				if (!target) continue
				if (rowIds[persistOffset] == null) {
					results[entry.index] = {
						ok: false,
						target,
						error: new Error(
							'Published bundle artifact identity write was refused (stale live commit).',
						),
					}
					continue
				}
				yield* writePreparedPublishedBundleArtifact(entry.prepared)
				results[entry.index] = {
					ok: true,
					target,
					kvKey: entry.prepared.kvKey,
				}
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = squashCause(cause)
					for (const entry of pending) {
						const target = input.targets[entry.index]
						if (!target) continue
						if (results[entry.index]) continue
						results[entry.index] = { ok: false, target, error }
					}
				}),
			),
		)
	}
	const settledResults: Array<PersistPublishedPackageArtifactTargetResult> = []
	for (const [index, result] of results.entries()) {
		if (result) {
			settledResults.push(result)
			continue
		}
		const target = input.targets[index]
		if (!target) {
			return yield* Effect.fail(
				new Error('Published package artifact target missing at index.'),
			)
		}
		settledResults.push({
			ok: false,
			target,
			error: new Error('Published package artifact target was not built.'),
		})
	}
	return settledResults
})
