import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import type { Plugin } from 'vite'

export const workerMainRelativePath = 'packages/worker/src/index.ts'

const staticImportRe =
	/\b(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
const dynamicImportRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
const namedImportRe =
	/\bimport\s+(?!type\b)\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g
const defaultImportRe =
	/\bimport\s+(?!type\b)([A-Za-z_$][\w$]*)\s+from\s+['"]([^'"]+)['"]/g
const exportBlockRe = /\bexport\s*\{([^}]+)\}/g
const exportDefaultRe = /\bexport\s+default\s+([A-Za-z_$][\w$]*)/

function normalizeRel(root: string, absPath: string) {
	return relative(root, absPath).replaceAll('\\', '/')
}

function resolveRepoImport(
	root: string,
	fromRelPath: string,
	specifier: string,
): string | null {
	const workerSrc = join(root, 'packages/worker/src')
	const sharedSrc = join(root, 'packages/shared/src')
	let candidate: string | null = null
	if (specifier.startsWith('#app/')) {
		candidate = join(workerSrc, 'app', specifier.slice('#app/'.length))
	} else if (specifier.startsWith('#client/')) {
		candidate = join(
			root,
			'packages/worker/client',
			specifier.slice('#client/'.length),
		)
	} else if (specifier.startsWith('#universal/')) {
		candidate = join(
			root,
			'packages/worker/universal',
			specifier.slice('#universal/'.length),
		)
	} else if (specifier.startsWith('#worker/')) {
		candidate = join(workerSrc, specifier.slice('#worker/'.length))
	} else if (specifier.startsWith('#mcp/')) {
		candidate = join(workerSrc, 'mcp', specifier.slice('#mcp/'.length))
	} else if (specifier.startsWith('#')) {
		candidate = join(root, specifier.slice(1))
	} else if (specifier.startsWith('@kody-internal/shared/')) {
		candidate = join(
			sharedSrc,
			specifier.slice('@kody-internal/shared/'.length),
		)
	} else if (specifier.startsWith('.')) {
		candidate = resolve(dirname(join(root, fromRelPath)), specifier)
	}
	if (!candidate) return null
	for (const path of [
		candidate,
		`${candidate}.ts`,
		`${candidate}.tsx`,
		join(candidate, 'index.ts'),
		join(candidate, 'index.tsx'),
	]) {
		if (existsSync(path) && statSync(path).isFile()) {
			const rel = normalizeRel(root, path)
			if (!rel.startsWith('..') && !rel.includes('node_modules/')) return rel
		}
	}
	return null
}

/**
 * Parses `packages/worker/src/index.ts` to map each exported binding name
 * (plus `'default'`) to the repo-relative source file it was imported from.
 */
export function parseWorkerMainExports(
	root: string,
	mainRelPath = workerMainRelativePath,
): Map<string, string> {
	const source = readFileSync(join(root, mainRelPath), 'utf8')
	const importedFrom = new Map<string, string>()
	for (const match of source.matchAll(namedImportRe)) {
		const spec = match[2]!
		const resolved = resolveRepoImport(root, mainRelPath, spec)
		if (!resolved) continue
		for (const raw of match[1]!.split(',')) {
			const cleaned = raw.trim().replace(/^type\s+/, '')
			if (!cleaned) continue
			const parts = cleaned.split(/\s+as\s+/)
			const local = (parts[1] ?? parts[0]!).trim()
			importedFrom.set(local, resolved)
		}
	}
	for (const match of source.matchAll(defaultImportRe)) {
		const resolved = resolveRepoImport(root, mainRelPath, match[2]!)
		if (resolved) importedFrom.set(match[1]!, resolved)
	}

	const exports = new Map<string, string>()
	for (const match of source.matchAll(exportBlockRe)) {
		for (const raw of match[1]!.split(',')) {
			const cleaned = raw.trim()
			if (!cleaned) continue
			const parts = cleaned.split(/\s+as\s+/)
			const local = parts[0]!.trim()
			const exported = (parts[1] ?? parts[0]!).trim()
			const file = importedFrom.get(local)
			if (file) exports.set(exported, file)
		}
	}
	const defaultMatch = source.match(exportDefaultRe)
	if (defaultMatch) {
		const file = importedFrom.get(defaultMatch[1]!)
		if (file) exports.set('default', file)
	}
	return exports
}

