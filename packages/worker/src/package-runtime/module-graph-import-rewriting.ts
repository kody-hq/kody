import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { ExecutedPackage } from '#worker/credentials/reported-caller.ts'
import type { AutomationInternalHandler } from '#worker/execution-contexts/automation-settings.ts'
import { buildPackageSubscriptionArtifactName } from './subscription-artifacts.ts'
import { publishedArtifactNeedsPackageBindingRebuild } from './pre-binding-artifact-repair.ts'
import {
	loadPackageWasmExternalFiles,
	readPackageWasmExternals,
} from './package-wasm-externals.ts'
import {
	collectTopLevelFetchCollisionNames,
	rewriteGlobalObjectFetchReads,
} from './rewrite-local-execute-secret-fetch.ts'
import {
	loadServingPackageSourceBySourceId,
	type LoadedPackageSource,
} from '#worker/package-registry/source.ts'
import { servingArtifactCommitForSource } from '#worker/repo/serving-commit.ts'
import {
	normalizePackageExportKey,
	normalizePackageWorkspacePath,
	resolvePackageExportPath,
} from '#worker/package-registry/manifest.ts'
import type {
	AuthoredPackageJson,
	SavedPackageRecord,
} from '#worker/package-registry/types.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import {
	parseKodyPackageSpecifier,
	packageSpecifierPrefix,
	missingSavedPackageAdvice,
	resolveSavedPackageImport,
	SavedPackageNotFoundError,
} from './package-import-resolution.ts'
import {
	loadPublishedBundleArtifactByIdentity,
	loadPublishedBundleArtifactsByIdentities,
	publishedBundleLoadIdentityKey,
	type LoadedPublishedBundleArtifact,
} from './published-bundle-artifacts.ts'
import { assertPublishedSourceCanRebuildWithoutInstallingDeps } from './published-source-dependencies.ts'
import {
	isTypeDeclarationFilePath,
	collectStaticKodyPackageImportsFromFiles,
} from './static-kody-imports.ts'
import { assertNotSealedSecretProviderExport } from '#mcp/secrets/secret-providers/sealed-export.ts'
import {
	collectBundlerResolvedSpecifiers,
	collectModuleImportNodesCached,
	type ModuleImportNodesCache,
} from './import-specifiers.ts'
import type { BundleArtifactDependency } from './published-runtime-artifacts.ts'
import {
	linkedPackageImportPath,
	createPackageProxyPathSegment,
	createRelativeImportSpecifier,
	encodePathKeyAsPath,
	joinPath,
	normalizeWorkspaceModulePath,
	packageImportProxyPrefix,
	packageManifestPath,
	packageSourcePrefix,
	rootSourcePrefix,
	dynamicPackageImportProxyPrefix,
	publicRuntimeModulePath,
	resolveRelativeModulePath,
	specifierTargetsKodyVirtualModule,
	textMentionsKodyVirtualModule,
	resolveWorkspaceSourceFilePath,
	runtimeModulePath,
} from './module-graph-paths.ts'
import {
	buildInternalKodyVirtualImportMessage,
	buildPackageRuntimeModulePath,
	createComputedDynamicImportGuardSource,
	createRemovedDynamicKodyImportHelperSource,
	createMeteredPackageImportProxySource,
	createPackageImportProxySource,
	createPackageRuntimeModuleSource,
	createPublicRuntimeModuleSource,
	createRuntimeModuleSource,
	iterateModuleSourceTexts,
	refreshKodyRuntimeModules,
} from './runtime-source-modules.ts'
import { collectModuleExportNames } from './module-export-names.ts'
import {
	materializeDependencyArtifactModules,
	reportedCallerModulesForArtifact,
} from './module-graph-artifacts.ts'
import {
	collectReachableSourceFilePaths,
	type ComposedCredentialPins,
	isBundlerRootConfigPath,
	isBundlerRootDependencyPath,
	readRootPackage,
	resolvePackageExportSourcePath,
} from './module-graph-workspace.ts'

type RewriteReplacement = {
	start: number
	end: number
	value: string
}

type LoadedKodyGraphPackage = LoadedPackageSource & {
	row: SavedPackageRecord
	prefix: string
	/**
	 * True once this package's published source snapshot has been rewritten
	 * into `RewriteState.files` for a live rebuild. Published importable
	 * artifacts skip that materialization so dual heavy export graphs (for
	 * example two zod trees from one package) do not inflate the bundler VFS.
	 */
	sourceMaterialized?: boolean
}

type LoadedKodyGraphPackages = Map<string, LoadedKodyGraphPackage>

/**
 * Why a module is in a prepared graph, recorded where the module is added.
 * Consumers pick modules by role instead of guessing from the path, so a
 * layout change cannot silently drop modules from one of them.
 */
export type KodyGraphModuleRole =
	| 'runtime'
	| 'public-runtime'
	| 'package-runtime'
	| 'import-proxy'
	| 'published-artifact'
	| 'package-source'
	| 'root-config'
	| 'root-dependency'
	| 'root-source'

