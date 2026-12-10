import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { StagedTransferPackage } from './staged-transfer-overlay.ts'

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
