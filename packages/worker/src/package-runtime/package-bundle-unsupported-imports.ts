import {
	isWasmImportSpecifier,
	wasmSpecifierPattern,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { rootSourcePrefix } from './module-graph-paths.ts'

type BundleSide = 'worker' | 'client' | 'execute' | 'any'

type UnsupportedImportsPluginBuild = {
	onResolve(
		options: { filter: RegExp },
		callback: (args: {
			path: string
			kind: string
		}) => { errors: Array<{ text: string }> } | undefined,
	): void
	onLoad(
		options: { filter: RegExp; namespace: string },
		callback: (args: {
			path: string
		}) => { errors: Array<{ text: string }> } | undefined,
	): void
}

const textModulePathPattern = /\.(?:[cm]?[jt]sx?|json|css)$/

/**
 * The package bundler has no WebAssembly loader (it would parse the bytes as
 * JavaScript), so name the import and the supported alternatives instead.
 */
/** Shown when the package owner's org does not have package Wasm enabled. */
export function packageWasmNotEnabledMessage(what: string) {
	return `${what} needs WebAssembly support, which is in early access and not enabled for this package's owner yet.`
}

export function unsupportedWasmImportMessage(input: {
	specifier: string
	side: BundleSide
}) {
	const head = `Cannot import "${input.specifier}":`
	if (input.side === 'execute') {
		return `${head} WebAssembly is only available through a published package; import one that uses it.`
	}
	const notEnabled = packageWasmNotEnabledMessage(
		input.side === 'client'
			? 'A browser .wasm?url import'
			: 'A server .wasm import',
	)
	return `${head} ${notEnabled}`
}

export function unsupportedBinaryImportMessage(path: string) {
	return `Cannot bundle "${displayPath(path)}": it is a binary file, and package bundles only import JavaScript, TypeScript, JSON and CSS. Serve it from the app's \`kody.app.assets\` directory instead.`
}

function displayPath(path: string) {
	const prefix = `${rootSourcePrefix}/`
	return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/**
 * Fails `.wasm` and other binary imports with an explanation at the import
 * site instead of letting esbuild parse the bytes as JavaScript.
 */
export function createUnsupportedImportsPlugin(input: {
	files: Record<string, string>
	side: BundleSide
}) {
	return {
		name: 'kody-unsupported-imports',
		setup(build: UnsupportedImportsPluginBuild) {
			build.onResolve({ filter: wasmSpecifierPattern }, (args) => {
				if (args.kind === 'entry-point' || !isWasmImportSpecifier(args.path)) {
					return
				}
				return {
					errors: [
						{
							text: unsupportedWasmImportMessage({
								specifier: args.path,
								side: input.side,
							}),
						},
					],
				}
			})
			build.onLoad({ filter: /.*/, namespace: 'virtual' }, (args) => {
				if (textModulePathPattern.test(args.path)) return
				const content = input.files[args.path]
				if (content == null || !content.includes('\0')) return
				return {
					errors: [{ text: unsupportedBinaryImportMessage(args.path) }],
				}
			})
		},
	}
}

type RelativeImportResolution = {
	path: string
	namespace: string
	external: boolean
	errors: Array<unknown>
	sideEffects?: boolean
	pluginData?: unknown
	suffix?: string
}

type UnresolvedRelativeImportsPluginBuild = {
	onResolve(
		options: { filter: RegExp },
		callback: (args: {
			path: string
			importer: string
			namespace: string
			resolveDir: string
			kind: string
			pluginData?: unknown
		}) => Promise<
			| Omit<RelativeImportResolution, 'errors'>
			| { errors: Array<{ text: string }> }
			| undefined
		>,
	): void
	resolve(
		path: string,
		options: {
			importer: string
			namespace: string
			resolveDir: string
			kind: string
			pluginData: unknown
		},
	): Promise<RelativeImportResolution>
}

const relativeImportProbe = { kodyRelativeImportProbe: true }

export function unresolvedRelativeImportMessage(input: {
	specifier: string
	importer: string
}) {
	return `Cannot resolve "${input.specifier}" imported from "${displayPath(input.importer)}": no file at that path is in the package. Add the file or fix the import path.`
}

/**
 * The bundler marks a relative import it cannot find external, which leaves
 * the bundle importing a module it does not contain. Fail the static import at
 * the import site instead. Registered after every plugin that externalizes
 * modules Kody supplies at load time, so only the bundler's own resolution is
 * left to answer.
 */
export function createUnresolvedRelativeImportsPlugin() {
	return {
		name: 'kody-unresolved-relative-imports',
		setup(build: UnresolvedRelativeImportsPluginBuild) {
			build.onResolve({ filter: /^\.\.?\// }, async (args) => {
				if (
					args.kind !== 'import-statement' ||
					args.pluginData === relativeImportProbe
				) {
					return
				}
				const resolved = await build.resolve(args.path, {
					importer: args.importer,
					namespace: args.namespace,
					resolveDir: args.resolveDir,
					kind: args.kind,
					pluginData: relativeImportProbe,
				})
				if (resolved.errors.length > 0) return
				if (!resolved.external) {
					return {
						path: resolved.path,
						namespace: resolved.namespace,
						external: false,
						...(resolved.sideEffects === undefined
							? {}
							: { sideEffects: resolved.sideEffects }),
						...(resolved.suffix ? { suffix: resolved.suffix } : {}),
						...(resolved.pluginData === undefined
							? {}
							: { pluginData: resolved.pluginData }),
					}
				}
				return {
					errors: [
						{
							text: unresolvedRelativeImportMessage({
								specifier: args.path,
								importer: args.importer,
							}),
						},
					],
				}
			})
		},
	}
}
