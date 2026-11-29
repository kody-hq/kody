import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	classifyForkListingRelation,
	type ForkListingRelation,
} from '#universal/community-listing-ahead.ts'
import { listingPinIsAncestorOfForkTip } from '#worker/community/fork-listing-ancestry.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import type { SavedPackageWithCommunityProvenanceRecord } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'

export function needsForkListingAncestry(input: {
	originCommit: string | null | undefined
	listingPinnedCommit: string | null | undefined
}) {
	return classifyForkListingRelation(input) === 'ahead'
}

/**
 * Compare two origin-repo SHAs: the listing pin and the fork's last absorbed
 * origin commit. Walks the listing's Artifacts repo, not the fork's copy.
 */
export const resolveListingPinAncestry = Effect.fn(
	'community.fork-listing-relation.resolveListingPinAncestry',
)(function* (input: {
	env: Env
	listingId: string
	listingPinnedCommit: string
	originCommit: string
}) {
	return yield* Effect.gen(function* () {
		return yield* listingPinIsAncestorOfForkTip({
			env: input.env,
			listingPinnedCommit: input.listingPinnedCommit,
			forkTip: input.originCommit,
			resolveOriginRepoId: Effect.fnUntraced(function* () {
				const listing = yield* getCommunityListingById(input.env.APP_DB, {
					listingId: input.listingId,
					includeDelisted: false,
				})
				if (!listing) return null
				const source = yield* legacy('getEntitySourceById', () =>
					getEntitySourceById(input.env.APP_DB, listing.sourceId),
				)
				return source?.repo_id ?? null
			}),
		})
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return null
			}),
		),
	)
})

export const applySavedPackageForkListingAncestry = Effect.fn(
	'community.fork-listing-relation.applySavedPackageForkListingAncestry',
)(function* (input: {
	env: Env
	records: Array<SavedPackageWithCommunityProvenanceRecord>
}) {
	if (input.records.length === 0) return input.records
	const ancestryByKey = new Map<
		string,
		Effect.Effect<boolean | null, unknown>
	>()
	const ancestryFor = Effect.fnUntraced(function* (
		record: SavedPackageWithCommunityProvenanceRecord,
	) {
		if (
			record.listingCurrent !== true ||
			record.sourceListingId == null ||
			record.originCommit == null ||
			record.listingPinnedCommit == null ||
			!needsForkListingAncestry(record)
		) {
			return null
		}
		const key = `${record.sourceListingId}:${record.originCommit}:${record.listingPinnedCommit}`
		const existing = ancestryByKey.get(key)
		if (existing) return existing
		const pending = yield* Effect.cached(
			resolveListingPinAncestry({
				env: input.env,
				listingId: record.sourceListingId,
				listingPinnedCommit: record.listingPinnedCommit,
				originCommit: record.originCommit,
			}),
		)
		ancestryByKey.set(key, pending)
		return pending
	})
	return yield* Effect.forEach(
		input.records,
		Effect.fnUntraced(function* (
			record: SavedPackageWithCommunityProvenanceRecord,
		) {
			const pending = yield* ancestryFor(record)
			if (pending == null) {
				return withForkListingRelation(
					record,
					classifyForkListingRelation(record),
				)
			}
			return withForkListingRelation(
				record,
				classifyForkListingRelation({
					originCommit: record.originCommit,
					listingPinnedCommit: record.listingPinnedCommit,
					listingPinIsAncestorOfForkTip: yield* pending,
				}),
			)
		}),
		{ concurrency: 'unbounded' },
	)
})

function withForkListingRelation(
	record: SavedPackageWithCommunityProvenanceRecord,
	relation: ForkListingRelation | null,
): SavedPackageWithCommunityProvenanceRecord {
	if (record.listingCurrent == null) return record
	if (record.listingCurrent !== true) {
		return {
			...record,
			listingAhead: false,
			forkListingRelation: null,
		}
	}
	return {
		...record,
		listingAhead: relation === 'outdated',
		forkListingRelation: relation,
	}
}
