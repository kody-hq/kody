import { AuthorizationError } from '#worker/authorization/authorize.ts'
import type { AutomationInternalHandler } from '#worker/execution-contexts/automation-settings.ts'
import { isRetryableD1LockError } from '#worker/d1-retry.ts'
import type { PackageAppRunLocation } from '#worker/package-app-public-url.ts'
import { loadLocalExecuteRuntimeSupport } from '#worker/local-execute-runtime-support-load.ts'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import { signLocalExecutePackageBindings } from './local-execute-package-binding.ts'
import { signLocalExecuteWasmGrant } from './local-execute-package-wasm-grant.ts'
import {
	buildPackageWasmR2Key,
	getPackageWasmBucket,
} from './package-wasm-modules.ts'
import { packageSpecifierPrefix } from './package-import-resolution.ts'
import {
	collectDynamicImportExpressionNodes,
	collectLiteralImportNodes,
} from './import-specifiers.ts'
import {
	assertNoKodyVirtualModuleReference,
	prepareKodyGraphFiles,
	type KodyGraphModuleRole,
	type PreparedKodyGraph,
} from './module-graph-import-rewriting.ts'
import {
	createPackageProxyPathSegment,
	createRelativeImportSpecifier,
	joinPath,
	normalizeWorkspaceModulePath,
	packageImportProxyPrefix,
	packageRuntimeModulePrefix,
	packageSourcePrefix,
	resolveRelativeModulePath,
	runtimeModulePath,
} from './module-graph-paths.ts'
import { rewriteLocalExecuteModuleForSecretAwareFetch } from './rewrite-local-execute-secret-fetch.ts'
import {
	createPackageImportProxySource,
	createRuntimeModuleReexportSource,
	isKodyPublicRuntimeModulePath,
	isKodyRuntimeModulePath,
	parsePackageRuntimeModulePathPackageId,
} from './runtime-source-modules.ts'
import { publishedRuntimeBundleMissingMessage } from './published-source-dependencies.ts'
import { collectStaticKodyPackageImportsFromFiles } from './static-kody-imports.ts'

/** Host module name the CLI registers in local workerd (`localWorkerModuleNames.runtime`). */
export const localExecuteHostRuntimeModuleName = 'kody:runtime'

/**
 * A Wasm module in a graph. Bytes stored in `PACKAGE_WASM` stay out of the
 * JSON: the CLI fetches them by sha256 with the `grant` signed for it.
 */
export type LocalExecutePackageWasm = {
	sha256: string
	byteSize: number
	/** The bytes, when they are not in `PACKAGE_WASM`. */
	base64?: string
	/** Added at sign time to modules without `base64`. */
	grant?: string
}

export type LocalExecutePackageModule =
	| { name: string; esModule: string; wasm?: never }
	| { name: string; wasm: LocalExecutePackageWasm; esModule?: never }

export type LocalExecutePackageGraph = {
	modules: Array<LocalExecutePackageModule>
	imports: Array<string>
	warnings: Array<string>
	/**
	 * Package id → signed local-execute binding (`kpb1.…`). Empty when the
	 * graph has no packages. CLI uses these to stamp CapabilityProxy calls
	 * without parsing shim source.
	 */
	packageBindings: Record<string, string>
	/**
	 * `kody:@…` specifier → package id for that export's package. Lets the CLI
	 * pick the binding for a local package run / facade rewrite.
	 */
	packageIdsByImport: Record<string, string>
	/**
	 * Saved packages the code imports directly. Origin keeps this for run
	 * attribution; it is not part of the HTTP response.
	 */
	entryPackageIds: Array<string>
	firstBundleMissingDependencyIds?: { id: string; name: string }
}

/**
 * A package graph before it is signed for one caller: the heavy part of a
 * graph build. It depends only on the org, the base URL, the imports, and
 * each imported package's serving commit, so it is what the package graph
 * cache stores. {@link signLocalExecutePackageGraph} adds the caller's
 * signed package bindings and the primary runtime shim.
 */
