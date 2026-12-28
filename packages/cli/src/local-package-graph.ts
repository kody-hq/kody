import { bundledWasmModulePath } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	init as initEsModuleLexer,
	parse as parseEsModule,
} from 'es-module-lexer'
import {
	assertTokenSafeApiUrl,
	capabilityProxyUrl,
	localRunFetch,
	type CapabilityProxyClientInput,
} from './capability-proxy.js'
import {
	localWorkerModuleNames,
	type WorkerdPackageModuleFile,
} from './local-runtime-source.js'
import {
	capabilityProxyForbiddenMessage,
	currentStoredTokenLifetimeAlias,
	featureDisabledMessage,
	insufficientScopeMessage,
	profileDenialMessage,
	isScopedApiToken,
	readInsufficientScopeDetails,
	rejectedApiTokenMessage,
	rejectedOauthBearerMessage,
} from './api-token.js'
import {
	formatUnreachableApiMessage,
	requestSentStatus,
	type RequestSentStatus,
} from './network-error.js'
import { cliApiHeaders } from './client-telemetry.js'
import { rateLimitOf, readRateLimit, type RateLimit } from './rate-limit.js'
import { appendEdgeRateLimitHeaders } from './http-error-body.js'
import {
	loadPackageGraphWasm,
	type PackageGraphWasmRef,
} from './local-package-graph-wasm.js'

/** Eager WASM init for es-module-lexer (shared across import scans). */
const esModuleLexerReady = initEsModuleLexer()

/**
 * Open API contract for downloading stamped `kody:@…` modules so
 * `execute --local` can embed them in workerd (no whole-module cloud execute).
 *
 * Platform tracking: https://github.com/kody-hq/kody/issues/2808
 */
/**
 * Module kinds this CLI can embed from a package graph. Origin refuses to
 * send a module kind the client did not list (a CLI without `wasm-modules`
 * never receives Wasm), so add a kind only once local execute can load it.
 */
export const packageGraphClientCapabilitiesHeader = 'x-kody-client-capabilities'
export const packageGraphClientCapabilities = 'esm-modules, wasm-modules'

export const localPackageGraphPath = 'v1/local-execute/package-graph'

/** Linked from user-facing errors when the package-graph API is missing or blocked. */
export const localPackageGraphPlatformIssueUrl =
	'https://github.com/kody-hq/kody/issues/2808'

/**
 * Package-graph requests include the imports that still need published
 * modules (kody#4067). Size does not change the request shape. Callers and
 * tests still reference this constant.
 */
export const packageGraphInlineCodePreferImportsChars = 400_000

/**
 * Tiny entry for package-graph when the full module is too large to POST.
 * Side-effect imports only — enough for origin's static scanner.
 */
export function synthesizePackageGraphEntry(
	imports: ReadonlyArray<string>,
): string {
	const unique = [...new Set(imports)].sort((left, right) =>
		left.localeCompare(right),
	)
	if (unique.length === 0) {
		return 'export default async function main() {}\n'
	}
	const lines = unique.map((specifier) => `import ${JSON.stringify(specifier)}`)
	return `${lines.join('\n')}\nexport default async function main() {}\n`
}

export type LocalPackageModule =
	| {
			/** Exact workerd / Worker Loader module name (often a `kody:@…` specifier). */
			name: string
			/** ESM source embedded in the local workerd config. */
			esModule: string
			wasm?: never
	  }
	| {
			name: string
			/** WebAssembly bytes, embedded as a `wasm` module (a `WebAssembly.Module` default export). */
			wasm: Uint8Array
			esModule?: never
	  }

/**
 * Workerd modules for the `.wasm` files a bundle imports. The bundle imports
 * `./.__kody_wasm__/<sha256>.wasm`, so each module sits beside its importer,
 * the same layout the server bundle uses.
 */
export function bundledWasmPackageModules(
	importerName: string,
	wasmModules: ReadonlyArray<{ sha256: string; bytes: Uint8Array }>,
): Array<LocalPackageModule> {
	const slash = importerName.lastIndexOf('/')
	const dir = slash === -1 ? '' : importerName.slice(0, slash + 1)
	return wasmModules.map((module) => ({
		name: `${dir}${bundledWasmModulePath(module.sha256)}`,
		wasm: module.bytes,
	}))
}

export type LocalPackageGraph = {
	modules: Array<LocalPackageModule>
	imports: Array<string>
	/**
	 * Package id → signed `kpb1.…` binding from origin. Absent/empty on older
	 * origins; CLI treats missing as `{}`.
	 */
	packageBindings?: Record<string, string>
	/**
	 * `kody:@…` specifier → package id. Absent/empty on older origins.
	 */
	packageIdsByImport?: Record<string, string>
	/** Content address origin reported; sent back as `knownRevision`. */
	revision?: string
	/** True when origin confirmed `revision` and only the runtime shim was sent. */
	reused?: true
}

/** Prefix for per-package runtime facade modules in a package-graph response. */
export const packageRuntimeModulePrefix = '.__kody_virtual__/package-runtime'

/**
 * Hex-decode a path key from a package-runtime module file name (worker
 * `decodePathKey` port). Returns null when the value is not valid hex.
 */
function decodePathKey(value: string): string | null {
	const bytes = value.match(/[0-9a-f]{2}/gi)
	if (!bytes || bytes.join('') !== value) return null
	try {
		return new TextDecoder().decode(
			new Uint8Array(bytes.map((byte) => Number.parseInt(byte, 16))),
		)
	} catch {
		return null
	}
}

/**
 * Hex-encode a package id for a package-runtime module path segment (worker
 * `encodePathKey` port).
 */
