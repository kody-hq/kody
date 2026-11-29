import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import type { ModuleImportNodesCache } from '#worker/package-runtime/import-specifiers.ts'
/**
 * 6C: a bundle built outside Kody cloud never contains another Kody
 * package. Each `kody:@…` import is left as an import of a
 * `.__kody_linked__/…` placeholder, and Kody writes those modules here when
 * it commits the upload: the dependency's own published importable artifact
 * (resolved as the publisher, so read access applies) behind a metered
 * proxy. Package id, storage, secret and capability provenance all come from
 * the registry, never from the upload.
 */
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { collectModuleExportNames } from '#worker/package-runtime/module-export-names.ts'
import {
	linkedArtifactPrefix,
	materializeDependencyArtifactModules,
} from '#worker/package-runtime/module-graph-artifacts.ts'
import { resolveCurrentDynamicPackageArtifact } from '#worker/package-runtime/module-graph-hydration.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { runtimeModulePath } from '#worker/package-runtime/module-graph-path-basics.ts'
import {
	createRelativeImportSpecifier,
	joinPath,
	linkedPackageImportPath,
	resolveWorkspaceSourceFilePath,
} from '#worker/package-runtime/module-graph-paths.ts'
import {
	collectReachableSourceFilePaths,
	readRootPackage,
} from '#worker/package-runtime/module-graph-workspace.ts'
import type { BundleArtifactDependency } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	createMeteredPackageImportProxySource,
	stripKodyRuntimeModules,
} from '#worker/package-runtime/runtime-source-modules.ts'
import { collectStaticKodyPackageImportsFromFiles } from '#worker/package-runtime/static-kody-imports.ts'
import { normalizePackageWorkspacePath } from '#worker/package-registry/manifest.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { publishBuildLinkedArtifactDeadlineMs } from './policy.ts'
import { PublishBuildVerificationError } from './verify.ts'
import { workerLoaderModulesByteSize } from './module-hashes.ts'

/**
 * Placeholder path → `kody:@…` specifier for every other-package import the
 * entry reaches in source. The server derives this; an upload may only
 * import placeholders in this map.
 */
export const collectLinkedPackageImports = Effect.fn(
	'publish-offload.link-dependencies.collectLinkedPackageImports',
)(function* (input: {
	sourceFiles: Record<string, string>
	entryPoint: string
	importNodesCache?: ModuleImportNodesCache
}) {
	const rootPackage = readRootPackage(input.sourceFiles)
	const entryPoint =
		resolveWorkspaceSourceFilePath({
			files: input.sourceFiles,
			path: input.entryPoint,
		}) ?? normalizePackageWorkspacePath(input.entryPoint)
	const reachable = yield* legacy(
		'module-graph-workspace.collectReachableSourceFilePaths',
		() =>
			collectReachableSourceFilePaths({
				files: input.sourceFiles,
				entryPoint,
				rootPackage,
				...(input.importNodesCache
					? { importNodesCache: input.importNodesCache }
					: {}),
			}),
	)
	const linked = new Map<string, string>()
	const importedPackages = yield* legacy(
		'static-kody-imports.collectStaticKodyPackageImportsFromFiles',
		() =>
			collectStaticKodyPackageImportsFromFiles(
				Object.fromEntries(
					Object.entries(input.sourceFiles).filter(([path]) =>
						reachable.has(path),
					),
				),
			),
	)
	for (const imported of importedPackages) {
		if (imported.packageName === rootPackage?.manifest.name) continue
		linked.set(linkedPackageImportPath(imported.specifier), imported.specifier)
	}
	return linked
})

/** One `kody:@` import, ready to write into any target that references it. */
type LinkedDependency = {
	modules: WorkerLoaderModules
	dependencies: Array<BundleArtifactDependency>
}

/**
 * One publish's linked dependencies by `kody:@` specifier. Linking parses
 * the whole dependency artifact, and the result is the same for every
 * target, so targets that import the same export share one.
 */
export type LinkedDependencyArtifactCache = Map<
	string,
	Deferred.Deferred<LinkedDependency, unknown>
>

