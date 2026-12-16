import {
	runAppDbBatchWithOrgAudit,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'

export const pinnedConnectionManagePermissions = permissionsForGrantPreset(
	'integration',
	'manage',
)

export async function grantPinnedConnectionCreatorManage(input: {
	db: D1Database
	orgId: string
	personId: string
	credentialId: string
	audit: OrgAuditWriter
}) {
	const { db, orgId, personId, credentialId } = input
	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	const { changed } = await runAppDbBatchWithOrgAudit({
		appDb: db,
		audit: input.audit,
		onlyIfChanged: true,
		statements: [
			db
				.prepare(
					`INSERT INTO grants (id, org_id, resource_type, resource_id,
						subject_type, subject_id, created_by_user_id, created_at, updated_at, origin)
					SELECT ?, i.user_id, 'credential', i.id, 'user', i.connected_by_user_id,
						i.connected_by_user_id, ?, ?, 'created'
					FROM user_integrations i
					JOIN org_memberships m ON m.org_id = i.user_id
						AND m.user_id = i.connected_by_user_id
					WHERE i.id = ? AND i.user_id = ? AND i.app_owner_id = i.user_id
						AND i.member_connection = 1 AND i.connected_by_user_id = ?
						AND i.deleted_at IS NULL AND m.deleted_at IS NULL
						AND NOT EXISTS (
							SELECT 1 FROM grants g WHERE g.org_id = i.user_id
								AND g.resource_type = 'credential' AND g.resource_id = i.id
								AND g.subject_type = 'user' AND g.subject_id = i.connected_by_user_id
						)
					ON CONFLICT DO NOTHING`,
				)
				.bind(id, now, now, credentialId, orgId, personId),
			db
				.prepare(
					`UPDATE orgs SET access_epoch = access_epoch + 1, updated_at = ?
					WHERE id = ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM grants WHERE id = ?)`,
				)
				.bind(now, orgId, id),
			...pinnedConnectionManagePermissions.map((permission) =>
				db
					.prepare(
						`INSERT INTO grant_permissions (grant_id, permission)
					SELECT id, ? FROM grants WHERE id = ?`,
					)
					.bind(permission, id),
			),
		],
		event: {
			orgId,
			action: 'grant.created',
			resourceType: 'credential',
			resourceId: credentialId,
			targetUserId: personId,
			details: {
				grantId: id,
				subjectType: 'user',
				subjectId: personId,
				permissions: pinnedConnectionManagePermissions,
				origin: 'created',
			},
		},
	})
	if (changed) return 'created'
	const existing = await db
		.prepare(
			`SELECT 1 FROM user_integrations i
		JOIN org_memberships m ON m.org_id = i.user_id AND m.user_id = i.connected_by_user_id
		JOIN grants g ON g.org_id = i.user_id AND g.resource_type = 'credential'
			AND g.resource_id = i.id AND g.subject_type = 'user' AND g.subject_id = i.connected_by_user_id
		WHERE i.id = ? AND i.user_id = ? AND i.app_owner_id = i.user_id
			AND i.member_connection = 1 AND i.connected_by_user_id = ?
			AND i.deleted_at IS NULL AND m.deleted_at IS NULL`,
		)
		.bind(credentialId, orgId, personId)
		.first()
	return existing ? 'existing' : 'ineligible'
}
