import * as Effect from 'effect/Effect'
import { CommunityActionError } from './errors.ts'
import { getCommunityBan } from './repo.ts'

export const assertNotCommunityBanned = Effect.fn(
	'community.assert-not-community-banned.assertNotCommunityBanned',
)(function* (db: D1Database, userId: string) {
	const ban = yield* getCommunityBan(db, userId)
	if (ban) {
		return yield* Effect.fail(
			new CommunityActionError('banned from community participation'),
		)
	}
})
