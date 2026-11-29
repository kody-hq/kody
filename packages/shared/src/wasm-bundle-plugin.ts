// effect-edge: esbuild plugin onResolve callbacks must return a Promise
import * as Effect from 'effect/Effect'
import * as Duration from 'effect/Duration'
import * as Result from 'effect/Result'
import { runEdge } from './effect/edge.ts'
import { outbound } from './effect/outbound.ts'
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

type ReadWasmBytes = (args: {
	path: string
	resolveDir: string | undefined
}) => Promise<Uint8Array | undefined> | Uint8Array | undefined

/**
 * Reads, validates and collects one imported `.wasm` file: Wasm structure,
 * no shared memory, and the per-module and per-bundle caps.
 */
const collectWasmModule = Effect.fn('wasm-bundle-plugin.collectWasmModule')(
	function* (input: {
		readBytes: ReadWasmBytes
		collected: Map<string, BundledWasmModule>
		path: string
		resolveDir: string | undefined
	}): Effect.fn.Return<{ sha256: string } | { error: string }, unknown> {
		const bytes = yield* outbound(
			'wasm-bundle-plugin.readBytes',
			() =>
				input.readBytes({
					path: input.path,
					resolveDir: input.resolveDir,
				}),
			{ timeout: Duration.infinity },
		)
		if (bytes === undefined) return { error: 'no such file in the package.' }
		if (bytes.byteLength > packageWasmModuleMaxBytes) {
			return {
				error: `it is ${bytes.byteLength} bytes, over the ${packageWasmModuleMaxBytes} byte limit per WebAssembly module.`,
			}
		}
		const infoResult = Result.try(() => readWasmBinaryInfo(bytes))
		if (Result.isFailure(infoResult)) {
			const error = infoResult.failure
			if (error instanceof WasmBinaryError) return { error: error.message }
			return yield* Effect.fail(error)
		}
		const info: WasmBinaryInfo = infoResult.success
		if (info.sharedMemory) {
			return {
				error: 'it declares shared memory (threads), which Kody does not run.',
			}
		}
		const sha256 = yield* sha256Hex(bytes as Uint8Array<ArrayBuffer>)
		if (!input.collected.has(sha256)) {
			input.collected.set(sha256, { sha256, bytes, info })
			const total = [...input.collected.values()].reduce(
				(sum, module) => sum + module.bytes.byteLength,
				0,
			)
			if (total > packageWasmPackageMaxBytes) {
				return {
					error: `the package's WebAssembly modules total ${total} bytes, over the ${packageWasmPackageMaxBytes} byte limit per package.`,
				}
			}
		}
		return { sha256 }
	},
)

/**
 * Turns a static `.wasm` import into a root-relative external that names the
 * bytes by sha256, and collects the bytes so the bundle can attach them as a
 * `{ wasm }` module (a `WebAssembly.Module` default export). Identical bytes
 * share one module. `readBytes` finds the imported file: the Worker reads the
 * package snapshot, the CLI reads the disk.
 */
export function createWasmModulesBundlePlugin(input: {
	readBytes: ReadWasmBytes
	collected: Map<string, BundledWasmModule>
}) {
	return {
		name: 'kody-wasm-modules',
		setup(build: WasmPluginBuild) {
			build.onResolve({ filter: wasmSpecifierPattern }, (args) =>
				runEdge(
					Effect.gen(function* () {
						if (
							args.kind === 'entry-point' ||
							!isWasmImportSpecifier(args.path)
						) {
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
						const collected = yield* collectWasmModule({
							...input,
							path: args.path,
							resolveDir: args.resolveDir,
						})
						if ('error' in collected) return fail(collected.error)
						const { sha256 } = collected
						return {
							path: `./${bundledWasmModulePath(sha256)}`,
							external: true as const,
						}
					}),
				),
			)
		},
	}
}

/** Directory of hashed Wasm files next to the client module in `/_assets/`. */
export const clientWasmAssetDirectory = 'wasm'

export function clientWasmAssetName(sha256: string) {
	return `${clientWasmAssetDirectory}/${sha256}.wasm`
}

const clientWasmUrlNamespace = 'kody-wasm-url'
const wasmUrlSuffix = '?url'

type WasmUrlPluginBuild = {
	onResolve(
		options: { filter: RegExp },
		callback: (args: {
			path: string
			kind: string
			resolveDir?: string
		}) => Promise<
			| { path: string; namespace: string }
			| { errors: Array<{ text: string }> }
			| undefined
		>,
	): void
	onLoad(
		options: { filter: RegExp; namespace: string },
		callback: (args: { path: string }) => {
			contents: string
			loader: 'js'
		},
	): void
}

/**
 * Browser client bundles: `import url from './x.wasm?url'` collects the
 * bytes like the server plugin and gives the module the URL string of the
 * hashed asset. The URL is relative to the client module itself (both live
 * in the app's `/_assets/`), so it holds on any mount. A plain `.wasm`
 * import is an error naming `?url`: a browser bundle cannot hold a compiled
 * `WebAssembly.Module`.
 */
export function createWasmUrlBundlePlugin(input: {
	readBytes: ReadWasmBytes
	collected: Map<string, BundledWasmModule>
}) {
	return {
		name: 'kody-wasm-url',
		setup(build: WasmUrlPluginBuild) {
			build.onResolve({ filter: wasmSpecifierPattern }, (args) =>
				runEdge(
					Effect.gen(function* () {
						if (
							args.kind === 'entry-point' ||
							!isWasmImportSpecifier(args.path)
						) {
							return
						}
						const fail = (text: string) => ({
							errors: [{ text: `Cannot import "${args.path}": ${text}` }],
						})
						if (!args.path.endsWith(wasmUrlSuffix)) {
							return fail(
								args.path.endsWith('.wasm')
									? `browser client bundles import WebAssembly as a URL: \`import url from "${args.path}?url"\`, then \`WebAssembly.instantiateStreaming(fetch(url), imports)\`.`
									: 'the only supported suffix on a .wasm import is `?url`.',
							)
						}
						if (args.kind === 'dynamic-import') {
							return fail(
								'import the URL statically (`import url from "./x.wasm?url"`); dynamic `import()` of .wasm is not supported.',
							)
						}
						const collected = yield* collectWasmModule({
							...input,
							path: args.path.slice(0, -wasmUrlSuffix.length),
							resolveDir: args.resolveDir,
						})
						if ('error' in collected) return fail(collected.error)
						return { path: collected.sha256, namespace: clientWasmUrlNamespace }
					}),
				),
			)
			build.onLoad(
				{ filter: /.*/, namespace: clientWasmUrlNamespace },
				(args) => ({
					contents: `export default new URL(${JSON.stringify(`./${clientWasmAssetName(args.path)}`)}, import.meta.url).href\n`,
					loader: 'js',
				}),
			)
		},
	}
}
