import {
	type BundledWasmModule,
	createWasmModulesBundlePlugin,
	createWasmUrlBundlePlugin,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { normalizeWorkspaceModulePath } from './module-graph-path-basics.ts'
import { resolveRelativeModulePath } from './module-graph-paths.ts'

type WasmImport = { path: string; resolveDir: string | undefined }

function resolveSnapshotWasmPath({ path, resolveDir }: WasmImport) {
	return resolveRelativeModulePath(
		resolveDir
			? `${normalizeWorkspaceModulePath(resolveDir)}/__importer__`
			: '__importer__',
		path,
	)
}

function createSnapshotWasmReader(files: Record<string, string>) {
	return (args: WasmImport) => {
		const path = resolveSnapshotWasmPath(args)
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

/**
 * The browser `?url` Wasm plugin, reading from the package snapshot, then
 * from `readExternal` for paths the snapshot lacks (`kody.wasm` externals),
 * so only imported externals are read.
 */
export function createWasmUrlPlugin(input: {
	files: Record<string, string>
	collected: Map<string, BundledWasmModule>
	readExternal?: (path: string) => Promise<Uint8Array | undefined>
}) {
	const readSnapshot = createSnapshotWasmReader(input.files)
	return createWasmUrlBundlePlugin({
		collected: input.collected,
		readBytes: async (args) => {
			const bytes = readSnapshot(args)
			if (bytes !== undefined || !input.readExternal) return bytes
			const path = resolveSnapshotWasmPath(args)
			return path == null ? undefined : await input.readExternal(path)
		},
	})
}