export type UnsignedLocalExecutePackageGraph = {
	/** Sorted, without the primary runtime shim. */
	modules: Array<LocalExecutePackageModule>
	primaryRuntimePath: string
	/** True when the graph needs the primary shim even with no bindings. */
	includesPrimaryRuntime: boolean
	imports: Array<string>
	packageIdsByImport: Record<string, string>
	graphPackageIds: Array<string>
	entryPackageIds: Array<string>
	firstBundleMissingDependencyIds?: { id: string; name: string }
	/**
	 * Saved packages the build resolved live (by name, at their serving
	 * commit). Published artifact dependencies are pinned by the artifact
	 * and are not listed.
	 */
	resolvedPackageIds: Array<string>
}

export class LocalExecutePackageGraphError extends Error {
	readonly code:
		| 'package_import_unresolved'
		| 'package_import_unpublished'
		| 'unsupported_dynamic_package_import'
		| 'package_graph_resource_limit'
		| 'package_graph_too_large'
		| 'package_wasm_blocked'
	/** Structured detail for the client, sent as the API error's `details`. */
	readonly details: Record<string, unknown> | undefined

	constructor(
		code: LocalExecutePackageGraphError['code'],
		message: string,
		options?: ErrorOptions & { details?: Record<string, unknown> },
	) {
		super(message, options)
		this.name = 'LocalExecutePackageGraphError'
		this.code = code
		this.details = options?.details
	}
}

/**
 * Tiny entry module for package-graph when the caller already knows the
 * `kody:@…` import list and does not want to POST a multi-megabyte bundle
 * (`kody dev` TanStack / React worker builds). Side-effect imports only —
 * enough for the static scanner and `prepareKodyGraphFiles`.
 */
export function synthesizeLocalExecutePackageGraphEntry(
	imports: ReadonlyArray<string>,
): string {
	const unique = uniqueSpecifiers(imports)
	if (unique.length === 0) {
		return 'export default async function main() {}\n'
	}
	const lines = unique.map((specifier) => `import ${JSON.stringify(specifier)}`)
	return `${lines.join('\n')}\nexport default async function main() {}\n`
}

/**
 * The static `kody:@…` imports a package graph build serves for `code`.
 * Rejects literal dynamic saved-package imports, which it cannot bind.
 */
export async function collectLocalExecutePackageGraphImports(code: string) {
	await assertNoLiteralDynamicSavedPackageImports(code)
	const imports = uniqueSpecifiers(
		(await collectStaticKodyPackageImportsFromFiles({ 'entry.ts': code })).map(
			(entry) => entry.specifier,
		),
	)
	// Cached graphs skip the build's source checks, so check the entry here.
	try {
		await assertNoKodyVirtualModuleReference('entry.ts', code)
	} catch (error) {
		throw mapPrepareFailure(error, imports)
	}
	return imports
}

/**
 * The graph for an entry with no `kody:@` imports: only the gateway-fetch
 * runtime shim. Ad-hoc scripts that call ambient `fetch` with `{{secret:…}}`
 * placeholders still need globalThis.fetch wrapped so the hop expands on
 * origin (or fails closed) instead of sending the raw template to a third
 * party (kody#3020).
 */
export const emptyUnsignedLocalExecutePackageGraph: UnsignedLocalExecutePackageGraph =
	{
		modules: [],
		primaryRuntimePath: runtimeModulePath,
		includesPrimaryRuntime: true,
		imports: [],
		packageIdsByImport: {},
		graphPackageIds: [],
		entryPackageIds: [],
		resolvedPackageIds: [],
	}

/**
 * Resolve published, stamped `kody:@…` modules for CLI `execute --local`
 * embedding. Does not execute the user module and does not claim a dynamic
 * worker day. This is the heavy, memory-hungry part of a graph build, so it
 * runs only in a throwaway isolate
 * (`#worker/package-runtime/isolated-local-execute-package-graph.ts`).
 */