const linkDependency = Effect.fn(
	'publish-offload.link-dependencies.linkDependency',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	placeholder: string
	specifier: string
	onArtifact?: (artifact: {
		path: string
		bytes: number
	}) => Effect.Effect<void, unknown>
}): Effect.fn.Return<LinkedDependency, unknown> {
	const { placeholder, specifier } = input
	const artifact = yield* legacy('publish_build.linked_artifact', () =>
		withDeadline(
			{
				label: 'publish_build.linked_artifact',
				timeoutMs: publishBuildLinkedArtifactDeadlineMs,
			},
			() =>
				resolveCurrentDynamicPackageArtifact({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					specifier,
				}),
		),
	)
	const packageId = artifact.packageContext?.packageId
	if (!packageId) {
		return yield* Effect.fail(
			new Error(
				`"${specifier}" has no recorded package identity, so Kody cannot link it. Ask its owner to publish it again.`,
			),
		)
	}
	if (input.onArtifact) {
		yield* input.onArtifact({
			path: specifier,
			bytes: workerLoaderModulesByteSize(artifact.modules),
		})
	}
	const artifactPrefix = linkedArtifactPrefix({
		specifier,
		sourceId: artifact.sourceId,
		publishedCommit: artifact.publishedCommit,
	})
	const modules = yield* legacy(
		'module-graph-artifacts.materializeDependencyArtifactModules',
		() =>
			materializeDependencyArtifactModules({
				artifactPrefix,
				modules: artifact.modules,
				linkedRoot: '',
				// linkUploadedPackageImports strips runtime modules from the result.
				omitRuntimeModules: true,
			}),
	)
	const mainPath = joinPath(artifactPrefix, artifact.mainModule)
	const exportNames = yield* legacy(
		'module-export-names.collectModuleExportNames',
		() =>
			collectModuleExportNames({
				files: modules,
				modulePath: mainPath,
			}),
	)
	modules[placeholder] = createMeteredPackageImportProxySource({
		targetPath: createRelativeImportSpecifier(placeholder, mainPath),
		runtimeSpecifier: createRelativeImportSpecifier(
			placeholder,
			runtimeModulePath,
		),
		packageId,
		exportNames,
	})
	// Composition carries Wasm as Latin1 source; the Worker Loader needs bytes.
	const linkedModules: WorkerLoaderModules = {}
	for (const [path, source] of Object.entries(modules)) {
		linkedModules[path] = path.endsWith('.wasm')
			? { wasm: snapshotStringToBytes(source, path).slice().buffer }
			: source
	}
	return { modules: linkedModules, dependencies: artifact.dependencies }
})

/**
 * Writes each referenced placeholder: the dependency's published artifact
 * under `.__kody_linked__/artifacts/…` and a metered proxy at the
 * placeholder. Returns the artifacts' own dependencies so the caller records
 * them as transitive grants, like a cloud build that composes the artifact.
 */
export const linkUploadedPackageImports = Effect.fn(
	'publish-offload.link-dependencies.linkUploadedPackageImports',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	modules: WorkerLoaderModules
	linkedImports: ReadonlyMap<string, string>
	referenced: ReadonlySet<string>
	artifactCache?: LinkedDependencyArtifactCache
	onArtifact?: (artifact: {
		path: string
		bytes: number
	}) => Effect.Effect<void, unknown>
}) {
	const modules: WorkerLoaderModules = { ...input.modules }
	const publishedArtifactDependencies: Array<BundleArtifactDependency> = []
	for (const placeholder of [...input.referenced].sort()) {
		const specifier = input.linkedImports.get(placeholder)
		if (!specifier) {
			return yield* Effect.fail(
				new PublishBuildVerificationError(
					`the build imports "${placeholder}", which is not a Kody package this source imports.`,
				),
			)
		}
		let linked: LinkedDependency
		const existing = input.artifactCache?.get(specifier)
		if (existing) {
			linked = yield* Deferred.await(existing)
		} else {
			const deferred = input.artifactCache
				? Deferred.makeUnsafe<LinkedDependency, unknown>()
				: null
			if (deferred) {
				input.artifactCache!.set(specifier, deferred)
			}
			const exit = yield* Effect.exit(
				linkDependency({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					placeholder,
					specifier,
					onArtifact: input.onArtifact,
				}),
			)
			if (deferred) {
				yield* Deferred.done(deferred, exit)
			}
			if (Exit.isFailure(exit)) {
				return yield* Effect.failCause(exit.cause)
			}
			linked = exit.value
		}
		Object.assign(modules, linked.modules)
		publishedArtifactDependencies.push(...linked.dependencies)
	}
	return {
		modules: stripKodyRuntimeModules(modules),
		publishedArtifactDependencies,
	}
})
