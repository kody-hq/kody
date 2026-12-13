import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { collectModuleImportNodes } from '#worker/package-runtime/import-specifiers.ts'
import {
	packageSpecifierPrefix,
	parseKodyPackageSpecifier,
} from '#worker/package-runtime/package-import-resolution.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { isTypeDeclarationFilePath } from '#worker/package-runtime/static-kody-imports.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'

const snapshotMaxBytes = 8 * 1024 * 1024
const scriptPath = /\.(?:[cm]?[jt]s|[jt]sx)$/i

export type CoMovingOrder = {
	/** Each level imports only co-moving packages of earlier levels. */
	levels: Array<Array<string>>
	/** Co-moving packages each package imports, by id. */
	imports: ReadonlyMap<string, ReadonlyArray<string>>
	/** Ids of one import cycle, in import order, when there is one. */
	cycle: Array<string> | null
}

/**
 * Orders packages so every package comes after the co-moving packages it
 * imports. Packages in or behind a cycle are left out of `levels`.
 */
export function orderCoMovingPackages(
	imports: ReadonlyMap<string, ReadonlyArray<string>>,
): CoMovingOrder {
	const ids = [...imports.keys()].toSorted()
	const remaining = new Map(
		ids.map((id) => [
			id,
			new Set(imports.get(id)!.filter((dep) => dep !== id && imports.has(dep))),
		]),
	)
	const levels: Array<Array<string>> = []
	while (remaining.size > 0) {
		const ready = [...remaining]
			.filter(([, deps]) => deps.size === 0)
			.map(([id]) => id)
		if (ready.length === 0) break
		levels.push(ready)
		for (const id of ready) remaining.delete(id)
		for (const deps of remaining.values())
			for (const id of ready) deps.delete(id)
	}
	return { levels, imports, cycle: findCycle(remaining) }
}

function findCycle(graph: ReadonlyMap<string, ReadonlySet<string>>) {
	if (graph.size === 0) return null
	// Every left-over package imports another left-over one, so following the
	// first import from any of them must revisit a package.
	const path: Array<string> = []
	const seen = new Map<string, number>()
	let id = [...graph.keys()].toSorted()[0]!
	while (!seen.has(id)) {
		seen.set(id, path.length)
		path.push(id)
		id = [...graph.get(id)!].toSorted()[0]!
	}
	return path.slice(seen.get(id))
}

const readAttempts = 2

/**
 * Co-moving packages each moving package statically imports, read from its
 * published source. A package without a published source imports nothing
 * here; staging reports why. A package whose source read fails on every
 * attempt is in `unread`, since its imports are unknown.
 */
export async function readCoMovingImports(input: {
	env: Env
	packages: ReadonlyArray<{ id: string; name: string; sourceId: string }>
}): Promise<{ imports: Map<string, Array<string>>; unread: Set<string> }> {
	const idByName = new Map(input.packages.map((pkg) => [pkg.name, pkg.id]))
	const imports = new Map<string, Array<string>>()
	const unread = new Set<string>()
	const readImports = async (pkg: { id: string; sourceId: string }) => {
		const source = await getEntitySourceById(input.env.APP_DB, pkg.sourceId)
		if (!source?.published_commit) return []
		const snapshot = await readPublishedSourceSnapshot({
			env: input.env,
			sourceId: source.id,
			publishedCommit: source.published_commit,
			maxBytes: snapshotMaxBytes,
		})
		if (!snapshot) return []
		const deps = new Set<string>()
		// Snapshots can hold the whole repository; only the package root counts.
		const { files } = packageSourceFiles({ source, files: snapshot.files })
		for (const filePath in files) {
			if (!scriptPath.test(filePath) || isTypeDeclarationFilePath(filePath))
				continue
			const content = files[filePath]!
			if (!content.includes(packageSpecifierPrefix) && !content.includes('\\'))
				continue
			const { literalImports, parseError } = await collectModuleImportNodes(
				content,
				{ filePath },
			)
			if (parseError) return null
			for (const imported of literalImports) {
				if (
					imported.kind !== 'static' ||
					!imported.specifier.startsWith(packageSpecifierPrefix)
				)
					continue
				const { packageName } = parseKodyPackageSpecifier(imported.specifier)
				const dep = idByName.get(packageName)
				if (dep && dep !== pkg.id) deps.add(dep)
			}
		}
		return [...deps].toSorted()
	}
	for (const pkg of input.packages) {
		let deps: Array<string> | null = input.packages.length > 1 ? null : []
		for (let attempt = 1; deps === null && attempt <= readAttempts; attempt++) {
			try {
				deps = await readImports(pkg)
				break
			} catch (error) {
				reportHandledError('read-co-moving-transfer-imports', error)
			}
		}
		if (deps === null) unread.add(pkg.id)
		imports.set(pkg.id, deps ?? [])
	}
	return { imports, unread }
}
