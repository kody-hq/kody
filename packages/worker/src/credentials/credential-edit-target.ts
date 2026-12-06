import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	authorize,
	AuthorizationError,
} from '#worker/authorization/authorize.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { credentialResource, getOrgCredential } from './credential-ids.ts'

export async function loadPinnedCredentialEditTarget(input: {
	env: Env
	request: RequestContext
	credentialId: string
}) {
	const { env, request, credentialId } = input
	const personId = request.actor?.userId
	if (!personId || request.credential.profileId) return null
	const pinnedOrgId = request.org.id
	const ownerOrgId = await loadPersonalOrgIdForPerson(env.APP_DB, personId)
	if (ownerOrgId === pinnedOrgId) return null
	const pin = await env.APP_DB.prepare(
		`SELECT i.app_slug FROM user_integrations i
		JOIN credential_org_grants c ON c.credential_id = i.id AND c.org_id = i.app_owner_id
		JOIN org_memberships m ON m.org_id = c.org_id AND m.user_id = c.user_id
		JOIN user_oauth_apps a ON a.user_id = i.app_owner_id AND a.slug = i.app_slug
		WHERE i.id = ? AND i.user_id = ? AND i.app_owner_id = ? AND c.user_id = ?
			AND i.deleted_at IS NULL AND m.deleted_at IS NULL AND a.deleted_at IS NULL`,
	)
		.bind(credentialId, ownerOrgId, pinnedOrgId, personId)
		.first<{ app_slug: string }>()
	if (!pin) return null
	const credential = await getOrgCredential(
		env.APP_DB,
		ownerOrgId,
		credentialId,
	)
	if (!credential?.live || credential.kind !== 'integration') return null
	return { credential, orgId: ownerOrgId, pinnedOrgId, appSlug: pin.app_slug }
}

export async function canWritePinnedCredential(
	input: { env: Env; request: RequestContext },
	target: NonNullable<
		Awaited<ReturnType<typeof loadPinnedCredentialEditTarget>>
	>,
) {
	try {
		await authorize(
			input,
			'integration:write',
			credentialResource(target.pinnedOrgId, target.credential),
		)
		return true
	} catch (error) {
		if (error instanceof AuthorizationError) return false
		throw error
	}
}
