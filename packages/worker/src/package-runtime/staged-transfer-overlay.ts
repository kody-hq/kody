import { AsyncLocalStorage } from 'node:async_hooks'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'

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
