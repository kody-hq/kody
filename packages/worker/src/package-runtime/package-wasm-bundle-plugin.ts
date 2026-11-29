import {
	type BundledWasmModule,
	createWasmModulesBundlePlugin,
	createWasmUrlBundlePlugin,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { normalizeWorkspaceModulePath } from './module-graph-path-basics.ts'
import { resolveRelativeModulePath } from './module-graph-paths.ts'

function createSnapshotWasmReader(files: Record<string, string>) {
	return ({
		path: specifier,
		resolveDir,
	}: {
		path: string
		resolveDir: string | undefined
	}) => {
		const path = resolveRelativeModulePath(
			resolveDir
				? `${normalizeWorkspaceModulePath(resolveDir)}/__importer__`
				: '__importer__',
			specifier,
		)
		const content = path == null ? undefined : files[path]
		return path == null || content == null
			? undefined
			: snapshotStringToBytes(content, path)
	}
}

/** The shared Wasm plugin, reading imported `.wasm` files from the package snapshot. */
export function createWasmModulesPlugin(input: {
	files: Record<string, string>
	collected: Map<string, BundledWasmModule>
}) {
	return createWasmModulesBundlePlugin({
		collected: input.collected,
		readBytes: createSnapshotWasmReader(input.files),
	})
}

/** The browser `?url` Wasm plugin, reading from the package snapshot. */
export function createWasmUrlPlugin(input: {
	files: Record<string, string>
	collected: Map<string, BundledWasmModule>
}) {
	return createWasmUrlBundlePlugin({
		collected: input.collected,
		readBytes: createSnapshotWasmReader(input.files),
	})
}
