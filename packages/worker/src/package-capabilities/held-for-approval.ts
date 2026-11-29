import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	getEntitySourceById,
	listEntitySourcesByIds,
} from '#worker/repo/entity-sources.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'

export type HeldForApproval = {
	/** The approved commit everyone still runs. */
	servingCommit: string
	/** The latest publish, built but waiting for its capability approval. */
	heldCommit: string
}

/**
 * The held state a source row records, or null when its latest publish is
 * serving (or nothing serves yet). A held commit that a newer publish
 * replaced no longer waits for anything.
 */
export function heldForApprovalFromSource(
	source: Pick<
		EntitySourceRow,
		'published_commit' | 'serving_commit' | 'held_commit'
	> | null,
): HeldForApproval | null {
	if (!source?.held_commit || source.held_commit !== source.published_commit) {
		return null
	}
	const servingCommit = servingCommitForSource(source)
	if (!servingCommit || servingCommit === source.held_commit) return null
	return { servingCommit, heldCommit: source.held_commit }
}

/**
 * The recorded hold for an internet-visible app's current published commit
 * while a different commit serves (ADR 0069). Null otherwise.
 */
export const loadHeldForApproval = Effect.fn(
	'package-capabilities.held-for-approval.loadHeldForApproval',
)(function* (input: { env: Env; packageId: string; ownerUserId: string }) {
	const db = input.env.APP_DB
	const savedPackage = yield* legacy(
		'package-registry.getSavedPackageById',
		() =>
			getSavedPackageById(db, {
				userId: input.ownerUserId,
				packageId: input.packageId,
			}),
	)
	if (!savedPackage?.hasApp || !savedPackage.isInternetVisible) return null
	return heldForApprovalFromSource(
		yield* legacy('entity-sources.getEntitySourceById', () =>
			getEntitySourceById(db, savedPackage.sourceId),
		),
	)
})

export type HeldForApprovalPackage = HeldForApproval & {
	packageId: string
	name: string
	kodyId: string
}

/**
 * The packages among `packages` whose latest publish is held. Only
 * internet-visible apps can hold a commit, so most accounts read nothing.
 */
export const listHeldForApprovalPackages = Effect.fn(
	'package-capabilities.held-for-approval.listHeldForApprovalPackages',
)(function* (
	db: D1Database,
	packages: ReadonlyArray<{
		id: string
		name: string
		kodyId: string
		sourceId: string
		hasApp: boolean
		isInternetVisible: boolean
	}>,
) {
	const apps = packages.filter((pkg) => pkg.hasApp && pkg.isInternetVisible)
	if (apps.length === 0) return [] as Array<HeldForApprovalPackage>
	const sources = yield* legacy('entity-sources.listEntitySourcesByIds', () =>
		listEntitySourcesByIds(
			db,
			apps.map((pkg) => pkg.sourceId),
		),
	)
	const heldBySourceId = new Map(
		sources.map((source) => [source.id, heldForApprovalFromSource(source)]),
	)
	return apps.flatMap((pkg) => {
		const held = heldBySourceId.get(pkg.sourceId)
		return held
			? [{ ...held, packageId: pkg.id, name: pkg.name, kodyId: pkg.kodyId }]
			: []
	})
})
