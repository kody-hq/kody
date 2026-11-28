import {
	readWasmBinaryInfo,
	type WasmBinaryInfo,
	WasmBinaryError,
} from '@kody-internal/shared/wasm-binary.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import { assertPackageWasmSha256Allowed } from './package-wasm-modules.ts'
import { normalizeWorkspaceModulePath } from './module-graph-path-basics.ts'
import { resolveRelativeModulePath } from './module-graph-paths.ts'
import { isWasmImportSpecifier } from './package-bundle-unsupported-imports.ts'

/** Root-relative directory of content-addressed Wasm modules in a bundle. */
export const bundledWasmModuleDirectory = '.__kody_wasm__'

export const packageWasmModuleMaxBytes = 16 * 1024 * 1024
export const packageWasmPackageMaxBytes = 32 * 1024 * 1024

export type BundledWasmModule = {
	sha256: string
	bytes: Uint8Array
	info: WasmBinaryInfo
}

type WasmPluginBuild = {
	onResolve(
		options: { filter: RegExp },
		callback: (args: {
			path: string
			kind: string
			resolveDir?: string
		}) => Promise<
			| { path: string; external: true }
			| { errors: Array<{ text: string }> }
			| undefined
		>,
	): void
}

export function bundledWasmModulePath(sha256: string) {
	return `${bundledWasmModuleDirectory}/${sha256}.wasm`
}

/**
 * Turns a static `.wasm` import into a root-relative external that names the
 * bytes by sha256, and collects the bytes so the bundle can attach them as a
 * `{ wasm }` module (a `WebAssembly.Module` default export). Identical bytes
 * share one module.
 */
export function createWasmModulesPlugin(input: {
	files: Record<string, string>
	collected: Map<string, BundledWasmModule>
}) {
	return {
		name: 'kody-wasm-modules',
		setup(build: WasmPluginBuild) {
			build.onResolve({ filter: /\.wasm(?:[?#].*)?$/ }, async (args) => {
				if (args.kind === 'entry-point' || !isWasmImportSpecifier(args.path)) {
					return
				}
				const fail = (text: string) => ({
					errors: [{ text: `Cannot import "${args.path}": ${text}` }],
				})
				if (args.kind === 'dynamic-import') {
					return fail(
						'WebAssembly must be a static import (`import mod from "./x.wasm"`); dynamic `import()` of .wasm is not supported.',
					)
				}
				if (/[?#]/.test(args.path)) {
					return fail(
						'server bundles import the .wasm file itself; query and hash suffixes are for browser client bundles.',
					)
				}
				const path = resolveRelativeModulePath(
					args.resolveDir
						? `${normalizeWorkspaceModulePath(args.resolveDir)}/__importer__`
						: '__importer__',
					args.path,
				)
				const content = path == null ? undefined : input.files[path]
				if (path == null || content == null) {
					return fail('no such file in the package.')
				}
				const bytes = snapshotStringToBytes(content, path)
				if (bytes.byteLength > packageWasmModuleMaxBytes) {
					return fail(
						`it is ${bytes.byteLength} bytes, over the ${packageWasmModuleMaxBytes} byte limit per WebAssembly module.`,
					)
				}
				let info: WasmBinaryInfo
				try {
					info = readWasmBinaryInfo(bytes)
				} catch (error) {
					if (error instanceof WasmBinaryError) return fail(error.message)
					throw error
				}
				if (info.sharedMemory) {
					return fail(
						'it declares shared memory (threads), which Workers cannot run.',
					)
				}
				const sha256 = await sha256Hex(bytes)
				try {
					assertPackageWasmSha256Allowed(sha256)
				} catch (error) {
					return fail(getErrorMessage(error))
				}
				if (!input.collected.has(sha256)) {
					input.collected.set(sha256, { sha256, bytes, info })
					const total = [...input.collected.values()].reduce(
						(sum, module) => sum + module.bytes.byteLength,
						0,
					)
					if (total > packageWasmPackageMaxBytes) {
						return fail(
							`the package's WebAssembly modules total ${total} bytes, over the ${packageWasmPackageMaxBytes} byte limit per package.`,
						)
					}
				}
				return { path: `./${bundledWasmModulePath(sha256)}`, external: true }
			})
		},
	}
}