type RewriteState = {
	env: Env
	baseUrl: string
	userId: string
	files: Record<string, string>
	moduleRoles: Map<string, KodyGraphModuleRole>
	sourceFiles: Record<string, string>
	rootPackage: {
		manifest: AuthoredPackageJson
		prefix: string
	} | null
	/**
	 * Saved-package UUID of the root source when the graph is being built for
	 * a saved package's own module (publish/invocation builds). Root modules
	 * are then stamped with per-package runtime modules just like statically
	 * imported dependency modules, so the stamp survives into published
	 * artifacts that later get composed into foreign bundles.
	 */
	rootPackageId: string | null
	/**
	 * Publish offload builds: import other Kody packages from
	 * {@link linkedPackageImportPath} placeholders instead of resolving them,
	 * so the build needs no registry and never contains their code.
	 */
	linkKodyPackageImports: boolean
	proxies: Map<string, string>
	dynamicPackageImports: Map<string, string>
	packages: LoadedKodyGraphPackages
	/**
	 * Dependencies recorded on published importable artifacts that were
	 * composed without materializing package source into the bundler VFS.
	 * Merged into consumer dependency metadata so transitive packageStorage
	 * grants still work when nested `kody:@` imports never trigger a live
	 * rewrite pass.
	 */
	publishedArtifactDependencies: Array<BundleArtifactDependency>
	composedCredentialPins: Map<
		string,
		NonNullable<ReturnType<ComposedCredentialPins['get']>>
	>
	onCredentialSourceFallback?: (packageName: string) => void
	firstBundleMissingDependencyIds?: { id: string; name: string }
	reportedCallerModules: Record<string, ExecutedPackage>
	/** Row id and build time of each composed published artifact. */
	publishedArtifactVersions: Array<string>
	/** A composed artifact has JSON, CommonJS, or text modules. */
	hasTypedPublishedArtifactModules: boolean
	/**
	 * Shared with reachability so each source string is parsed once per
	 * prepare.
	 */
	importNodesCache: ModuleImportNodesCache
	/**
	 * Importable-module artifacts prefetched in one batched identity SELECT
	 * per module, keyed by {@link publishedBundleLoadIdentityKey}.
	 */
	prefetchedPublishedArtifacts: Map<
		string,
		LoadedPublishedBundleArtifact | null
	>
	/** Declared non-exported automation handler authorized for this run only. */
	internalAutomationHandler: AutomationInternalHandler | null
}

async function maybeEnsurePublishedArtifactTarget(input: {
	state: RewriteState
	specifier: string
	loaded: LoadedKodyGraphPackage
}): Promise<string | null> {
	if (!input.loaded.source.published_commit) {
		return null
	}
	const internalHandler =
		input.state.internalAutomationHandler?.specifier === input.specifier
			? input.state.internalAutomationHandler
			: null
	const parsed = parseKodyPackageSpecifier(input.specifier)
	if (!internalHandler) {
		assertNotSealedSecretProviderExport(parsed.exportName)
	}
	const exportName = internalHandler
		? internalHandler.kind === 'job'
			? internalHandler.name
			: buildPackageSubscriptionArtifactName(internalHandler.name)
		: normalizePackageExportKey(parsed.exportName)
	const entryPoint = internalHandler
		? normalizePackageWorkspacePath(internalHandler.modulePath)
		: resolvePackageExportPath({
				manifest: input.loaded.manifest,
				exportName,
			})
	const identity = {
		sourceId: input.loaded.row.sourceId,
		kind: internalHandler
			? internalHandler.kind === 'job'
				? ('job' as const)
				: ('module' as const)
			: ('importable-module' as const),
		artifactName: exportName,
		entryPoint,
	}
	const prefetchKey = publishedBundleLoadIdentityKey(identity)
	const artifact = input.state.prefetchedPublishedArtifacts.has(prefetchKey)
		? input.state.prefetchedPublishedArtifacts.get(prefetchKey)
		: await loadPublishedBundleArtifactByIdentity({
				env: input.state.env,
				userId: input.state.userId,
				...identity,
				commit: servingArtifactCommitForSource(input.loaded.source),
			})
	if (!artifact?.artifact) {
		return null
	}
	if (input.state.onCredentialSourceFallback && !internalHandler) {
		const pending = [...(artifact.artifact.credentialImports ?? [])]
		let verifiable = true
		for (const edge of pending) {
			if (edge.embeddedPins !== undefined) {
				verifiable = false
				break
			}
			if (edge.embeddedImports) {
				for (const child of edge.embeddedImports) pending.push(child)
			}
		}
		if (artifact.artifact.credentialImports === undefined) {
			verifiable =
				artifact.artifact.publishedCommit ===
					input.loaded.source.published_commit &&
				artifact.artifact.dependencies.length === 0
			if (verifiable) {
				const reachable = await collectReachableSourceFilePaths({
					files: input.loaded.files,
					entryPoint,
					rootPackage: { manifest: input.loaded.manifest, prefix: '' },
					importNodesCache: input.state.importNodesCache,
				})
				verifiable =
					reachable.size > 0 &&
					!(
						await collectStaticKodyPackageImportsFromFiles(
							Object.fromEntries(
								[...reachable].map((path) => [path, input.loaded.files[path]!]),
							),
							{ importNodesCache: input.state.importNodesCache },
						)
					).some((entry) => entry.packageName !== input.loaded.manifest.name)
			}
		}
		if (!verifiable) {
			input.state.onCredentialSourceFallback(input.loaded.row.name)
			return null
		}
	}
	// A pre-fix bundle that inlines other packages cannot be bound to one
	// package in place (the reader binds single-package ones), so build this
	// package from source instead. When that source needs an npm install it
	// cannot rebuild here: keep composing the published artifact, as the other
	// load sites do, and `publishedArtifactNeedsPackageBindingRebuild` logs
	// `pre_binding_bundle_needs_republish` so the unbound bundle is visible.
	if (
		await publishedArtifactNeedsPackageBindingRebuild({
			artifact: artifact.artifact,
			sourceFiles: input.loaded.files,
		})
	) {
		return null
	}
	const artifactPrefix = joinPath(
		input.loaded.prefix,
		'.__published_bundle__',
		encodePathKeyAsPath(exportName),
	)
	for (const [modulePath, module] of Object.entries(
		await materializeDependencyArtifactModules({
			artifactPrefix,
			modules: artifact.artifact.modules,
			linkedRoot: artifactPrefix,
		}),
	)) {
		input.state.files[modulePath] = module
		input.state.moduleRoles.set(modulePath, 'published-artifact')
	}
	for (const dependency of artifact.artifact.dependencies) {
		input.state.publishedArtifactDependencies.push(dependency)
		if (!dependency.packageId?.trim()) {
			input.state.firstBundleMissingDependencyIds ??= {
				id: input.loaded.row.id,
				name: input.loaded.row.name,
			}
		}
	}
	input.state.composedCredentialPins.set(input.specifier, {
		publishedCommit: artifact.artifact.publishedCommit,
		dependencies: artifact.artifact.dependencies,
		credentialImports: artifact.artifact.credentialImports,
	})
	Object.assign(
		input.state.reportedCallerModules,
		reportedCallerModulesForArtifact(
			artifact.artifact,
			joinPath(artifactPrefix, artifact.artifact.mainModule),
		),
	)
	input.state.publishedArtifactVersions.push(
		`${artifact.row.id}@${artifact.artifact.createdAt}`,
	)
	if (
		Object.values(artifact.artifact.modules).some(
			// Wasm attaches as-is; other typed modules need a rebundle.
			(module) =>
				typeof module !== 'string' &&
				typeof module.js !== 'string' &&
				module.wasm === undefined,
		)
	) {
		input.state.hasTypedPublishedArtifactModules = true
	}
	return joinPath(artifactPrefix, artifact.artifact.mainModule)
}