export function encodePathKey(value: string): string {
	return Array.from(new TextEncoder().encode(value), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
}

/**
 * Read the package id out of a package-runtime module path
 * (`.__kody_virtual__/package-runtime/<hex>.js`, optionally nested).
 */
function parsePackageRuntimeModulePathPackageId(
	modulePath: string,
): string | null {
	const normalized = modulePath.replace(/\\/g, '/').replace(/^\/+/, '')
	const prefix = `${packageRuntimeModulePrefix}/`
	const isPackageRuntimePath =
		normalized.startsWith(prefix) || normalized.includes(`/${prefix}`)
	if (!isPackageRuntimePath) return null
	const fileName = normalized.slice(normalized.lastIndexOf('/') + 1)
	if (!fileName.endsWith('.js')) return null
	return decodePathKey(fileName.slice(0, -'.js'.length))
}

/**
 * Absolute workerd import specifier for a package-runtime facade so path-like
 * `kody:@…` modules do not path-join the facade under themselves.
 */
export function packageRuntimeFacadeImportSpecifier(packageId: string): string {
	return `/${packageRuntimeModulePrefix}/${encodePathKey(packageId)}.js`
}

/**
 * Prefer the root virtual package-runtime facade
 * (`.__kody_virtual__/package-runtime/<hex>.js`). Nested copies under a
 * published-bundle prefix import a sibling `../runtime.js` re-export; when
 * binding probes keep only the primary shim, those nested facades would miss
 * their runtime. Shortest matching path wins (root before nested).
 */
export function resolvePackageRuntimeFacadeImportSpecifier(
	graph: LocalPackageGraph,
	packageId: string,
): string | null {
	let best: string | null = null
	for (const module of graph.modules) {
		if (parsePackageRuntimeModulePathPackageId(module.name) !== packageId) {
			continue
		}
		const specifier = module.name.startsWith('/')
			? module.name
			: `/${module.name}`
		if (best === null || specifier.length < best.length) {
			best = specifier
		}
	}
	return best
}

/**
 * Rewrite local `kody:@` modules that import the unbound flat runtime alias
 * onto the origin-supplied package-runtime facade for that package (bound CAF).
 */
export async function rewriteLocalModulesToPackageFacades(
	graph: LocalPackageGraph,
): Promise<LocalPackageGraph> {
	const packageIdsByImport = graph.packageIdsByImport ?? {}
	if (Object.keys(packageIdsByImport).length === 0) {
		return graph
	}

	const flatAlias = localWorkerModuleNames.runtimeFlatAlias
	const flatAliasAbsolute = `/${flatAlias}`
	const modules: Array<LocalPackageModule> = []
	for (const module of graph.modules) {
		if (!module.name.startsWith('kody:@') || module.wasm !== undefined) {
			modules.push(module)
			continue
		}
		const packageId = packageIdsByImport[module.name]
		if (!packageId) {
			modules.push(module)
			continue
		}
		const facadeSpecifier = resolvePackageRuntimeFacadeImportSpecifier(
			graph,
			packageId,
		)
		if (!facadeSpecifier) {
			modules.push(module)
			continue
		}
		const rewritten = await rewriteRuntimeAliasImports(
			module.esModule,
			flatAlias,
			flatAliasAbsolute,
			facadeSpecifier,
		)
		modules.push(
			rewritten === module.esModule
				? module
				: { name: module.name, esModule: rewritten },
		)
	}
	return { ...graph, modules }
}

async function rewriteRuntimeAliasImports(
	esModule: string,
	flatAlias: string,
	flatAliasAbsolute: string,
	facadeSpecifier: string,
): Promise<string> {
	await esModuleLexerReady
	const edits = parseModuleImports(esModule)
		.filter((im) => typeof im.specifier === 'string')
		.map((im) => {
			const specifier = im.specifier as string
			if (specifier !== flatAlias && specifier !== flatAliasAbsolute) {
				return null
			}
			return { start: im.start, end: im.end, facadeSpecifier }
		})
		.filter(
			(
				edit,
			): edit is {
				start: number
				end: number
				facadeSpecifier: string
			} => edit !== null,
		)
		.sort((a, b) => b.start - a.start)
	if (edits.length === 0) return esModule
	let out = esModule
	for (const edit of edits) {
		const raw = esModule.slice(edit.start, edit.end)
		const quote = raw.startsWith("'") || raw.startsWith('"') ? raw[0]! : null
		const replacement = quote
			? `${quote}${edit.facadeSpecifier}${quote}`
			: edit.facadeSpecifier
		out = `${out.slice(0, edit.start)}${replacement}${out.slice(edit.end)}`
	}
	return out
}

/**
 * Unique `kody:@…` specifiers from real static / literal-dynamic imports.
 * Uses es-module-lexer (not a regex) so doc comments and string literals are
 * never treated as imports (linkedin overview / #2808).
 */
function isTypeOnlyImport(im: {
	type: string
	typeOnly?: boolean
	probablyTypeOnly?: boolean
}): boolean {
	if (im.type === 'dynamic') return im.probablyTypeOnly === true
	return im.typeOnly === true
}

function parseModuleImports(code: string): ReturnType<typeof parseEsModule>[0] {
	try {
		return parseEsModule(code)[0]
	} catch {
		// Incomplete / invalid source (workerd reports the SyntaxError later).
		return []
	}
}

export async function listSavedPackageImports(
	code: string,
): Promise<Array<string>> {
	await esModuleLexerReady
	const imports = parseModuleImports(code)
	const found = new Set<string>()
	for (const im of imports) {
		if (isTypeOnlyImport(im)) continue
		const specifier = im.specifier
		if (typeof specifier === 'string' && specifier.startsWith('kody:@')) {
			found.add(specifier)
		}
	}
	return [...found]
}

export async function hasSavedPackageImports(code: string): Promise<boolean> {
	return (await listSavedPackageImports(code)).length > 0
}

/**
 * Literal `import("kody:@…")` — static `from` imports are fine; computed
 * `import(specifier)` cannot be bound into workerd ahead of time.
 */
export async function hasLiteralDynamicSavedPackageImports(
	code: string,
): Promise<boolean> {
	await esModuleLexerReady
	return parseModuleImports(code).some((im) => {
		if (im.type !== 'dynamic' || im.probablyTypeOnly) return false
		return typeof im.specifier === 'string' && im.specifier.startsWith('kody:@')
	})
}

/**
 * Flat workerd module name for a bare `kody:` builtin (not `kody:@…`).
 * Path-like package modules path-join bare `kody:runtime` into
 * `kody:@scope/pkg/kody:runtime`. Rewriting to this registered name is step
 * one; {@link absolutizeWorkerdPackageImports} then prefixes `/` on the
 * import reference so workerd does not still join `.__kody_runtime__.js`
 * onto the importer (`kody:@scope/pkg/.__kody_runtime__.js`). Registered
 * module names must stay without a leading `/` — workerd rejects those.
 */
function flatAliasForBareKodyBuiltin(specifier: string): string | null {
	if (!specifier.startsWith('kody:') || specifier.startsWith('kody:@'))
		return null
	if (specifier === localWorkerModuleNames.runtime) {
		return localWorkerModuleNames.runtimeFlatAlias
	}
	// Future bare builtins: same flat registered name; imports get `/` later.
	const name = specifier.slice('kody:'.length)
	if (!name || /[/\\]/.test(name)) return null
	return `.__kody_builtin__${name}.js`
}

/**
 * True when a specifier inside a path-like workerd module (`kody:@…/export`)
 * would be path-joined onto the importer unless written with a leading `/`.
 */
export function needsWorkerdAbsoluteImportPrefix(specifier: string): boolean {
	if (specifier.startsWith('/')) return false
	if (specifier.startsWith('kody:@')) return true
	if (specifier === localWorkerModuleNames.runtimeFlatAlias) return true
	if (specifier.startsWith('.__kody_builtin__') && specifier.endsWith('.js')) {
		return true
	}
	return false
}

/**
 * Prefix `/` on import references that path-join under path-like module
 * names. Leave registered module names alone (those cannot start with `/`).
 * Call after nested `kody:@` scanning — a leading `/` would hide those
 * imports from {@link listSavedPackageImports}.
 */
export async function absolutizeWorkerdPackageImports(
	esModule: string,
): Promise<string> {
	await esModuleLexerReady
	const edits = parseModuleImports(esModule)
		.filter((im) => typeof im.specifier === 'string')
		.map((im) => {
			const specifier = im.specifier as string
			if (!needsWorkerdAbsoluteImportPrefix(specifier)) return null
			return { start: im.start, end: im.end, absolute: `/${specifier}` }
		})
		.filter(
			(edit): edit is { start: number; end: number; absolute: string } =>
				edit !== null,
		)
		.sort((a, b) => b.start - a.start)
	let out = esModule
	for (const edit of edits) {
		const raw = esModule.slice(edit.start, edit.end)
		const quote = raw.startsWith("'") || raw.startsWith('"') ? raw[0]! : null
		const replacement = quote
			? `${quote}${edit.absolute}${quote}`
			: edit.absolute
		out = `${out.slice(0, edit.start)}${replacement}${out.slice(edit.end)}`
	}
	return out
}

/**
 * Rewrite bare `kody:` builtins (not `kody:@…`) to flat aliases so workerd does
 * not path-join them under path-like module names
 * (`kody:@scope/pkg/export` → `kody:@scope/pkg/kody:runtime`).
 * Pair with {@link absolutizeWorkerdPackageImports} after nested scans.
 */
export async function rewriteBareKodyBuiltinImports(
	esModule: string,
): Promise<string> {
	await esModuleLexerReady
	const edits = parseModuleImports(esModule)
		.filter((im) => typeof im.specifier === 'string')
		.map((im) => {
			const specifier = im.specifier as string
			const alias = flatAliasForBareKodyBuiltin(specifier)
			if (!alias) return null
			return { start: im.start, end: im.end, alias }
		})
		.filter(
			(edit): edit is { start: number; end: number; alias: string } =>
				edit !== null,
		)
		.sort((a, b) => b.start - a.start)
	let out = esModule
	for (const edit of edits) {
		// Dynamic imports include quotes in start/end; static imports do not.
		const raw = esModule.slice(edit.start, edit.end)
		const quote = raw.startsWith("'") || raw.startsWith('"') ? raw[0]! : null
		const replacement = quote ? `${quote}${edit.alias}${quote}` : edit.alias
		out = `${out.slice(0, edit.start)}${replacement}${out.slice(edit.end)}`
	}
	return out
}

export class LocalPackageGraphError extends Error {
	readonly status: number | null
	readonly code: string | null
	readonly details: Record<string, unknown> | null
	readonly rateLimit?: RateLimit
	readonly sent?: RequestSentStatus

	constructor(
		message: string,
		options: {
			status?: number | null
			code?: string | null
			details?: Record<string, unknown> | null
			rateLimit?: RateLimit
			sent?: RequestSentStatus
		} = {},
	) {
		super(message)
		this.name = 'LocalPackageGraphError'
		this.status = options.status ?? null
		this.code = options.code ?? null
		this.details = options.details ?? null
		this.rateLimit = options.rateLimit
		if (options.sent !== undefined) this.sent = options.sent
	}
}

/** Docs for running entries from a package checkout (kody#4067). */
const localExecutePackageCheckoutDocsUrl =
	'https://kody.codes/docs/local-execute#running-from-a-package-checkout'

/**
 * `--json` body for a package-graph failure. Package-graph runs before
 * workerd starts, so the module never ran; agents get a stable `code`
 * instead of an empty stdout (kody#4067).
 */
export function packageGraphErrorToolResult(error: LocalPackageGraphError): {
	isError: true
	content: Array<{ type: 'text'; text: string }>
	structuredContent: { error: Record<string, unknown> }
} {
	return {
		isError: true,
		content: [{ type: 'text', text: error.message }],
		structuredContent: {
			error: {
				code: error.code ?? 'package_graph_failed',
				message: error.message,
				phase: 'package_graph',
				moduleRan: false,
				...(error.status !== null ? { status: error.status } : {}),
				...(error.sent !== undefined ? { sent: error.sent } : {}),
				...error.details,
				...error.rateLimit,
			},
		},
	}
}

/**
 * Fetch published, stamped package modules for local workerd embedding.
 * Never falls back to CapabilityProxy → `kody.execute`.
 */
/** Exact workerd module name for the origin-supplied gateway-fetch shim. */
export const localExecuteGatewayFetchShimModuleName =
	'.__kody_virtual__/runtime.js'

/**
 * Write package-graph modules into a workerd temp dir and return capnp entries.
 * Shared by execute --local, local package runs, and kody dev app bundling.
 */
/**
 * Origin package-graph shims older than the hasScope shared-export floor omit
 * those bindings while facades still re-export them. Backfill so local workerd
 * can link until production serves the fixed shim.
 */
function backfillLocalExecuteRuntimeShimSharedExports(
	esModule: string,
): string {
	if (
		/\bexport\s+function\s+hasScope\b/.test(esModule) ||
		/\bexport\s+\{[^}]*\bhasScope\b/.test(esModule)
	) {
		return esModule
	}
	const sharedHelpers = `
export function hasScope(request, scope) {
	if (typeof scope !== 'string') return false;
	try {
		const raw = request?.headers?.get('X-Kody-Visitor');
		if (!raw) return false;
		const visitor = JSON.parse(raw);
		return (
			typeof visitor?.userId === 'string' &&
			visitor.userId.length > 0 &&
			Array.isArray(visitor.scopes) &&
			visitor.scopes.includes(scope)
		);
	} catch {
		return false;
	}
}
export function hasVisitorCredential(request, key) {
	return typeof key === 'string' && hasScope(request, \`need:\${key}\`);
}
`
	return `${esModule.trimEnd()}\n${sharedHelpers}`
}

export async function writePackageModuleFiles(
	workDir: string,
	graph: LocalPackageGraph,
	writeFile: (path: string, data: string | Uint8Array) => Promise<void>,
	joinPath: (...parts: Array<string>) => string,
): Promise<Array<WorkerdPackageModuleFile>> {
	const written: Array<WorkerdPackageModuleFile> = []
	const names = new Set<string>()
	for (const [index, module] of graph.modules.entries()) {
		if (names.has(module.name)) continue
		names.add(module.name)
		if (module.wasm !== undefined) {
			const file = `pkg-${index}.wasm`
			await writeFile(joinPath(workDir, file), module.wasm)
			written.push({ name: module.name, file, wasm: true })
			continue
		}
		const file = `pkg-${index}.js`
		const source =
			module.name === localExecuteGatewayFetchShimModuleName
				? backfillLocalExecuteRuntimeShimSharedExports(module.esModule)
				: module.esModule
		await writeFile(joinPath(workDir, file), source)
		written.push({ name: module.name, file })
	}
	return written
}

/**
 * Resolve stamped `kody:@` modules for local workerd.
 * On `--target mock`, capability hops stay on the mock. Dependencies resolve
 * from (1) the local working tree / `.kody/deps.json` / self-package, then
 * (2) published package-graph when `depResolve` is set (login / API token).
 * Published source is not a secret. Fresh HOME with only local deps needs no login.
 */
export async function resolveLocalPackageGraph(input: {
	code: string
	/** API used for CapabilityProxy (mock or prod). */
	apiUrl: string
	token: string
	org?: string
	fetchFn?: typeof fetch
	conversationId?: string
	/**
	 * When set (typical for --target mock), fetch stamped modules from this
	 * client instead of `apiUrl`/`token`.
	 */
	depResolve?: {
		apiUrl: string
		token: string
		org?: string
		fetchFn?: typeof fetch
	}
	/**
	 * Package directory for local / self-package `kody:@` resolution on mock
	 * (and optional `.kody/deps.json`).
	 */
	packageRoot?: string
	/** Graph from an earlier run of the same code; origin revalidates it. */
	cached?: LocalPackageGraph
	onStatus?: (message: string) => void
}): Promise<LocalPackageGraph> {
	const imports = await listSavedPackageImports(input.code)
	// Mock package-graph is empty by design. When deps are resolved from a
	// separate prod client, skip the round-trip if there are no kody:@ imports.
	// Prod CapabilityProxy still needs package-graph for the gateway-fetch shim
	// even with zero imports — so never early-return on the prod path.
	if (
		input.depResolve &&
		imports.length === 0 &&
		!(await hasLiteralDynamicSavedPackageImports(input.code))
	) {
		return {
			modules: [],
			imports: [],
			packageBindings: {},
			packageIdsByImport: {},
		}
	}

	let localModules: Array<LocalPackageModule> = []
	let unresolved = imports
	const {
		mergePackageGraphs,
		resolveLocalPackageModules,
		tryLoadSelfManifest,
	} = await import('./mock-local-deps.js')
	if (imports.length > 0 && input.packageRoot) {
		const selfManifest = await tryLoadSelfManifest(input.packageRoot)
		const local = await resolveLocalPackageModules({
			code: input.code,
			packageRoot: input.packageRoot,
			selfManifest,
			onStatus: input.onStatus,
		})
		localModules = local.modules
		unresolved = local.unresolved
		// Pure mock without depResolve: local-only graphs need no published
		// package-graph (and no login). When depResolve (or prod) is available,
		// still fetch so origin can return package-runtime facades + signed
		// bindings even when every kody:@ import resolved locally.
		if (
			unresolved.length === 0 &&
			input.depResolve === undefined &&
			isLikelyMockBearer(input.token)
		) {
			return {
				modules: localModules,
				imports,
				packageBindings: {},
				packageIdsByImport: {},
			}
		}
	}

	if (
		unresolved.length > 0 &&
		!input.depResolve &&
		isLikelyMockBearer(input.token)
	) {
		throw new LocalPackageGraphError(
			`kody:@ dependencies need published package-graph while --target mock keeps storage/credentials local. ` +
				`Map them in .kody/deps.json (or package.json#kody.localDeps), keep them in this package's exports, ` +
				`or log in (\`kody login\` / \`kody auth bootstrap\`) / set KODY_API_TOKEN so the CLI can fetch dependency source from prod. ` +
				`Unresolved: ${unresolved.join(', ')}`,
			{ code: 'mock_package_deps_need_auth' },
		)
	}
	const client = input.depResolve
		? {
				apiUrl: input.depResolve.apiUrl,
				token: input.depResolve.token,
				fetchFn: input.depResolve.fetchFn ?? input.fetchFn,
				...(input.depResolve.org ? { org: input.depResolve.org } : {}),
			}
		: {
				apiUrl: input.apiUrl,
				token: input.token,
				fetchFn: input.fetchFn,
				...(input.org ? { org: input.org } : {}),
			}
	if (input.depResolve && unresolved.length > 0) {
		input.onStatus?.(
			`Resolving ${unresolved.length} kody:@ dependenc${unresolved.length === 1 ? 'y' : 'ies'} from published package-graph (mock keeps storage/credentials local)…`,
		)
	}
	// Keep requiredImports as unresolved only (kody#4067): origin builds root
	// aliases from the posted list, so asking for local self-package exports
	// would pull stale published sources / miss nested published deps. A
	// separate binding probe (below) asks origin for those local `kody:@`
	// names just to mint package-runtime facades + signed bindings; local
	// module sources still win on merge.
	const localOnlyFallback =
		localModules.length > 0 &&
		unresolved.length === 0 &&
		input.depResolve !== undefined
			? {
					modules: localModules,
					imports,
					packageBindings: {},
					packageIdsByImport: {},
				}
			: null
	let published: LocalPackageGraph
	try {
		published = await fetchLocalPackageGraph({
			...client,
			code: input.code,
			conversationId: input.conversationId,
			...(localModules.length > 0
				? { requiredImports: unresolved }
				: input.cached
					? { cached: input.cached }
					: {}),
		})
	} catch (error) {
		// Mock + depResolve with a fully local graph: bindings are optional.
		// Do not abort the run when the prod package-graph hop fails.
		if (localOnlyFallback) {
			input.onStatus?.(
				'Package bindings unavailable; continuing with local modules unbound.',
			)
			return localOnlyFallback
		}
		throw error
	}
	if (localModules.length === 0) return published
	const withLocalBindings = await probeLocalPackageBindings({
		...client,
		conversationId: input.conversationId,
		localModules,
		published,
	})
	return rewriteLocalModulesToPackageFacades(
		mergePackageGraphs(localModules, withLocalBindings),
	)
}

/**
 * When working-tree modules cover some/all `kody:@` imports, the unresolved
 * package-graph request never names those local packages — so it cannot mint
 * their signed bindings or package-runtime facades. Probe each missing local
 * `kody:@` name on its own (so one unpublished export does not block the
 * rest). Published packages return facades + `kpb1` bindings (local sources
 * still win on merge).
 */
async function probeLocalPackageBindings(
	input: CapabilityProxyClientInput & {
		conversationId?: string
		localModules: ReadonlyArray<LocalPackageModule>
		published: LocalPackageGraph
	},
): Promise<LocalPackageGraph> {
	const knownIds = input.published.packageIdsByImport ?? {}
	const probeImports = [
		...new Set(
			input.localModules
				.map((module) => module.name)
				.filter(
					(name) => name.startsWith('kody:@') && knownIds[name] === undefined,
				),
		),
	]
	if (probeImports.length === 0) return input.published

	let merged = input.published
	for (const specifier of probeImports) {
		try {
			const probed = await fetchLocalPackageGraph({
				apiUrl: input.apiUrl,
				token: input.token,
				code: synthesizePackageGraphEntry([specifier]),
				requiredImports: [specifier],
				...(input.org ? { org: input.org } : {}),
				...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
				...(input.conversationId !== undefined
					? { conversationId: input.conversationId }
					: {}),
				...(input.signal ? { signal: input.signal } : {}),
			})
			merged = mergePackageGraphBindings(merged, probed)
		} catch (error) {
			if (!isPackageGraphResolutionError(error)) throw error
			// Unpublished / unresolved local export: skip this specifier only.
		}
	}
	return embedMergedBindingsInPrimaryShim(merged)
}

/**
 * Overlay binding metadata and package-runtime facade modules from a probe.
 * Never replace the primary gateway-fetch shim — facades look up `kpb1`
 * stamps inside that shim, and a probe-only copy would wipe bindings already
 * minted for published deps.
 */
export function mergePackageGraphBindings(
	base: LocalPackageGraph,
	probed: LocalPackageGraph,
): LocalPackageGraph {
	const byName = new Map<string, LocalPackageModule>()
	for (const module of base.modules) byName.set(module.name, module)
	for (const module of probed.modules) {
		if (module.name.startsWith('kody:@')) continue
		if (isLocalExecuteGatewayFetchShimModuleName(module.name)) continue
		// Only root facades: they import `../runtime.js` → primary shim we keep.
		// Nested facades need a sibling nested runtime we deliberately skip.
		if (isRootPackageRuntimeFacadeModuleName(module.name)) {
			byName.set(module.name, module)
		}
	}
	return {
		modules: [...byName.values()],
		imports: base.imports,
		packageBindings: {
			...base.packageBindings,
			...probed.packageBindings,
		},
		packageIdsByImport: {
			...base.packageIdsByImport,
			...probed.packageIdsByImport,
		},
	}
}

function isLocalExecuteGatewayFetchShimModuleName(moduleName: string): boolean {
	if (moduleName === localExecuteGatewayFetchShimModuleName) return true
	return (
		moduleName.endsWith(`/${localExecuteGatewayFetchShimModuleName}`) ||
		moduleName.includes(`/${localExecuteGatewayFetchShimModuleName}/`)
	)
}

/** True for `.__kody_virtual__/package-runtime/<hex>.js` (not nested under a bundle). */
function isRootPackageRuntimeFacadeModuleName(moduleName: string): boolean {
	const normalized = moduleName.replace(/\\/g, '/').replace(/^\/+/, '')
	const prefix = `${packageRuntimeModulePrefix}/`
	if (!normalized.startsWith(prefix) || !normalized.endsWith('.js')) {
		return false
	}
	const rest = normalized.slice(prefix.length, -'.js'.length)
	return rest.length > 0 && !rest.includes('/')
}

/**
 * Package-runtime facades close over `__kodyPackageBinding` from the primary
 * shim. After probing extra local packages, rewrite that shim's binding table
 * so it includes every merged `kpb1` stamp (not only the unresolved-deps set).
 */
export function embedMergedBindingsInPrimaryShim(
	graph: LocalPackageGraph,
): LocalPackageGraph {
	const packageBindings = graph.packageBindings ?? {}
	if (Object.keys(packageBindings).length === 0) return graph
	const modules = graph.modules.map((module) => {
		if (
			!isLocalExecuteGatewayFetchShimModuleName(module.name) ||
			module.wasm !== undefined
		) {
			return module
		}
		const rewritten = rewritePackageBindingsLiteral(
			module.esModule,
			packageBindings,
		)
		return rewritten === module.esModule
			? module
			: { name: module.name, esModule: rewritten }
	})
	return { ...graph, modules }
}

/** Origin shim shape: `const __kodyPackageBindings = { … };` */
const packageBindingsLiteralPattern =
	/const __kodyPackageBindings = \{[\s\S]*?\n\};/

export function createPackageBindingsLiteral(
	bindings: Record<string, string>,
): string {
	const entries = Object.entries(bindings)
		.filter(
			([packageId, binding]) =>
				packageId &&
				packageId !== '__proto__' &&
				typeof binding === 'string' &&
				binding,
		)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(
			([packageId, binding]) =>
				`\t${JSON.stringify(packageId)}: ${JSON.stringify(binding)},`,
		)
	return `{\n\t__proto__: null,\n${entries.join('\n')}${entries.length ? '\n' : ''}}`
}

function rewritePackageBindingsLiteral(
	esModule: string,
	bindings: Record<string, string>,
): string {
	if (!packageBindingsLiteralPattern.test(esModule)) return esModule
	return esModule.replace(
		packageBindingsLiteralPattern,
		`const __kodyPackageBindings = ${createPackageBindingsLiteral(bindings)};`,
	)
}

function isPackageGraphResolutionError(error: unknown): boolean {
	if (!(error instanceof LocalPackageGraphError)) return false
	// The export is published but its graph cannot be served: say so instead
	// of running without its bindings.
	if (
		error.code === 'package_graph_too_large' ||
		error.code === 'package_graph_resource_limit'
	) {
		return false
	}
	return (
		error.code === 'package_import_unresolved' ||
		error.code === 'package_import_unpublished' ||
		error.code === 'incomplete_package_graph' ||
		error.code === 'not_found' ||
		error.status === 400 ||
		error.status === 404 ||
		error.status === 422
	)
}

function isLikelyMockBearer(token: string): boolean {
	return token === 'mock' || token.startsWith('kody_mock_')
}

export async function fetchLocalPackageGraph(
	input: CapabilityProxyClientInput & {
		code: string
		conversationId?: string
		/**
		 * When some imports were already resolved locally, only require these
		 * remaining specifiers in the published graph response.
		 */
		requiredImports?: Array<string>
		/** Graph this client holds; reused when origin confirms its revision. */
		cached?: LocalPackageGraph
	},
): Promise<LocalPackageGraph> {
	assertTokenSafeApiUrl(input.apiUrl)
	const imports = await listSavedPackageImports(input.code)
	const required = input.requiredImports ?? imports
	if (await hasLiteralDynamicSavedPackageImports(input.code)) {
		throw new LocalPackageGraphError(
			`Local execute cannot bind literal dynamic import("kody:@…") yet — use a static import, or wait for runtime package resolution (${localPackageGraphPlatformIssueUrl}).`,
			{ code: 'unsupported_dynamic_package_import' },
		)
	}

	const url = capabilityProxyUrl(input.apiUrl, localPackageGraphPath)
	if (input.org) url.searchParams.set('org', input.org)
	const fetchFn = input.fetchFn ?? localRunFetch()
	// Build the request from the imports that still need published modules,
	// never from the original entry. Origin builds root aliases from the
	// posted `code`'s static imports (it ignores `imports` when `code` is
	// set), so posting the entry after some imports resolved from the working
	// tree asked for the wrong roots: self-package exports instead of their
	// published deps (kody#4067). A synthetic side-effect entry keeps the two
	// aligned, stays tiny for multi-megabyte `kody dev` bundles, and still
	// satisfies older origins that require the `code` field.
	const requestCode = synthesizePackageGraphEntry(required)
	let response: Response
	try {
		response = await fetchFn(url, {
			method: 'POST',
			redirect: 'error',
			signal: input.signal,
			headers: {
				accept: 'application/json',
				// The graph is mostly source text, about 4x smaller compressed.
				'accept-encoding': 'gzip',
				'content-type': 'application/json',
				authorization: `Bearer ${input.token}`,
				...cliApiHeaders(),
				[packageGraphClientCapabilitiesHeader]: packageGraphClientCapabilities,
			},
			body: JSON.stringify({
				code: requestCode,
				imports: required,
				...(input.conversationId !== undefined
					? { conversationId: input.conversationId }
					: {}),
				...(input.cached?.revision
					? { knownRevision: input.cached.revision }
					: {}),
			}),
		})
	} catch (error) {
		throw new LocalPackageGraphError(
			formatUnreachableApiMessage({ origin: url.origin, error }),
			{ sent: requestSentStatus(error) },
		)
	}

	const body = await readJson(response)
	if (
		response.status === 400 &&
		input.cached?.revision &&
		JSON.stringify(body).includes('knownRevision')
	) {
		// An origin that rejects `knownRevision` as an unknown field (a rollback
		// to an origin older than this CLI) still serves the full graph without it.
		return await fetchLocalPackageGraph({ ...input, cached: undefined })
	}
	if (!response.ok) {
		throw describePackageGraphFailure(
			response,
			body,
			url,
			required,
			input.token,
		)
	}

	const parsed = parsePackageGraphBody(body, required)
	const { wasmRefs } = parsed
	const cached = input.cached
	const graph =
		parsed.unchanged && cached && parsed.graph.revision === cached.revision
			? reuseCachedPackageGraph(cached, parsed.graph)
			: parsed.graph
	if (wasmRefs.length > 0) {
		try {
			graph.modules.push(
				...(await loadPackageGraphWasm({
					refs: wasmRefs,
					apiUrl: input.apiUrl,
					fetchFn: input.fetchFn,
					...(input.signal ? { signal: input.signal } : {}),
				})),
			)
		} catch (error) {
			const rateLimit = rateLimitOf(error)
			throw new LocalPackageGraphError(
				error instanceof Error ? error.message : String(error),
				rateLimit
					? { status: 429, code: 'rate_limited', rateLimit }
					: { code: 'invalid_package_graph' },
			)
		}
	}
	const missing = required.filter(
		(specifier) => !graph.modules.some((module) => module.name === specifier),
	)
	if (missing.length > 0) {
		throw new LocalPackageGraphError(
			`Your module never ran: Kody's package-graph response omitted modules for ${missing.join(', ')}, so local execute stopped before starting the module. ` +
				`This is a package resolution problem, not an auth problem — your credentials were accepted. ` +
				`Workarounds: inside a package checkout, import your own package's files with relative imports instead of \`kody:@…\`; ` +
				`to test the published exports, run the entry from outside the checkout. ` +
				`See ${localExecutePackageCheckoutDocsUrl} and ${localPackageGraphPlatformIssueUrl}.`,
			{ code: 'incomplete_package_graph', details: { missing } },
		)
	}
	return graph
}

/**
 * Origin confirmed the cached revision: keep the cached module text and take
 * the fresh per-caller modules (the runtime shim with this run's signed
 * bindings) and binding maps from the response.
 */
function reuseCachedPackageGraph(
	cached: LocalPackageGraph,
	fresh: LocalPackageGraph,
): LocalPackageGraph {
	const freshNames = new Set(fresh.modules.map((module) => module.name))
	return {
		...fresh,
		modules: [
			...cached.modules.filter((module) => !freshNames.has(module.name)),
			...fresh.modules,
		],
		reused: true,
	}
}

function parsePackageGraphBody(
	body: unknown,
	imports: Array<string>,
): {
	graph: LocalPackageGraph
	wasmRefs: Array<PackageGraphWasmRef>
	unchanged: boolean
} {
	if (!isRecord(body) || !Array.isArray(body.modules)) {
		throw new LocalPackageGraphError(
			`Kody package-graph response was missing a modules array. ${localPackageGraphPlatformIssueUrl}`,
			{ code: 'invalid_package_graph' },
		)
	}
	const modules: Array<LocalPackageModule> = []
	const wasmRefs: Array<PackageGraphWasmRef> = []
	for (const entry of body.modules) {
		if (
			!isRecord(entry) ||
			typeof entry.name !== 'string' ||
			!entry.name.trim()
		) {
			throw new LocalPackageGraphError(
				`Kody package-graph response included a module without a name. ${localPackageGraphPlatformIssueUrl}`,
				{ code: 'invalid_package_graph' },
			)
		}
		if (entry.wasm !== undefined) {
			const wasm = entry.wasm
			if (
				!isRecord(wasm) ||
				typeof wasm.sha256 !== 'string' ||
				!/^[0-9a-f]{64}$/.test(wasm.sha256) ||
				typeof wasm.byteSize !== 'number' ||
				(wasm.base64 !== undefined && typeof wasm.base64 !== 'string') ||
				(wasm.grant !== undefined && typeof wasm.grant !== 'string')
			) {
				throw new LocalPackageGraphError(
					`Kody package-graph module ${JSON.stringify(entry.name)} has a malformed wasm entry. ${localPackageGraphPlatformIssueUrl}`,
					{ code: 'invalid_package_graph' },
				)
			}
			wasmRefs.push({
				name: entry.name,
				sha256: wasm.sha256,
				byteSize: wasm.byteSize,
				...(typeof wasm.base64 === 'string' ? { base64: wasm.base64 } : {}),
				...(typeof wasm.grant === 'string' ? { grant: wasm.grant } : {}),
			})
			continue
		}
		const esModule =
			typeof entry.esModule === 'string'
				? entry.esModule
				: typeof entry.source === 'string'
					? entry.source
					: typeof entry.js === 'string'
						? entry.js
						: null
		if (esModule === null) {
			throw new LocalPackageGraphError(
				`Kody package-graph module ${JSON.stringify(entry.name)} was missing esModule source. ${localPackageGraphPlatformIssueUrl}`,
				{ code: 'invalid_package_graph' },
			)
		}
		modules.push({ name: entry.name, esModule })
	}
	const reportedImports = Array.isArray(body.imports)
		? body.imports.filter((value): value is string => typeof value === 'string')
		: imports
	const packageBindings = parseStringRecord(body.packageBindings)
	const packageIdsByImport = parseStringRecord(body.packageIdsByImport)
	return {
		graph: {
			modules,
			imports: reportedImports,
			packageBindings,
			packageIdsByImport,
			...(typeof body.revision === 'string' ? { revision: body.revision } : {}),
		},
		wasmRefs,
		unchanged: body.unchanged === true,
	}
}

function parseStringRecord(value: unknown): Record<string, string> {
	if (!isRecord(value)) return {}
	const out: Record<string, string> = {}
	for (const [key, entry] of Object.entries(value)) {
		if (!key || key === '__proto__') continue
		if (typeof entry === 'string' && entry) out[key] = entry
	}
	return out
}

function describePackageGraphFailure(
	response: Response,
	body: unknown,
	url: URL,
	imports: Array<string>,
	token: string,
): LocalPackageGraphError {
	const { status } = response
	const failure = readErrorBody(body)
	const code = failure?.code ?? null
	const detail = failure?.message ? ` Server said: ${failure.message}` : ''
	const importList = imports.join(', ')

	if (status === 429) {
		return new LocalPackageGraphError(
			appendEdgeRateLimitHeaders(
				failure?.message ||
					`Kody package-graph request failed with HTTP ${status} (${url.pathname}).`,
				response.headers,
			),
			{ status, code, rateLimit: readRateLimit(response, body) },
		)
	}

	if (status === 404) {
		return new LocalPackageGraphError(
			`Local execute cannot resolve saved package imports (${importList}): Kody has no package-graph endpoint at ${url.pathname} yet. ` +
				`The CLI will not silently fall back to cloud kody.execute. ` +
				`Platform work: ${localPackageGraphPlatformIssueUrl}.${detail}`,
			{ status, code: code ?? 'not_found' },
		)
	}
	if (code === 'execution_context_lease_invalid') {
		return new LocalPackageGraphError(
			failure?.message ??
				`Execution context hop lease was rejected with HTTP ${status} (${url.pathname}).`,
			{ status, code },
		)
	}
	if (status === 401) {
		// Same wording as CapabilityProxy session 401 — package-graph is now the auth gate.
		const message = isScopedApiToken(token)
			? rejectedApiTokenMessage(detail)
			: `${rejectedOauthBearerMessage()}${detail}`
		return new LocalPackageGraphError(message, { status, code })
	}
	if (code === 'feature_disabled') {
		return new LocalPackageGraphError(`${featureDisabledMessage()}${detail}`, {
			status,
			code,
		})
	}
	const profileDenial = profileDenialMessage({
		code,
		body,
		serverMessage: failure?.message,
	})
	if (profileDenial) {
		return new LocalPackageGraphError(profileDenial, { status, code })
	}
	if (code === 'insufficient_scope') {
		return new LocalPackageGraphError(
			`${insufficientScopeMessage({
				...readInsufficientScopeDetails(body),
				currentLifetime: currentStoredTokenLifetimeAlias(url.origin),
				localExecute: true,
			})}${detail}`,
			{ status, code },
		)
	}
	if (status === 403) {
		return new LocalPackageGraphError(
			capabilityProxyForbiddenMessage({
				code,
				serverMessage: failure?.message,
			}),
			{ status, code },
		)
	}
	if (
		code === 'package_import_unresolved' ||
		code === 'not_found' ||
		status === 400 ||
		status === 422
	) {
		return new LocalPackageGraphError(
			failure?.message ??
				`Could not resolve saved package import(s) for local bundling (${importList}).${detail}`,
			{ status, code, details: failure?.details ?? null },
		)
	}
	return new LocalPackageGraphError(
		failure?.message ??
			`Kody package-graph request failed with HTTP ${status} (${url.pathname}).${detail}`,
		{ status, code },
	)
}

async function readJson(response: Response): Promise<unknown> {
	const text = await response.text()
	if (!text) return null
	try {
		return JSON.parse(text)
	} catch {
		return text
	}
}

function readErrorBody(body: unknown): {
	code: string | null
	message: string
	details?: Record<string, unknown>
} | null {
	if (!isRecord(body) || body.error == null) return null
	const { error } = body
	if (typeof error === 'string') return { code: null, message: error }
	if (isRecord(error)) {
		const code = typeof error.code === 'string' ? error.code : null
		const message =
			typeof error.message === 'string'
				? error.message
				: (code ?? JSON.stringify(error))
		return {
			code,
			message: preferActionableInvalidParametersMessage(error, message),
			...(isRecord(error.details) ? { details: error.details } : {}),
		}
	}
	return { code: null, message: String(error) }
}

/**
 * Older origins buried oversized-`code` details under Zod `issues` and left
 * `error.message` as "Invalid parameters." — which `kody dev` showed as a bare
 * "Build failed: Invalid parameters." Prefer the size/limit issue text (or any
 * issue message) so CLI output names the actual size and the maximum.
 */
function preferActionableInvalidParametersMessage(
	error: Record<string, unknown>,
	message: string,
): string {
	if (message !== 'Invalid parameters.') return message
	const details = error.details
	const issues =
		isRecord(details) && Array.isArray(details.issues) ? details.issues : null
	if (issues === null || issues.length === 0) return message
	const issueMessages = issues
		.filter(isRecord)
		.map((issue) =>
			typeof issue.message === 'string' ? issue.message.trim() : '',
		)
		.filter((text) => text.length > 0)
	if (issueMessages.length === 0) return message
	const sizeIssue = issueMessages.find((text) =>
		/UTF-8 bytes|the maximum is|too large|maxLength|maximum/i.test(text),
	)
	return sizeIssue ?? issueMessages.join('; ')
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}
