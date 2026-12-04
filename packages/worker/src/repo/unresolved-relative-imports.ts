import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { scannableModuleFilePattern } from '#worker/credentials/module-placeholder-scan.ts'
import { collectModuleImportNodes } from '#worker/package-runtime/import-specifiers.ts'
import {
	dirname,
	joinPath,
	normalizeWorkspaceModulePath,
	resolveWorkspaceSourceFilePath,
} from '#worker/package-runtime/module-graph-paths.ts'
import { isWasmImportSpecifier } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { executeModuleTarget } from '@kody-internal/shared/execute-module.ts'
import {
	createPackageAppJsxBundleOptions,
	packageTypeScriptLoaderOverrides,
} from '#worker/package-runtime/package-app-tsconfig.ts'
import { unsupportedWasmImportMessage } from '#worker/package-runtime/package-bundle-unsupported-imports.ts'
import { isTypeDeclarationFilePath } from '#worker/package-runtime/static-kody-imports.ts'
import { importWorkerBundler } from '#worker/worker-bundler-modules.ts'

export type UnresolvedRelativeImport = {
	importer: string
	specifier: string
}

function hasTypeScriptDeclaration(
	files: Record<string, string>,
	importer: string,
	path: string,
) {
	if (!/\.(?:[cm]?ts|tsx)$/.test(importer)) return false
	const base = normalizeWorkspaceModulePath(path)
	const extension = /\.(?:[cm]?[jt]s|[jt]sx)$/.exec(base)?.[0]
	if (extension) {
		const declarationExtension =
			extension === '.mjs' || extension === '.mts'
				? '.d.mts'
				: extension === '.cjs' || extension === '.cts'
					? '.d.cts'
					: '.d.ts'
		return (
			files[base.slice(0, -extension.length) + declarationExtension] != null
		)
	}
	return (
		files[`${base}.d.ts`] != null || files[joinPath(base, 'index.d.ts')] != null
	)
}

async function collectRetainedStaticImports(
	files: Record<string, string>,
	filePath: string,
	source: string,
) {
	const retained = new Set<string>()
	const { createWorker } = await importWorkerBundler()
	await createWorker({
		files: { [filePath]: source },
		entryPoint: filePath,
		target: executeModuleTarget,
		loader: packageTypeScriptLoaderOverrides,
		...createPackageAppJsxBundleOptions(files),
		__dangerouslyUseEsBuildPluginsDoNotUseOrYouWillBeFired: [
			{
				name: 'kody-retained-static-imports',
				setup(build: {
					onResolve(
						options: { filter: RegExp },
						callback: (args: {
							path: string
							kind: string
						}) => { path: string; external: true } | undefined,
					): void
				}) {
					build.onResolve({ filter: /.*/ }, (args) => {
						if (args.kind === 'entry-point') return
						if (args.kind === 'import-statement') retained.add(args.path)
						return { path: args.path, external: true }
					})
				},
			},
		],
	})
	return retained
}

/**
 * Finds unresolved static relative specifiers and collects literal Wasm
 * specifiers for the Wasm gate. The scan follows resolved static and literal
 * dynamic relative imports. It skips explicit type-only imports and re-exports,
 * declaration files, and unparseable source. For a missing static target with
 * a matching TypeScript declaration, esbuild probes whether the import
 * survives transpilation; probe failures leave the import unresolved.
 */
