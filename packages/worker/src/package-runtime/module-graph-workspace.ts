import {
	loadPackageSourceBySourceId,
	type LoadedPackageSource,
} from '#worker/package-registry/source.ts'
import {
	normalizePackageWorkspacePath,
	parseAuthoredPackageJson,
	resolvePackageExportPath,
} from '#worker/package-registry/manifest.ts'
import type {
	AuthoredPackageJson,
	SavedPackageRecord,
} from '#worker/package-registry/types.ts'
import {
	buildPlainRepoPromotionErrorMessage,
	findPlainRepoPromotionHint,
} from '#worker/repo/user-repos.ts'
import { isUserCodeError, UserCodeError } from '#worker/user-code-error.ts'
import {
	parseKodyPackageSpecifier,
	packageSpecifierPrefix,
	missingSavedPackageAdvice,
	resolveSavedPackageImport,
	SavedPackageNotFoundError,
} from './package-import-resolution.ts'
import {
	collectStaticKodyPackageImportsFromFiles,
	isTypeDeclarationFilePath,
} from './static-kody-imports.ts'
import {
	collectModuleImportNodesCached,
	type ModuleImportNodesCache,
} from './import-specifiers.ts'
import { declaredCapabilitiesOf } from './package-app-effective-capabilities.ts'
import type { BundleArtifactDependency } from './published-runtime-artifacts.ts'
import {
	dirname,
	joinPath,
	packageManifestPath,
	rootSourcePrefix,
	wranglerConfigPaths,
	resolveWorkspaceSourceFilePath,
} from './module-graph-paths.ts'

export function resolvePackageExportSourcePath(input: {
	files: Record<string, string>
	manifest: AuthoredPackageJson
	exportName: string
}) {
	const exportPath = resolvePackageExportPath({
		manifest: input.manifest,
		exportName: input.exportName,
	})
	return (
		resolveWorkspaceSourceFilePath({
			files: input.files,
			path: exportPath,
		}) ?? exportPath
	)
}

export function readRootPackage(
	sourceFiles: Record<string, string>,
	rootManifest?: AuthoredPackageJson,
	manifestPath = packageManifestPath,
) {
	if (rootManifest) return { manifest: rootManifest, prefix: rootSourcePrefix }
	const packageJson = sourceFiles[manifestPath]
	if (!packageJson) return null
	try {
		return {
			manifest: parseAuthoredPackageJson({
				content: packageJson,
				manifestPath,
				mode: 'published',
			}),
			prefix: rootSourcePrefix,
		}
	} catch {
		return null
	}
}

export function isBundlerRootConfigPath(path: string) {
	return path === packageManifestPath || wranglerConfigPaths.includes(path)
}

export function isBundlerRootDependencyPath(path: string) {
	return path === 'node_modules' || path.startsWith('node_modules/')
}

export function resolveLocalImportPath(input: {
	files: Record<string, string>
	fromPath: string
	specifier: string
}) {
	if (!input.specifier.startsWith('./') && !input.specifier.startsWith('../')) {
		return null
	}
	return resolveWorkspaceSourceFilePath({
		files: input.files,
		path: joinPath(dirname(input.fromPath), input.specifier),
	})
}

