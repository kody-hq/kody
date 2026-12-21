import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { resolveGuestAliasedGrantProps } from '#worker/mcp-auth-user-context.ts'
import { resolveOAuthGrantProfile } from '#worker/profiles/oauth-binding.ts'
import { readGrantOrgSlug, readOrgAccessClaim } from './oauth-grant.ts'
import { loadLiveOrgBindingForOrg, type OrgBinding } from './repo.ts'
import { callOrgErrorMessages } from './resolve-call-org.ts'

const oauthWorkspaceReconnectMessage =
	'The workspace for this connection is unavailable. Reconnect and choose an accessible workspace.'

export async function checkSingleWorkspaceConnection(input: {
	db: D1Database
	binding: OrgBinding | null
	personId: string
	grantProps: unknown
	requestedOrgSlug?: string | null
}) {
	const { binding, db, personId, grantProps, requestedOrgSlug } = input
	const grantOrgSlug = readGrantOrgSlug(grantProps)
	if (!binding || (grantOrgSlug && grantOrgSlug !== binding.org.slug))
		return { kind: 'workspace_unavailable' } as const
	if (requestedOrgSlug && requestedOrgSlug !== binding.org.slug)
		return { kind: 'workspace_mismatch' } as const
	const profile = await resolveOAuthGrantProfile(db, {
		orgId: binding.org.id,
		personId,
		grantProps,
	})
	if (profile && 'error' in profile)
		return { kind: 'profile_unavailable', description: profile.error } as const
	return { kind: 'connected', profile } as const
}

export async function singleWorkspaceRefreshError(
	env: Env,
	personId: string,
	grantProps: unknown,
	requestedOrgSlug?: string,
) {
	const claim = readOrgAccessClaim(grantProps)
	if (claim?.mode !== 'single') return null
	return runOnD1Primary(async () => {
		let binding = await loadLiveOrgBindingForOrg(
			env.APP_DB,
			personId,
			claim.orgId,
		)
		if (!binding) {
			const rebound = await resolveGuestAliasedGrantProps(env, {
				userId: personId,
				orgId: claim.orgId,
			})
			if (rebound.userId !== personId) {
				personId = rebound.userId
				binding = await loadLiveOrgBindingForOrg(
					env.APP_DB,
					personId,
					rebound.orgId,
				)
			}
		}
		const result = await checkSingleWorkspaceConnection({
			db: env.APP_DB,
			binding,
			personId,
			grantProps,
			requestedOrgSlug,
		})
		switch (result.kind) {
			case 'connected':
				return null
			case 'profile_unavailable':
				return {
					code: 'invalid_grant',
					description: result.description,
				} as const
			case 'workspace_unavailable':
				return {
					code: 'invalid_grant',
					description: oauthWorkspaceReconnectMessage,
				} as const
			case 'workspace_mismatch':
				return {
					code: 'invalid_target',
					description: callOrgErrorMessages.org_mismatch,
				} as const
		}
	})
}
