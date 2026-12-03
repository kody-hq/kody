import {
	parseKodyPackageSpecifier,
	packageSpecifierPrefix,
} from './package-import-resolution.ts'
import {
	collectModuleImportNodesCached,
	type ModuleImportNodesCache,
} from './import-specifiers.ts'

export type StaticKodyPackageImport = {
	filePath: string
	specifier: string
	packageName: string
	exportName: string
}

export function isTypeDeclarationFilePath(filePath: string) {
	return /\.d\.[cm]?ts$/.test(filePath)
}

async function collectStaticKodyPackageImportsFromSource(input: {
	filePath: string
	source: string
	includeTypeOnly?: boolean
	importNodesCache?: ModuleImportNodesCache
}): Promise<Array<StaticKodyPackageImport>> {
	const imports: Array<StaticKodyPackageImport> = []
	const { literalImports } = await collectModuleImportNodesCached(
		input.importNodesCache,
		input.source,
		{ includeTypeOnly: input.includeTypeOnly, filePath: input.filePath },
	)
	for (const node of literalImports) {
		if (node.kind !== 'static') continue
		if (!node.specifier.startsWith(packageSpecifierPrefix)) continue
		const parsedSpecifier = parseKodyPackageSpecifier(node.specifier)
		imports.push({
			filePath: input.filePath,
			specifier: node.specifier,
			packageName: parsedSpecifier.packageName,
			exportName: parsedSpecifier.exportName,
		})
	}
	return imports
}

export async function collectStaticKodyPackageImportsFromFiles(
	files: Record<string, string>,
	options?: {
		includeTypeDeclarations?: boolean
		includeTypeOnly?: boolean
		importNodesCache?: ModuleImportNodesCache
	},
): Promise<Array<StaticKodyPackageImport>> {
	const imports: Array<StaticKodyPackageImport> = []
	for (const [filePath, source] of Object.entries(files)) {
		if (
			options?.includeTypeDeclarations !== true &&
			isTypeDeclarationFilePath(filePath)
		) {
			continue
		}
		imports.push(
			...(await collectStaticKodyPackageImportsFromSource({
				filePath,
				source,
				includeTypeOnly: options?.includeTypeOnly,
				importNodesCache: options?.importNodesCache,
			})),
		)
	}
	return imports.sort(
		(left, right) =>
			left.packageName.localeCompare(right.packageName) ||
			left.exportName.localeCompare(right.exportName) ||
			left.filePath.localeCompare(right.filePath),
	)
}
