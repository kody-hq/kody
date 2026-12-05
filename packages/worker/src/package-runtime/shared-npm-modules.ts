import {
	nodeModulesImportKind,
	nodeModulesResolveExtensions,
	parseBarePackageSpecifier,
	resolveNodeModulesImport,
} from '@kody-internal/shared/node-modules-resolution.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { parseModuleSourceForImports } from '#worker/module-source.ts'
import { collectBundlerResolvedSpecifiers } from './import-specifiers.ts'
import {
	joinPath,
	normalizeWorkspaceModulePath,
} from './module-graph-path-basics.ts'

/**
 * npm packages a publish imports from several targets (xstate in most of a
 * package's exports) are bundled once per publish as their own modules under
 * `.__kody_shared__/<key>/`, and each target imports them instead of inlining
 * a copy. The artifact store keeps one content-addressed blob per module
 * group (see linked-artifact-store.ts), so a package is stored once too.
 */
export const sharedNpmModulePrefix = '.__kody_shared__'

export type SharedNpmModule = {
	/** This module group's files, keyed by their path in the bundle. */
	modules: WorkerLoaderModules
	/** Keys of the shared modules this one imports. */
	imports: ReadonlyArray<string>
	/** npm package this module is the entry of; null for a source file. */
	packageName?: string | null
	/** True when this module inlines another npm package. */
	inlinesPackages?: boolean
}

/** One publish's shared npm modules, by key. Share it across targets. */
export type SharedNpmModuleCache = Map<string, Promise<SharedNpmModule>>

export function sharedNpmModuleDirectory(key: string) {
	return `${sharedNpmModulePrefix}/${key}`
}

export function sharedNpmModuleEntryPath(key: string) {
	return `${sharedNpmModuleDirectory(key)}/index.js`
}

