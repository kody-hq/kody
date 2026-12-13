import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/**
 * Typed front door for the `grants` table. Grants live inside one org, so
 * every read is scoped by `OwnerId` (`grants.org_id`) and skips soft-deleted
 * and expired rows.
 */
export type GrantRecord = {
	id: string
	orgId: OwnerId
	resourceType: string
	resourceId: string
	subjectType: string
	subjectId: string
	preset: string | null
	origin: string
	expiresAt: string | null
	createdByPersonId: PersonId
	createdAt: string
	updatedAt: string
}

type GrantRow = {
	id: string
	org_id: string
	resource_type: string
	resource_id: string
	subject_type: string
	subject_id: string
	preset: string | null
	origin: string
	expires_at: string | null
	created_by_user_id: string
	created_at: string
	updated_at: string
}

const grantColumns = `id, org_id, resource_type, resource_id, subject_type,
	subject_id, preset, origin, expires_at, created_by_user_id, created_at,
	updated_at`

const unexpiredSql = `(expires_at IS NULL OR expires_at > ?)`

function mapGrantRow(row: GrantRow): GrantRecord {
	return {
		id: row.id,
		orgId: row.org_id as OwnerId,
		resourceType: row.resource_type,
		resourceId: row.resource_id,
		subjectType: row.subject_type,
		subjectId: row.subject_id,
		preset: row.preset,
		origin: row.origin,
		expiresAt: row.expires_at,
		createdByPersonId: row.created_by_user_id as PersonId,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

export async function getLiveGrant(
	db: D1Database,
	ownerId: OwnerId,
	grantId: string,
	now = new Date().toISOString(),
): Promise<GrantRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${grantColumns} FROM grants
			WHERE org_id = ? AND id = ? AND ${unexpiredSql}${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(ownerId, grantId, now)
		.first<GrantRow>()
	return row ? mapGrantRow(row) : null
}

export async function listLiveGrantsForResource(
	db: D1Database,
	ownerId: OwnerId,
	resource: { resourceType: string; resourceId: string },
	now = new Date().toISOString(),
): Promise<Array<GrantRecord>> {
	const { results } = await db
		.prepare(
			`SELECT ${grantColumns} FROM grants
			WHERE org_id = ? AND resource_type = ? AND resource_id = ?
				AND ${unexpiredSql}${andLiveDeletedAtSql()}
			ORDER BY created_at ASC, id ASC`,
		)
		.bind(ownerId, resource.resourceType, resource.resourceId, now)
		.all<GrantRow>()
	return (results ?? []).map(mapGrantRow)
}

export async function listLiveGrantsForSubject(
	db: D1Database,
	ownerId: OwnerId,
	subject: { subjectType: string; subjectId: string },
	now = new Date().toISOString(),
): Promise<Array<GrantRecord>> {
	const { results } = await db
		.prepare(
			`SELECT ${grantColumns} FROM grants
			WHERE org_id = ? AND subject_type = ? AND subject_id = ?
				AND ${unexpiredSql}${andLiveDeletedAtSql()}
			ORDER BY created_at ASC, id ASC`,
		)
		.bind(ownerId, subject.subjectType, subject.subjectId, now)
		.all<GrantRow>()
	return (results ?? []).map(mapGrantRow)
}