export async function buildUnsignedLocalExecutePackageGraph(input: {
	env: Env
	baseUrl: string
	userId: string
	code: string
	internalAutomationHandler?: AutomationInternalHandler | null
}): Promise<UnsignedLocalExecutePackageGraph> {
	const staticImports = await collectLocalExecutePackageGraphImports(input.code)
	if (staticImports.length === 0) return emptyUnsignedLocalExecutePackageGraph
	const sourceFiles = { 'entry.ts': input.code }

	const {
		rewriteInlinedLocalExecuteBundleSource,
		createLocalExecutePackageRuntimeModuleSource,
	} = await loadLocalExecuteRuntimeSupport()

	let prepared: Awaited<ReturnType<typeof prepareKodyGraphFiles>>
	try {
		prepared = await prepareKodyGraphFiles({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			sourceFiles,
			entryPoint: 'entry.ts',
			...(input.internalAutomationHandler
				? { internalAutomationHandler: input.internalAutomationHandler }
				: {}),
		})
	} catch (error) {
		throw mapPrepareFailure(error, staticImports)
	}

	const modulesByName = new Map<string, string>()
	const wasmBytesByName = new Map<string, Uint8Array>()
	const runtimeModulePaths: Array<string> = []
	for (const [modulePath, source] of Object.entries(prepared.files)) {
		const normalized = normalizeWorkspaceModulePath(modulePath)
		if (
			shouldOmitLocalExecutePreparedModule(
				normalized,
				prepared.moduleRoles.get(modulePath),
			)
		) {
			continue
		}
		if (isKodyRuntimeModulePath(normalized)) {
			runtimeModulePaths.push(normalized)
			continue
		}
		if (normalized.endsWith('.wasm')) {
			wasmBytesByName.set(normalized, snapshotStringToBytes(source, normalized))
			continue
		}
		const packageRuntimeId = parsePackageRuntimeModulePathPackageId(normalized)
		modulesByName.set(
			normalized,
			packageRuntimeId != null
				? createLocalExecutePackageRuntimeModuleSource(packageRuntimeId)
				: source,
		)
	}

	// workerd path-joins bare `kody:runtime` from path-like module names
	// (`.__kody_virtual__/…`, `.__published_bundle__/…`). Put the CapabilityProxy
	// shim once at the primary runtime path with a relative import to the host
	// `kody:runtime` module; nested published-bundle copies re-export that root
	// (same shape as cloud stamp hydration).
	const primaryRuntimePath =
		pickLocalExecutePrimaryRuntimePath(runtimeModulePaths)
	for (const modulePath of runtimeModulePaths) {
		if (modulePath === primaryRuntimePath) continue
		modulesByName.set(
			modulePath,
			createRuntimeModuleReexportSource(modulePath, primaryRuntimePath),
		)
	}

	const packageIdsByPrefix = collectPackageIdsByModulePrefix(
		modulesByName.keys(),
	)
	const packageIdByModulePath = new Map<string, string>()
	const packageIdsByImport = new Map<string, string>()

	for (const specifier of staticImports) {
		const proxyPath = joinPath(
			packageImportProxyPrefix,
			`${createPackageProxyPathSegment(specifier)}.js`,
		)
		const proxySource = prepared.files[proxyPath]
		if (typeof proxySource !== 'string') {
			throw new LocalExecutePackageGraphError(
				'package_import_unresolved',
				`Could not resolve saved package import ${specifier} for local execute.`,
			)
		}
		const targetPath = readProxyTargetAbsolutePath(proxyPath, proxySource)
		if (targetPath == null || !targetPath.includes('/.__published_bundle__/')) {
			throw new LocalExecutePackageGraphError(
				'package_import_unpublished',
				`Saved package import ${specifier} has no published importable-module artifact for local execute. Publish the package export, then retry.`,
			)
		}
		if (!modulesByName.has(targetPath)) {
			throw new LocalExecutePackageGraphError(
				'package_import_unpublished',
				`Saved package import ${specifier} is missing its published artifact modules for local execute. Retry later or report it if it persists.`,
			)
		}
		const meteredPackageId = readMeteredProxyPackageId(proxySource)
		if (meteredPackageId) {
			const prefix = packagePrefixForPublishedModule(targetPath)
			if (prefix) packageIdsByPrefix.set(prefix, meteredPackageId)
			packageIdByModulePath.set(targetPath, meteredPackageId)
			packageIdsByImport.set(specifier, meteredPackageId)
		}
		// Alias the exact `kody:@…` specifier the CLI embeds next to user code.
		// Use an unmetered re-export so local workerd does not need cloud
		// static-call metering helpers from the shared runtime. Target must be
		// relative: workerd treats `.__kody_packages__/…` as a relative-path
		// reference from the alias module, not an exact module-name lookup.
		modulesByName.set(
			specifier,
			createPackageImportProxySource({
				targetPath: createRelativeImportSpecifier(specifier, targetPath),
			}),
		)
	}

	// Dropbox-style published bundles inline `.__kody_virtual__/runtime.js`.
	// Rewrite those preambles onto the CapabilityProxy shim so --local does
	// not depend on cloud's ALS preload (kody#2810 residual / inlined CAF).
	for (const [modulePath, source] of modulesByName.entries()) {
		if (isKodyRuntimeModulePath(modulePath)) continue
		if (parsePackageRuntimeModulePathPackageId(modulePath) != null) continue
		const rewritten = await rewriteInlinedLocalExecuteBundleSource({
			modulePath,
			source,
			primaryRuntimePath,
		})
		if (rewritten.rewritten) {
			modulesByName.set(modulePath, rewritten.source)
			if (rewritten.packageId) {
				packageIdByModulePath.set(modulePath, rewritten.packageId)
				const prefix = packagePrefixForPublishedModule(modulePath)
				if (prefix) packageIdsByPrefix.set(prefix, rewritten.packageId)
			}
		}
	}

	// Fill packageIdsByImport from rewritten / prefix package ids when the
	// import proxy did not expose a metered package id.
	for (const specifier of staticImports) {
		if (packageIdsByImport.has(specifier)) continue
		const aliasSource = modulesByName.get(specifier)
		if (typeof aliasSource !== 'string') continue
		const targetPath = readProxyTargetAbsolutePath(specifier, aliasSource)
		if (!targetPath) continue
		const packageId =
			packageIdByModulePath.get(targetPath) ??
			packageIdForModulePath(targetPath, packageIdsByPrefix)
		if (packageId) packageIdsByImport.set(specifier, packageId)
	}

	// Secret-bearing ambient fetch: cloud expands placeholders at the fetch
	// gateway; local ambient fetch does not. Rebind published modules onto
	// CapabilityProxy gatewayFetch and rewrite quoted `{{secret:…}}` literals
	// to `__kodySecretRef(...)` so the resolvable template never leaves origin
	// via ambient workerd fetch (kody#2808).
	for (const [modulePath, source] of modulesByName.entries()) {
		if (!shouldRewritePublishedModuleForSecretAwareFetch(modulePath)) {
			continue
		}
		const packageId =
			packageIdByModulePath.get(modulePath) ??
			packageIdForModulePath(modulePath, packageIdsByPrefix)
		const rewritten = await rewriteLocalExecuteModuleForSecretAwareFetch({
			modulePath,
			source,
			primaryRuntimePath,
			packageId,
		})
		if (rewritten.rewritten) {
			modulesByName.set(modulePath, rewritten.source)
		}
	}

	// Every package this graph serves gets a binding at sign time.
	const graphPackageIds = new Set<string>([
		...packageIdsByPrefix.values(),
		...packageIdByModulePath.values(),
	])
	for (const modulePath of modulesByName.keys()) {
		const packageRuntimeId = parsePackageRuntimeModulePathPackageId(modulePath)
		if (packageRuntimeId) graphPackageIds.add(packageRuntimeId)
	}
	// Published bundles can inline other packages' facades; their ids come
	// from bundler provenance (loaded rows and recorded dependencies), never
	// from strings in module source.
	for (const loaded of prepared.packages.values()) {
		graphPackageIds.add(loaded.row.id)
	}
	for (const dependency of prepared.publishedArtifactDependencies) {
		if (dependency.packageId?.trim()) graphPackageIds.add(dependency.packageId)
	}
	// The entry code is ad hoc, so its direct imports are the run's entries
	// (`credentialNeedsEntryPackageIds`); each binding carries them so
	// CapabilityProxy reads a dependency's mappings from its entry. Order them
	// like hosted bundle dependencies (kodyId, then sourceId) so first entry
	// wins picks the same entry in both.
	const entryRows = new Map(
		[...prepared.packages.values()].map((loaded) => [
			loaded.row.id,
			loaded.row,
		]),
	)
	const entryPackageIds = [
		...new Set(
			staticImports.flatMap((specifier) => {
				const packageId = packageIdsByImport.get(specifier)
				return packageId ? [packageId] : []
			}),
		),
	].sort((left, right) => {
		const a = entryRows.get(left)
		const b = entryRows.get(right)
		return (
			(a?.kodyId ?? left).localeCompare(b?.kodyId ?? right) ||
			(a?.sourceId ?? left).localeCompare(b?.sourceId ?? right)
		)
	})
	await assertLocalExecuteModuleGraphIsClosed({
		modulesByName,
		wasmModuleNames: new Set(wasmBytesByName.keys()),
		entryModuleNames: staticImports,
		primaryRuntimePath,
		prepared,
	})
	const modules: Array<LocalExecutePackageModule> = [
		...[...modulesByName.entries()].map(([name, esModule]) => ({
			name,
			esModule,
		})),
		...(await Promise.all(
			[...wasmBytesByName.entries()].map(async ([name, bytes]) => ({
				name,
				wasm: await describeLocalExecuteWasm(input.env, bytes),
			})),
		)),
	].sort((left, right) => left.name.localeCompare(right.name))

	return {
		modules,
		primaryRuntimePath,
		includesPrimaryRuntime: runtimeModulePaths.includes(primaryRuntimePath),
		imports: staticImports,
		packageIdsByImport: Object.fromEntries(
			[...packageIdsByImport.entries()].sort(([left], [right]) =>
				left.localeCompare(right),
			),
		),
		graphPackageIds: [...graphPackageIds].sort(),
		entryPackageIds,
		firstBundleMissingDependencyIds: prepared.firstBundleMissingDependencyIds,
		resolvedPackageIds: [...prepared.packages.values()]
			.map((loaded) => loaded.row.id)
			.sort(),
	}
}