export async function collectUnbundleableImports(input: {
	files: Record<string, string>
	entryPoints: ReadonlyArray<string>
}) {
	const unresolved: Array<UnresolvedRelativeImport> = []
	const wasm: Array<UnresolvedRelativeImport> = []
	const visited = new Set<string>()
	const stack = input.entryPoints.flatMap((entryPoint) => {
		const resolved = resolveWorkspaceSourceFilePath({
			files: input.files,
			path: entryPoint,
		})
		return resolved ? [resolved] : []
	})
	while (stack.length > 0) {
		const filePath = stack.pop()!
		if (visited.has(filePath)) continue
		visited.add(filePath)
		if (
			isTypeDeclarationFilePath(filePath) ||
			!scannableModuleFilePattern.test(filePath)
		) {
			continue
		}
		const source = input.files[filePath]
		if (source == null) continue
		let imports
		try {
			imports = (await collectModuleImportNodes(source, { filePath }))
				.literalImports
		} catch (error) {
			reportHandledError('collect-unbundleable-imports-parse', error)
			continue
		}
		let retainedStaticImports: Set<string> | null | undefined
		for (const node of imports) {
			const { specifier } = node
			if (isWasmImportSpecifier(specifier)) {
				wasm.push({ importer: filePath, specifier })
				continue
			}
			if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue
			if (/[?#]/.test(specifier)) continue
			const path = joinPath(dirname(filePath), specifier)
			const resolved = resolveWorkspaceSourceFilePath({
				files: input.files,
				path,
			})
			// Scan resolved literal `import()` targets too; this check doesn't
			// report a missing dynamic target as an unresolved static import.
			if (resolved) {
				stack.push(resolved)
			} else if (node.kind === 'static') {
				if (hasTypeScriptDeclaration(input.files, filePath, path)) {
					if (retainedStaticImports === undefined) {
						retainedStaticImports = await collectRetainedStaticImports(
							input.files,
							filePath,
							source,
						).catch((error: unknown) => {
							reportHandledError(
								'collect-unbundleable-imports-probe',
								error instanceof Error ? error.name : typeof error,
							)
							return null
						})
					}
					if (retainedStaticImports && !retainedStaticImports.has(specifier)) {
						continue
					}
				}
				unresolved.push({ importer: filePath, specifier })
			}
		}
	}
	return { unresolved, wasm }
}

export function formatWasmImportsMessage(
	wasm: ReadonlyArray<UnresolvedRelativeImport>,
) {
	const [first] = wasm
	if (!first) return ''
	const others = wasm
		.slice(1, 10)
		.map((entry) => `"${entry.specifier}" in "${entry.importer}"`)
	const more = others.length > 0 ? ` Also: ${others.join(', ')}.` : ''
	return `${unsupportedWasmImportMessage({ specifier: first.specifier, side: 'any' })} Imported from "${first.importer}".${more}`
}

function escapesPackageRoot(entry: UnresolvedRelativeImport) {
	let depth = 0
	for (const segment of joinPath(
		dirname(entry.importer),
		entry.specifier,
	).split('/')) {
		if (segment === '..') depth -= 1
		else if (segment && segment !== '.') depth += 1
		if (depth < 0) return true
	}
	return false
}

function formatImportList(entries: ReadonlyArray<UnresolvedRelativeImport>) {
	const shown = entries
		.slice(0, 10)
		.map((entry) => `"${entry.specifier}" in "${entry.importer}"`)
	const more =
		entries.length > shown.length
			? ` (and ${entries.length - shown.length} more)`
			: ''
	return `${shown.join(', ')}${more}`
}

export function formatUnresolvedRelativeImportsMessage(
	unresolved: ReadonlyArray<UnresolvedRelativeImport>,
) {
	const outside = unresolved.filter(escapesPackageRoot)
	const missing = unresolved.filter((entry) => !escapesPackageRoot(entry))
	const parts: Array<string> = []
	if (outside.length > 0) {
		parts.push(
			`Package bundle target(s) import relative module(s) outside the package folder: ${formatImportList(outside)}. A package only bundles files inside its own folder (the one with its package.json), so move or copy the file(s) into the package, import them from there, then publish again.`,
		)
	}
	if (missing.length > 0) {
		parts.push(
			`Package bundle target(s) import relative module(s) missing from the publish snapshot: ${formatImportList(missing)}. Add the file(s), fix the import path(s), or check .kodyignore, then publish again.`,
		)
	}
	return parts.join(' ')
}
