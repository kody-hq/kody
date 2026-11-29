import {
	type BundledWasmModule,
	createWasmModulesBundlePlugin,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { normalizeWorkspaceModulePath } from './module-graph-path-basics.ts'
import { resolveRelativeModulePath } from './module-graph-paths.ts'

/** The shared Wasm plugin, reading imported `.wasm` files from the package snapshot. */
export function createWasmModulesPlugin(input: {
	files: Record<string, string>
	collected: Map<string, BundledWasmModule>
}) {
	return createWasmModulesBundlePlugin({
		collected: input.collected,
		readBytes: ({ path: specifier, resolveDir }) => {
			const path = resolveRelativeModulePath(
				resolveDir
					? `${normalizeWorkspaceModulePath(resolveDir)}/__importer__`
					: '__importer__',
				specifier,
			)
			const content = path == null ? undefined : input.files[path]
			return path == null || content == null
				? undefined
				: snapshotStringToBytes(content, path)
		},
	})
}
