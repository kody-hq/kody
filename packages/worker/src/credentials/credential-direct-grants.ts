import { readStoredOrgPermissions } from '@kody-internal/shared/org-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { CredentialDirectGrant } from '#universal/credentials-list.ts'
import { isAuthorized } from '#worker/authorization/authorize.ts'
import { inactiveProfileChains } from '#worker/profiles/store.ts'
import type { loadPinnedCredentialEditTarget } from './credential-edit-target.ts'
import {
	credentialPermissionFamily,
	credentialResource,
	getOrgCredential,
} from './credential-ids.ts'

export async function loadCredentialDirectGrants(input: {
	env: Env
	request: RequestContext
	credentialId: string
	pinnedTarget?: Awaited<ReturnType<typeof loadPinnedCredentialEditTarget>>
	now?: Date
}): Promise<Array<CredentialDirectGrant> | null> {
	const { env, request, credentialId, pinnedTarget } = input
	const db = env.APP_DB
	const orgId = request.org.id
	if (
		pinnedTarget &&
		(pinnedTarget.pinnedOrgId !== orgId ||
			pinnedTarget.credential.id !== credentialId)
	) {
		return null
	}
	const credential =
		pinnedTarget?.credential ??
		(await getOrgCredential(db, orgId, credentialId))
	if (!credential?.live) return null
	const family = credentialPermissionFamily(credential.kind)
	if (
		!(await isAuthorized(
			input,
			family === 'secret'
				? 'secret:manage_access'
				: 'integration:manage_access',
			credentialResource(orgId, credential),
		))
	) {
		return null
	}
	const now = (input.now ?? new Date()).toISOString()
	const { results } = await db
		.prepare(
			`SELECT g.id, g.subject_type AS subjectType, g.preset,
				CASE g.subject_type
					WHEN 'user' THEN COALESCE(NULLIF(TRIM(u.display_name), ''), '@' || u.username, g.subject_id)
					WHEN 'team' THEN t.name
					WHEN 'profile' THEN p.name
					WHEN 'org' THEN 'Everyone in ' || COALESCE(NULLIF(TRIM(o.display_name), ''), o.slug)
				END AS subjectLabel,
				p.id AS profileId, gp.permission
			FROM grants g
			JOIN grant_permissions gp ON gp.grant_id = g.id
			JOIN orgs o ON o.id = g.org_id AND o.deleted_at IS NULL
			LEFT JOIN users u ON g.subject_type = 'user' AND u.stable_user_id = g.subject_id AND u.deleted_at IS NULL
			LEFT JOIN teams t ON g.subject_type = 'team' AND t.id = g.subject_id AND t.org_id = g.org_id AND t.deleted_at IS NULL
			LEFT JOIN profiles p ON g.subject_type = 'profile' AND p.id = g.subject_id
				AND p.revoked_at IS NULL AND (p.expires_at IS NULL OR p.expires_at > ?)
			WHERE g.org_id = ? AND g.resource_type = 'credential' AND g.resource_id = ?
				AND g.deleted_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)
				AND (u.stable_user_id IS NOT NULL OR t.id IS NOT NULL OR p.id IS NOT NULL
					OR (g.subject_type = 'org' AND g.subject_id = g.org_id))
			ORDER BY subjectLabel COLLATE NOCASE, g.id, gp.permission`,
		)
		.bind(now, orgId, credentialId, now)
		.all<{
			id: string
			subjectType: CredentialDirectGrant['subjectType']
			subjectLabel: string
			profileId: string | null
			preset: CredentialDirectGrant['preset'] | 'read'
			permission: string
		}>()
	const inactive = await inactiveProfileChains(db, {
		orgId: null,
		profileIds: [...new Set(results.flatMap((row) => row.profileId ?? []))],
		now,
	})
	const grants = new Map<string, CredentialDirectGrant>()
	for (const {
		id,
		subjectType,
		subjectLabel,
		profileId,
		preset,
		permission,
	} of results) {
		if (profileId && inactive.has(profileId)) continue
		let grant = grants.get(id)
		if (!grant) {
			grant = {
				id,
				subjectType,
				subjectLabel,
				preset: preset === 'read' ? null : preset,
				permissions: [],
			}
			grants.set(id, grant)
		}
		grant.permissions.push(permission)
	}
	return Array.from(grants.values(), (grant) => ({
		...grant,
		permissions: readStoredOrgPermissions(grant.permissions),
	})).filter((grant) => grant.permissions.length > 0)
}
