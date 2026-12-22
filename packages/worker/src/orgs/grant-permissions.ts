import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'

/** One D1 statement per checklist, including large snapshots of room grants. */
export function grantPermissionsStatement(
	db: D1Database,
	grantId: string,
	permissions: ReadonlyArray<OrgPermission>,
) {
	return db
		.prepare(
			`INSERT INTO grant_permissions (grant_id, permission)
		 SELECT ?, value FROM json_each(?)`,
		)
		.bind(grantId, JSON.stringify([...new Set(permissions)]))
}
