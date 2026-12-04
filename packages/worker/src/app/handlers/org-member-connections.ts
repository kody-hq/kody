/**
 * Website reads and revokes for members' own connections made through an org
 * OAuth app. Holders of `integration:manage_access` on that app see its
 * member connections (metadata only)
 * and can revoke any; every member sees and can disconnect their own.
 */
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { authorizeOauthApp } from '#worker/integrations/oauth-app-access.ts'
import { getOauthApp } from '#worker/integrations/service.ts'
import { resolvePinnedConnectTarget } from '#worker/integrations/pinned-connect.ts'
import {
	listPinnedConnectionsForOrg,
	type PinnedConnection,
	wipePinnedConnection,
} from '#worker/integrations/pinned-connections.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { OrgAppMemberConnectionsData } from '#universal/loader-data.ts'

type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

async function canManageMemberConnections(
	env: Env,
	user: WebsiteUser,
	appSlug: string,
	appCredentialId: string | null,
) {
	if (!appCredentialId) return false
	try {
		await authorizeOauthApp(
			{ env, request: user.request },
			'integration:manage_access',
			appSlug,
			appCredentialId,
		)
		return true
	} catch (error) {
		if (error instanceof AuthorizationError) return false
		throw error
	}
}

function toView(connection: PinnedConnection, ownOrgId: string) {
	return {
		credentialId: connection.credentialId,
		memberUsername: connection.ownerUsername,
		memberDisplayName: connection.ownerDisplayName,
		accountLabel: connection.accountLabel,
		connectedAt: connection.connectedAt ?? connection.createdAt,
		yours: connection.ownerOrgId === ownOrgId,
	}
}

export async function loadOrgAppMemberConnections(input: {
	env: Env
	user: WebsiteUser
	appSlug: string
}): Promise<OrgAppMemberConnectionsData> {
	const orgId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	if (await isPersonalOrg(input.env.APP_DB, orgId)) {
		return {
			teamOrg: false,
			canConnectOwn: false,
			canManage: false,
			own: null,
			connections: [],
		}
	}
	const ownOrgId = personalOrgIdForPerson(input.user.mcpUser)
	const [target, app, all] = await Promise.all([
		resolvePinnedConnectTarget({
			env: input.env,
			request: input.user.request,
			mcpUser: input.user.mcpUser,
			appSlug: input.appSlug,
		}),
		getOauthApp({ env: input.env, userId: orgId, slug: input.appSlug }),
		listPinnedConnectionsForOrg({
			db: input.env.APP_DB,
			pinnedOrgId: orgId,
			appSlug: input.appSlug,
		}),
	])
	const canManage = await canManageMemberConnections(
		input.env,
		input.user,
		input.appSlug,
		app?.credentialId ?? null,
	)
	const own = all.find((connection) => connection.ownerOrgId === ownOrgId)
	return {
		teamOrg: true,
		canConnectOwn: target.ok,
		canManage,
		own: own ? toView(own, ownOrgId) : null,
		connections: canManage
			? all
					.filter(
						(connection) => connection.appCredentialId === app?.credentialId,
					)
					.map((connection) => toView(connection, ownOrgId))
			: [],
	}
}

export async function revokeOrgAppMemberConnection(input: {
	env: Env
	user: WebsiteUser
	credentialId: string
}) {
	const orgId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const [connection] = await listPinnedConnectionsForOrg({
		db: input.env.APP_DB,
		pinnedOrgId: orgId,
		credentialId: input.credentialId,
	})
	if (!connection) {
		return operationResult({ ok: false, error: 'Connection not found.' }, 404)
	}
	const yours =
		connection.ownerOrgId === personalOrgIdForPerson(input.user.mcpUser)
	if (
		!yours &&
		!(await canManageMemberConnections(
			input.env,
			input.user,
			connection.appSlug,
			connection.appCredentialId,
		))
	) {
		return operationResult(
			{
				ok: false,
				error:
					"Revoking a member's connection needs integration:manage_access on its OAuth app.",
			},
			403,
		)
	}
	const result = await wipePinnedConnection({
		env: input.env,
		connection,
		reason: yours ? 'owner_disconnected' : 'admin_revoked',
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
	})
	return operationResult({
		ok: true,
		revoked: result.wiped,
		upstream: result.upstream.outcome,
	})
}