function applyReplacements(
	source: string,
	replacements: Array<RewriteReplacement>,
) {
	if (replacements.length === 0) return source
	let cursor = 0
	let nextSource = ''
	for (const replacement of replacements) {
		nextSource += source.slice(cursor, replacement.start)
		nextSource += replacement.value
		cursor = replacement.end
	}
	nextSource += source.slice(cursor)
	return nextSource
}

function assertReplacementsDoNotOverlap(
	replacements: Array<RewriteReplacement>,
) {
	for (let index = 1; index < replacements.length; index += 1) {
		const previous = replacements[index - 1]
		const current = replacements[index]
		if (!previous || !current || current.start >= previous.end) continue
		throw new Error(
			'Nested dynamic import expressions involving Kody package imports are unsupported. Keep import("kody:@scope/package/export") as its own expression.',
		)
	}
}

/**
 * Resolve a saved-package import into `state.packages` without rewriting its
 * published source snapshot into the bundler VFS. Callers that need a live
 * rebuild must {@link materializePackageSourceIntoFiles} after an artifact miss.
 */
/**
 * Load every published importable artifact a module's static `kody:@` imports
 * may compose in one batched identity SELECT instead of one per import
 * (issue #4290). Best effort: anything that fails here falls back to the
 * per-import path, which raises the real error.
 */
async function prefetchPublishedArtifactTargets(
	state: RewriteState,
	specifiers: ReadonlyArray<string>,
) {
	const identities: Array<{
		sourceId: string
		kind: 'importable-module'
		artifactName: string
		entryPoint: string
		commit: string | null
	}> = []
	for (const specifier of new Set(specifiers)) {
		if (state.proxies.has(specifier)) continue
		if (state.internalAutomationHandler?.specifier === specifier) continue
		try {
			const parsed = parseKodyPackageSpecifier(specifier)
			if (parsed.packageName === state.rootPackage?.manifest.name) continue
			assertNotSealedSecretProviderExport(parsed.exportName)
			const loaded = await ensurePackageResolved(state, specifier)
			if (!loaded.source.published_commit) continue
			const exportName = normalizePackageExportKey(parsed.exportName)
			const identity = {
				sourceId: loaded.row.sourceId,
				kind: 'importable-module' as const,
				artifactName: exportName,
				entryPoint: resolvePackageExportPath({
					manifest: loaded.manifest,
					exportName,
				}),
				commit: servingArtifactCommitForSource(loaded.source),
			}
			if (
				!state.prefetchedPublishedArtifacts.has(
					publishedBundleLoadIdentityKey(identity),
				)
			) {
				identities.push(identity)
			}
		} catch (error) {
			reportHandledError('prefetch-published-artifact-targets-resolve', error)
			continue
		}
	}
	if (identities.length < 2) return
	try {
		const loaded = await loadPublishedBundleArtifactsByIdentities({
			env: state.env,
			userId: state.userId,
			identities,
		})
		for (const [key, artifact] of loaded) {
			state.prefetchedPublishedArtifacts.set(key, artifact)
		}
	} catch (error) {
		// The per-import fallback repeats these reads and surfaces any failure.
		reportHandledError('prefetch-published-artifact-targets-load', error)
	}
}

