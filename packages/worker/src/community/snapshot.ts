import * as Effect from 'effect/Effect'
import { kv as callKv } from '@kody-internal/shared/effect/outbound.ts'
const communitySnapshotPrefix = 'community-snapshot:v1'

/**
 * Legacy listing-id file tree snapshots. Nothing writes or reads them anymore
 * (listing pins read `source-snapshot:v1:{sourceId}:{pinnedCommit}`), but keys
 * written before that stay in KV, so unpublish, account export, and account
 * deletion still address them.
 * Permanent: stored data or clients from before this change still exist.
 */
export function buildCommunitySnapshotKvKey(listingId: string) {
	return `${communitySnapshotPrefix}:${listingId}`
}

export const deleteCommunitySnapshot = Effect.fn(
	'community.snapshot.deleteCommunitySnapshot',
)(function* (kv: KVNamespace, listingId: string) {
	yield* callKv('community.snapshot.deleteCommunitySnapshot.delete', () =>
		kv.delete(buildCommunitySnapshotKvKey(listingId)),
	)
})