export async function collectReachableSourceFilePaths(input: {
	files: Record<string, string>
	entryPoint: string
	rootPackage: {
		manifest: AuthoredPackageJson
		prefix: string
	} | null
	includeTypeOnly?: boolean
	includeRequire?: boolean
	/**
	 * Optional request-scoped AST cache so prepare can reuse the same parse
	 * when rewriting the same source files.
	 */
	importNodesCache?: ModuleImportNodesCache
}) {
	const reachable = new Set<string>()
	const stack = [
		resolveWorkspaceSourceFilePath({
			files: input.files,
			path: input.entryPoint,
		}) ?? normalizePackageWorkspacePath(input.entryPoint),
	]
	while (stack.length > 0) {
		const filePath = stack.pop()
		if (
			!filePath ||
			reachable.has(filePath) ||
			isTypeDeclarationFilePath(filePath)
		) {
			continue
		}
		const source = input.files[filePath]
		if (source == null) continue
		reachable.add(filePath)
		for (const node of (
			await collectModuleImportNodesCached(input.importNodesCache, source, {
				includeTypeOnly: input.includeTypeOnly,
				includeRequire: input.includeRequire,
				filePath,
			})
		).literalImports) {
			if (
				node.kind === 'static' &&
				node.specifier.startsWith(packageSpecifierPrefix)
			) {
				const parsed = parseKodyPackageSpecifier(node.specifier)
				if (parsed.packageName === input.rootPackage?.manifest.name) {
					const exportPath = resolvePackageExportPath({
						manifest: input.rootPackage.manifest,
						exportName: parsed.exportName,
					})
					stack.push(
						resolveWorkspaceSourceFilePath({
							files: input.files,
							path: exportPath,
						}) ?? exportPath,
					)
				}
				continue
			}
			// A browser `./x.wasm?url` import still reads `./x.wasm`.
			const specifier = node.specifier.replace(/\.wasm\?url$/, '.wasm')
			const localPath = resolveLocalImportPath({
				files: input.files,
				fromPath: filePath,
				specifier,
			})
			if (
				localPath &&
				// A Wasm import never reaches a script such as `x.wasm.ts`.
				(!specifier.endsWith('.wasm') || localPath.endsWith('.wasm')) &&
				!reachable.has(localPath)
			) {
				stack.push(localPath)
			}
		}
	}
	return reachable
}

export type LoadedDependencyPackage = LoadedPackageSource & {
	row: SavedPackageRecord
	prefix: string
}

export type StagedCredentialPin = Pick<
	BundleArtifactDependency,
	'sourceId' | 'publishedCommit' | 'packageName'
>

export type StagedCredentialImport = {
	importer: string | null
	specifier: string
	pin: StagedCredentialPin
	embeddedPins?: Array<StagedCredentialPin>
	embeddedImports?: Array<StagedCredentialImport>
}

export type ComposedCredentialPins = ReadonlyMap<
	string,
	{
		publishedCommit: string
		dependencies: Array<BundleArtifactDependency>
		credentialImports?: Array<StagedCredentialImport>
	}
>

export function composedCredentialImportEvidence(
	artifact: NonNullable<ReturnType<ComposedCredentialPins['get']>>,
): Pick<StagedCredentialImport, 'embeddedImports' | 'embeddedPins'> {
	return artifact.credentialImports !== undefined
		? { embeddedImports: artifact.credentialImports }
		: {
				embeddedPins: artifact.dependencies.map(
					({ sourceId, publishedCommit, packageName }) => ({
						sourceId,
						publishedCommit,
						packageName,
					}),
				),
			}
}

async function observeStagedCredentialImports(input: {
	rootSpecifiers: ReadonlySet<string>
	loadedPackages?: Map<string, LoadedDependencyPackage>
	composedCredentialPins?: ComposedCredentialPins
}): Promise<Array<StagedCredentialImport>> {
	const observed: Array<StagedCredentialImport> = []
	const visited = new Set<string>()
	const pending = [...input.rootSpecifiers].map((specifier) => ({
		importer: null as string | null,
		specifier,
	}))
	while (pending.length > 0) {
		const { importer, specifier } = pending.pop()!
		const { packageName, exportName } = parseKodyPackageSpecifier(specifier)
		const loaded = input.loadedPackages?.get(packageName)
		const publishedCommit = loaded?.source.published_commit
		if (!loaded || !publishedCommit) continue
		const embedded = input.composedCredentialPins?.get(specifier)
		observed.push({
			importer,
			specifier,
			pin: {
				sourceId: loaded.source.id,
				publishedCommit: embedded?.publishedCommit ?? publishedCommit,
				packageName: loaded.row.name,
			},
			...(embedded && composedCredentialImportEvidence(embedded)),
		})
		if (embedded || visited.has(specifier)) continue
		visited.add(specifier)
		const reachable = await collectReachableSourceFilePaths({
			files: loaded.files,
			entryPoint: resolvePackageExportSourcePath({ ...loaded, exportName }),
			rootPackage: { manifest: loaded.manifest, prefix: '' },
			includeRequire: true,
		})
		const files = Object.fromEntries(
			Object.entries(loaded.files).filter(([path]) => reachable.has(path)),
		)
		for (const child of await collectStaticKodyPackageImportsFromFiles(files)) {
			if (child.packageName !== loaded.manifest.name)
				pending.push({ importer: specifier, specifier: child.specifier })
		}
	}
	return observed
}