/**
 * Instruments `packages/worker/src/index.ts` during test-module-map collection
 * so each Durable Object / WorkerEntrypoint / default handler export records
 * its name in `globalThis.__kodyUsedMainExports` when accessed or constructed.
 */
export function transformWorkerMainForTracking(code: string): string {
	const helper = `
function __kodyTrackMainExport(name, value) {
	const record = () => {
		const set = (globalThis.__kodyUsedMainExports ??= new Set())
		set.add(name)
	}
	if (typeof value === 'function') {
		return new Proxy(value, {
			construct(target, args) {
				record()
				return Reflect.construct(target, args, target)
			},
			apply(target, thisArg, args) {
				record()
				return Reflect.apply(target, thisArg, args)
			},
			get(target, prop, receiver) {
				if (prop === 'prototype') record()
				return Reflect.get(target, prop, receiver)
			},
		})
	}
	if (value && typeof value === 'object') {
		return new Proxy(value, {
			get(target, prop, receiver) {
				record()
				return Reflect.get(target, prop, receiver)
			},
		})
	}
	return value
}
`
	let transformed = code.replace(exportBlockRe, (_full, body: string) => {
		const lines: Array<string> = []
		const names: Array<string> = []
		for (const raw of body.split(',')) {
			const cleaned = raw.trim()
			if (!cleaned) continue
			const parts = cleaned.split(/\s+as\s+/)
			const local = parts[0]!.trim()
			const exported = (parts[1] ?? parts[0]!).trim()
			const wrapped = `__kodyTracked_${exported}`
			lines.push(
				`const ${wrapped} = __kodyTrackMainExport(${JSON.stringify(exported)}, ${local})`,
			)
			names.push(`${wrapped} as ${exported}`)
		}
		return `${lines.join('\n')}\nexport { ${names.join(', ')} }`
	})
	transformed = transformed.replace(
		exportDefaultRe,
		(_full, ident: string) =>
			`export default __kodyTrackMainExport('default', ${ident})`,
	)
	return `${helper}\n${transformed}`
}

