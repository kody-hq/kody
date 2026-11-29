import * as Effect from 'effect/Effect'
import {
	parseKodyPackageSpecifier,
	packageSpecifierPrefix,
} from './package-import-resolution.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { collectLiteralImportNodes } from './import-specifiers.ts'

export type StaticKodyPackageImport = {
	filePath: string
	specifier: string
	packageName: string
	exportName: string
}

export function isTypeDeclarationFilePath(filePath: string) {
	return /\.d\.[cm]?ts$/.test(filePath)
}

const collectStaticKodyPackageImportsFromSource = Effect.fnUntraced(
	function* (input: {
		filePath: string
		source: string
		includeTypeOnly?: boolean
	}): Effect.fn.Return<Array<StaticKodyPackageImport>, unknown> {
		const imports: Array<StaticKodyPackageImport> = []
		const nodes = yield* legacy('collectLiteralImportNodes', () =>
			collectLiteralImportNodes(input.source, {
				includeTypeOnly: input.includeTypeOnly,
				filePath: input.filePath,
			}),
		)
		for (const node of nodes) {
			if (node.kind !== 'static') continue
			if (!node.specifier.startsWith(packageSpecifierPrefix)) continue
			const specifier = node.specifier
			const parsedSpecifier = yield* Effect.try({
				try: () => parseKodyPackageSpecifier(specifier),
				catch: (error) => error,
			})
			imports.push({
				filePath: input.filePath,
				specifier: node.specifier,
				packageName: parsedSpecifier.packageName,
				exportName: parsedSpecifier.exportName,
			})
		}
		return imports
	},
)

export const collectStaticKodyPackageImportsFromFiles = Effect.fn(
	'static-kody-imports.collectStaticKodyPackageImportsFromFiles',
)(function* (
	files: Record<string, string>,
	options?: {
		includeTypeDeclarations?: boolean
		includeTypeOnly?: boolean
	},
): Effect.fn.Return<Array<StaticKodyPackageImport>, unknown> {
	const imports: Array<StaticKodyPackageImport> = []
	for (const [filePath, source] of Object.entries(files)) {
		if (
			options?.includeTypeDeclarations !== true &&
			isTypeDeclarationFilePath(filePath)
		) {
			continue
		}
		imports.push(
			...(yield* collectStaticKodyPackageImportsFromSource({
				filePath,
				source,
				includeTypeOnly: options?.includeTypeOnly,
			})),
		)
	}
	return imports.sort(
		(left, right) =>
			left.packageName.localeCompare(right.packageName) ||
			left.exportName.localeCompare(right.exportName) ||
			left.filePath.localeCompare(right.filePath),
	)
})
