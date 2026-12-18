import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { loadServingPackageManifestBySourceId } from '#worker/package-registry/source.ts'

export const canBuildExport = './canBuild'
export const builderExport = './buildProvider'
export type BuildBinding = {
	priority: number
	approval_id: string
	target_package_id: string
	provider_id: string
	provider_package_id: string
	provider_commit: string
	approved_by_user_id: string
	approved_at: string
}

export async function resolveBuildBindings(
	db: D1Database,
	orgId: string,
	packageId: string,
) {
	const { results } = await db
		.prepare(
			`SELECT * FROM build_provider_bindings WHERE org_id=? AND target_package_id IN (?, '') ORDER BY target_package_id DESC, priority`,
		)
		.bind(orgId, packageId)
		.all<BuildBinding>()
	// An app-specific list replaces the entire org list, even if every entry declines.
	return results.filter(
		(row) => row.target_package_id === results[0]?.target_package_id,
	)
}

export async function loadBuildProvider(
	env: Env,
	baseUrl: string,
	orgId: OwnerId,
	packageId: string,
) {
	const savedPackage = await getSavedPackageById(env.APP_DB, {
		userId: orgId,
		packageId,
	})
	if (!savedPackage)
		throw new McpCallerError('Build provider package not found in this org.')
	const { manifest, source } = await loadServingPackageManifestBySourceId({
		env,
		baseUrl,
		userId: orgId,
		sourceId: savedPackage.sourceId,
	})
	const provider = manifest.kody.buildProvider?.id
	const commit = source.published_commit
	if (!commit || !provider || !manifest.exports[builderExport])
		throw new McpCallerError(
			'Publish a package declaring kody.buildProvider.id and exporting ./buildProvider.',
		)
	return {
		savedPackage,
		canProbe: Boolean(manifest.exports[canBuildExport]),
		provider,
		commit,
		version: manifest.kody.buildProvider?.version ?? 1,
	}
}