export function workerMainExportTrackerPlugin(rootDir: string): Plugin {
	const target = resolve(rootDir, workerMainRelativePath).replaceAll('\\', '/')
	return {
		name: 'kody-test-module-map-worker-main-tracker',
		enforce: 'pre',
		transform(code, id) {
			const normalized = id.replace(/[?#].*$/, '').replaceAll('\\', '/')
			if (normalized !== target) return null
			return { code: transformWorkerMainForTracking(code), map: null }
		},
	}
}

export type ImportGraphCache = {
	staticDeps: Map<string, ReadonlyArray<string>>
	dynamicDeps: Map<string, ReadonlyArray<string>>
}

export function createImportGraphCache(): ImportGraphCache {
	return {
		staticDeps: new Map(),
		dynamicDeps: new Map(),
	}
}

function readDeps(
	root: string,
	relPath: string,
	cache: ImportGraphCache,
): {
	staticDeps: ReadonlyArray<string>
	dynamicDeps: ReadonlyArray<string>
} {
	const cachedStatic = cache.staticDeps.get(relPath)
	const cachedDynamic = cache.dynamicDeps.get(relPath)
	if (cachedStatic && cachedDynamic) {
		return { staticDeps: cachedStatic, dynamicDeps: cachedDynamic }
	}
	let source = ''
	try {
		source = readFileSync(join(root, relPath), 'utf8')
	} catch (error) {
		console.warn(
			`test-module-map-worker-main: failed to read ${relPath}, treating as empty deps: ${error instanceof Error ? error.message : String(error)}`,
		)
		cache.staticDeps.set(relPath, [])
		cache.dynamicDeps.set(relPath, [])
		return { staticDeps: [], dynamicDeps: [] }
	}
	const staticSet = new Set<string>()
	for (const match of source.matchAll(staticImportRe)) {
		const resolved = resolveRepoImport(root, relPath, match[1]!)
		if (resolved) staticSet.add(resolved)
	}
	const dynamicSet = new Set<string>()
	for (const match of source.matchAll(dynamicImportRe)) {
		const resolved = resolveRepoImport(root, relPath, match[1]!)
		if (resolved) dynamicSet.add(resolved)
	}
	const staticDeps = [...staticSet]
	const dynamicDeps = [...dynamicSet]
	cache.staticDeps.set(relPath, staticDeps)
	cache.dynamicDeps.set(relPath, dynamicDeps)
	return { staticDeps, dynamicDeps }
}

function collectReachable(
	root: string,
	roots: Iterable<string>,
	cache: ImportGraphCache,
	includeDynamic: boolean,
): Set<string> {
	const seen = new Set<string>()
	const stack = [...roots]
	while (stack.length > 0) {
		const current = stack.pop()!
		if (seen.has(current)) continue
		seen.add(current)
		const { staticDeps, dynamicDeps } = readDeps(root, current, cache)
		for (const dep of staticDeps) {
			if (!seen.has(dep)) stack.push(dep)
		}
		if (includeDynamic) {
			for (const dep of dynamicDeps) {
				if (!seen.has(dep)) stack.push(dep)
			}
		}
	}
	return seen
}

/**
 * In `workers-unit`, `@cloudflare/vitest-plugin` evaluates `packages/worker/src/index.ts`
 * on the first Durable Object or `SELF` call, pulling every DO class and
 * `originWorkerHandler` into Vitest's `evaluatedModules`. When we know which
 * `index.ts` exports the test actually touched, drop modules that were only
 * statically pulled in by unused `index.ts` exports.
 */
export function pruneUnusedWorkerMainModules(input: {
	root: string
	testFile: string
	loaded: ReadonlyArray<string>
	usedMainExports: ReadonlyArray<string> | undefined
	mainExports: ReadonlyMap<string, string>
	cache: ImportGraphCache
	mainRelPath?: string
}): Array<string> {
	const mainRelPath = input.mainRelPath ?? workerMainRelativePath
	if (
		!input.loaded.includes(mainRelPath) ||
		input.usedMainExports === undefined ||
		input.mainExports.size === 0
	) {
		return [...input.loaded]
	}
	const usedSet = new Set(input.usedMainExports)
	const usedRoots: Array<string> = [input.testFile]
	const unusedRoots: Array<string> = []
	for (const [exportName, filePath] of input.mainExports) {
		if (usedSet.has(exportName)) usedRoots.push(filePath)
		else unusedRoots.push(filePath)
	}
	if (unusedRoots.length === 0) return [...input.loaded]

	// Exclude workerMainRelativePath itself when walking testFile so a test that
	// does not directly import index.ts does not pull unused exports back in.
	const testDeps = readDeps(input.root, input.testFile, input.cache)
	if (
		testDeps.staticDeps.includes(mainRelPath) ||
		testDeps.dynamicDeps.includes(mainRelPath)
	) {
		return [...input.loaded]
	}

	const reachableFromTest = collectReachable(
		input.root,
		[input.testFile],
		input.cache,
		true,
	)
	const reachableFromUsedExports = collectReachable(
		input.root,
		usedRoots.slice(1),
		input.cache,
		false,
	)
	const reachableFromUnused = collectReachable(
		input.root,
		unusedRoots,
		input.cache,
		false,
	)
	return input.loaded.filter(
		(path) =>
			path === mainRelPath ||
			!reachableFromUnused.has(path) ||
			reachableFromTest.has(path) ||
			reachableFromUsedExports.has(path),
	)
}
