import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import {
	OutboundCallError,
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import {
	CommunityForkClaimLostError,
	CommunityForkInProgressError,
} from './errors.ts'

/**
 * DB-level guard that keeps community forks idempotent per (target owner,
 * listing). `community_fork_claims` has one row per pair; acquiring it is a
 * single upsert that only wins when no live claim exists, so two concurrent
 * fork requests (double submit, a retry after navigating away, an agent and
 * the web UI at once) cannot both create a fork.
 */

/** Live hold passed into `withCommunityForkClaim` work. */
export type CommunityForkClaimHold = {
	claimId: string
	/**
	 * Confirm this request still owns the claim. Throws
	 * {@link CommunityForkClaimLostError} after a takeover so create cannot
	 * run without the lease.
	 */
	assertHeld: () => Effect.Effect<
		void,
		OutboundCallError | CommunityForkClaimLostError
	>
}

export type CommunityForkWaitingCallback = (
	claim: CommunityForkClaim | null,
) => Effect.Effect<void, unknown>

/** A crashed request releases its claim after this long. */
const communityForkClaimLeaseMs = 5 * 60_000
/** How long a second request waits for an in-flight fork before giving up. */
const communityForkClaimWaitMs = 25_000
const communityForkClaimPollMs = 750
/**
 * A live holder renews its lease this often, so a slow fork (Artifacts
 * fallback, waiting for a stale repo to clear) never outlives its claim and
 * lets a second request start the same fork. Only a crashed request stops
 * renewing.
 */
const communityForkClaimRenewMs = Math.floor(communityForkClaimLeaseMs / 5)

type CommunityForkClaim = {
	ownerId: string
	listingId: string
	claimId: string
	requestedKodyId: string | null
	startedAt: string
	expiresAt: string
}

type ClaimRow = {
	owner_id: string
	listing_id: string
	claim_id: string
	requested_kody_id: string | null
	started_at: string
	expires_at: string
}

function mapClaimRow(row: ClaimRow): CommunityForkClaim {
	return {
		ownerId: row.owner_id,
		listingId: row.listing_id,
		claimId: row.claim_id,
		requestedKodyId: row.requested_kody_id,
		startedAt: row.started_at,
		expiresAt: row.expires_at,
	}
}

/**
 * Take the claim for this owner and listing. Returns the claim id when this
 * caller now holds it, or null while another live claim exists. An expired
 * claim is taken over in the same statement.
 */
export const acquireCommunityForkClaim = Effect.fn(
	'community.fork-claims.acquireCommunityForkClaim',
)(function* (
	db: D1Database,
	input: {
		ownerId: string
		listingId: string
		requestedKodyId?: string | null
		now?: Date
		leaseMs?: number
	},
) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const startedAt = now.toISOString()
	const expiresAt = new Date(
		now.getTime() + (input.leaseMs ?? communityForkClaimLeaseMs),
	).toISOString()
	const claimId = crypto.randomUUID()
	const row = yield* d1(
		'community.fork-claims.acquireCommunityForkClaim.first',
		() =>
			db
				.prepare(
					`INSERT INTO community_fork_claims (
				owner_id, listing_id, claim_id, requested_kody_id, started_at,
				expires_at
			) VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(owner_id, listing_id) DO UPDATE SET
				claim_id = excluded.claim_id,
				requested_kody_id = excluded.requested_kody_id,
				started_at = excluded.started_at,
				expires_at = excluded.expires_at
			WHERE community_fork_claims.expires_at <= excluded.started_at
			RETURNING claim_id`,
				)
				.bind(
					input.ownerId,
					input.listingId,
					claimId,
					input.requestedKodyId ?? null,
					startedAt,
					expiresAt,
				)
				.first<{ claim_id: string }>(),
	)
	return row?.claim_id === claimId ? claimId : null
})

export const releaseCommunityForkClaim = Effect.fn(
	'community.fork-claims.releaseCommunityForkClaim',
)(function* (
	db: D1Database,
	input: { ownerId: string; listingId: string; claimId: string },
) {
	yield* d1('community.fork-claims.releaseCommunityForkClaim.run', () =>
		db
			.prepare(
				`DELETE FROM community_fork_claims
			WHERE owner_id = ? AND listing_id = ? AND claim_id = ?`,
			)
			.bind(input.ownerId, input.listingId, input.claimId)
			.run(),
	)
})

/**
 * Push this holder's lease out again. Returns false when the claim is no
 * longer held by `claimId` (released, or expired and taken over).
 */
export const renewCommunityForkClaim = Effect.fn(
	'community.fork-claims.renewCommunityForkClaim',
)(function* (
	db: D1Database,
	input: {
		ownerId: string
		listingId: string
		claimId: string
		now?: Date
		leaseMs?: number
	},
) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const expiresAt = new Date(
		now.getTime() + (input.leaseMs ?? communityForkClaimLeaseMs),
	).toISOString()
	const row = yield* d1(
		'community.fork-claims.renewCommunityForkClaim.first',
		() =>
			db
				.prepare(
					`UPDATE community_fork_claims SET expires_at = ?
			WHERE owner_id = ? AND listing_id = ? AND claim_id = ?
			RETURNING claim_id`,
				)
				.bind(expiresAt, input.ownerId, input.listingId, input.claimId)
				.first<{ claim_id: string }>(),
	)
	return row?.claim_id === input.claimId
})

