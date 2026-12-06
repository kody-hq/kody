import {
	runAppDbBatchWithOrgAudit,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'

export async function grantPinnedConnectionOwnerWrite(input: {
	db: D1Database
	orgId: string
	personId: string
	ownerOrgId: string
	credentialId: string
	audit: OrgAuditWriter
}) {
	const { db, orgId, personId, credentialId } = input
	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	await runAppDbBatchWithOrgAudit({
		appDb: db,
		audit: input.audit,
		onlyIfChanged: true,
		statements: [
			db
				.prepare(
					`INSERT INTO grants (id, org_id, resource_type, resource_id,
						subject_type, subject_id, created_by_user_id, created_at, updated_at, origin)
					SELECT ?, i.app_owner_id, 'credential', i.id, 'user', c.user_id,
						c.user_id, ?, ?, 'created'
					FROM user_integrations i
					JOIN credential_org_grants c ON c.credential_id = i.id AND c.org_id = i.app_owner_id
					JOIN org_memberships m ON m.org_id = c.org_id AND m.user_id = c.user_id
					JOIN user_oauth_apps a ON a.user_id = i.app_owner_id AND a.slug = i.app_slug
					WHERE i.id = ? AND i.user_id = ? AND i.app_owner_id = ?
						AND i.app_owner_id <> i.user_id AND i.app_slug IS NOT NULL
						AND i.deleted_at IS NULL AND m.deleted_at IS NULL AND a.deleted_at IS NULL AND c.user_id = ?
						AND NOT EXISTS (
							SELECT 1 FROM grants g WHERE g.org_id = c.org_id
								AND g.resource_type = 'credential' AND g.resource_id = i.id
								AND g.subject_type = 'user' AND g.subject_id = c.user_id
						)
					ON CONFLICT DO NOTHING`,
				)
				.bind(id, now, now, credentialId, input.ownerOrgId, orgId, personId),
			db
				.prepare(
					`UPDATE orgs SET access_epoch = access_epoch + 1, updated_at = ?
					WHERE id = ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM grants WHERE id = ?)`,
				)
				.bind(now, orgId, id),
			db
				.prepare(
					`INSERT INTO grant_permissions (grant_id, permission)
					SELECT id, 'integration:write' FROM grants WHERE id = ?`,
				)
				.bind(id),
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
				permissions: ['integration:write'],
				origin: 'created',
			},
		},
	})
}
