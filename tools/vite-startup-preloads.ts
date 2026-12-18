import { createHash } from 'node:crypto'
import path from 'node:path'
import type { Plugin, ResolveModulePreloadDependenciesFn } from 'vite'

type Graph = Record<
	string,
	| {
			type: 'chunk'
			isEntry: boolean
			imports: ReadonlyArray<string>
			moduleIds: ReadonlyArray<string>
	  }
	| { type: 'asset' }
>

/** Only static JS shared by every entry is guaranteed to be linked before a
 * startup module can execute its first import(). Exclude external imports. */
function startupFiles(graph: Graph) {
	let common: Set<string> | undefined
	for (const [name, chunk] of Object.entries(graph)) {
		if (chunk.type !== 'chunk' || !chunk.isEntry || !name.endsWith('.js'))
			continue
		const linked = new Set([name])
		for (const file of linked) {
			const item = graph[file]
			if (item?.type !== 'chunk') continue
			for (const dep of item.imports) {
				if (dep.endsWith('.js') && graph[dep]?.type === 'chunk') linked.add(dep)
			}
		}
		if (!common) common = linked
		else for (const file of common) if (!linked.has(file)) common.delete(file)
	}
	return common ?? new Set<string>()
}

/** Vite inserts preload strings in generateBundle, after file hashing.
 * Add the filter revision and the startup graph to affected hashes before
 * that point. Use module identities instead of temporary hash placeholders. */
function startupSignature(graph: Graph) {
	const groups: Array<string> = []
	for (const name of startupFiles(graph)) {
		const chunk = graph[name]
		if (chunk?.type !== 'chunk') continue
		groups.push(
			JSON.stringify(
				chunk.moduleIds
					.map((id) =>
						path.isAbsolute(id) ? path.relative(process.cwd(), id) : id,
					)
					.sort(),
			),
		)
	}
	return createHash('sha256')
		.update('startup-js-preloads-v2')
		.update(JSON.stringify(groups.sort()))
		.digest('hex')
}

export function clientStartupPreloads(): Plugin {
	let signature: string | undefined
	return {
		name: 'kody:client-startup-preloads',
		apply: 'build',
		applyToEnvironment: (environment) => environment.name === 'client',
		renderStart() {
			signature = undefined
		},
		renderChunk(_code, _chunk, _options, { chunks }) {
			signature ??= startupSignature(chunks)
		},
		augmentChunkHash(chunk) {
			if (chunk.dynamicImports.length) return signature
		},
		generateBundle: {
			order: 'pre',
			handler(_options, bundle) {
				// TanStack shares plugin instances across Vite environments, which
				// each resolve their own config. Bind the final names to THIS build's
				// preload callback before vite:build-import-analysis reads it.
				const preload = this.environment.config.build.modulePreload
				if (!preload) return
				const files = startupFiles(bundle)
				const resolve: ResolveModulePreloadDependenciesFn = (
					filename,
					deps,
					context,
				) => {
					if (context.hostType !== 'js' || !files.has(context.hostId))
						return deps
					return deps.filter((dep) => dep === filename || !files.has(dep))
				}
				preload.resolveDependencies = resolve
			},
		},
	}
}
