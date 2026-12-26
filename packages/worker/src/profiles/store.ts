/**
 * soft-delete-read-filter: opt-out (purgeProfiles hard-deletes orphaned profile grants)
 */
/**
 * Profile storage (ADR 0092). Profile rows and their `grants` rows (subject
 * type `profile`) never feed a person's roles or org binding, so these writes
 * do not bump `orgs.access_epoch`.
 */
import { grantTableForResource } from '#worker/repos/grants.ts'
import { grantPermissionsStatements } from '#worker/orgs/grant-permissions.ts'
import {
	readStoredOrgPermissions,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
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

/** Walk up from every profile `start` picks, within one org. Binds: start, org, depth. */
function profileChainSql(start: string) {
	return `WITH RECURSIVE chain(leaf_id, ${profileColumns}, hop) AS (
				SELECT id, ${profileColumns}, 0 FROM profiles WHERE ${start} AND org_id = ?
				UNION ALL
				SELECT chain.leaf_id, p.id, p.org_id, p.owner_kind, p.acting_user_id,
					p.parent_profile_id, p.name, p.depth, p.expires_at, p.revoked_at,
					p.revoked_by_user_id, p.created_by_user_id, p.created_by_profile_id,
					p.created_at, p.updated_at, p.assigned_team_id, p.package_app_id,
					chain.hop + 1
				FROM profiles p JOIN chain ON p.id = chain.parent_profile_id
				WHERE chain.hop < ? AND p.org_id = chain.org_id
			)`
}

/**
 * The chain from the root down to `profileId` (root first), in one recursive
 * query. Empty when the profile is missing or outside `orgId`.
 */
export async function loadProfileChain(
	db: D1Database,
	input: { orgId: string; profileId: string },
): Promise<Array<ProfileRow>> {
	const result = await db
		.prepare(
			`${profileChainSql('id = ?')}
			SELECT ${profileColumns} FROM chain ORDER BY depth ASC`,
		)
		.bind(input.profileId, input.orgId, maxProfileDepth)
		.all<ProfileRow>()
	return result.results
}

/** Root-first chains in one query, keyed by each requested profile found in the org. */
export async function loadProfileChains(
	db: D1Database,
	input: { orgId: string; profileIds: ReadonlyArray<string> },
): Promise<Map<string, Array<ProfileRow>>> {
	const chains = new Map<string, Array<ProfileRow>>()
	if (input.profileIds.length === 0) return chains
	const result = await db
		.prepare(
			`${profileChainSql('id IN (SELECT value FROM json_each(?))')}
			SELECT leaf_id, ${profileColumns} FROM chain ORDER BY depth ASC`,
		)
		.bind(
			JSON.stringify([...new Set(input.profileIds)]),
			input.orgId,
			maxProfileDepth,
		)
		.all<ProfileRow & { leaf_id: string }>()
	for (const { leaf_id: leafId, ...row } of result.results) {
		const chain = chains.get(leafId)
		if (chain) chain.push(row)
		else chains.set(leafId, [row])
	}
	return chains
}

/** Find profiles with a revoked or expired ancestor, including themselves. */
export async function inactiveProfileChains(
	db: D1Database,
	input: { orgId: string | null; profileIds: Array<string>; now: string },
): Promise<Set<string>> {
	if (input.profileIds.length === 0) return new Set()
	const result = await db
		.prepare(
			`WITH RECURSIVE walk(start_id, org_id, parent_profile_id, revoked_at, expires_at) AS (
			   SELECT id, org_id, parent_profile_id, revoked_at, expires_at FROM profiles
			   WHERE id IN (SELECT value FROM json_each(?)) AND (? IS NULL OR org_id = ?)
			   UNION ALL
			   SELECT w.start_id, p.org_id, p.parent_profile_id, p.revoked_at, p.expires_at
			   FROM profiles p JOIN walk w ON p.id = w.parent_profile_id AND p.org_id = w.org_id
			 )
			 SELECT DISTINCT start_id FROM walk
			 WHERE revoked_at IS NOT NULL
			    OR (expires_at IS NOT NULL AND expires_at <= ?)`,
		)
		.bind(JSON.stringify(input.profileIds), input.orgId, input.orgId, input.now)
		.all<{ start_id: string }>()
	return new Set(result.results.map((row) => row.start_id))
}

export async function listProfileRows(
	db: D1Database,
	input: { orgId: string; actingUserId: string | null },
): Promise<Array<ProfileRow>> {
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
	return (await statement.all<ProfileRow>()).results
}

export async function countActiveProfiles(
	db: D1Database,
	input: { orgId: string; actingUserId: string; now: string },
) {
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM profiles
			 WHERE org_id = ? AND acting_user_id = ? AND revoked_at IS NULL
			   AND package_app_id IS NULL
			   AND (expires_at IS NULL OR expires_at > ?)`,
		)
		.bind(input.orgId, input.actingUserId, input.now)
		.first<{ count: number }>()
	return row?.count ?? 0
}

export async function profileNameTaken(
	db: D1Database,
	input: {
		orgId: string
		actingUserId: string
		parentProfileId: string | null
		name: string
	},
) {
	const row = await db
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
		.first<{ id: string }>()
	return row !== null
}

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
export async function findLiveProfileGrant(
	db: D1Database,
	input: { orgId: string; grantId: string },
): Promise<{
	grantId: string
	profileId: string
	orgId: string
	resourceType: string
} | null> {
	const row = await db
		.prepare(
			`SELECT g.id, g.subject_id, g.org_id, g.resource_type FROM all_grants g
			 JOIN profiles p ON p.id = g.subject_id
			 WHERE p.org_id = ? AND g.id = ? AND g.subject_type = 'profile'
			   AND g.deleted_at IS NULL`,
		)
		.bind(input.orgId, input.grantId)
		.first<{
			id: string
			subject_id: string
			org_id: string
			resource_type: string
		}>()
	return row
		? {
				grantId: row.id,
				profileId: row.subject_id,
				orgId: row.org_id,
				resourceType: row.resource_type,
			}
		: null
}

/**
 * Live profile grants keyed by profile id. `orgId` keeps only the grants
 * written against that org's resources, which is what an access check reads;
 * null reads every grant the profiles hold, shared apps in other orgs
 * included.
 */
export async function loadProfileGrants(
	db: D1Database,
	input: { orgId: string | null; profileIds: ReadonlyArray<string> },
): Promise<Map<string, Array<ProfileGrantRow>>> {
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
	const now = new Date().toISOString()
	const { orgId } = input
	// D1 binds at most 100 parameters; two are fixed.
	const rows: Array<Row> = []
	for (let i = 0; i < input.profileIds.length; i += 90) {
		const batch = input.profileIds.slice(i, i + 90)
		const placeholders = batch.map(() => '?').join(', ')
		const result = await db
			.prepare(
				`SELECT g.id AS grant_id, g.org_id, g.subject_id, g.resource_type,
					g.resource_id,
					gp.permission
				 FROM all_grants g JOIN grant_permissions gp ON gp.grant_id = g.id
				 WHERE g.subject_type = 'profile'
				   ${orgId === null ? '' : 'AND g.org_id = ?'}
				   AND g.deleted_at IS NULL
				   AND (g.expires_at IS NULL OR g.expires_at > ?)
				   AND g.subject_id IN (${placeholders})
				 ORDER BY g.created_at ASC, g.id ASC, gp.permission ASC`,
			)
			.bind(...(orgId === null ? [] : [orgId]), now, ...batch)
			.all<Row>()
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
		for (const permission of readStoredOrgPermissions([row.permission])) {
			if (!grant.permissions.includes(permission))
				grant.permissions.push(permission)
		}
	}
	return byProfile
}

/** Inserts the profile row and its snapshot grants in one batch. */
export async function insertProfile(
	db: D1Database,
	input: {
		row: ProfileRow
		/** `orgId` is the org that owns the resource; the profile's org when absent. */
		grants: ReadonlyArray<RequestedProfileGrant & { orgId?: string }>
		siteRole?: string | null
	},
) {
	const { row } = input
	const packageAppColumns = row.package_app_id
		? ', package_app_id, site_role'
		: ''
	const statements: Array<D1PreparedStatement> = [
		db
			.prepare(
				`INSERT INTO profiles (${profileInsertColumns}${packageAppColumns})
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${row.package_app_id ? ', ?, ?' : ''})`,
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
				...(row.package_app_id
					? [row.package_app_id, input.siteRole ?? null]
					: []),
			),
	]
	for (const grant of input.grants) {
		const grantId = `grant_${crypto.randomUUID()}`
		statements.push(
			db
				.prepare(
					`INSERT INTO ${grantTableForResource(grant.resourceType)} (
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
		statements.push(
			...grantPermissionsStatements(
				db,
				grantId,
				grant.permissions,
				'profile-only',
			),
		)
	}
	await db.batch(statements)
}