async function ensurePackageResolved(
	state: RewriteState,
	specifier: string,
): Promise<LoadedKodyGraphPackage> {
	const parsed = parseKodyPackageSpecifier(specifier)
	const packageKey = parsed.packageName
	const existing = state.packages.get(packageKey)
	if (existing) return existing
	const resolution = await resolveSavedPackageImport({
		db: state.env.APP_DB,
		userId: state.userId,
		specifier: parsed,
	})
	if (!resolution) {
		throw new SavedPackageNotFoundError(
			parsed.packageName,
			await missingSavedPackageAdvice({
				env: state.env,
				orgId: state.userId,
				packageName: parsed.packageName,
			}),
		)
	}
	const { row } = resolution
	const loaded = await loadServingPackageSourceBySourceId({
		env: state.env,
		baseUrl: state.baseUrl,
		userId: state.userId,
		sourceId: row.sourceId,
	})
	const entry: LoadedKodyGraphPackage = {
		...loaded,
		row,
		prefix: joinPath(packageSourcePrefix, packageKey),
		sourceMaterialized: false,
	}
	state.packages.set(packageKey, entry)
	return entry
}

async function materializePackageSourceIntoFiles(
	state: RewriteState,
	loaded: LoadedKodyGraphPackage,
) {
	if (loaded.sourceMaterialized === true) return
	for (const [filePath, content] of Object.entries(loaded.files)) {
		const normalizedPath = normalizePackageWorkspacePath(filePath)
		await assertNoKodyVirtualModuleReference(normalizedPath, content)
		const targetPath = joinPath(loaded.prefix, normalizedPath)
		state.moduleRoles.set(targetPath, 'package-source')
		if (isTypeDeclarationFilePath(normalizedPath)) {
			state.files[targetPath] = content
			continue
		}
		state.files[targetPath] = await rewriteKodyImports({
			state,
			source: content,
			modulePath: targetPath,
			sourcePackageId: loaded.row.id,
		})
	}
	loaded.sourceMaterialized = true
}

async function ensurePackageProxy(
	state: RewriteState,
	specifier: string,
): Promise<string> {
	const existing = state.proxies.get(specifier)
	if (existing) return existing
	const internalHandler =
		state.internalAutomationHandler?.specifier === specifier
			? state.internalAutomationHandler
			: null
	const parsed = parseKodyPackageSpecifier(specifier)
	if (!internalHandler) {
		assertNotSealedSecretProviderExport(parsed.exportName)
	}
	if (
		state.linkKodyPackageImports &&
		parsed.packageName !== state.rootPackage?.manifest.name
	) {
		const linkedPath = linkedPackageImportPath(specifier)
		state.proxies.set(specifier, linkedPath)
		return linkedPath
	}
	// Callee saved-package UUID stamped into the metered proxy below. Root
	// self-imports resolve back into the bundle's own source and are not
	// stamped: the surrounding run already meters that package via
	// `package_export`.
	let calleePackageId: string | null = null
	// For a published artifact target, read export names from the package's
	// source entry: parsing a multi-megabyte artifact costs about 25 times
	// its size in memory. Names the artifact lacks read as undefined, and
	// names missed here still pass through the proxy's `export *`.
	let exportNamesSource: {
		files: Record<string, string>
		modulePath: string
	} | null = null
	const absoluteExportPath =
		parsed.packageName === state.rootPackage?.manifest.name
			? joinPath(
					state.rootPackage.prefix,
					resolvePackageExportSourcePath({
						files: state.sourceFiles,
						manifest: state.rootPackage.manifest,
						exportName: parsed.exportName,
					}),
				)
			: await (async () => {
					// Prefer a published importable artifact before rewriting the
					// full package source (including node_modules) into the
					// bundler VFS. Multiple heavy exports from one package
					// otherwise stack unused source graphs beside each artifact.
					const loaded = await ensurePackageResolved(state, specifier)
					calleePackageId = loaded.row.id
					const publishedTarget = await maybeEnsurePublishedArtifactTarget({
						state,
						specifier,
						loaded,
					})
					if (publishedTarget) {
						exportNamesSource = {
							files: loaded.files,
							modulePath: internalHandler
								? normalizePackageWorkspacePath(internalHandler.modulePath)
								: resolvePackageExportSourcePath({
										files: loaded.files,
										manifest: loaded.manifest,
										exportName: parsed.exportName,
									}),
						}
						return publishedTarget
					}
					await materializePackageSourceIntoFiles(state, loaded)
					assertPublishedSourceCanRebuildWithoutInstallingDeps({
						sourceFiles: loaded.files,
						bundleLabel: internalHandler
							? `Saved package ${internalHandler.kind} "${internalHandler.name}"`
							: `Saved package export "${normalizePackageExportKey(
									parsed.exportName,
								)}"`,
					})
					const exportPath = internalHandler
						? normalizePackageWorkspacePath(internalHandler.modulePath)
						: resolvePackageExportSourcePath({
								files: loaded.files,
								manifest: loaded.manifest,
								exportName: parsed.exportName,
							})
					return joinPath(loaded.prefix, exportPath)
				})()
	const proxyPath = joinPath(
		packageImportProxyPrefix,
		`${createPackageProxyPathSegment(specifier)}.js`,
	)
	const proxyTarget = createRelativeImportSpecifier(
		proxyPath,
		absoluteExportPath,
	)
	state.moduleRoles.set(proxyPath, 'import-proxy')
	state.files[proxyPath] = calleePackageId
		? createMeteredPackageImportProxySource({
				targetPath: proxyTarget,
				runtimeSpecifier: createRelativeImportSpecifier(
					proxyPath,
					runtimeModulePath,
				),
				packageId: calleePackageId,
				exportNames: await collectModuleExportNames(
					exportNamesSource ?? {
						files: state.files,
						modulePath: absoluteExportPath,
					},
				),
			})
		: createPackageImportProxySource({
				targetPath: proxyTarget,
			})
	state.proxies.set(specifier, proxyPath)
	return proxyPath
}

