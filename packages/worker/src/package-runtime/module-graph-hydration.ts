import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { publishedArtifactNeedsPackageBindingRebuild } from './pre-binding-artifact-repair.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { servingArtifactCommitForSource } from '#worker/repo/serving-commit.ts'
import {
	normalizePackageExportKey,
	resolvePackageExportPath,
} from '#worker/package-registry/manifest.ts'
import { assertNotSealedSecretProviderExport } from '#mcp/secrets/secret-providers/sealed-export.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import type { PublishedBundleArtifact } from './published-runtime-artifacts.ts'
import {
	parseKodyPackageSpecifier,
	resolveSavedPackageImport,
} from './package-import-resolution.ts'
import {
	loadPublishedBundleArtifactByIdentity,
	persistPublishedBundleArtifact,
} from './published-bundle-artifacts.ts'
import { assertPublishedSourceCanRebuildWithoutInstallingDeps } from './published-source-dependencies.ts'
import {
	createDynamicPackageImportArtifactKey,
	collectDynamicPackageImportsFromModules,
	createPublishedBundleArtifact,
	installDynamicPackageArtifactModules,
} from './module-graph-artifacts.ts'
import { buildKodyImportableModuleBundle } from './module-graph-bundle-builders.ts'
import {
	createDynamicPackageImportProxySource,
	refreshKodyRuntimeModules,
} from './runtime-source-modules.ts'
import { createRelativeImportSpecifier } from './module-graph-paths.ts'

/**
 * Resolve a caller-owned `kody:@` specifier to its published
 * `importable-module` artifact. Used by literal dynamic-import hydration and
 * by computed `import(specifier)` library loads
 * ([#1750](https://github.com/kody-hq/kody/issues/1750)).
 */
export const resolveCurrentDynamicPackageArtifact = Effect.fn(
	'module-graph-hydration.resolveCurrentDynamicPackageArtifact',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	specifier: string
}) {
	if (!input.userId) {
		return yield* Effect.fail(
			new Error(
				`Dynamic Kody package import "${input.specifier}" requires an authenticated user.`,
			),
		)
	}
	const parsed = parseKodyPackageSpecifier(input.specifier)
	assertNotSealedSecretProviderExport(parsed.exportName)
	const resolution = yield* legacy('resolveSavedPackageImport', () =>
		resolveSavedPackageImport({
			db: input.env.APP_DB,
			userId: input.userId,
			specifier: parsed,
		}),
	)
	if (!resolution) {
		return yield* Effect.fail(
			new Error(
				`Dynamic Kody package import "${input.specifier}" could not find saved package "${parsed.packageName}" in this org. To use a package from another org, communityFork it into this org and import the copy.`,
			),
		)
	}
	const { row } = resolution
	const loaded = yield* legacy('loadServingPackageSourceBySourceId', () =>
		loadServingPackageSourceBySourceId({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			sourceId: row.sourceId,
		}),
	)
	if (!loaded.source.published_commit) {
		return yield* Effect.fail(
			new Error(
				`Dynamic Kody package import "${input.specifier}" resolved saved package "${row.name}" source "${row.sourceId}", but it has no published commit.`,
			),
		)
	}
	const exportName = normalizePackageExportKey(parsed.exportName)
	const entryPoint = resolvePackageExportPath({
		manifest: loaded.manifest,
		exportName,
	})
	const loadedArtifact = yield* legacy(
		'loadPublishedBundleArtifactByIdentity',
		() =>
			loadPublishedBundleArtifactByIdentity({
				env: input.env,
				userId: input.userId,
				sourceId: row.sourceId,
				kind: 'importable-module',
				artifactName: exportName,
				entryPoint,
				commit: servingArtifactCommitForSource(loaded.source),
			}),
	)
	const artifact = loadedArtifact?.artifact
	if (
		artifact &&
		!(yield* legacy('publishedArtifactNeedsPackageBindingRebuild', () =>
			publishedArtifactNeedsPackageBindingRebuild({
				artifact,
				sourceFiles: loaded.files,
			}),
		))
	) {
		return artifact
	}
	assertPublishedSourceCanRebuildWithoutInstallingDeps({
		sourceFiles: loaded.files,
		bundleLabel: `Dynamic Kody package import "${input.specifier}"`,
	})
	const rebuilt = yield* buildKodyImportableModuleBundle({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceFiles: loaded.files,
		entryPoint,
		rootPackageId: row.id,
	})
	yield* legacy('persistPublishedBundleArtifact', () =>
		persistPublishedBundleArtifact({
			env: input.env,
			userId: input.userId,
			source: loaded.source,
			kind: 'importable-module',
			artifactName: exportName,
			entryPoint,
			mainModule: rebuilt.mainModule,
			modules: rebuilt.modules,
			dependencies: rebuilt.dependencies,
			dynamicDependencies: rebuilt.dynamicDependencies,
			packageContext: {
				packageId: row.id,
				kodyId: row.kodyId,
				sourceId: row.sourceId,
			},
		}),
	)
	return yield* createPublishedBundleArtifact({
		kind: 'importable-module',
		artifactName: exportName,
		sourceId: loaded.source.id,
		publishedCommit: loaded.source.published_commit,
		entryPoint,
		mainModule: rebuilt.mainModule,
		modules: rebuilt.modules,
		dependencies: rebuilt.dependencies,
		dynamicDependencies: rebuilt.dynamicDependencies,
		packageContext: {
			packageId: row.id,
			kodyId: row.kodyId,
			sourceId: row.sourceId,
		},
	})
})

