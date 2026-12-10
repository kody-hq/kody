import { AsyncLocalStorage } from 'node:async_hooks'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'

/**
 * A package moving in the same transfer batch, already staged for the target
 * org but not saved there until apply. Serializable, so the isolated build
 * runner can load it.
 */
export type StagedTransferPackageRef = {
	packageId: string
	fromOwnerId: OwnerId
	/** Its name in the target org. */
	packageName: string
	sourceId: string
	/** The staged release commit. */
	commit: string
	/** KV key of the staged release's repo files. */
	filesKey: string
}

export type StagedTransferPackage = {
	row: SavedPackageRecord
	source: EntitySourceRow
	files: Record<string, string>
}

type Overlay = {
	ownerId: string
	byName: ReadonlyMap<string, StagedTransferPackage>
	bySource: ReadonlyMap<string, StagedTransferPackage>
}

const overlay = new AsyncLocalStorage<Overlay>()

export class StagedTransferPackageUnavailable extends Error {}

/** Loads co-moving staged packages as the target org will see them after apply. */
export async function loadStagedTransferPackages(input: {
	env: Env
	toOwnerId: OwnerId
	refs: ReadonlyArray<StagedTransferPackageRef>
}): Promise<Array<StagedTransferPackage>> {
	return await Promise.all(
		input.refs.map(async (ref) => {
			const [row, source, files] = await Promise.all([
				getSavedPackageById(input.env.APP_DB, {
					userId: ref.fromOwnerId,
					packageId: ref.packageId,
				}),
				getEntitySourceById(input.env.APP_DB, ref.sourceId),
				getStagedJson<Record<string, string>>({
					kv: input.env.BUNDLE_ARTIFACTS_KV,
					key: ref.filesKey,
				}),
			])
			if (
				!row ||
				row.sourceId !== ref.sourceId ||
				!source ||
				source.user_id !== ref.fromOwnerId ||
				!files
			)
				throw new StagedTransferPackageUnavailable(
					`The staged release of co-moving dependency ${ref.packageName} expired or changed. Run a fresh dry run.`,
				)
			return {
				row: { ...row, userId: input.toOwnerId, name: ref.packageName },
				source: {
					...source,
					user_id: input.toOwnerId,
					published_commit: ref.commit,
					serving_commit: ref.commit,
				},
				files,
			}
		}),
	)
}

/**
 * Within `work`, imports from `ownerId` of these packages resolve to their
 * staged releases, as they will once apply saves them there.
 */
export function runWithStagedTransferPackages<T>(
	ownerId: string,
	packages: ReadonlyArray<StagedTransferPackage>,
	work: () => T,
): T {
	if (packages.length === 0) return work()
	return overlay.run(
		{
			ownerId,
			byName: new Map(packages.map((pkg) => [pkg.row.name, pkg])),
			bySource: new Map(packages.map((pkg) => [pkg.source.id, pkg])),
		},
		work,
	)
}

export function stagedTransferPackageByName(ownerId: string, name: string) {
	const current = overlay.getStore()
	return current?.ownerId === ownerId ? current.byName.get(name) : undefined
}

export function stagedTransferPackageBySource(
	ownerId: string,
	sourceId: string,
) {
	const current = overlay.getStore()
	return current?.ownerId === ownerId
		? current.bySource.get(sourceId)
		: undefined
}
