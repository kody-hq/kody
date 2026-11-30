// effect-edge: worker bundler's external Wasm reader must return a Promise
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import * as Effect from 'effect/Effect'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import {
	getPackageAppClientExternals,
	normalizePackageWorkspacePath,
} from '#worker/package-registry/manifest.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { importWorkerBundler } from '#worker/worker-bundler-modules.ts'
import { throwUnresolvedBarePackageImportsError } from './bare-package-import-declarations.ts'
import {
	collectLiteralImportNodes,
	isBarePackageImportSpecifier,
} from './import-specifiers.ts'
import {
	resolveWorkspaceSourceFilePath,
	wranglerConfigPaths,
} from './module-graph-paths.ts'
import {
	collectReachableSourceFilePaths,
	isBundlerRootConfigPath,
	isBundlerRootDependencyPath,
	readRootPackage,
} from './module-graph-workspace.ts'
import {
	buildPackageAppClientModuleName,
	clientModuleHashLength,
} from './package-app-client-module-name.ts'
import {
	assertNoPlatformSuppliedNodeModules,
	createNodeModulesResolutionPlugin,
} from './package-bundle-node-modules.ts'
import { createPackageAppJsxBundleOptions } from './package-app-tsconfig.ts'
import { createUnsupportedImportsPlugin } from './package-bundle-unsupported-imports.ts'
import { createWasmUrlPlugin } from './package-wasm-bundle-plugin.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import {
	loadPackageWasmExternalFiles,
	readPackageWasmExternals,
} from './package-wasm-externals.ts'
import {
	type BundledWasmModule,
	bundledWasmModulePath,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { iterateModuleSourceTexts } from './runtime-source-modules.ts'
import { isTypeDeclarationFilePath } from './static-kody-imports.ts'

/**
 * Browser-side bundle for `package.json#kody.app.client`.
 *
 * The Worker `app` bundle rewrites `kody:` imports into runtime proxies that
 * only exist inside the package-app isolate. Nothing of the sort exists in a
 * browser, so the client graph is bundled from the raw workspace files with
 * esbuild's browser platform and any server-only specifier is rejected with a
 * message that names the file. The output is a single ESM module whose file
 * name carries a content hash, so the platform can serve it with immutable
 * cache headers and authors read the URL from `packageContext.clientModuleUrl`
 * instead of hardcoding it.
 */

/**
 * Specifier schemes that only resolve inside the Worker runtime. `kody:` is
 * the package runtime, `cloudflare:` is workerd, `node:` is nodejs_compat.
 */
const serverOnlySpecifierPrefixes = ['kody:', 'cloudflare:', 'node:'] as const

function isServerOnlySpecifier(specifier: string) {
	return serverOnlySpecifierPrefixes.some((prefix) =>
		specifier.startsWith(prefix),
	)
}

function isStylesheetSpecifier(specifier: string) {
	return /\.css(?:[?#].*)?$/i.test(specifier)
}

function formatSpecifierList(specifiers: Iterable<string>) {
	return [...new Set(specifiers)]
		.sort((left, right) => left.localeCompare(right))
		.map((specifier) => `"${specifier}"`)
		.join(', ')
}

type ClientGraphProblem = {
	modulePath: string
	specifiers: Array<string>
}

const collectServerOnlyImports = Effect.fn(
	'module-graph-client-bundle.collectServerOnlyImports',
)(function* (input: { files: Record<string, string>; reachable: Set<string> }) {
	const serverOnly: Array<ClientGraphProblem> = []
	const stylesheets: Array<ClientGraphProblem> = []
	for (const modulePath of [...input.reachable].sort()) {
		if (isTypeDeclarationFilePath(modulePath)) continue
		const source = input.files[modulePath]
		if (source == null) continue
		const serverOnlySpecifiers = new Set<string>()
		const stylesheetSpecifiers = new Set<string>()
		for (const node of yield* collectLiteralImportNodes(source)) {
			if (isServerOnlySpecifier(node.specifier)) {
				serverOnlySpecifiers.add(node.specifier)
			} else if (isStylesheetSpecifier(node.specifier)) {
				stylesheetSpecifiers.add(node.specifier)
			}
		}
		if (serverOnlySpecifiers.size > 0) {
			serverOnly.push({
				modulePath,
				specifiers: [...serverOnlySpecifiers],
			})
		}
		if (stylesheetSpecifiers.size > 0) {
			stylesheets.push({
				modulePath,
				specifiers: [...stylesheetSpecifiers],
			})
		}
	}
	return { serverOnly, stylesheets }
})

function formatProblems(problems: Array<ClientGraphProblem>) {
	return problems
		.map(
			(problem) =>
				`${problem.modulePath}: ${formatSpecifierList(problem.specifiers)}`,
		)
		.join('; ')
}

const assertClientGraphIsBrowserSafe = Effect.fn(
	'module-graph-client-bundle.assertClientGraphIsBrowserSafe',
)(function* (input: {
	files: Record<string, string>
	reachable: Set<string>
	bundleLabel: string
}) {
	const { serverOnly, stylesheets } = yield* collectServerOnlyImports(input)
	if (serverOnly.length > 0) {
		return yield* Effect.fail(
			new Error(
				`${input.bundleLabel} imports server-only modules that cannot run in the browser (${formatProblems(
					serverOnly,
				)}). ` +
					'Keep kody:runtime, kody:@ package imports, cloudflare:*, and node:* in the Worker entry (kody.app.entry) and expose what the page needs over fetch or the realtime facet. ' +
					'If a client module needs a URL from a server-only route contract, pass that href as a prop instead of importing the server module.',
			),
		)
	}
	if (stylesheets.length > 0) {
		return yield* Effect.fail(
			new Error(
				`${input.bundleLabel} imports stylesheets (${formatProblems(
					stylesheets,
				)}), which the client bundle does not process. ` +
					'Put the .css file in the kody.app.assets directory and link it from the page, or inline the styles.',
			),
		)
	}
})

function collectBrowserBundleFiles(input: {
	sourceFiles: Record<string, string>
	reachable: Set<string>
}) {
	const files: Record<string, string> = {}
	for (const [filePath, content] of Object.entries(input.sourceFiles)) {
		const normalizedPath = normalizePackageWorkspacePath(filePath)
		// Wrangler config would flip the bundler into nodejs_compat mode; the
		// browser bundle must always target the browser platform.
		if (wranglerConfigPaths.includes(normalizedPath)) continue
		if (
			isBundlerRootConfigPath(normalizedPath) ||
			isBundlerRootDependencyPath(normalizedPath) ||
			input.reachable.has(normalizedPath)
		) {
			files[normalizedPath] = content
		}
	}
	return files
}

/**
 * Whether a bare specifier is covered by a declared external: the external
 * itself or one of its subpaths (`preact` covers `preact/hooks`).
 */
export function isDeclaredClientExternal(
	specifier: string,
	externals: ReadonlyArray<string>,
) {
	return externals.some(
		(external) =>
			specifier === external || specifier.startsWith(`${external}/`),
	)
}

type EsbuildResolveArgs = { path: string }
type EsbuildPluginBuild = {
	onResolve(
		options: { filter: RegExp },
		callback: (
			args: EsbuildResolveArgs,
		) => { path: string; external: true } | undefined,
	): void
}

/**
 * Marks declared externals (exact specifier or a subpath of it) as external
 * for esbuild. The bundler's own `externals` option matches by raw string
 * prefix, so `preact` would also externalize `preact-render-to-string`,
 * which then fails the post-bundle check even though the author meant to
 * inline it. This plugin applies the same rule as `isDeclaredClientExternal`,
 * so what stays external is exactly what the import map is expected to map.
 */
export function createClientExternalsPlugin(externals: ReadonlyArray<string>) {
	return {
		name: 'kody-package-app-client-externals',
		setup(build: EsbuildPluginBuild) {
			// Bare specifiers only: relative and absolute paths never match.
			build.onResolve({ filter: /^[^./]/ }, (args) =>
				isDeclaredClientExternal(args.path, externals)
					? { path: args.path, external: true }
					: undefined,
			)
		},
	}
}

const assertBrowserBundleHasNoUnresolvedImports = Effect.fn(
	'module-graph-client-bundle.assertBrowserBundleHasNoUnresolvedImports',
)(function* (input: {
	modules: WorkerLoaderModules
	bundleLabel: string
	externals: ReadonlyArray<string>
	sourceFiles: Record<string, string>
}) {
	const serverOnly = new Set<string>()
	const unresolved = new Set<string>()
	for (const [, source] of iterateModuleSourceTexts(input.modules)) {
		for (const node of yield* collectLiteralImportNodes(source)) {
			if (isServerOnlySpecifier(node.specifier)) {
				serverOnly.add(node.specifier)
			} else if (
				isBarePackageImportSpecifier(node.specifier) &&
				!isDeclaredClientExternal(node.specifier, input.externals)
			) {
				unresolved.add(node.specifier)
			}
		}
	}
	if (serverOnly.size > 0) {
		return yield* Effect.fail(
			new Error(
				`${input.bundleLabel} still references server-only modules after bundling (${formatSpecifierList(
					serverOnly,
				)}). A dependency pulled them in; pick a browser-compatible package or move that code to the Worker entry.`,
			),
		)
	}
	if (unresolved.size > 0) {
		const unresolvedSpecifiers = [...unresolved].sort((left, right) =>
			left.localeCompare(right),
		)
		return yield* Effect.try({
			try: () =>
				throwUnresolvedBarePackageImportsError({
					message: `${input.bundleLabel} still contains unresolved bare package imports after bundling (${formatSpecifierList(
						unresolved,
					)}). Declare the dependency in package.json so publish can install and inline it, list it under kody.app.client.externals and resolve it with an import map on the page, or import it from a full https:// URL the browser can load.`,
					unresolvedSpecifiers,
					sourceFiles: input.sourceFiles,
					clientExternals: input.externals,
				}),
			catch: toEffectError,
		})
	}
})

/**
 * Reads a `kody.wasm` external with target `client` or `both` when a `?url`
 * import reaches it. Publish checks stored its bytes first.
 */
function createClientWasmExternalReader(input: {
	env: Env | undefined
	rootPackage: ReturnType<typeof readRootPackage>
	bundleLabel: string
}) {
	const externals = input.rootPackage
		? readPackageWasmExternals(input.rootPackage.manifest).filter(
				(external) => external.target !== 'server',
			)
		: []
	const scope = {}
	return (path: string) =>
		runEdge(
			Effect.gen(function* () {
				const external = externals.find(
					(candidate) => normalizePackageWorkspacePath(candidate.path) === path,
				)
				if (!external) return undefined
				if (!input.env) {
					return yield* Effect.fail(
						new Error(
							`${input.bundleLabel} needs the stored kody.wasm external "${external.path}", which this build cannot read.`,
						),
					)
				}
				const env = input.env
				const files = yield* loadPackageWasmExternalFiles({
					env,
					externals: [external],
					scope,
					side: 'client',
				})
				const content = files[external.path]
				return content == null
					? undefined
					: snapshotStringToBytes(content, path)
			}),
		)
}

export const buildKodyAppClientBundle = Effect.fn(
	'module-graph-client-bundle.buildKodyAppClientBundle',
)(function* (input: {
	sourceFiles: Record<string, string>
	entryPoint: string
	/** Reads `kody.wasm` externals with a browser target from `PACKAGE_WASM`. */
	env?: Env
}) {
	const bundleLabel = `Saved package app client "${normalizePackageWorkspacePath(
		input.entryPoint,
	)}" bundle`
	const entryPoint = resolveWorkspaceSourceFilePath({
		files: input.sourceFiles,
		path: input.entryPoint,
	})
	if (!entryPoint) {
		return yield* Effect.fail(
			new Error(
				`${bundleLabel} entry was not found in the package source. Point package.json#kody.app.client at a .ts, .tsx, .js, or .jsx file in the repo.`,
			),
		)
	}
	const rootPackage = readRootPackage(input.sourceFiles)
	const reachable = yield* collectReachableSourceFilePaths({
		files: input.sourceFiles,
		entryPoint,
		rootPackage,
	})
	yield* assertClientGraphIsBrowserSafe({
		files: input.sourceFiles,
		reachable,
		bundleLabel,
	})
	const files = collectBrowserBundleFiles({
		sourceFiles: input.sourceFiles,
		reachable,
	})
	assertNoPlatformSuppliedNodeModules({
		snapshotFiles: input.sourceFiles,
		bundlerFiles: files,
		bundleLabel,
	})
	// Externals come from the manifest in the files being built (not a cached
	// manifest) so a republish that changes them rebuilds against itself.
	const externals = rootPackage
		? getPackageAppClientExternals(rootPackage.manifest)
		: []
	// Keep the experimental bundler out of the Worker's top-level deploy graph.
	const { createWorker } = yield* outbound(
		'packageClientBundle.importWorkerBundler',
		() => importWorkerBundler(),
		{ timeout: outboundTimeoutMs.durableObject },
	).pipe(Effect.mapError(outboundCause))
	const wasmModules = new Map<string, BundledWasmModule>()
	const bundle = yield* outbound(
		'packageClientBundle.createWorker',
		() =>
			createWorker({
				files,
				entryPoint,
				bundle: true,
				target: 'es2022',
				...createPackageAppJsxBundleOptions(input.sourceFiles),
				__dangerouslyUseEsBuildPluginsDoNotUseOrYouWillBeFired: [
					...(externals.length > 0
						? [createClientExternalsPlugin(externals)]
						: []),
					createWasmUrlPlugin({
						files: input.sourceFiles,
						collected: wasmModules,
						readExternal: createClientWasmExternalReader({
							env: input.env,
							rootPackage,
							bundleLabel,
						}),
					}),
					createUnsupportedImportsPlugin({ files, side: 'client' }),
					createNodeModulesResolutionPlugin(files),
				],
			}),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
	const bundledModule = bundle.modules[bundle.mainModule]
	const source =
		typeof bundledModule === 'string'
			? bundledModule
			: typeof bundledModule?.js === 'string'
				? bundledModule.js
				: null
	if (source == null) {
		return yield* Effect.fail(
			new Error(
				`${bundleLabel} produced no JavaScript output for "${entryPoint}".`,
			),
		)
	}
	const modules: WorkerLoaderModules = { [bundle.mainModule]: source }
	yield* assertBrowserBundleHasNoUnresolvedImports({
		modules,
		bundleLabel,
		externals,
		sourceFiles: input.sourceFiles,
	})
	const hash = (yield* sha256Base64Url(source)).slice(0, clientModuleHashLength)
	const mainModule = buildPackageAppClientModuleName(hash)
	const clientModules: WorkerLoaderModules = { [mainModule]: source }
	// Same content-addressed paths as server Wasm, so artifact storage and
	// the denylist treat both alike; the asset route serves them by hash.
	for (const module of wasmModules.values()) {
		clientModules[bundledWasmModulePath(module.sha256)] = {
			wasm: module.bytes.slice().buffer,
		}
	}
	return {
		mainModule,
		modules: clientModules,
		dependencies: [],
	}
})