export function collectDynamicPackageImportProxyModules(
	files: Record<string, string>,
	emittedModules: WorkerLoaderModules,
) {
	const referencedProxyPaths =
		collectReferencedDynamicPackageImportProxyPaths(emittedModules)
	return Object.fromEntries(
		Object.entries(files).filter(([modulePath]) => {
			const normalizedPath = normalizeWorkspaceModulePath(modulePath)
			return (
				isDynamicPackageImportProxyPath(normalizedPath) &&
				referencedProxyPaths.has(normalizedPath)
			)
		}),
	)
}

function isDynamicPackageImportProxyPath(modulePath: string) {
	return (
		modulePath.startsWith(`${dynamicPackageImportProxyPrefix}/`) ||
		modulePath.includes(`/${dynamicPackageImportProxyPrefix}/`)
	)
}

function collectReferencedDynamicPackageImportProxyPaths(
	modules: WorkerLoaderModules,
) {
	const referencedPaths = new Set<string>()
	const proxyReferencePattern =
		/["']((?:\.\.?\/)?[^"']*\.?__kody_virtual__\/dynamic-imports\/[^"']+?\.js)["']/g
	for (const [modulePath, module] of iterateModuleSourceTexts(modules)) {
		if (
			isDynamicPackageImportProxyPath(normalizeWorkspaceModulePath(modulePath))
		) {
			referencedPaths.add(normalizeWorkspaceModulePath(modulePath))
		}
		for (const match of module.matchAll(proxyReferencePattern)) {
			const specifier = match[1]
			if (!specifier) continue
			const resolvedPath = resolveRelativeModulePath(modulePath, specifier)
			referencedPaths.add(
				resolvedPath ?? normalizeWorkspaceModulePath(specifier),
			)
		}
	}
	return referencedPaths
}

function createUniqueHelperName(source: string, baseName: string) {
	let candidate = baseName
	let suffix = 0
	while (source.includes(candidate)) {
		suffix += 1
		candidate = `${baseName}${suffix}`
	}
	return candidate
}

function ensurePackageRuntimeModule(state: RewriteState, packageId: string) {
	const modulePath = buildPackageRuntimeModulePath(packageId)
	state.files[modulePath] ??= createPackageRuntimeModuleSource(packageId)
	state.moduleRoles.set(modulePath, 'package-runtime')
	return modulePath
}

function ensurePublicRuntimeModule(state: RewriteState) {
	state.files[publicRuntimeModulePath] ??= createPublicRuntimeModuleSource()
	state.moduleRoles.set(publicRuntimeModulePath, 'public-runtime')
	return publicRuntimeModulePath
}

const bundlerScriptSourcePathPattern = /\.(?:[cm]?[jt]sx?)$/i
const bundlerConfigSourcePathPattern = /\.(?:jsonc?|toml)$/i

function jsonValueTargetsKodyVirtualModule(value: unknown): boolean {
	if (typeof value === 'string') {
		return !/\s/.test(value) && specifierTargetsKodyVirtualModule(value)
	}
	if (Array.isArray(value)) {
		return value.some(jsonValueTargetsKodyVirtualModule)
	}
	if (value != null && typeof value === 'object') {
		return Object.values(value).some(jsonValueTargetsKodyVirtualModule)
	}
	return false
}

/**
 * Whether a package-authored file can make the bundler resolve a module in
 * the virtual directory. Scripts are judged by the specifiers the bundler
 * resolves (`import`, `export … from`, literal `import()` / `require()`), so
 * a comment or string that only names the directory (for example an esbuild
 * `// virtual:` marker in committed bundle output) still builds. JSON is
 * judged by whitespace-free string values (`main`, `exports`, `alias`, …),
 * so prose does not match. Files that mention the directory but cannot be
 * inspected precisely (unparseable scripts, JSONC with comments, TOML) fail
 * closed.
 */
async function fileReachesKodyVirtualModule(filePath: string, content: string) {
	if (!textMentionsKodyVirtualModule(content)) return false
	if (bundlerScriptSourcePathPattern.test(filePath)) {
		const specifiers = await collectBundlerResolvedSpecifiers(content, {
			filePath,
		})
		return (
			specifiers == null || specifiers.some(specifierTargetsKodyVirtualModule)
		)
	}
	if (/\.jsonc?$/i.test(filePath)) {
		try {
			return jsonValueTargetsKodyVirtualModule(JSON.parse(content))
		} catch {
			return true
		}
	}
	return bundlerConfigSourcePathPattern.test(filePath)
}