async function describeLocalExecuteWasm(
	env: Env,
	bytes: Uint8Array,
): Promise<LocalExecutePackageWasm> {
	const sha256 = await sha256Hex(bytes as Uint8Array<ArrayBuffer>)
	const stored = await getPackageWasmBucket(env).head(
		buildPackageWasmR2Key(sha256),
	)
	return stored
		? { sha256, byteSize: bytes.byteLength }
		: { sha256, byteSize: bytes.byteLength, base64: bytesToBase64(bytes) }
}

/**
 * Sign one binding per package the graph serves for this caller and embed
 * them in the primary shim (module-private, never exported). Nested runtime
 * copies re-export the primary, so they share its bindings. Cheap: runs in
 * the API isolate for every request, cached graph or not.
 */
export async function signLocalExecutePackageGraph(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	graph: UnsignedLocalExecutePackageGraph
	/**
	 * Org and actor the CLI authenticated as. The shim sends the signed
	 * binding in place of the bare package id, so CapabilityProxy can tell
	 * which package a call comes from without trusting sandbox code.
	 */
	subject: { org: string; actor: string | null }
	/** App locations for the graph's packages (`resolvePackageAppRunLocations`). */
	packageApps?: Record<string, PackageAppRunLocation>
}): Promise<LocalExecutePackageGraph> {
	const { graph } = input
	const { createLocalExecuteRuntimeShimSource } =
		await loadLocalExecuteRuntimeSupport()
	const packageBindings = await signLocalExecutePackageBindings({
		env: input.env,
		packageIds: graph.graphPackageIds,
		subject: input.subject,
		entryPackageIds: graph.entryPackageIds,
	})
	const modules = await Promise.all(
		graph.modules.map(async (module) =>
			module.wasm === undefined || module.wasm.base64 !== undefined
				? module
				: {
						name: module.name,
						wasm: {
							...module.wasm,
							grant: await signLocalExecuteWasmGrant({
								env: input.env,
								sha256: module.wasm.sha256,
								subject: input.subject,
							}),
						},
					},
		),
	)
	if (graph.includesPrimaryRuntime || packageBindings.size > 0) {
		modules.push({
			name: graph.primaryRuntimePath,
			esModule: createLocalExecuteRuntimeShimSource(graph.primaryRuntimePath, {
				packageBindings: Object.fromEntries(packageBindings),
				packageApps: input.packageApps,
			}),
		})
		modules.sort((left, right) => left.name.localeCompare(right.name))
	}
	return {
		modules,
		imports: [...graph.imports],
		warnings: [],
		packageBindings: Object.fromEntries(packageBindings),
		packageIdsByImport: { ...graph.packageIdsByImport },
		entryPackageIds: [...graph.entryPackageIds],
		firstBundleMissingDependencyIds: graph.firstBundleMissingDependencyIds,
	}
}