/** Shorten-only: the WHERE clause refuses an extension a racing write made. */
export async function shortenProfileExpiry(
	db: D1Database,
	input: { orgId: string; profileId: string; expiresAt: string; now: string },
) {
	const result = await db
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
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Terminal: an already revoked row keeps its first revoke time. */
export async function revokeProfileRow(
	db: D1Database,
	input: {
		orgId: string
		profileId: string
		revokedByUserId: string
		now: string
	},
) {
	await db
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
		.run()
}

/** Offboarding: soft-revoke every live profile a person acts as in an org. */
export async function revokeProfilesForMember(
	db: D1Database,
	input: { orgId: string; userId: string; now: string },
) {
	await db
		.prepare(
			`UPDATE profiles SET revoked_at = ?, revoked_by_user_id = ?, updated_at = ?
			 WHERE org_id = ? AND acting_user_id = ? AND revoked_at IS NULL`,
		)
		.bind(input.now, input.userId, input.now, input.orgId, input.userId)
		.run()
}

/**
 * Hard-deletes profiles revoked or expired more than `profilePurgeAfterDays`
 * ago, with every descendant (inactive through them), once they have no
 * children left, then the `grants` rows of profiles that
 * no longer exist (account and org purges delete profile rows directly).
 * Leaves first, so repeated runs walk a dead tree bottom-up.
 */
export async function purgeProfiles(
	db: D1Database,
	input: { now: Date },
): Promise<{ profiles: number; grants: number }> {
	const cutoff = new Date(
		input.now.getTime() - profilePurgeAfterDays * 24 * 60 * 60 * 1000,
	).toISOString()
	let profiles = 0
	for (let depth = maxProfileDepth; depth >= 1; depth--) {
		const result = await db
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
			.run()
		profiles += result.meta.changes ?? 0
	}
	const orphans = `SELECT g.id FROM all_grants g
		WHERE g.subject_type = 'profile'
		  AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = g.subject_id)`
	const [, regular, rooms] = await db.batch([
		db.prepare(`DELETE FROM grant_permissions WHERE grant_id IN (${orphans})`),
		db.prepare(`DELETE FROM grants WHERE id IN (${orphans})`),
		db.prepare(`DELETE FROM chat_grants WHERE id IN (${orphans})`),
	])
	return {
		profiles,
		grants: (regular?.meta.changes ?? 0) + (rooms?.meta.changes ?? 0),
	}
}