function createBundleArtifactDependency(input: {
	row: SavedPackageRecord
	sourceId: string
	publishedCommit: string
	manifest: Pick<AuthoredPackageJson, 'kody'>
}): BundleArtifactDependency {
	const capabilities = declaredCapabilitiesOf(input.manifest)
	return {
		sourceId: input.sourceId,
		publishedCommit: input.publishedCommit,
		kodyId: input.row.kodyId,
		packageName: input.row.name,
		packageId: input.row.id,
		...(capabilities.length > 0 ? { capabilities } : {}),
	}
}

/**
 * Saved packages reached only through another saved package's static
 * `kody:@` imports, walked from each direct import's export entry over the
 * package sources `prepareKodyGraphFiles` already loaded. Their stamped
 * modules are inlined into this bundle, so they need the same host-side
 * provenance as direct imports. Only files reachable from the imported
 * export count, so a dependency's unrelated exports never widen the set.
 */
async function collectTransitiveKodyDependencies(input: {
	directSpecifiers: Array<string>
	directPackageIds: ReadonlySet<string>
	rootPackageName: string | undefined
	loadedPackages: Map<string, LoadedDependencyPackage>
}): Promise<Array<BundleArtifactDependency>> {
	const transitive = new Map<string, BundleArtifactDependency>()
	const visitedExports = new Set<string>()
	const pending: Array<{
		specifier: string
		importer: LoadedDependencyPackage | null
	}> = input.directSpecifiers.map((specifier) => ({
		specifier,
		importer: null,
	}))
	while (pending.length > 0) {
		const next = pending.pop()
		if (!next) continue
		const parsed = parseKodyPackageSpecifier(next.specifier)
		if (parsed.packageName === input.rootPackageName) continue
		const loaded = input.loadedPackages.get(parsed.packageName)
		if (!loaded) continue
		const exportEntryPoint = resolvePackageExportSourcePath({
			files: loaded.files,
			manifest: loaded.manifest,
			exportName: parsed.exportName,
		})
		const visitKey = `${loaded.row.id}\0${exportEntryPoint}`
		if (visitedExports.has(visitKey)) continue
		visitedExports.add(visitKey)
		const publishedCommit = loaded.source.published_commit
		if (
			next.importer &&
			publishedCommit &&
			!input.directPackageIds.has(loaded.row.id) &&
			!transitive.has(loaded.row.id)
		) {
			transitive.set(loaded.row.id, {
				...createBundleArtifactDependency({
					row: loaded.row,
					sourceId: loaded.source.id,
					publishedCommit,
					manifest: loaded.manifest,
				}),
				transitive: true,
			})
		}
		const reachable = await collectReachableSourceFilePaths({
			files: loaded.files,
			entryPoint: exportEntryPoint,
			rootPackage: { manifest: loaded.manifest, prefix: '' },
			includeRequire: true,
		})
		const reachableFiles = Object.fromEntries(
			Object.entries(loaded.files).filter(([filePath]) =>
				reachable.has(filePath),
			),
		)
		for (const imported of await collectStaticKodyPackageImportsFromFiles(
			reachableFiles,
		)) {
			if (imported.packageName === loaded.manifest.name) continue
			pending.push({ specifier: imported.specifier, importer: loaded })
		}
	}
	return [...transitive.values()]
}

/**
 * Bundle dependency metadata for one entry point. Walks its reachable workspace
 * files for direct imports and, when loaded package sources are provided, the
 * reachable files of each imported export for transitive dependencies.
 */
