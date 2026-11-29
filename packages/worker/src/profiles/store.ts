import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * soft-delete-read-filter: opt-out (purgeProfiles hard-deletes orphaned profile grants)
 */
/**
 * Profile storage (ADR 0092). Profile rows and their `grants` rows (subject
 * type `profile`) never feed a person's roles or org binding, so these writes
 * do not bump `orgs.access_epoch`.
 */
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	maxProfileDepth,
	profilePurgeAfterDays,
	type ProfileRow,
	type RequestedProfileGrant,
} from './rules.ts'

const profileInsertColumns = `id, org_id, owner_kind, acting_user_id, parent_profile_id, name,
	depth, expires_at, revoked_at, revoked_by_user_id, created_by_user_id,
	created_by_profile_id, created_at, updated_at`
const profileColumns = `${profileInsertColumns}, assigned_team_id, package_app_id`

/**
 * The chain from the root down to `profileId` (root first), in one recursive
 * query. Empty when the profile is missing or outside `orgId`.
 */
export const loadProfileChain = Effect.fn('profiles/store.loadProfileChain')(
	function* (
		db: D1Database,
		input: { orgId: string; profileId: string },
	): Effect.fn.Return<Array<ProfileRow>, unknown> {
		const result = yield* d1('profiles/store.loadProfileChain.all', () =>
			db
				.prepare(
					`WITH RECURSIVE chain(${profileColumns}, hop) AS (
				SELECT ${profileColumns}, 0 FROM profiles WHERE id = ? AND org_id = ?
				UNION ALL
				SELECT p.id, p.org_id, p.owner_kind, p.acting_user_id,
					p.parent_profile_id, p.name, p.depth, p.expires_at, p.revoked_at,
					p.revoked_by_user_id, p.created_by_user_id, p.created_by_profile_id,
					p.created_at, p.updated_at, p.assigned_team_id, p.package_app_id,
					chain.hop + 1
				FROM profiles p JOIN chain ON p.id = chain.parent_profile_id
				WHERE chain.hop < ? AND p.org_id = chain.org_id
			)
			SELECT ${profileColumns} FROM chain ORDER BY depth ASC`,
				)
				.bind(input.profileId, input.orgId, maxProfileDepth)
				.all<ProfileRow>(),
		).pipe(Effect.mapError(outboundCause))
		return result.results
	},
)

export const listProfileRows = Effect.fn('profiles/store.listProfileRows')(
	function* (
		db: D1Database,
		input: { orgId: string; actingUserId: string | null },
	): Effect.fn.Return<Array<ProfileRow>, unknown> {
		const statement =
			input.actingUserId === null
				? db
						.prepare(
							`SELECT ${profileColumns} FROM profiles
						 WHERE org_id = ? AND package_app_id IS NULL
						 ORDER BY depth ASC, created_at ASC, id ASC`,
						)
						.bind(input.orgId)
				: db
						.prepare(
							`SELECT ${profileColumns} FROM profiles
						 WHERE org_id = ? AND acting_user_id = ?
						   AND package_app_id IS NULL
						 ORDER BY depth ASC, created_at ASC, id ASC`,
						)
						.bind(input.orgId, input.actingUserId)
		return (yield* d1('profiles/store.listProfileRows.all', () =>
			statement.all<ProfileRow>(),
		).pipe(Effect.mapError(outboundCause))).results
	},
)