async function assertNoLiteralDynamicSavedPackageImports(code: string) {
	for (const node of await collectDynamicImportExpressionNodes(code)) {
		if (node.literalSpecifier?.startsWith(packageSpecifierPrefix)) {
			throw new LocalExecutePackageGraphError(
				'unsupported_dynamic_package_import',
				`Local execute cannot bind literal dynamic import(${JSON.stringify(node.literalSpecifier)}) yet — use a static import.`,
			)
		}
	}
}

function uniqueSpecifiers(specifiers: ReadonlyArray<string>) {
	return [...new Set(specifiers)].sort((left, right) =>
		left.localeCompare(right),
	)
}

const relativeSpecifierCandidatePattern = /["'`](\.\.?\/[^"'`\n]*)["'`]/g

/**
 * Every relative import reachable from the entry's `kody:@…` aliases must
 * name a served module. workerd would otherwise fail on the caller's machine
 * with "No such module" after this route answered 200, which is how a layout
 * that `shouldOmitLocalExecutePreparedModule` did not know went unnoticed. A
 * module Kody prepared but did not serve throws a plain error, a server fault,
 * because the caller cannot fix a dropped module. A published artifact that
 * imports a file Kody never had is the package's bug, a typed client error.
 *
 * The first pass avoids parsing: it follows every quoted relative string that
 * names a served module and parses a module only when one names nothing. That
 * can reach modules no import reaches, so a miss it finds is confirmed by a
 * second pass that follows parsed static imports only, the ones workerd links
 * before running anything. A complete graph costs no parse.
 */
async function assertLocalExecuteModuleGraphIsClosed(input: {
	modulesByName: ReadonlyMap<string, string>
	wasmModuleNames: ReadonlySet<string>
	entryModuleNames: ReadonlyArray<string>
	primaryRuntimePath: string
	prepared: Pick<PreparedKodyGraph, 'files' | 'moduleRoles'>
}) {
	const { prepared, ...scan } = input
	if ((await findUnservedImport({ ...scan, parseEveryModule: false })) == null)
		return
	const unserved = await findUnservedImport({
		...scan,
		parseEveryModule: true,
	})
	if (unserved == null) return
	const preparedRoleByPath = new Map(
		Object.keys(prepared.files).map((modulePath) => [
			normalizeWorkspaceModulePath(modulePath),
			prepared.moduleRoles.get(modulePath),
		]),
	)
	if (
		preparedRoleByPath.get(unserved.modulePath) === 'published-artifact' &&
		!preparedRoleByPath.has(unserved.target)
	) {
		throw new LocalExecutePackageGraphError(
			'package_import_unresolved',
			`Saved package import ${unserved.entry} cannot run: its published bundle imports "${unserved.specifier}", a file the bundle does not contain. The package author must add the file or fix the import path, then publish the package again.`,
			{
				details: {
					import: unserved.entry,
					importer: unserved.modulePath,
					specifier: unserved.specifier,
				},
			},
		)
	}
	throw new Error(
		`Local execute package graph is incomplete: "${unserved.modulePath}" imports "${unserved.specifier}", but "${unserved.target}" is not among the served modules.`,
	)
}

async function findUnservedImport(input: {
	modulesByName: ReadonlyMap<string, string>
	wasmModuleNames: ReadonlySet<string>
	entryModuleNames: ReadonlyArray<string>
	primaryRuntimePath: string
	parseEveryModule: boolean
}) {
	const { modulesByName, primaryRuntimePath } = input
	const visited = new Set<string>()
	const pending = input.entryModuleNames.map((entry) => ({
		modulePath: entry,
		entry,
	}))
	while (pending.length > 0) {
		const { modulePath, entry } = pending.pop()!
		if (visited.has(modulePath)) continue
		visited.add(modulePath)
		// The primary runtime shim joins the graph when it is signed.
		const source = modulesByName.get(modulePath)
		if (source == null) continue
		if (!input.parseEveryModule) {
			const candidateTargets: Array<string> = []
			let hasUnservedCandidate = false
			for (const match of source.matchAll(relativeSpecifierCandidatePattern)) {
				const target = resolveRelativeModulePath(modulePath, match[1] ?? '')
				if (target == null) continue
				if (modulesByName.has(target)) candidateTargets.push(target)
				else if (input.wasmModuleNames.has(target)) continue
				else if (target !== primaryRuntimePath) hasUnservedCandidate = true
			}
			if (!hasUnservedCandidate) {
				pending.push(
					...candidateTargets.map((target) => ({ modulePath: target, entry })),
				)
				continue
			}
		}
		// A module that does not parse yields no imports; workerd reports it.
		for (const { specifier, kind } of await collectLiteralImportNodes(source, {
			filePath: modulePath,
		})) {
			if (kind !== 'static') continue
			const target = resolveRelativeModulePath(modulePath, specifier)
			if (target == null || target === primaryRuntimePath) continue
			if (input.wasmModuleNames.has(target)) continue
			if (!modulesByName.has(target)) {
				return { modulePath, specifier, target, entry }
			}
			pending.push({ modulePath: target, entry })
		}
	}
	return null
}

/**
 * Whether local execute leaves a prepared module out of the served graph. It
 * serves published artifacts and the runtime modules they import; root and
 * package source, npm dependency copies, and cloud import proxies stay out.
 * A module with no role is served: an unneeded module costs bytes, a dropped
 * one fails in the caller's workerd.
 */
export function shouldOmitLocalExecutePreparedModule(
	modulePath: string,
	role: KodyGraphModuleRole | undefined,
) {
	if (modulePath === 'package.json') return true
	if (isKodyPublicRuntimeModulePath(modulePath)) return true
	if (isKodyRuntimeModulePath(modulePath)) return false
	if (parsePackageRuntimeModulePathPackageId(modulePath) != null) return false
	switch (role) {
		case 'root-config':
		case 'root-dependency':
		case 'root-source':
		case 'public-runtime':
		// Cloud import proxies are replaced by `kody:@…` aliases in the response.
		case 'import-proxy':
		// Prefer published importable-module artifacts only: omit live package
		// source and npm dependency copies from a rebuild miss.
		case 'package-source':
			return true
		case 'runtime':
		case 'package-runtime':
		case 'published-artifact':
		case undefined:
			return false
	}
}

function shouldRewritePublishedModuleForSecretAwareFetch(modulePath: string) {
	if (isKodyRuntimeModulePath(modulePath)) return false
	if (parsePackageRuntimeModulePathPackageId(modulePath) != null) return false
	if (modulePath.startsWith(packageSpecifierPrefix)) return false
	return modulePath.includes('/.__published_bundle__/')
}

function collectPackageIdsByModulePrefix(modulePaths: Iterable<string>) {
	const packageIdsByPrefix = new Map<string, string>()
	const marker = `/${packageRuntimeModulePrefix}/`
	for (const modulePath of modulePaths) {
		const packageId = parsePackageRuntimeModulePathPackageId(modulePath)
		if (!packageId) continue
		const index = modulePath.lastIndexOf(marker)
		const prefix = index >= 0 ? modulePath.slice(0, index) : ''
		packageIdsByPrefix.set(prefix, packageId)
	}
	return packageIdsByPrefix
}

function packagePrefixForPublishedModule(modulePath: string) {
	const bundleIndex = modulePath.indexOf('/.__published_bundle__/')
	if (bundleIndex >= 0) return modulePath.slice(0, bundleIndex)
	const virtualIndex = modulePath.indexOf('/.__kody_virtual__/')
	if (virtualIndex >= 0 && modulePath.includes(`${packageSourcePrefix}/`)) {
		return modulePath.slice(0, virtualIndex)
	}
	return null
}

function packageIdForModulePath(
	modulePath: string,
	packageIdsByPrefix: ReadonlyMap<string, string>,
) {
	let bestPackageId: string | null = null
	let bestPrefixLength = -1
	for (const [prefix, packageId] of packageIdsByPrefix) {
		if (prefix.length === 0) {
			if (
				bestPrefixLength < 0 &&
				!modulePath.includes(`${packageSourcePrefix}/`) &&
				!modulePath.includes('.__kody_packages__/')
			) {
				bestPackageId = packageId
				bestPrefixLength = 0
			}
			continue
		}
		if (
			(modulePath === prefix || modulePath.startsWith(`${prefix}/`)) &&
			prefix.length > bestPrefixLength
		) {
			bestPackageId = packageId
			bestPrefixLength = prefix.length
		}
	}
	return bestPackageId
}

function readMeteredProxyPackageId(proxySource: string) {
	const match =
		/__kodyMeterStaticPackageExport\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/.exec(
			proxySource,
		)
	if (!match?.[1]) return null
	try {
		return JSON.parse(
			match[1].startsWith("'")
				? `"${match[1].slice(1, -1).replaceAll('"', '\\"')}"`
				: match[1],
		) as string
	} catch {
		return null
	}
}

function readProxyTargetAbsolutePath(proxyPath: string, proxySource: string) {
	const match =
		/export\s*\*\s*from\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/.exec(
			proxySource,
		)
	if (!match?.[1]) return null
	let targetSpecifier: string
	try {
		targetSpecifier = JSON.parse(
			match[1].startsWith("'")
				? `"${match[1].slice(1, -1).replaceAll('"', '\\"')}"`
				: match[1],
		) as string
	} catch {
		return null
	}
	if (targetSpecifier.startsWith('./') || targetSpecifier.startsWith('../')) {
		return resolveRelativeModulePath(proxyPath, targetSpecifier)
	}
	return normalizeWorkspaceModulePath(targetSpecifier)
}

function mapPrepareFailure(
	error: unknown,
	imports: ReadonlyArray<string>,
): LocalExecutePackageGraphError {
	if (error instanceof LocalExecutePackageGraphError) return error
	// Scope/permission denials must surface as AuthorizationError →
	// Open API `insufficient_scope` (names `package:execute`), not as a
	// misleading "package was not found".
	if (error instanceof AuthorizationError) throw error
	// Transient D1 unavailability is not a resolution failure: let the API
	// layer report it as a retryable 503 instead of a 400 that blames the
	// caller's imports.
	if (isRetryableD1LockError(error)) throw error
	const message =
		error instanceof Error
			? error.message
			: 'Could not resolve package imports.'
	const importList = imports.join(', ')
	// Missing published runtime bundle: consumer cannot republish an upstream
	// package. Honest next step matches Open API internal_error copy.
	if (message.includes(publishedRuntimeBundleMissingMessage)) {
		return new LocalExecutePackageGraphError(
			'package_import_unpublished',
			`Saved package import(s) for local execute are missing a published runtime bundle (${importList}). Retry later or report it if it persists.`,
			{ cause: error },
		)
	}
	if (/not found/i.test(message) || /was not found/i.test(message)) {
		return new LocalExecutePackageGraphError(
			'package_import_unresolved',
			`Could not resolve saved package import(s) for local bundling (${importList}): ${message}`,
			{ cause: error },
		)
	}
	if (/sealed secret provider/i.test(message)) {
		return new LocalExecutePackageGraphError(
			'package_import_unresolved',
			message,
			{ cause: error },
		)
	}
	if (
		/unsupported kody package specifier/i.test(message) ||
		/nested dynamic import/i.test(message)
	) {
		return new LocalExecutePackageGraphError(
			'unsupported_dynamic_package_import',
			message,
			{ cause: error },
		)
	}
	return new LocalExecutePackageGraphError(
		'package_import_unresolved',
		`Could not resolve saved package import(s) for local bundling (${importList}): ${message}`,
		{ cause: error },
	)
}

/**
 * Local workerd supplies `kody:runtime` (CapabilityProxy bridge). Stamped
 * packages' published-bundle copies re-export one shim (and one relative hop
 * to host `kody:runtime`). Artifact-only graphs fall back to the shortest
 * path.
 */
export function pickLocalExecutePrimaryRuntimePath(
	paths: ReadonlyArray<string>,
) {
	const normalized = [
		...new Set(paths.map((path) => normalizeWorkspaceModulePath(path))),
	]
	if (normalized.length === 0) return runtimeModulePath
	if (normalized.includes(runtimeModulePath)) return runtimeModulePath
	normalized.sort(
		(left, right) => left.length - right.length || left.localeCompare(right),
	)
	return normalized[0] ?? runtimeModulePath
}
