import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/**
 * Typed front door for the `users` aggregate. A user row is a person, so it is
 * keyed by `PersonId` (`users.stable_user_id`); the owning personal org is an
 * `OwnerId` on `users.personal_org_id` (ADR 0060 / ADR 0063).
 */
export type UserRecord = {
	id: number
	personId: PersonId
	username: string
	email: string
	displayName: string | null
	personalOrgId: OwnerId | null
	emailVerifiedAt: string | null
	suspendedAt: string | null
	deletingAt: string | null
	createdAt: string
	updatedAt: string
}

type UserRow = {
	id: number
	stable_user_id: string
	username: string
	email: string
	display_name: string | null
	personal_org_id: string | null
	email_verified_at: string | null
	suspended_at: string | null
	deleting_at: string | null
	created_at: string
	updated_at: string
}

const userColumns = `id, stable_user_id, username, email, display_name,
	personal_org_id, email_verified_at, suspended_at, deleting_at, created_at,
	updated_at`

function mapUserRow(row: UserRow): UserRecord {
	return {
		id: row.id,
		personId: row.stable_user_id as PersonId,
		username: row.username,
		email: row.email,
		displayName: row.display_name,
		personalOrgId: (row.personal_org_id as OwnerId | null) ?? null,
		emailVerifiedAt: row.email_verified_at,
		suspendedAt: row.suspended_at,
		deletingAt: row.deleting_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

export async function getLiveUserByPersonId(
	db: D1Database,
	personId: PersonId,
): Promise<UserRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${userColumns} FROM users
			WHERE stable_user_id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(personId)
		.first<UserRow>()
	return row ? mapUserRow(row) : null
}

/** The live person whose personal org is `ownerId`, if any. */
export async function getLiveUserByPersonalOrgId(
	db: D1Database,
	ownerId: OwnerId,
): Promise<UserRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${userColumns} FROM users
			WHERE personal_org_id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
		)
		.bind(ownerId)
		.first<UserRow>()
	return row ? mapUserRow(row) : null
}
