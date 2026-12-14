import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/**
 * Typed front door for the `orgs` + `org_memberships` aggregate. Orgs are the
 * owners of every resource, so they are keyed by `OwnerId`; members are people
 * keyed by `PersonId`.
 */
export type OrgRecord = {
	id: OwnerId
	slug: string
	displayName: string | null
	plan: string
	accessEpoch: number
	suspendedAt: string | null
	deletingAt: string | null
	createdByPersonId: PersonId | null
	createdAt: string
	updatedAt: string
}

export type OrgMembershipRecord = {
	orgId: OwnerId
	personId: PersonId
	role: OrgRole
	invitedByPersonId: PersonId | null
	createdAt: string
}

type OrgRow = {
	id: string
	slug: string
	display_name: string | null
	plan: string
	access_epoch: number
	suspended_at: string | null
	deleting_at: string | null
	created_by_user_id: string | null
	created_at: string
	updated_at: string
}

type OrgMembershipRow = {
	org_id: string
	user_id: string
	role: OrgRole
	invited_by_user_id: string | null
	created_at: string
}

const orgColumns = `id, slug, display_name, plan, access_epoch, suspended_at,
	deleting_at, created_by_user_id, created_at, updated_at`

const membershipColumns = `org_id, user_id, role, invited_by_user_id, created_at`

function mapOrgRow(row: OrgRow): OrgRecord {
	return {
		id: row.id as OwnerId,
		slug: row.slug,
		displayName: row.display_name,
		plan: row.plan,
		accessEpoch: Number(row.access_epoch),
		suspendedAt: row.suspended_at,
		deletingAt: row.deleting_at,
		createdByPersonId: (row.created_by_user_id as PersonId | null) ?? null,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function mapOrgMembershipRow(row: OrgMembershipRow): OrgMembershipRecord {
	return {
		orgId: row.org_id as OwnerId,
		personId: row.user_id as PersonId,
		role: row.role,
		invitedByPersonId: (row.invited_by_user_id as PersonId | null) ?? null,
		createdAt: row.created_at,
	}
}

export async function getLiveOrg(
	db: D1Database,
	ownerId: OwnerId,
): Promise<OrgRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${orgColumns} FROM orgs
			WHERE id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(ownerId)
		.first<OrgRow>()
	return row ? mapOrgRow(row) : null
}

export async function getLiveOrgMembershipRecord(
	db: D1Database,
	ownerId: OwnerId,
	personId: PersonId,
): Promise<OrgMembershipRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${membershipColumns} FROM org_memberships
			WHERE org_id = ? AND user_id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(ownerId, personId)
		.first<OrgMembershipRow>()
	return row ? mapOrgMembershipRow(row) : null
}

export async function listLiveOrgMemberships(
	db: D1Database,
	ownerId: OwnerId,
): Promise<Array<OrgMembershipRecord>> {
	const { results } = await db
		.prepare(
			`SELECT ${membershipColumns} FROM org_memberships
			WHERE org_id = ?${andLiveDeletedAtSql()}
			ORDER BY created_at ASC, user_id ASC`,
		)
		.bind(ownerId)
		.all<OrgMembershipRow>()
	return (results ?? []).map(mapOrgMembershipRow)
}

/** Live memberships of `personId` in live orgs, oldest first. */
export async function listLiveOrgMembershipsForPerson(
	db: D1Database,
	personId: PersonId,
): Promise<Array<OrgMembershipRecord>> {
	const { results } = await db
		.prepare(
			`SELECT m.org_id, m.user_id, m.role, m.invited_by_user_id, m.created_at
			FROM org_memberships m
			JOIN orgs o ON o.id = m.org_id${andLiveDeletedAtSql('o')}
			WHERE m.user_id = ?${andLiveDeletedAtSql('m')}
			ORDER BY m.created_at ASC, m.org_id ASC`,
		)
		.bind(personId)
		.all<OrgMembershipRow>()
	return (results ?? []).map(mapOrgMembershipRow)
}
