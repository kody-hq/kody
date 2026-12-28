import { listScannableModulePaths } from '#worker/credentials/module-placeholder-scan.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { listAuthoredPackageAppViews } from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { servingArtifactCommitForSource } from '#worker/repo/serving-commit.ts'
import {
	collectModuleImportNodesCached,
	type CollectedModuleImportNodes,
	type ModuleImportNodesCache,
} from './import-specifiers.ts'
import { resolveWorkspaceSourceFilePath } from './module-graph-paths.ts'
import {
	collectReachableSourceFilePaths,
	resolvePackageExportSourcePath,
} from './module-graph-workspace.ts'
import { declaredCapabilitiesOf } from './package-app-effective-capabilities.ts'
import {
	packageSpecifierPrefix,
	parseKodyPackageSpecifier,
	resolveSavedPackageImport,
} from './package-import-resolution.ts'
import type { BundleArtifactDependency } from './published-runtime-artifacts.ts'

const maxDependencyPackages = 50

export type AppEntryReachableFiles = {
	entryPoint: string
	reachablePaths: Set<string>
	reachableFiles: Record<string, string>
}

type AppEntryManifest = Pick<AuthoredPackageJson, 'kody' | 'name'> & {
	exports?: AuthoredPackageJson['exports']
}

function parseAppEntryFromPackageJson(files: Record<string, string>): {
	entryPoint: string
	manifest: AppEntryManifest
} | null {
	const raw = files['package.json']
	if (typeof raw !== 'string') return null
	try {
		const parsed = JSON.parse(raw) as Partial<AuthoredPackageJson>
		const entry = parsed?.kody?.app?.entry?.trim()
		if (!entry) return null
		return {
			entryPoint: entry,
			manifest: {
				name: typeof parsed.name === 'string' ? parsed.name : '',
				kody: parsed.kody!,
				...(parsed.exports && typeof parsed.exports === 'object'
					? { exports: parsed.exports }
					: {}),
			},
		}
	} catch {
		return null
	}
}

/**
 * Resolve the configured app entry file path from an explicit entry point,
 * manifest, or `package.json` in `files`. Returns null for non-app packages.
 */
function resolveAppEntryConfig(input: {
	files: Record<string, string>
	manifest?: AppEntryManifest | null
	entryPoint?: string | null
}): {
	entryPoint: string
	manifest: AppEntryManifest | null
} | null {
	const explicit = input.entryPoint?.trim()
	if (explicit) {
		return {
			entryPoint: explicit,
			manifest: input.manifest ?? null,
		}
	}
	const fromManifest = input.manifest?.kody?.app?.entry?.trim()
	if (fromManifest) {
		return {
			entryPoint: fromManifest,
			manifest: input.manifest ?? null,
		}
	}
	if (input.manifest) return null
	return parseAppEntryFromPackageJson(input.files)
}

/**
 * Collect the source files reachable from an app's entry module using the
 * same reachability rule as the runtime bundler (static imports, re-exports,
 * self-package imports, and literal relative dynamic imports).
 *
 * Returns null only when the package is not an app. If the app entry itself
 * is missing from `files`, returns an empty reachable set rather than falling
 * back to whole-package scanning.
 */
export async function collectAppEntryReachableFiles(input: {
	files: Record<string, string>
	manifest?:
		| (Pick<AuthoredPackageJson, 'kody' | 'name'> & {
				exports?: AuthoredPackageJson['exports']
		  })
		| null
	entryPoint?: string | null
	importNodesCache?: ModuleImportNodesCache
}): Promise<AppEntryReachableFiles | null> {
	const config = resolveAppEntryConfig(input)
	if (!config) return null
	const resolvedEntry =
		resolveWorkspaceSourceFilePath({
			files: input.files,
			path: config.entryPoint,
		}) ?? config.entryPoint.replace(/^\.\/+/, '').replace(/^\/+/, '')
	if (!Object.prototype.hasOwnProperty.call(input.files, resolvedEntry)) {
		return {
			entryPoint: resolvedEntry,
			reachablePaths: new Set(),
			reachableFiles: {},
		}
	}
	const fallbackExports =
		config.manifest && !config.manifest.exports
			? parseAppEntryFromPackageJson(input.files)?.manifest.exports
			: undefined
	const rootManifest =
		config.manifest && (config.manifest.exports || fallbackExports)
			? ({
					...config.manifest,
					exports: config.manifest.exports ?? fallbackExports,
				} as AuthoredPackageJson)
			: null
	const rootPackage =
		rootManifest && rootManifest.name
			? {
					manifest: rootManifest,
					prefix: '',
				}
			: null
	const reachablePaths = await collectReachableSourceFilePaths({
		files: input.files,
		entryPoint: resolvedEntry,
		rootPackage,
		includeTypeOnly: false,
		importNodesCache: input.importNodesCache,
	})
	const reachableFiles: Record<string, string> = {}
	for (const path of reachablePaths) {
		const source = input.files[path]
		if (typeof source === 'string') {
			reachableFiles[path] = source
		}
	}
	return {
		entryPoint: resolvedEntry,
		reachablePaths,
		reachableFiles,
	}
}