const commonJsMarkers =
	/\bmodule\.exports\b|\bexports\.[A-Za-z_$][\w$]*\s*=|\brequire\s*\(|\bexports\s*\[/
const esmExportMarker = /(^|[\s;}])export\s*[{*a-z]/m

/**
 * Only an ES module entry keeps the same exports as an external import.
 * esbuild bridges a CommonJS entry's named imports only when it inlines it.
 */
function isSharableEntry(path: string, source: string | undefined) {
	if (typeof source !== 'string') return false
	if (!/\.(m?js)$/.test(path)) return false
	return esmExportMarker.test(source) && !commonJsMarkers.test(source)
}

/**
 * Package source files at least this large that import nothing (a vendored
 * library such as `src/vendor/xstate.js`) are shared like npm modules. A
 * leaf has no imports of its own, so sharing it never splits another
 * module's state between a shared copy and an inlined one.
 */
export const sharedSourceModuleMinBytes = 16 * 1024

type ParsedNode = { type?: string; [key: string]: unknown }

function programBody(program: unknown): Array<ParsedNode> {
	const node = program as {
		body?: Array<ParsedNode>
		program?: { body?: Array<ParsedNode> }
	}
	return node.program?.body ?? node.body ?? []
}

function nodeName(node: unknown): string | null {
	const named = node as { type?: string; name?: unknown; value?: unknown }
	if (named?.type === 'Identifier' && typeof named.name === 'string') {
		return named.name
	}
	if (named?.type === 'StringLiteral' && typeof named.value === 'string') {
		return named.value
	}
	return null
}

/** Names a leaf exports, or null when one is not a plain identifier. */
function leafExportNames(program: unknown): Set<string> | null {
	const names = new Set<string>()
	for (const node of programBody(program)) {
		if (node.type === 'ExportDefaultDeclaration') names.add('default')
		if (node.type !== 'ExportNamedDeclaration') continue
		const declaration = node.declaration as
			| { type?: string; id?: unknown; declarations?: Array<{ id?: unknown }> }
			| null
			| undefined
		if (declaration?.type === 'VariableDeclaration') {
			for (const declarator of declaration.declarations ?? []) {
				const name = nodeName(declarator.id)
				if (name === null) return null
				names.add(name)
			}
		} else if (declaration) {
			const name = nodeName(declaration.id)
			if (name === null) return null
			names.add(name)
		}
		for (const specifier of (node.specifiers as Array<ParsedNode>) ?? []) {
			const name = nodeName(specifier.exported)
			if (name === null) return null
			names.add(name)
		}
	}
	return names
}

const leafExportsCache = new Map<
	string,
	{ source: string; exports: Set<string> | null }
>()

/**
 * The names a sharable leaf exports, or null when the file is not one: an
 * ES module of at least `sharedSourceModuleMinBytes` with no imports.
 */
async function sharableSourceExports(
	path: string,
	source: string | undefined,
): Promise<Set<string> | null> {
	if (path.startsWith('node_modules/') || path.includes('/node_modules/')) {
		return null
	}
	if (typeof source !== 'string') return null
	if (source.length < sharedSourceModuleMinBytes) return null
	if (!isSharableEntry(path, source)) return null
	const cached = leafExportsCache.get(path)
	if (cached?.source === source) return cached.exports
	const specifiers = await collectBundlerResolvedSpecifiers(source, {
		filePath: path,
	})
	const exports =
		specifiers !== null && specifiers.length === 0
			? leafExportNames(
					await parseModuleSourceForImports(source, { filePath: path }),
				)
			: null
	if (leafExportsCache.size >= 64) leafExportsCache.clear()
	leafExportsCache.set(path, { source, exports })
	return exports
}

/**
 * Names `importerSource` statically imports from `specifier`, or null when
 * it cannot tell. esbuild checks named imports only of modules it inlines.
 */
async function staticallyImportedNames(input: {
	importerPath: string
	importerSource: string
	specifier: string
}): Promise<Set<string> | null> {
	const parsed = await parseModuleSourceForImports(input.importerSource, {
		filePath: input.importerPath,
	}).then(
		(program) => ({ ok: true as const, program }),
		// esbuild reports the parse error when it loads the importer.
		(error: unknown) => ({ ok: false as const, error }),
	)
	if (!parsed.ok) return null
	const program = parsed.program
	const names = new Set<string>()
	for (const node of programBody(program)) {
		if (
			node.type !== 'ImportDeclaration' &&
			node.type !== 'ExportNamedDeclaration'
		) {
			continue
		}
		if (
			(node.source as { value?: unknown } | null)?.value !== input.specifier
		) {
			continue
		}
		if (node.importKind === 'type' || node.exportKind === 'type') continue
		for (const specifier of (node.specifiers as Array<ParsedNode>) ?? []) {
			if (specifier.importKind === 'type' || specifier.exportKind === 'type') {
				continue
			}
			if (specifier.type === 'ImportDefaultSpecifier') names.add('default')
			if (specifier.type === 'ImportSpecifier') {
				const name = nodeName(specifier.imported)
				if (name === null) return null
				names.add(name)
			}
			if (specifier.type === 'ExportSpecifier') {
				const name = nodeName(specifier.local)
				if (name === null) return null
				names.add(name)
			}
		}
	}
	return names
}

function findImporterPath(files: Record<string, string>, importer: string) {
	const path = normalizeWorkspaceModulePath(importer)
	for (const candidate of [
		path,
		`.__kody_root__/${path}`,
		path.replace(/^\.__kody_root__\//, ''),
	]) {
		if (Object.hasOwn(files, candidate)) return candidate
	}
	return null
}

/** The file esbuild loads for a relative import, extension or index added. */
function resolveRelativeSourceFile(
	files: Record<string, string>,
	path: string,
): string | null {
	if (Object.hasOwn(files, path)) return path
	const candidates: Array<string> = []
	const jsExtension = /\.(m?js|jsx)$/.exec(path)
	if (jsExtension) {
		const base = path.slice(0, -jsExtension[0].length)
		candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.mts`)
	}
	for (const extension of nodeModulesResolveExtensions) {
		candidates.push(`${path}${extension}`)
	}
	for (const extension of nodeModulesResolveExtensions) {
		candidates.push(`${path}/index${extension}`)
	}
	return candidates.find((candidate) => Object.hasOwn(files, candidate)) ?? null
}

function sharedSourceModuleKey(path: string) {
	return `~src+${sharedNpmModuleKey(path.replace(/^\.__kody_root__\//, ''))}`
}

function sharedNpmModuleKey(resolvedPath: string) {
	return normalizeWorkspaceModulePath(resolvedPath)
		.replace(/^node_modules\//, '')
		.replace(/\/node_modules\//g, '~')
		.replace(/\//g, '+')
		.replace(/[^\w.@+~-]/g, '_')
}

type ResolveArgs = {
	path: string
	resolveDir?: string
	kind: string
	importer?: string
}

export type SharedNpmModulesRecorder = {
	/** Shared module keys this build imports, with their entry file. */
	keys: Map<string, string>
	/** Entry files each package resolved to in this build. */
	packageEntries: Map<string, Set<string>>
	/** The package each shared npm module key is the entry of. */
	keyPackages: Map<string, string>
	/** npm packages this build inlines (CommonJS, required, or excluded). */
	inlinedPackages: Set<string>
	/** Package source files this build inlines (required, or an import it cannot check). */
	inlinedSourceFiles: Set<string>
}

/**
 * Externalizes bare imports of ES module npm packages to their shared module.
 * `fromShared` builds a shared module itself, which sits two directories down.
 */
export function createSharedNpmModulesPlugin(input: {
	files: Record<string, string>
	fromShared: boolean
	excludedPackages: ReadonlySet<string>
	recorder: SharedNpmModulesRecorder
}) {
	const fs = {
		readFile: (path: string) => input.files[path] ?? null,
		fileExists: (path: string) => Object.hasOwn(input.files, path),
	}
	return {
		name: 'kody-shared-npm-modules',
		setup(build: {
			onResolve(
				options: { filter: RegExp },
				callback: (
					args: ResolveArgs,
				) =>
					| { path: string; external: true }
					| undefined
					| Promise<{ path: string; external: true } | undefined>,
			): void
		}) {
			build.onResolve({ filter: /^\.\.?\// }, async (args) => {
				const resolved = resolveRelativeSourceFile(
					input.files,
					normalizeWorkspaceModulePath(
						joinPath(args.resolveDir ?? '', args.path),
					),
				)
				if (resolved === null) return
				if (
					args.kind !== 'import-statement' &&
					args.kind !== 'dynamic-import'
				) {
					input.recorder.inlinedSourceFiles.add(resolved)
					return
				}
				const key = sharedSourceModuleKey(resolved)
				if (input.excludedPackages.has(key)) return
				const exports = await sharableSourceExports(
					resolved,
					input.files[resolved],
				)
				if (exports === null) return
				if (args.kind === 'import-statement') {
					// A missing export stays a build error, as when inlined.
					// Inlining it here inlines it for the whole build (see
					// sourceFilesInlinedAndShared), so its state is never split.
					const importerPath = args.importer
						? findImporterPath(input.files, args.importer)
						: null
					const imported =
						importerPath === null
							? null
							: await staticallyImportedNames({
									importerPath,
									importerSource: input.files[importerPath]!,
									specifier: args.path,
								})
					if (
						imported === null ||
						[...imported].some((name) => !exports.has(name))
					) {
						input.recorder.inlinedSourceFiles.add(resolved)
						return
					}
				}
				input.recorder.keys.set(key, resolved)
				return {
					path: input.fromShared
						? `../${key}/index.js`
						: `./${sharedNpmModuleEntryPath(key)}`,
					external: true,
				}
			})
			build.onResolve({ filter: /^[^./]/ }, (args) => {
				const parsed = parseBarePackageSpecifier(args.path)
				if (!parsed) return
				const resolution = resolveNodeModulesImport({
					specifier: args.path,
					importerDirectory: normalizeWorkspaceModulePath(
						args.resolveDir ?? '',
					),
					kind: nodeModulesImportKind(args.kind),
					fs,
				})
				if (resolution.kind !== 'resolved') return
				if (
					(args.kind !== 'import-statement' &&
						args.kind !== 'dynamic-import') ||
					input.excludedPackages.has(parsed.packageName) ||
					!isSharableEntry(resolution.path, input.files[resolution.path])
				) {
					input.recorder.inlinedPackages.add(parsed.packageName)
					return
				}
				const key = sharedNpmModuleKey(resolution.path)
				input.recorder.keys.set(key, resolution.path)
				input.recorder.keyPackages.set(key, parsed.packageName)
				const entries =
					input.recorder.packageEntries.get(parsed.packageName) ?? new Set()
				entries.add(resolution.path)
				input.recorder.packageEntries.set(parsed.packageName, entries)
				return {
					path: input.fromShared
						? `../${key}/index.js`
						: `./${sharedNpmModuleEntryPath(key)}`,
					external: true,
				}
			})
		},
	}
}

export function createSharedNpmModulesRecorder(): SharedNpmModulesRecorder {
	return {
		keys: new Map(),
		packageEntries: new Map(),
		keyPackages: new Map(),
		inlinedPackages: new Set(),
		inlinedSourceFiles: new Set(),
	}
}

/**
 * Packages a build reached through more than one entry file. Two shared
 * modules would each carry the package's internals (two copies of its state),
 * so those packages stay inlined in that build.
 */
export function packagesWithSeveralEntries(recorder: SharedNpmModulesRecorder) {
	const packages = new Set<string>()
	for (const [name, entries] of recorder.packageEntries) {
		if (entries.size > 1) packages.add(name)
	}
	return packages
}

/** Moves a shared module build's output under its directory. */
export function placeSharedNpmModule(input: {
	key: string
	mainModule: string
	modules: WorkerLoaderModules
}): WorkerLoaderModules {
	const directory = sharedNpmModuleDirectory(input.key)
	const placed: WorkerLoaderModules = {}
	for (const [path, module] of Object.entries(input.modules)) {
		placed[
			path === input.mainModule
				? `${directory}/index.js`
				: `${directory}/${path}`
		] = module
	}
	return placed
}

/** Every shared module `keys` reaches, its own imports included. */
export async function collectSharedNpmModules(input: {
	cache: SharedNpmModuleCache
	keys: Iterable<string>
}): Promise<WorkerLoaderModules> {
	const modules: WorkerLoaderModules = {}
	const seen = new Set<string>()
	const pending = [...input.keys]
	while (pending.length > 0) {
		const key = pending.pop()!
		if (seen.has(key)) continue
		seen.add(key)
		const shared = await input.cache.get(key)
		if (!shared) throw new Error(`Shared npm module "${key}" was not built.`)
		Object.assign(modules, shared.modules)
		pending.push(...shared.imports)
	}
	return modules
}

/**
 * Packages of the shared modules `keys` reaches that inline another npm
 * package, or import a shared module that does. The importing build may
 * inline that package too (a CommonJS React beside an ES module UI library),
 * and two copies would split its state, so the build inlines these instead.
 */
export async function sharedNpmModulesInliningPackages(input: {
	cache: SharedNpmModuleCache
	keys: Iterable<string>
}): Promise<Set<string>> {
	const inlines = new Map<string, boolean>()
	const packages = new Set<string>()
	async function visit(key: string): Promise<boolean> {
		const known = inlines.get(key)
		if (known !== undefined) return known
		inlines.set(key, false)
		const shared = await input.cache.get(key)
		if (!shared) throw new Error(`Shared npm module "${key}" was not built.`)
		let result = shared.inlinesPackages === true
		for (const imported of shared.imports) {
			if (await visit(imported)) result = true
		}
		inlines.set(key, result)
		if (result && shared.packageName) packages.add(shared.packageName)
		return result
	}
	for (const key of input.keys) await visit(key)
	return packages
}

/**
 * Keys of shared source files this build also `require()`s. esbuild inlines
 * a required file, so the import shares one copy and the require another;
 * the build inlines both instead.
 */
export function sourceFilesInlinedAndShared(
	recorder: SharedNpmModulesRecorder,
) {
	const keys = new Set<string>()
	for (const [key, path] of recorder.keys) {
		if (recorder.inlinedSourceFiles.has(path)) keys.add(key)
	}
	return keys
}
