import { createHash, randomUUID } from 'node:crypto'
import {
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type {
	LocalPackageGraph,
	LocalPackageModule,
} from '../local-package-graph.js'
import { userCacheDir } from '../workerd-binary.js'

export type PackageGraphCacheSlot = {
	get: () => LocalPackageGraph | undefined
	set: (graph: LocalPackageGraph) => void
}

export type PackageGraphCache = {
	slot: (scope: {
		apiUrl: string
		/** Who the graph was fetched for (org and user ids, or the org slug). */
		requester: string
		/**
		 * The `kody:@` specifiers the graph request names. Order and repeats do
		 * not matter.
		 */
		imports: ReadonlyArray<string>
	}) => PackageGraphCacheSlot
	readonly size: number
}

/** The slot for a module's `kody:@` imports, for one API and requester. */
export type PackageGraphCacheForImports = (
	imports: ReadonlyArray<string>,
) => PackageGraphCacheSlot

/**
 * Bumped when the slot key changes shape, so a slot never holds a graph
 * stored under an older rule.
 */
const slotKeyVersion = 2

/**
 * Names the slot by what the graph request sends that picks the graph: the
 * API, who asks, and the set of `kody:@` imports. The rest of the caller's
 * source is not sent. Origin's revision covers the org, the imports and each
 * package's commit, so a slot's graph is reused only when origin confirms it
 * for this very request.
 */
function slotKey(scope: Parameters<PackageGraphCache['slot']>[0]) {
	const imports = [...new Set(scope.imports)].sort((left, right) =>
		left < right ? -1 : left > right ? 1 : 0,
	)
	return createHash('sha256')
		.update(
			JSON.stringify([slotKeyVersion, scope.apiUrl, scope.requester, imports]),
		)
		.digest('hex')
}

/** Where `kody execute --local` and daemon runs keep package graphs. */
export function packageGraphCacheDir(cacheDir: string = userCacheDir()) {
	return join(cacheDir, 'package-graphs')
}

/** Deletes every cached package graph (on logout and context removal). */
export function clearPackageGraphCache(dir: string = packageGraphCacheDir()) {
	rmSync(dir, { recursive: true, force: true })
}

type StoredModule =
	| { name: string; esModule: string }
	| { name: string; wasmBase64: string }

type StoredGraph = Omit<LocalPackageGraph, 'modules'> & {
	revision: string
	modules: Array<StoredModule>
}

/**
 * Package graphs keyed by who asked and the set of `kody:@` imports, on disk
 * so every local run on this machine shares them: `kody execute --local`
 * processes and daemon runs alike. Two modules with the same imports share a
 * graph, whatever else their source says. A cached graph is never used on
 * its own: each run sends its revision to origin, which checks access and
 * package commits and answers `unchanged` or a new graph. Only graphs with a
 * revision are kept, at most `maxEntries`, least recently used evicted first.
 */
const staleTempFileMs = 60_000

export function createPackageGraphCache(
	options: { dir?: string; maxEntries?: number } = {},
): PackageGraphCache {
	const dir = options.dir ?? packageGraphCacheDir()
	const maxEntries = options.maxEntries ?? 32
	const fileNames = () => {
		try {
			return readdirSync(dir)
		} catch {
			return []
		}
	}
	const entryNames = () => fileNames().filter((name) => name.endsWith('.json'))
	const evict = () => {
		// A write that died before its rename leaves a temp file behind.
		for (const name of fileNames().filter((n) => n.endsWith('.tmp'))) {
			try {
				const path = join(dir, name)
				if (Date.now() - statSync(path).mtimeMs > staleTempFileMs) {
					rmSync(path, { force: true })
				}
			} catch {
				// Gone already, or retried on the next write.
			}
		}
		const names = entryNames()
		if (names.length <= maxEntries) return
		const byAge = names
			.map((name) => {
				try {
					return { name, usedMs: statSync(join(dir, name)).mtimeMs }
				} catch {
					return { name, usedMs: 0 }
				}
			})
			.sort((left, right) => left.usedMs - right.usedMs)
		for (const { name } of byAge.slice(0, names.length - maxEntries)) {
			rmSync(join(dir, name), { force: true })
		}
	}
	return {
		get size() {
			return entryNames().length
		},
		slot(scope) {
			const key = slotKey(scope)
			const path = join(dir, `${key}.json`)
			return {
				get: () => {
					let text: string
					try {
						text = readFileSync(path, 'utf8')
					} catch {
						return undefined
					}
					const graph = parseStoredGraph(text)
					if (!graph) {
						removeQuietly(path)
						return undefined
					}
					const now = new Date()
					try {
						utimesSync(path, now, now)
					} catch {
						// Evicted between the read and the touch: the graph is still good.
					}
					return graph
				},
				set: (graph) => {
					if (!graph.revision) return
					const temp = join(dir, `${key}.${randomUUID()}.tmp`)
					try {
						mkdirSync(dir, { recursive: true, mode: 0o700 })
						writeFileSync(temp, JSON.stringify(toStoredGraph(graph)), {
							mode: 0o600,
						})
						renameSync(temp, path)
						evict()
					} catch {
						// A cache that cannot be written (read-only or full disk) only
						// costs the next run a full graph download; the run goes on.
						removeQuietly(temp)
					}
				},
			}
		},
	}
}

/** Cache cleanup is best effort: a file that cannot be removed only wastes space. */
function removeQuietly(path: string) {
	try {
		rmSync(path, { force: true })
	} catch {
		// Left for the next eviction or logout.
	}
}

function toStoredGraph(graph: LocalPackageGraph): StoredGraph {
	const { reused: _reused, modules, ...rest } = graph
	return {
		...rest,
		revision: graph.revision!,
		modules: modules.map((module) =>
			module.wasm
				? {
						name: module.name,
						wasmBase64: Buffer.from(module.wasm).toString('base64'),
					}
				: { name: module.name, esModule: module.esModule },
		),
	}
}

function parseStoredGraph(text: string): LocalPackageGraph | undefined {
	let stored: StoredGraph
	try {
		stored = JSON.parse(text) as StoredGraph
	} catch {
		return undefined
	}
	if (
		typeof stored?.revision !== 'string' ||
		!Array.isArray(stored.modules) ||
		!Array.isArray(stored.imports)
	) {
		return undefined
	}
	const modules: Array<LocalPackageModule> = []
	for (const module of stored.modules) {
		if (typeof module?.name !== 'string') return undefined
		if ('wasmBase64' in module && typeof module.wasmBase64 === 'string') {
			modules.push({
				name: module.name,
				wasm: new Uint8Array(Buffer.from(module.wasmBase64, 'base64')),
			})
		} else if ('esModule' in module && typeof module.esModule === 'string') {
			modules.push({ name: module.name, esModule: module.esModule })
		} else {
			return undefined
		}
	}
	return { ...stored, modules }
}