/**
 * `collectAppEntryReachableFiles` over every server app of the package: the
 * files any app's entry reaches. Apps publish in one commit, so whatever
 * reviews that commit (credential needs, dependencies, the capability set)
 * reads this union rather than the default app alone.
 */
export async function collectPackageAppsReachableFiles(input: {
	files: Record<string, string>
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'> & {
		exports?: AuthoredPackageJson['exports']
	}
	importNodesCache?: ModuleImportNodesCache
}): Promise<AppEntryReachableFiles | null> {
	const views = listAuthoredPackageAppViews(input.manifest)
	if (views.length <= 1) return await collectAppEntryReachableFiles(input)
	let union: AppEntryReachableFiles | null = null
	for (const view of views) {
		const reachable = await collectAppEntryReachableFiles({
			...input,
			manifest: view.manifest,
		})
		if (!reachable) continue
		if (!union) {
			union = {
				entryPoint: reachable.entryPoint,
				reachablePaths: new Set(reachable.reachablePaths),
				reachableFiles: { ...reachable.reachableFiles },
			}
			continue
		}
		for (const path of reachable.reachablePaths) union.reachablePaths.add(path)
		Object.assign(union.reachableFiles, reachable.reachableFiles)
	}
	return union
}

/**
 * Collect static `kody:@scope/package[/export]` specifiers imported or
 * re-exported by the given files. Literal dynamic `import('kody:@...')` is
 * intentionally excluded because the runtime rewrites it to an unconditional
 * error helper.
 */
export async function collectStaticKodySpecifiersFromFiles(
	files: Record<string, string>,
	importNodesCache?: ModuleImportNodesCache,
): Promise<Array<string>> {
	const specifiers = new Set<string>()
	for (const path of Object.keys(files).sort()) {
		const source = files[path]
		if (typeof source !== 'string') continue
		let parsed: CollectedModuleImportNodes
		try {
			parsed = await collectModuleImportNodesCached(importNodesCache, source, {
				filePath: path,
			})
		} catch (error) {
			reportHandledError('collect-static-kody-specifiers-parse', error)
			continue
		}
		for (const node of parsed.literalImports) {
			if (node.kind !== 'static') continue
			if (!node.specifier.startsWith(packageSpecifierPrefix)) continue
			specifiers.add(node.specifier)
		}
	}
	return [...specifiers].sort((left, right) => left.localeCompare(right))
}

async function resolveTransitiveStaticKodyDependencies(input: {
	env: Env
	baseUrl: string
	userId: string
	rootPackageId?: string | null
	rootPackageName?: string | null
	initialSpecifiers: ReadonlyArray<string>
}): Promise<{
	dependencies: Array<BundleArtifactDependency>
	reachableFilesBySourceId: Map<string, Record<string, string>>
}> {
	const dependencies = new Map<string, BundleArtifactDependency>()
	const reachableFilesBySourceId = new Map<string, Record<string, string>>()
	const loadedPackages = new Map<
		string,
		{
			packageId: string
			kodyId: string
			packageName: string
			sourceId: string
			publishedCommit: string
			manifest: AuthoredPackageJson
			files: Record<string, string>
		} | null
	>()
	const visitedExports = new Set<string>()
	const queue: Array<{ specifier: string; depth: number }> =
		input.initialSpecifiers.map((specifier) => ({ specifier, depth: 0 }))

	while (queue.length > 0) {
		const next = queue.shift()
		if (!next) continue
		let parsed: ReturnType<typeof parseKodyPackageSpecifier>
		try {
			parsed = parseKodyPackageSpecifier(next.specifier)
		} catch {
			continue
		}
		if (input.rootPackageName && parsed.packageName === input.rootPackageName) {
			continue
		}
		if (!loadedPackages.has(parsed.packageName)) {
			if (loadedPackages.size >= maxDependencyPackages) continue
			const resolution = await resolveSavedPackageImport({
				db: input.env.APP_DB,
				userId: input.userId,
				specifier: parsed,
			})
			if (!resolution) {
				loadedPackages.set(parsed.packageName, null)
				continue
			}
			if (input.rootPackageId && resolution.row.id === input.rootPackageId) {
				loadedPackages.set(parsed.packageName, null)
				continue
			}
			const loaded = await loadServingPackageSourceBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceId: resolution.row.sourceId,
			})
			const publishedCommit =
				servingArtifactCommitForSource(loaded.source) ??
				loaded.source.published_commit ??
				null
			if (!publishedCommit) {
				loadedPackages.set(parsed.packageName, null)
				continue
			}
			loadedPackages.set(parsed.packageName, {
				packageId: resolution.row.id,
				kodyId: resolution.row.kodyId,
				packageName: resolution.row.name,
				sourceId: resolution.row.sourceId,
				publishedCommit,
				manifest: loaded.manifest,
				files: loaded.files,
			})
		}
		const dep = loadedPackages.get(parsed.packageName) ?? null
		if (!dep) continue

		const existing = dependencies.get(dep.packageId)
		if (!existing) {
			const declared = declaredCapabilitiesOf(dep.manifest)
			const dependency: BundleArtifactDependency = {
				sourceId: dep.sourceId,
				publishedCommit: dep.publishedCommit,
				kodyId: dep.kodyId,
				packageName: dep.packageName,
				packageId: dep.packageId,
				...(declared.length > 0 ? { capabilities: declared } : {}),
				...(next.depth > 0 ? { transitive: true } : {}),
			}
			dependencies.set(dep.packageId, dependency)
		} else if (next.depth === 0 && existing.transitive) {
			delete existing.transitive
		}

		const exportVisitKey = `${dep.packageId}\u0000${parsed.exportName}`
		if (visitedExports.has(exportVisitKey)) continue
		visitedExports.add(exportVisitKey)

		let exportEntry: string
		try {
			exportEntry = resolvePackageExportSourcePath({
				files: dep.files,
				manifest: dep.manifest,
				exportName: parsed.exportName,
			})
		} catch {
			continue
		}
		const reachable = await collectReachableSourceFilePaths({
			files: dep.files,
			entryPoint: exportEntry,
			rootPackage: { manifest: dep.manifest, prefix: '' },
			includeTypeOnly: false,
		})
		const reachableFiles: Record<string, string> = {}
		let mergedDepFiles = reachableFilesBySourceId.get(dep.sourceId)
		if (!mergedDepFiles) {
			mergedDepFiles = {}
			reachableFilesBySourceId.set(dep.sourceId, mergedDepFiles)
		}
		for (const path of reachable) {
			const source = dep.files[path]
			if (typeof source === 'string') {
				reachableFiles[path] = source
				mergedDepFiles[path] = source
			}
		}
		const nestedSpecifiers =
			await collectStaticKodySpecifiersFromFiles(reachableFiles)
		for (const nested of nestedSpecifiers) {
			queue.push({ specifier: nested, depth: next.depth + 1 })
		}
	}

	return {
		dependencies: [...dependencies.values()].sort((left, right) => {
			const leftKey = left.packageName ?? left.kodyId
			const rightKey = right.packageName ?? right.kodyId
			return leftKey.localeCompare(rightKey)
		}),
		reachableFilesBySourceId,
	}
}