export async function resolveKodyDependenciesForEntryPoint(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceFiles: Record<string, string>
	entryPoint: string
	rootManifest?: AuthoredPackageJson
	manifestPath?: string
	loadedPackages?: Map<string, LoadedDependencyPackage>
	composedCredentialPins?: ComposedCredentialPins
	onCredentialImports?: (imports: Array<StagedCredentialImport>) => void
	/** Shared across targets so each module is parsed once per publish step. */
	importNodesCache?: ModuleImportNodesCache
	onResolvedDependencies?: (
		dependencies: ReadonlyArray<BundleArtifactDependency>,
		credentialImports: Array<StagedCredentialImport>,
	) => void
}) {
	const rootPackage = readRootPackage(
		input.sourceFiles,
		input.rootManifest,
		input.manifestPath,
	)
	const entryPoint =
		resolveWorkspaceSourceFilePath({
			files: input.sourceFiles,
			path: input.entryPoint,
		}) ?? normalizePackageWorkspacePath(input.entryPoint)
	const reachable = await collectReachableSourceFilePaths({
		files: input.sourceFiles,
		entryPoint,
		rootPackage,
		includeRequire: true,
		...(input.importNodesCache
			? { importNodesCache: input.importNodesCache }
			: {}),
	})
	const reachableFiles = Object.fromEntries(
		Object.entries(input.sourceFiles).filter(([filePath]) =>
			reachable.has(filePath),
		),
	)
	const importedPackages = new Map<string, string>()
	const importedSpecifiers = new Set<string>()
	for (const imported of await collectStaticKodyPackageImportsFromFiles(
		reachableFiles,
	)) {
		if (imported.packageName === rootPackage?.manifest.name) continue
		importedPackages.set(imported.packageName, imported.specifier)
		importedSpecifiers.add(imported.specifier)
	}
	const sortedSpecifiers = [...importedPackages.values()].sort((left, right) =>
		left.localeCompare(right),
	)
	const outcomes = await Promise.allSettled(
		sortedSpecifiers.map(async (specifier) => {
			const parsed = parseKodyPackageSpecifier(specifier)
			const cached = input.loadedPackages?.get(parsed.packageName)
			const resolution = cached
				? { row: cached.row }
				: await resolveSavedPackageImport({
						db: input.env.APP_DB,
						userId: input.userId,
						specifier: parsed,
					})
			if (!resolution) {
				const plainRepo = await findPlainRepoPromotionHint(input.env.APP_DB, {
					userId: input.userId,
					packageIdOrKodyId: parsed.packageName,
				})
				if (plainRepo) {
					throw new UserCodeError(
						buildPlainRepoPromotionErrorMessage(parsed.packageName),
					)
				}
				throw new SavedPackageNotFoundError(
					parsed.packageName,
					await missingSavedPackageAdvice({
						env: input.env,
						orgId: input.userId,
						packageName: parsed.packageName,
					}),
				)
			}
			const { row } = resolution
			const loaded =
				cached ??
				(await loadPackageSourceBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					sourceId: row.sourceId,
				}))
			if (!loaded.source.published_commit) {
				throw new UserCodeError(
					`Saved package "${row.name}" source "${row.sourceId}" has no published commit.`,
				)
			}
			return createBundleArtifactDependency({
				row,
				sourceId: loaded.source.id,
				publishedCommit: loaded.source.published_commit,
				manifest: loaded.manifest,
			})
		}),
	)
	const failures = outcomes.filter((outcome) => outcome.status === 'rejected')
	const failure =
		failures.find(({ reason }) => !isUserCodeError(reason)) ?? failures[0]
	if (failure) throw failure.reason
	const dependencies = outcomes
		.filter((outcome) => outcome.status === 'fulfilled')
		.map(({ value }) => value)
	const transitiveDependencies = input.loadedPackages
		? await collectTransitiveKodyDependencies({
				directSpecifiers: [...importedSpecifiers].sort((left, right) =>
					left.localeCompare(right),
				),
				directPackageIds: new Set(
					dependencies
						.map((dependency) => dependency.packageId)
						.filter((packageId): packageId is string => Boolean(packageId)),
				),
				rootPackageName: rootPackage?.manifest.name,
				loadedPackages: input.loadedPackages,
			})
		: []
	const resolved = [...dependencies, ...transitiveDependencies].sort(
		(left, right) =>
			left.kodyId.localeCompare(right.kodyId) ||
			left.sourceId.localeCompare(right.sourceId),
	)
	if (input.onResolvedDependencies || input.onCredentialImports) {
		const imports = await observeStagedCredentialImports({
			...input,
			rootSpecifiers: importedSpecifiers,
		})
		input.onCredentialImports?.(imports)
		input.onResolvedDependencies?.(
			[
				...dependencies.map((dependency, index) => ({
					...dependency,
					packageName: parseKodyPackageSpecifier(sortedSpecifiers[index]!)
						.packageName,
				})),
				...transitiveDependencies,
			],
			imports,
		)
	}
	return resolved
}
