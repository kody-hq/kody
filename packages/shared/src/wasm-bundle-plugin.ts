import { sha256Hex } from './sha256.ts'
import {
	readWasmBinaryInfo,
	type WasmBinaryInfo,
	WasmBinaryError,
} from './wasm-binary.ts'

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

export const wasmSpecifierPattern = /\.wasm(?:[?#].*)?$/

/** `kody:` package exports are rewritten to JavaScript proxies before bundling. */
export function isWasmImportSpecifier(specifier: string) {
	return !specifier.startsWith('kody:') && wasmSpecifierPattern.test(specifier)
}

export function bundledWasmModulePath(sha256: string) {
	return `${bundledWasmModuleDirectory}/${sha256}.wasm`
}

/**
 * Turns a static `.wasm` import into a root-relative external that names the
 * bytes by sha256, and collects the bytes so the bundle can attach them as a
 * `{ wasm }` module (a `WebAssembly.Module` default export). Identical bytes
 * share one module. `readBytes` finds the imported file: the Worker reads the
 * package snapshot, the CLI reads the disk.
 */
export function createWasmModulesBundlePlugin(input: {
	readBytes: (args: {
		path: string
		resolveDir: string | undefined
	}) => Promise<Uint8Array | undefined> | Uint8Array | undefined
	collected: Map<string, BundledWasmModule>
}) {
	return {
		name: 'kody-wasm-modules',
		setup(build: WasmPluginBuild) {
			build.onResolve({ filter: wasmSpecifierPattern }, async (args) => {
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
				const bytes = await input.readBytes({
					path: args.path,
					resolveDir: args.resolveDir,
				})
				if (bytes === undefined) {
					return fail('no such file in the package.')
				}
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
				const sha256 = await sha256Hex(bytes as Uint8Array<ArrayBuffer>)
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
