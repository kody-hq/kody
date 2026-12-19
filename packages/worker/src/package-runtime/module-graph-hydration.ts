import { McpCallerError } from '#worker/errors/caller-error.ts'
import { UserCodeError } from '#worker/user-code-error.ts'
import { publishedArtifactNeedsPackageBindingRebuild } from './pre-binding-artifact-repair.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { servingArtifactCommitForSource } from '#worker/repo/serving-commit.ts'
import {
	normalizePackageExportKey,
	resolvePackageExportPath,
} from '#worker/package-registry/manifest.ts'
import { assertNotSealedSecretProviderExport } from '#worker/secrets/secret-providers/sealed-export.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import type { ExecutedPackage } from '#worker/credentials/reported-caller.ts'
import type { PublishedBundleArtifact } from './published-runtime-artifacts.ts'
import {
	missingSavedPackageAdvice,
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
	reportedCallerModulesForArtifact,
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
export async function resolveCurrentDynamicPackageArtifact(input: {
	env: Env
	baseUrl: string
	userId: string
	specifier: string
}) {
	if (!input.userId) {
		throw new Error(
			`Dynamic Kody package import "${input.specifier}" requires an authenticated user.`,
		)
	}
	const parsed = parseKodyPackageSpecifier(input.specifier)
	assertNotSealedSecretProviderExport(parsed.exportName)
	const resolution = await resolveSavedPackageImport({
		db: input.env.APP_DB,
		userId: input.userId,
		specifier: parsed,
	})
	if (!resolution) {
		throw new UserCodeError(
			`Dynamic Kody package import "${input.specifier}" could not find saved package "${parsed.packageName}" in this org. ${await missingSavedPackageAdvice(
				{
					env: input.env,
					orgId: input.userId,
					packageName: parsed.packageName,
				},
			)}`,
		)
	}
	const { row } = resolution
	const loaded = await loadServingPackageSourceBySourceId({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceId: row.sourceId,
	})
	if (!loaded.source.published_commit) {
		throw new UserCodeError(
			`Dynamic Kody package import "${input.specifier}" resolved saved package "${row.name}" source "${row.sourceId}", but it has no published commit.`,
		)
	}
	const exportName = normalizePackageExportKey(parsed.exportName)
	const entryPoint = resolvePackageExportPath({
		manifest: loaded.manifest,
		exportName,
	})
	const loadedArtifact = await loadPublishedBundleArtifactByIdentity({
		env: input.env,
		userId: input.userId,
		sourceId: row.sourceId,
		kind: 'importable-module',
		artifactName: exportName,
		entryPoint,
		commit: servingArtifactCommitForSource(loaded.source),
	})
	if (
		loadedArtifact?.artifact &&
		!(await publishedArtifactNeedsPackageBindingRebuild({
			artifact: loadedArtifact.artifact,
			sourceFiles: loaded.files,
		}))
	) {
		return loadedArtifact.artifact
	}
	assertPublishedSourceCanRebuildWithoutInstallingDeps({
		sourceFiles: loaded.files,
		bundleLabel: `Dynamic Kody package import "${input.specifier}"`,
	})
	const rebuilt = await buildKodyImportableModuleBundle({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceFiles: loaded.files,
		entryPoint,
		rootPackageId: row.id,
		recordCredentialImports: true,
	})
	await persistPublishedBundleArtifact({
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
		credentialImports: rebuilt.credentialImports,
		packageContext: {
			packageId: row.id,
			kodyId: row.kodyId,
			sourceId: row.sourceId,
		},
	})
	return createPublishedBundleArtifact({
		kind: 'importable-module',
		artifactName: exportName,
		sourceId: loaded.source.id,
		publishedCommit: loaded.source.published_commit,
		entryPoint,
		mainModule: rebuilt.mainModule,
		modules: rebuilt.modules,
		dependencies: rebuilt.dependencies,
		dynamicDependencies: rebuilt.dynamicDependencies,
		credentialImports: rebuilt.credentialImports,
		packageContext: {
			packageId: row.id,
			kodyId: row.kodyId,
			sourceId: row.sourceId,
		},
	})
}

export type HydratedKodyRuntimeModules = {
	modules: WorkerLoaderModules
	reportedCallerModules?: Record<string, ExecutedPackage>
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

export async function hydrateKodyRuntimeModules(input: {
	env: Env
	baseUrl: string
	userId: string | null
	modules: WorkerLoaderModules
}): Promise<HydratedKodyRuntimeModules> {
	const modules = await refreshKodyRuntimeModules(input.modules)
	const installedArtifacts = new Map<string, string>()
	const reportedCallerModules: Record<string, ExecutedPackage> = {}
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
		await Promise.all(
			unresolvedSpecifiers.map(async (specifier) => {
				if (!input.userId) {
					throw new McpCallerError(
						`Authenticated user is required to import Kody package "${specifier}".`,
					)
				}
				const artifact = await resolveCurrentDynamicPackageArtifact({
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
				await installDynamicPackageArtifactModules({
					modules,
					modulePath: entry.modulePath,
					specifier: entry.specifier,
					artifact: resolved.artifact,
				})
			resolved.installedArtifactMainModule = installedArtifactMainModule
			Object.assign(
				reportedCallerModules,
				reportedCallerModulesForArtifact(
					resolved.artifact,
					installedArtifactMainModule,
				),
			)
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
				modules: resolvedArtifacts.size
					? await refreshKodyRuntimeModules(modules)
					: modules,
				...(Object.keys(reportedCallerModules).length && {
					reportedCallerModules,
				}),
				dynamicDependencyPackageIds,
				dynamicDependencyPackageNames,
			}
		}
	}
}
