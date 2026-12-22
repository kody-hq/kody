import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'

/** Insert a checklist in one D1 statement, even for large room grants.
 * Person and team changes invalidate cached access in this batch. A grant
 * exclusively for a profile is read live through its chain (ADR 0092). */
export function grantPermissionsStatements(
	db: D1Database,
	grantId: string,
	permissions: ReadonlyArray<OrgPermission>,
	invalidation: { orgId: string } | 'profile-only',
) {
	const insert = db
		.prepare(
			`INSERT INTO grant_permissions (grant_id, permission)
		 SELECT ?, value FROM json_each(?)`,
		)
		.bind(grantId, JSON.stringify([...new Set(permissions)]))
	return invalidation === 'profile-only'
		? [insert]
		: [insert, bumpAccessEpochStatement(db, invalidation.orgId)]
}