/**
 * Covers every package-authored file handed to the bundler, including
 * `node_modules/` and config copied without import rewriting (package.json
 * `exports` / `imports` / `main` and wrangler `main` / `alias` could
 * otherwise point there).
 */
export async function assertNoKodyVirtualModuleReference(
	filePath: string,
	content: string,
) {
	if (isTypeDeclarationFilePath(filePath)) return
	if (!(await fileReachesKodyVirtualModule(filePath, content))) return
	const label = bundlerScriptSourcePathPattern.test(filePath)
		? `Package source "${filePath}"`
		: `Package config "${filePath}"`
	throw new Error(buildInternalKodyVirtualImportMessage(label))
}

const packageOwnFetchName = '__kodyPackageOwnFetch'

async function rewriteKodyImports(input: {
	state: RewriteState
	source: string
	modulePath: string
	/**
	 * Saved-package UUID the module's source belongs to, or null for
	 * unprovenanced source (ad hoc execute entry code). Stamped modules get
	 * their `kody:runtime` import rewritten to a per-package virtual runtime
	 * module so `packageStorage()` resolves to the declaring package.
	 */
	sourcePackageId: string | null
}) {
	// Stamped package modules get a lexical, module-bound `fetch` so outbound
	// calls carry their own identity (GHSA-5fv3). Callbacks/getters from other
	// modules keep their own binding.
	let boundFetchPrefix = ''
	if (input.sourcePackageId && /\bfetch\b/.test(input.source)) {
		const collisions = await collectTopLevelFetchCollisionNames(input.source)
		if (collisions && !collisions.has('fetch')) {
			const facadePath = ensurePackageRuntimeModule(
				input.state,
				input.sourcePackageId,
			)
			boundFetchPrefix = `import { __kodyBoundFetch as fetch } from ${JSON.stringify(
				createRelativeImportSpecifier(input.modulePath, facadePath),
			)};\n`
		}
	}
	// Reads of fetch through the global object get the same package-bound
	// fetch, under a name that cannot clash with the module's own `fetch`.
	if (input.sourcePackageId && !input.source.includes(packageOwnFetchName)) {
		const rewritten = await rewriteGlobalObjectFetchReads(
			input.source,
			packageOwnFetchName,
		)
		if (rewritten !== input.source) {
			const facadePath = ensurePackageRuntimeModule(
				input.state,
				input.sourcePackageId,
			)
			boundFetchPrefix += `import { __kodyBoundFetch as ${packageOwnFetchName} } from ${JSON.stringify(
				createRelativeImportSpecifier(input.modulePath, facadePath),
			)};\n`
			input = { ...input, source: rewritten }
		}
	}
	const {
		literalImports: importNodes,
		dynamicImportExpressions: dynamicImportNodes,
	} = await collectModuleImportNodesCached(
		input.state.importNodesCache,
		input.source,
		{
			filePath: input.modulePath,
		},
	)
	if (importNodes.length === 0 && dynamicImportNodes.length === 0) {
		return boundFetchPrefix + input.source
	}
	if (!input.state.linkKodyPackageImports) {
		await prefetchPublishedArtifactTargets(
			input.state,
			importNodes
				.filter(
					(node) =>
						node.kind !== 'dynamic' &&
						node.specifier.startsWith(packageSpecifierPrefix),
				)
				.map((node) => node.specifier),
		)
	}
	const replacements: Array<RewriteReplacement> = []
	for (const node of importNodes) {
		if (node.specifier === 'kody:runtime') {
			const runtimeTargetPath = input.sourcePackageId
				? ensurePackageRuntimeModule(input.state, input.sourcePackageId)
				: ensurePublicRuntimeModule(input.state)
			replacements.push({
				start: node.start,
				end: node.end,
				value: JSON.stringify(
					createRelativeImportSpecifier(input.modulePath, runtimeTargetPath),
				),
			})
			continue
		}
		if (!node.specifier.startsWith(packageSpecifierPrefix)) {
			continue
		}
		if (node.kind === 'dynamic') {
			continue
		}
		const proxyPath = await ensurePackageProxy(input.state, node.specifier)
		replacements.push({
			start: node.start,
			end: node.end,
			value: JSON.stringify(
				createRelativeImportSpecifier(input.modulePath, proxyPath),
			),
		})
	}
	let computedImportHelperName: string | null = null
	let removedDynamicImportHelperName: string | null = null
	for (const node of dynamicImportNodes) {
		if (node.literalSpecifier?.startsWith(packageSpecifierPrefix)) {
			// Permanent guard: the call site becomes a teaching error naming the
			// replacement, matching the publish-time rejection.
			removedDynamicImportHelperName ??= createUniqueHelperName(
				input.source,
				'__kodyRemovedDynamicKodyImport',
			)
			replacements.push({
				start: node.start,
				end: node.end,
				value: `${removedDynamicImportHelperName}(${JSON.stringify(
					node.literalSpecifier,
				)})`,
			})
			continue
		}
		if (node.literalSpecifier != null) continue
		computedImportHelperName ??= createUniqueHelperName(
			input.source,
			'__kodyDynamicImportGuard',
		)
		replacements.push({
			start: node.start,
			end: node.end,
			value: `${computedImportHelperName}(${input.source.slice(
				node.sourceStart,
				node.sourceEnd,
			)})`,
		})
	}
	const sortedReplacements = replacements.sort(
		(left, right) => left.start - right.start,
	)
	assertReplacementsDoNotOverlap(sortedReplacements)
	const rewritten = applyReplacements(input.source, sortedReplacements)
	const helpers = [
		removedDynamicImportHelperName
			? createRemovedDynamicKodyImportHelperSource({
					helperName: removedDynamicImportHelperName,
				})
			: '',
		computedImportHelperName
			? createComputedDynamicImportGuardSource({
					helperName: computedImportHelperName,
				})
			: '',
	].filter(Boolean)
	return (
		boundFetchPrefix +
		(helpers.length > 0 ? `${helpers.join('\n')}\n${rewritten}` : rewritten)
	)
}