/**
 * Resolve transitive `kody:@` package dependencies and their reachable files
 * strictly from an app's entry import graph. Never reads
 * `package.json#kody.dependencies` and never scans files unreachable from
 * `kody.app.entry`.
 */
export async function resolveAppEntryKodyDependenciesWithFiles(input: {
	env: Env
	baseUrl: string
	userId: string
	rootPackageId?: string | null
	manifest: AuthoredPackageJson
	files: Record<string, string>
	importNodesCache?: ModuleImportNodesCache
}): Promise<{
	dependencies: Array<BundleArtifactDependency>
	reachableFilesBySourceId: Map<string, Record<string, string>>
}> {
	const reachable = await collectPackageAppsReachableFiles({
		files: input.files,
		manifest: input.manifest,
		importNodesCache: input.importNodesCache,
	})
	if (!reachable || reachable.reachablePaths.size === 0) {
		return { dependencies: [], reachableFilesBySourceId: new Map() }
	}
	const initialSpecifiers = await collectStaticKodySpecifiersFromFiles(
		reachable.reachableFiles,
		input.importNodesCache,
	)
	if (initialSpecifiers.length === 0) {
		return { dependencies: [], reachableFilesBySourceId: new Map() }
	}
	return await resolveTransitiveStaticKodyDependencies({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		rootPackageId: input.rootPackageId,
		rootPackageName: input.manifest.name,
		initialSpecifiers,
	})
}

/**
 * Resolve transitive `kody:@` package dependencies strictly from an app's
 * entry import graph. Never reads `package.json#kody.dependencies` and never
 * scans files unreachable from `kody.app.entry`.
 */
export async function resolveAppEntryKodyDependencies(input: {
	env: Env
	baseUrl: string
	userId: string
	rootPackageId?: string | null
	manifest: AuthoredPackageJson
	files: Record<string, string>
}): Promise<Array<BundleArtifactDependency>> {
	const result = await resolveAppEntryKodyDependenciesWithFiles(input)
	return result.dependencies
}

/**
 * Resolve transitive `kody:@` package dependencies from all scannable source
 * files in a non-app package (libraries, jobs, webhooks).
 */
export async function resolveNonAppPackageStaticKodyDependencies(input: {
	env: Env
	baseUrl: string
	userId: string
	rootPackageId?: string | null
	manifest: AuthoredPackageJson
	files: Record<string, string>
}): Promise<Array<BundleArtifactDependency>> {
	const scannablePaths = await listScannableModulePaths(input.files)
	const scannableFiles: Record<string, string> = {}
	for (const path of scannablePaths) {
		const source = input.files[path]
		if (typeof source === 'string') scannableFiles[path] = source
	}
	const initialSpecifiers =
		await collectStaticKodySpecifiersFromFiles(scannableFiles)
	if (initialSpecifiers.length === 0) return []
	const result = await resolveTransitiveStaticKodyDependencies({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		rootPackageId: input.rootPackageId,
		rootPackageName: input.manifest.name,
		initialSpecifiers,
	})
	return result.dependencies
}