export const countActiveProfiles = Effect.fn(
	'profiles/store.countActiveProfiles',
)(function* (
	db: D1Database,
	input: { orgId: string; actingUserId: string; now: string },
) {
	const row = yield* d1('profiles/store.countActiveProfiles.first', () =>
		db
			.prepare(
				`SELECT COUNT(*) AS count FROM profiles
			 WHERE org_id = ? AND acting_user_id = ? AND revoked_at IS NULL
			   AND package_app_id IS NULL
			   AND (expires_at IS NULL OR expires_at > ?)`,
			)
			.bind(input.orgId, input.actingUserId, input.now)
			.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.count ?? 0
})

export const profileNameTaken = Effect.fn('profiles/store.profileNameTaken')(
	function* (
		db: D1Database,
		input: {
			orgId: string
			actingUserId: string
			parentProfileId: string | null
			name: string
		},
	) {
		const row = yield* d1('profiles/store.profileNameTaken.first', () =>
			db
				.prepare(
					`SELECT id FROM profiles
			 WHERE org_id = ? AND acting_user_id = ?
			   AND COALESCE(parent_profile_id, '') = ? AND name = ?`,
				)
				.bind(
					input.orgId,
					input.actingUserId,
					input.parentProfileId ?? '',
					input.name,
				)
				.first<{ id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return row !== null
	},
)

export type ProfileGrantRow = {
	grantId: string
	/** The org that owns the resource; another org for a shared app. */
	orgId: string
	resourceType: string
	resourceId: string
	permissions: Array<OrgPermission>
}

/**
 * One live grant by id on a profile that lives in `orgId`, or null. The grant
 * itself sits in the org that owns its resource, which is another org for an
 * app shared with the person.
 */
export const findLiveProfileGrant = Effect.fn(
	'profiles/store.findLiveProfileGrant',
)(function* (
	db: D1Database,
	input: { orgId: string; grantId: string },
): Effect.fn.Return<
	{ grantId: string; profileId: string; orgId: string } | null,
	unknown
> {
	const row = yield* d1('profiles/store.findLiveProfileGrant.first', () =>
		db
			.prepare(
				`SELECT g.id, g.subject_id, g.org_id FROM grants g
			 JOIN profiles p ON p.id = g.subject_id
			 WHERE p.org_id = ? AND g.id = ? AND g.subject_type = 'profile'
			   AND g.deleted_at IS NULL`,
			)
			.bind(input.orgId, input.grantId)
			.first<{ id: string; subject_id: string; org_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return row
		? { grantId: row.id, profileId: row.subject_id, orgId: row.org_id }
		: null
})

/**
 * Live profile grants keyed by profile id. `orgId` keeps only the grants
 * written against that org's resources, which is what an access check reads;
 * null reads every grant the profiles hold, shared apps in other orgs
 * included.
 */
export const loadProfileGrants = Effect.fn('profiles/store.loadProfileGrants')(
	function* (
		db: D1Database,
		input: { orgId: string | null; profileIds: ReadonlyArray<string> },
	): Effect.fn.Return<Map<string, Array<ProfileGrantRow>>, unknown> {
		const byProfile = new Map<string, Array<ProfileGrantRow>>()
		if (input.profileIds.length === 0) return byProfile
		type Row = {
			grant_id: string
			org_id: string
			subject_id: string
			resource_type: string
			resource_id: string
			permission: OrgPermission
		}
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		const { orgId } = input
		// D1 binds at most 100 parameters; two are fixed.
		const rows: Array<Row> = []
		for (let i = 0; i < input.profileIds.length; i += 90) {
			const batch = input.profileIds.slice(i, i + 90)
			const placeholders = batch.map(() => '?').join(', ')
			const result = yield* d1('profiles/store.loadProfileGrants.all', () =>
				db
					.prepare(
						`SELECT g.id AS grant_id, g.org_id, g.subject_id, g.resource_type,
					g.resource_id,
					gp.permission
				 FROM grants g JOIN grant_permissions gp ON gp.grant_id = g.id
				 WHERE g.subject_type = 'profile'
				   ${orgId === null ? '' : 'AND g.org_id = ?'}
				   AND g.deleted_at IS NULL
				   AND (g.expires_at IS NULL OR g.expires_at > ?)
				   AND g.subject_id IN (${placeholders})
				 ORDER BY g.created_at ASC, g.id ASC, gp.permission ASC`,
					)
					.bind(...(orgId === null ? [] : [orgId]), now, ...batch)
					.all<Row>(),
			).pipe(Effect.mapError(outboundCause))
			rows.push(...result.results)
		}
		const byGrant = new Map<string, ProfileGrantRow>()
		for (const row of rows) {
			let grant = byGrant.get(row.grant_id)
			if (!grant) {
				grant = {
					grantId: row.grant_id,
					orgId: row.org_id,
					resourceType: row.resource_type,
					resourceId: row.resource_id,
					permissions: [],
				}
				byGrant.set(row.grant_id, grant)
				const list = byProfile.get(row.subject_id) ?? []
				list.push(grant)
				byProfile.set(row.subject_id, list)
			}
			grant.permissions.push(row.permission)
		}
		return byProfile
	},
)

/** Inserts the profile row and its snapshot grants in one batch. */
export const insertProfile = Effect.fn('profiles/store.insertProfile')(
	function* (
		db: D1Database,
		input: {
			row: ProfileRow
			/** `orgId` is the org that owns the resource; the profile's org when absent. */
			grants: ReadonlyArray<RequestedProfileGrant & { orgId?: string }>
		},
	) {
		const { row } = input
		const statements: Array<D1PreparedStatement> = [
			db
				.prepare(
					`INSERT INTO profiles (${profileInsertColumns})
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					row.id,
					row.org_id,
					row.owner_kind,
					row.acting_user_id,
					row.parent_profile_id,
					row.name,
					row.depth,
					row.expires_at,
					row.revoked_at,
					row.revoked_by_user_id,
					row.created_by_user_id,
					row.created_by_profile_id,
					row.created_at,
					row.updated_at,
				),
		]
		for (const grant of input.grants) {
			const grantId = `grant_${crypto.randomUUID()}`
			statements.push(
				db
					.prepare(
						`INSERT INTO grants (
						id, org_id, resource_type, resource_id, subject_type, subject_id,
						preset, created_by_user_id, created_at, updated_at, origin, expires_at
					) VALUES (?, ?, ?, ?, 'profile', ?, NULL, ?, ?, ?, 'manual', NULL)`,
					)
					.bind(
						grantId,
						grant.orgId ?? row.org_id,
						grant.resourceType,
						grant.resourceId,
						row.id,
						row.created_by_user_id,
						row.created_at,
						row.created_at,
					),
			)
			for (const permission of new Set(grant.permissions)) {
				statements.push(
					db
						.prepare(
							`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
						)
						.bind(grantId, permission),
				)
			}
		}
		yield* d1('profiles/store.insertProfile.batch', () =>
			db.batch(statements),
		).pipe(Effect.mapError(outboundCause))
	},
)

/** Shorten-only: the WHERE clause refuses an extension a racing write made. */
export const shortenProfileExpiry = Effect.fn(
	'profiles/store.shortenProfileExpiry',
)(function* (
	db: D1Database,
	input: { orgId: string; profileId: string; expiresAt: string; now: string },
) {
	const result = yield* d1('profiles/store.shortenProfileExpiry.run', () =>
		db
			.prepare(
				`UPDATE profiles SET expires_at = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND revoked_at IS NULL
			   AND (expires_at IS NULL OR expires_at >= ?)`,
			)
			.bind(
				input.expiresAt,
				input.now,
				input.profileId,
				input.orgId,
				input.expiresAt,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta.changes ?? 0) > 0
})

/** Terminal: an already revoked row keeps its first revoke time. */
export const revokeProfileRow = Effect.fn('profiles/store.revokeProfileRow')(
	function* (
		db: D1Database,
		input: {
			orgId: string
			profileId: string
			revokedByUserId: string
			now: string
		},
	) {
		yield* d1('profiles/store.revokeProfileRow.run', () =>
			db
				.prepare(
					`UPDATE profiles SET revoked_at = ?, revoked_by_user_id = ?, updated_at = ?
			 WHERE id = ? AND org_id = ? AND revoked_at IS NULL`,
				)
				.bind(
					input.now,
					input.revokedByUserId,
					input.now,
					input.profileId,
					input.orgId,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	},
)

/** Offboarding: soft-revoke every live profile a person acts as in an org. */
export const revokeProfilesForMember = Effect.fn(
	'profiles/store.revokeProfilesForMember',
)(function* (
	db: D1Database,
	input: { orgId: string; userId: string; now: string },
) {
	yield* d1('profiles/store.revokeProfilesForMember.run', () =>
		db
			.prepare(
				`UPDATE profiles SET revoked_at = ?, revoked_by_user_id = ?, updated_at = ?
			 WHERE org_id = ? AND acting_user_id = ? AND revoked_at IS NULL`,
			)
			.bind(input.now, input.userId, input.now, input.orgId, input.userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Hard-deletes profiles revoked or expired more than `profilePurgeAfterDays`
 * ago, with every descendant (inactive through them), once they have no
 * children left, then the `grants` rows of profiles that
 * no longer exist (account and org purges delete profile rows directly).
 * Leaves first, so repeated runs walk a dead tree bottom-up.
 */
export const purgeProfiles = Effect.fn('profiles/store.purgeProfiles')(
	function* (
		db: D1Database,
		input: { now: Date },
	): Effect.fn.Return<{ profiles: number; grants: number }, unknown> {
		const cutoff = new Date(
			input.now.getTime() - profilePurgeAfterDays * 24 * 60 * 60 * 1000,
		).toISOString()
		let profiles = 0
		for (let depth = maxProfileDepth; depth >= 1; depth--) {
			const result = yield* d1('profiles/store.purgeProfiles.run', () =>
				db
					.prepare(
						`WITH RECURSIVE dead(id) AS (
				   SELECT id FROM profiles
				   WHERE (revoked_at IS NOT NULL AND revoked_at < ?)
				      OR (expires_at IS NOT NULL AND expires_at < ?)
				   UNION
				   SELECT p.id FROM profiles p JOIN dead d ON p.parent_profile_id = d.id
				 )
				 DELETE FROM profiles
				 WHERE depth = ?
				   AND id IN (SELECT id FROM dead)
				   AND NOT EXISTS (
				     SELECT 1 FROM profiles child WHERE child.parent_profile_id = profiles.id
				   )`,
					)
					.bind(cutoff, cutoff, depth)
					.run(),
			).pipe(Effect.mapError(outboundCause))
			profiles += result.meta.changes ?? 0
		}
		const orphans = `SELECT g.id FROM grants g
		WHERE g.subject_type = 'profile'
		  AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = g.subject_id)`
		yield* d1('profiles/store.purgeProfiles.run', () =>
			db
				.prepare(`DELETE FROM grant_permissions WHERE grant_id IN (${orphans})`)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		const grants = yield* d1('profiles/store.purgeProfiles.run', () =>
			db.prepare(`DELETE FROM grants WHERE id IN (${orphans})`).run(),
		).pipe(Effect.mapError(outboundCause))
		return { profiles, grants: grants.meta.changes ?? 0 }
	},
)
