import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { scannableModuleFilePattern } from '#worker/credentials/module-placeholder-scan.ts'
import { collectModuleImportNodes } from '#worker/package-runtime/import-specifiers.ts'
import {
	dirname,
	joinPath,
	resolveWorkspaceSourceFilePath,
} from '#worker/package-runtime/module-graph-paths.ts'
import { isWasmImportSpecifier } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { unsupportedWasmImportMessage } from '#worker/package-runtime/package-bundle-unsupported-imports.ts'
import { isTypeDeclarationFilePath } from '#worker/package-runtime/static-kody-imports.ts'

export type UnresolvedRelativeImport = {
	importer: string
	specifier: string
}

/**
 * Static relative imports reachable from the entrypoints that resolve to no
 * file in `files`, and `.wasm` imports, the way the bundler would fail on
 * them. Cheap stand-in for esbuild when publish defers bundling to rebuild. Awaits
 * `collectModuleImportNodes` (lazy Babel parse). Files that do not parse are
 * skipped: other checks report them.
 */
export const collectUnbundleableImports = Effect.fn(
	'unresolved-relative-imports.collectUnbundleableImports',
)(function* (input: {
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
		const parsed = yield* legacy('collectModuleImportNodes', () =>
			collectModuleImportNodes(source, { filePath }),
		).pipe(Effect.result)
		if (Result.isFailure(parsed)) continue
		for (const node of parsed.success.literalImports) {
			const { specifier } = node
			if (isWasmImportSpecifier(specifier)) {
				wasm.push({ importer: filePath, specifier })
				continue
			}
			if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue
			if (/[?#]/.test(specifier)) continue
			const resolved = resolveWorkspaceSourceFilePath({
				files: input.files,
				path: joinPath(dirname(filePath), specifier),
			})
			// esbuild bundles literal `import()` targets too, so walk them for
			// `.wasm`; only static imports must resolve.
			if (resolved) {
				stack.push(resolved)
			} else if (node.kind === 'static') {
				unresolved.push({ importer: filePath, specifier })
			}
		}
	}
	return { unresolved, wasm }
})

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

export function formatUnresolvedRelativeImportsMessage(
	unresolved: ReadonlyArray<UnresolvedRelativeImport>,
) {
	const shown = unresolved
		.slice(0, 10)
		.map((entry) => `"${entry.specifier}" in "${entry.importer}"`)
	const more =
		unresolved.length > shown.length
			? ` (and ${unresolved.length - shown.length} more)`
			: ''
	return `Package bundle target(s) import relative module(s) missing from the publish snapshot: ${shown.join(', ')}${more}. Add the file(s), fix the import path(s), or check .kodyignore, then publish again.`
}
