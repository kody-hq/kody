import { createHash } from 'node:crypto'
import type { LocalPackageGraph } from '../local-package-graph.js'

export type PackageGraphCacheSlot = {
	get: () => LocalPackageGraph | undefined
	set: (graph: LocalPackageGraph) => void
}

export type PackageGraphCache = {
	slot: (scope: {
		apiUrl: string
		userId: string
		orgId: string
		code: string
	}) => PackageGraphCacheSlot
	readonly size: number
}

/**
 * Package graphs a daemon fetched earlier, keyed by who asked and a hash of
 * the module source (which names every `kody:@` import). A cached graph is
 * never used on its own: each run sends its revision to origin, which checks
 * access and package commits and answers `unchanged` or a new graph. Bounded
 * LRU, so memory stays capped on a long-running daemon.
 */
export function createPackageGraphCache(
	options: { maxEntries?: number } = {},
): PackageGraphCache {
	const maxEntries = options.maxEntries ?? 32
	const entries = new Map<string, LocalPackageGraph>()
	return {
		get size() {
			return entries.size
		},
		slot(scope) {
			const key = createHash('sha256')
				.update(
					JSON.stringify([scope.apiUrl, scope.userId, scope.orgId, scope.code]),
				)
				.digest('hex')
			return {
				get: () => {
					const graph = entries.get(key)
					if (!graph) return undefined
					entries.delete(key)
					entries.set(key, graph)
					return graph
				},
				set: (graph) => {
					entries.delete(key)
					entries.set(key, graph)
					while (entries.size > maxEntries) {
						const oldest = entries.keys().next().value
						if (oldest === undefined) break
						entries.delete(oldest)
					}
				},
			}
		},
	}
}