export type PreparedKodyGraph = {
	reportedCallerModules: Record<string, ExecutedPackage>
	files: Record<string, string>
	/**
	 * Role of each module in `files`. A module the runtime refresh adds after
	 * composition has none.
	 */
	moduleRoles: ReadonlyMap<string, KodyGraphModuleRole>
	packages: LoadedKodyGraphPackages
	publishedArtifactDependencies: Array<BundleArtifactDependency>
	composedCredentialPins: ComposedCredentialPins
	firstBundleMissingDependencyIds?: { id: string; name: string }
	/**
	 * Row id and build time of each composed published artifact, so a cache
	 * key changes when an artifact is replaced at the same commit.
	 */
	publishedArtifactVersions: Array<string>
	/**
	 * A composed artifact has JSON, CommonJS, or text modules, whose type is
	 * lost when the artifact is flattened into bundler input.
	 */
	hasTypedPublishedArtifactModules: boolean
	entryPoint: string
}

/**
 * Request-scoped prepare cache keyed by entry + root package. Callers that build both module and importable-module bootstraps for
 * the same export must share one Map so prepare runs once per graph.
 */
export type PreparedKodyGraphCache = Map<string, Promise<PreparedKodyGraph>>

function preparedKodyGraphCacheKey(input: {
	entryPoint: string
	rootPackageId: string | null
	linkKodyPackageImports?: boolean
	credentialSourceFallback?: boolean
}) {
	return JSON.stringify([
		normalizePackageWorkspacePath(input.entryPoint),
		input.rootPackageId,
		input.linkKodyPackageImports === true,
		input.credentialSourceFallback === true,
	])
}

