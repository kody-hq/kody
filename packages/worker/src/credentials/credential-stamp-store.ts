/** Persist the package's declared credential keys next to its published artifact. */
import {
	getEntitySourceById,
	listEntitySourcesByIds,
} from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { resolveSavedPackageImport } from '#worker/package-runtime/package-import-resolution.ts'
import {
	readPublishedCredentialStamp,
	writePublishedCredentialStamp,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	listKodyPackageDependencyNames,
	type AuthoredPackageJson,
} from '#worker/package-registry/types.ts'
import {
	parseAuthoredPackageJson,
	type PackageManifestParseMode,
} from '#worker/package-registry/manifest.ts'
import {
	sealCredentialStamp,
	isStoredCredentialStamp,
	type CredentialDepStamp,
	type CredentialStamp,
} from './credential-stamp.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'

/** Resolve live pins for the package's declared dependencies. */
export async function resolvePublishedCredentialDepStamps(input: {
	env: Env
	userId: string
	manifest: AuthoredPackageJson
}): Promise<Array<CredentialDepStamp>> {
	const names = listKodyPackageDependencyNames(
		input.manifest.kody.dependencies,
	).filter((name) => name !== input.manifest.name)
	const resolutions = await Promise.all(
		names.map(async (packageName) => {
			const resolution = await resolveSavedPackageImport({
				db: input.env.APP_DB,
				userId: input.userId,
				specifier: { packageName, exportName: '.' },
			})
			if (!resolution?.row.sourceId) return null
			return resolution
		}),
	)
	const found = resolutions.filter(
		(resolution): resolution is NonNullable<typeof resolution> =>
			resolution !== null,
	)
	if (found.length === 0) return []
	const sourceIds = found.map((resolution) => resolution.row.sourceId)
	const [singleId] = sourceIds
	const sourceRows =
		sourceIds.length === 1 && singleId
			? await getEntitySourceById(input.env.APP_DB, singleId).then((row) =>
					row ? [row] : [],
				)
			: await listEntitySourcesByIds(input.env.APP_DB, sourceIds)
	const sourcesById = new Map(sourceRows.map((row) => [row.id, row]))
	const deps = await Promise.all(
		found.map(async (resolution) => {
			const source = sourcesById.get(resolution.row.sourceId)
			const publishedCommit = source?.published_commit
			if (!publishedCommit) return null
			const stored = await readPublishedCredentialStamp({
				env: input.env,
				sourceId: resolution.row.sourceId,
				publishedCommit,
			})
			if (!isStoredCredentialStamp(stored)) {
				// Pre-stamp dependency: pin an empty stamp hash so the root
				// still records the published commit. Phase 2 republish fills
				// real hashes; phase 3 refuses drift.
				const empty = await sealCredentialStamp({ keys: [] })
				return {
					packageId: resolution.row.id,
					publishedCommit,
					stampHash: empty.stampHash,
				} satisfies CredentialDepStamp
			}
			return {
				packageId: resolution.row.id,
				publishedCommit,
				stampHash: stored.stampHash,
			} satisfies CredentialDepStamp
		}),
	)
	return deps.filter((dep): dep is CredentialDepStamp => dep != null)
}

export async function storePublishedCredentialStamp(input: {
	env: Env
	source: EntitySourceRow
	publishedCommit: string
	files: Record<string, string>
	manifestMode?: PackageManifestParseMode
}): Promise<CredentialStamp | null> {
	if (input.source.entity_kind !== 'package') return null
	const { manifestContent } = packageSourceFiles(input)
	if (typeof manifestContent !== 'string') {
		throw new Error(
			`Published package is missing its manifest "${input.source.manifest_path}".`,
		)
	}
	const manifest = parseAuthoredPackageJson({
		content: manifestContent,
		mode: input.manifestMode,
	})
	const depStamps = await resolvePublishedCredentialDepStamps({
		env: input.env,
		userId: input.source.user_id,
		manifest,
	})
	const stamp = await sealCredentialStamp({
		keys: Object.keys(manifest.kody.credentials ?? {}),
		depStamps,
	})
	await writePublishedCredentialStamp({
		env: input.env,
		sourceId: input.source.id,
		publishedCommit: input.publishedCommit,
		stamp,
	})
	return stamp
}