/** Live (unexpired) claims for a listing held by any of these owners. */
export const getActiveCommunityForkClaim = Effect.fn(
	'community.fork-claims.getActiveCommunityForkClaim',
)(function* (
	db: D1Database,
	input: { ownerIds: Array<string>; listingId: string; now?: Date },
) {
	const ownerIds = [...new Set(input.ownerIds)].filter(Boolean)
	if (ownerIds.length === 0) return null
	const placeholders = ownerIds.map(() => '?').join(', ')
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const row = yield* d1(
		'community.fork-claims.getActiveCommunityForkClaim.first',
		() =>
			db
				.prepare(
					`SELECT owner_id, listing_id, claim_id, requested_kody_id,
				started_at, expires_at
			FROM community_fork_claims
			WHERE listing_id = ? AND owner_id IN (${placeholders})
				AND expires_at > ?
			ORDER BY started_at DESC
			LIMIT 1`,
				)
				.bind(input.listingId, ...ownerIds, now.toISOString())
				.first<ClaimRow>(),
	)
	return row ? mapClaimRow(row) : null
})

/**
 * Run `work` while holding the (owner, listing) claim. When another request
 * holds it, poll until that fork finishes (then run `work`, which should find
 * and return the finished fork) or the wait budget runs out.
 *
 * If renewal reports the claim is gone, `work` is rejected with
 * {@link CommunityForkClaimLostError} so a former holder cannot keep creating
 * after a takeover. Callers that create should also `assertHeld()` immediately
 * before the create write.
 */
export const withCommunityForkClaim = Effect.fn(
	'community.fork-claims.withCommunityForkClaim',
)(function* <T, E>(
	input: {
		db: D1Database
		ownerId: string
		listingId: string
		requestedKodyId?: string | null
		waitMs?: number
		pollMs?: number
		renewMs?: number
		sleep?: (ms: number) => Promise<void>
		onWaiting?: CommunityForkWaitingCallback
	},
	work: (hold: CommunityForkClaimHold) => Effect.Effect<T, E>,
) {
	const waitMs = input.waitMs ?? communityForkClaimWaitMs
	const pollMs = input.pollMs ?? communityForkClaimPollMs
	const sleep = (ms: number) =>
		input.sleep
			? outbound('community.fork-claims.wait', () => input.sleep!(ms), {
					timeout: waitMs,
				})
			: Effect.sleep(ms)
	const deadline = (yield* Clock.currentTimeMillis) + waitMs
	let notified = false
	for (;;) {
		const claimId = yield* acquireCommunityForkClaim(input.db, {
			ownerId: input.ownerId,
			listingId: input.listingId,
			requestedKodyId: input.requestedKodyId,
		})
		if (claimId) {
			const claimKey = {
				ownerId: input.ownerId,
				listingId: input.listingId,
				claimId,
			}
			const markLost = Effect.suspend(() => {
				console.error('community fork claim lost before the fork finished')
				return Effect.fail(new CommunityForkClaimLostError())
			})
			const hold: CommunityForkClaimHold = {
				claimId,
				assertHeld: Effect.fnUntraced(function* () {
					const held = yield* renewCommunityForkClaim(input.db, claimKey)
					if (!held) {
						return yield* markLost
					}
				}),
			}
			const renewal = Effect.gen(function* () {
				yield* Effect.sleep(input.renewMs ?? communityForkClaimRenewMs)
				const held = yield* renewCommunityForkClaim(input.db, claimKey).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							// Only a confirmed takeover aborts create.
							console.error(
								'community fork claim renewal failed',
								outboundCause(error),
							)
							return true
						}),
					),
				)
				if (!held) return yield* markLost
			}).pipe(Effect.forever)
			const release = releaseCommunityForkClaim(input.db, claimKey).pipe(
				Effect.asVoid,
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const failure = Cause.squash(cause)
						const error =
							failure instanceof OutboundCallError
								? outboundCause(failure)
								: failure
						console.error('community fork claim release failed', error)
					}),
				),
			)
			return yield* Effect.suspend(() => work(hold)).pipe(
				Effect.raceFirst(renewal),
				Effect.ensuring(release),
			)
		}
		const holder = yield* getActiveCommunityForkClaim(input.db, {
			ownerIds: [input.ownerId],
			listingId: input.listingId,
		})
		if (!notified) {
			notified = true
			const onWaiting = input.onWaiting
			if (onWaiting) {
				yield* Effect.suspend(() => onWaiting(holder)).pipe(
					Effect.timeout(waitMs),
				)
			}
		}
		if ((yield* Clock.currentTimeMillis) >= deadline) {
			return yield* Effect.fail(
				new CommunityForkInProgressError(holder?.startedAt ?? null),
			)
		}
		yield* sleep(pollMs)
	}
})