export async function prepareKodyGraphFiles(input: {
	env: Env
	baseUrl: string
	userId: string
	sourceFiles: Record<string, string>
	entryPoint: string
	rootManifest?: AuthoredPackageJson
	rootPackageId?: string | null
	linkKodyPackageImports?: boolean
	onCredentialSourceFallback?: (packageName: string, entryPoint: string) => void
	/** Request-scoped object; graphs sharing it share external Wasm reads. */
	wasmExternalScope?: object
	/** Declared non-exported automation handler authorized for this run only. */
	internalAutomationHandler?: AutomationInternalHandler | null
}): Promise<PreparedKodyGraph> {
	const files: Record<string, string> = {
		[runtimeModulePath]: createRuntimeModuleSource(),
	}
	const moduleRoles = new Map<string, KodyGraphModuleRole>([
		[runtimeModulePath, 'runtime'],
	])
	const rootPackage = readRootPackage(input.sourceFiles, input.rootManifest)
	// `kody.wasm` externals join the tree as files, so the Wasm plugin treats
	// them like repo `.wasm` files. Empty placeholders let the reachability
	// walk see them; only reachable ones are read from R2 (publish checks
	// stored them first).
	const wasmExternals = rootPackage
		? readPackageWasmExternals(rootPackage.manifest).filter(
				(external) => !(external.path in input.sourceFiles),
			)
		: []
	const graphFiles =
		wasmExternals.length === 0
			? input.sourceFiles
			: {
					...Object.fromEntries(
						wasmExternals.map((external) => [external.path, '']),
					),
					...input.sourceFiles,
				}
	const entryPoint =
		resolveWorkspaceSourceFilePath({
			files: graphFiles,
			path: input.entryPoint,
		}) ?? normalizePackageWorkspacePath(input.entryPoint)
	const importNodesCache: ModuleImportNodesCache = new Map()
	const reachableRootFiles = await collectReachableSourceFilePaths({
		files: graphFiles,
		entryPoint,
		rootPackage,
		importNodesCache,
	})
	const reachableWasmExternals = wasmExternals.filter((external) =>
		reachableRootFiles.has(external.path),
	)
	const sourceFiles =
		reachableWasmExternals.length === 0
			? input.sourceFiles
			: {
					...input.sourceFiles,
					...(await loadPackageWasmExternalFiles({
						env: input.env,
						externals: reachableWasmExternals,
						scope: input.wasmExternalScope ?? {},
					})),
				}
	const state: RewriteState = {
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		files,
		moduleRoles,
		sourceFiles: sourceFiles,
		rootPackage,
		rootPackageId: input.rootPackageId?.trim() || null,
		linkKodyPackageImports: input.linkKodyPackageImports === true,
		proxies: new Map(),
		dynamicPackageImports: new Map(),
		packages: new Map(),
		publishedArtifactDependencies: [],
		composedCredentialPins: new Map(),
		onCredentialSourceFallback: input.onCredentialSourceFallback
			? (name) =>
					input.onCredentialSourceFallback?.(
						name,
						normalizePackageWorkspacePath(input.entryPoint),
					)
			: undefined,
		reportedCallerModules: {},
		publishedArtifactVersions: [],
		hasTypedPublishedArtifactModules: false,
		importNodesCache,
		prefetchedPublishedArtifacts: new Map(),
		internalAutomationHandler: input.internalAutomationHandler ?? null,
	}
	for (const [filePath, content] of Object.entries(sourceFiles)) {
		const normalizedSourcePath = normalizePackageWorkspacePath(filePath)
		if (
			isBundlerRootConfigPath(normalizedSourcePath) ||
			isBundlerRootDependencyPath(normalizedSourcePath) ||
			reachableRootFiles.has(normalizedSourcePath)
		) {
			await assertNoKodyVirtualModuleReference(normalizedSourcePath, content)
		}
		if (isBundlerRootConfigPath(normalizedSourcePath)) {
			files[normalizedSourcePath] = content
			moduleRoles.set(normalizedSourcePath, 'root-config')
		}
		if (isBundlerRootDependencyPath(normalizedSourcePath)) {
			moduleRoles.set(normalizedSourcePath, 'root-dependency')
			// Same rewrite dependency packages get after an artifact miss in
			// materializePackageSourceIntoFiles, so computed import() in
			// installed dependency code hits the guard.
			files[normalizedSourcePath] =
				bundlerScriptSourcePathPattern.test(normalizedSourcePath) &&
				!isTypeDeclarationFilePath(normalizedSourcePath)
					? await rewriteKodyImports({
							state,
							source: content,
							modulePath: normalizedSourcePath,
							sourcePackageId: state.rootPackageId,
						})
					: content
			continue
		}
		const normalizedPath = joinPath(rootSourcePrefix, normalizedSourcePath)
		if (normalizedSourcePath === packageManifestPath) {
			files[normalizedPath] = content
			moduleRoles.set(normalizedPath, 'root-source')
			continue
		}
		if (!reachableRootFiles.has(normalizedSourcePath)) {
			continue
		}
		moduleRoles.set(normalizedPath, 'root-source')
		if (isTypeDeclarationFilePath(normalizedSourcePath)) {
			files[normalizedPath] = content
			continue
		}
		files[normalizedPath] = await rewriteKodyImports({
			state,
			source: content,
			modulePath: normalizedPath,
			sourcePackageId: state.rootPackageId,
		})
	}
	return {
		files: (await refreshKodyRuntimeModules(files)) as Record<string, string>,
		moduleRoles,
		packages: state.packages,
		publishedArtifactDependencies: state.publishedArtifactDependencies,
		composedCredentialPins: state.composedCredentialPins,
		firstBundleMissingDependencyIds: state.firstBundleMissingDependencyIds,
		reportedCallerModules: state.reportedCallerModules,
		publishedArtifactVersions: state.publishedArtifactVersions,
		hasTypedPublishedArtifactModules: state.hasTypedPublishedArtifactModules,
		entryPoint,
	}
}

/**
 * Prepare once per export graph within a request. Concurrent module +
 * importable-module builders for the same entry share the pending promise.
 * Failures are not cached so a retry can rebuild.
 */
export async function getOrPrepareKodyGraphFiles(
	input: Parameters<typeof prepareKodyGraphFiles>[0] & {
		prepareCache?: PreparedKodyGraphCache
	},
): Promise<PreparedKodyGraph> {
	const rootPackageId = input.rootPackageId?.trim() || null
	const cache = input.prepareCache
	if (!cache) {
		return await prepareKodyGraphFiles(input)
	}
	const key = preparedKodyGraphCacheKey({
		entryPoint: input.entryPoint,
		rootPackageId,
		linkKodyPackageImports: input.linkKodyPackageImports,
		credentialSourceFallback: input.onCredentialSourceFallback !== undefined,
	})
	const existing = cache.get(key)
	if (existing) return await existing
	const pending = prepareKodyGraphFiles({ ...input, wasmExternalScope: cache })
	cache.set(key, pending)
	try {
		return await pending
	} catch (error) {
		cache.delete(key)
		throw error
	}
}

/**
 * Fold published-artifact dependency metadata into the consumer's dependency
 * list. Nested packages that never received a live rewrite pass still need
 * packageStorage grants; mark them transitive when they are not already
 * direct imports of the consumer entry.
 */
export function mergePublishedArtifactDependencies(input: {
	dependencies: Array<BundleArtifactDependency>
	publishedArtifactDependencies: Array<BundleArtifactDependency>
}): Array<BundleArtifactDependency> {
	if (input.publishedArtifactDependencies.length === 0) {
		return input.dependencies
	}
	const byPackageId = new Map<string, BundleArtifactDependency>()
	for (const dependency of input.dependencies) {
		if (!dependency.packageId) continue
		byPackageId.set(dependency.packageId, dependency)
	}
	for (const dependency of input.publishedArtifactDependencies) {
		if (!dependency.packageId || byPackageId.has(dependency.packageId)) {
			continue
		}
		byPackageId.set(dependency.packageId, {
			...dependency,
			transitive: true,
		})
	}
	return [...byPackageId.values()].sort(
		(left, right) =>
			left.kodyId.localeCompare(right.kodyId) ||
			left.sourceId.localeCompare(right.sourceId),
	)
}