export type HydratedKodyRuntimeModules = {
	modules: WorkerLoaderModules
	/**
	 * Saved-package UUIDs of the published artifacts installed for literal
	 * dynamic `import("kody:@...")` targets during hydration. Host-resolved
	 * provenance (never sandbox input), so callers may extend `packageStorage`
	 * grants with these ids alongside static bundle dependency metadata.
	 */
	dynamicDependencyPackageIds: Array<string>
	/** Package name (from the import specifier) by saved-package UUID. */
	dynamicDependencyPackageNames?: Record<string, string>
}

export const hydrateKodyRuntimeModules = Effect.fn(
	'module-graph-hydration.hydrateKodyRuntimeModules',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	modules: WorkerLoaderModules
}) {
	const modules = yield* legacy('refreshKodyRuntimeModules', () =>
		refreshKodyRuntimeModules(input.modules),
	)
	const installedArtifacts = new Map<string, string>()
	const resolvedArtifacts = new Map<
		string,
		{
			artifactKey: string
			artifact: PublishedBundleArtifact
			installedArtifactMainModule?: string
		}
	>()
	while (true) {
		let installedDynamicImport = false
		const dynamicImportEntries =
			collectDynamicPackageImportsFromModules(modules)
		const unresolvedSpecifiers = [
			...new Set(
				dynamicImportEntries
					.map((entry) => entry.specifier)
					.filter((specifier) => !resolvedArtifacts.has(specifier)),
			),
		]
		yield* Effect.forEach(
			unresolvedSpecifiers,
			Effect.fnUntraced(function* (specifier) {
				const artifact = yield* resolveCurrentDynamicPackageArtifact({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					specifier,
				})
				resolvedArtifacts.set(specifier, {
					artifactKey: createDynamicPackageImportArtifactKey({
						specifier,
						artifact,
					}),
					artifact,
				})
			}),
			{ concurrency: 'unbounded' },
		)
		for (const entry of dynamicImportEntries) {
			const resolved = resolvedArtifacts.get(entry.specifier)
			if (!resolved) continue
			const existingArtifactMainModule =
				resolved.installedArtifactMainModule ??
				installedArtifacts.get(resolved.artifactKey)
			if (existingArtifactMainModule) {
				modules[entry.modulePath] = createDynamicPackageImportProxySource({
					targetPath: createRelativeImportSpecifier(
						entry.modulePath,
						existingArtifactMainModule,
					),
				})
				continue
			}
			const installedArtifactMainModule =
				yield* installDynamicPackageArtifactModules({
					modules,
					modulePath: entry.modulePath,
					specifier: entry.specifier,
					artifact: resolved.artifact,
				})
			resolved.installedArtifactMainModule = installedArtifactMainModule
			installedArtifacts.set(resolved.artifactKey, installedArtifactMainModule)
			installedDynamicImport = true
		}
		if (!installedDynamicImport) {
			const dynamicDependencyPackageIds = [
				...new Set(
					[...resolvedArtifacts.values()].flatMap((resolved) => {
						const packageId = resolved.artifact.packageContext?.packageId
						return packageId ? [packageId] : []
					}),
				),
			].sort((left, right) => left.localeCompare(right))
			const dynamicDependencyPackageNames: Record<string, string> = {}
			for (const [specifier, resolved] of resolvedArtifacts) {
				const packageId = resolved.artifact.packageContext?.packageId
				if (!packageId) continue
				dynamicDependencyPackageNames[packageId] ??=
					parseKodyPackageSpecifier(specifier).packageName
			}
			return {
				modules: yield* legacy('refreshKodyRuntimeModules', () =>
					refreshKodyRuntimeModules(modules),
				),
				dynamicDependencyPackageIds,
				dynamicDependencyPackageNames,
			}
		}
	}
})
