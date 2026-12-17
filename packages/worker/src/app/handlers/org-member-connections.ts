/**
 * Website reads and revokes for members' own connections made through an org
 * OAuth app (ADR 0068 amendment 2026-10-29). Admins with
 * `integration:manage_access` see every member's connection (metadata only)
 * and can revoke any; every member sees and can disconnect their own.
 */
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	AuthorizationError,
	authorizeOrgWide,
} from '#worker/authorization/authorize.ts'
import { resolvePinnedConnectTarget } from '#worker/integrations/pinned-connect.ts'
import {
	listPinnedConnectionsForOrg,
	type PinnedConnection,
	wipePinnedConnection,
} from '#worker/integrations/pinned-connections.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import type { OrgAppMemberConnectionsData } from '#universal/loader-data.ts'

type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

async function canManageMemberConnections(env: Env, user: WebsiteUser) {
	try {
		await authorizeOrgWide(
			{ env, request: user.request },
			'integration:manage_access',
		)
		return true
	} catch (error) {
		if (error instanceof AuthorizationError) return false
		throw error
	}
}

function toView(connection: PinnedConnection, personId: string) {
	return {
		credentialId: connection.credentialId,
		hosts: connection.hosts,
		name: connection.name,
		memberUsername: connection.ownerUsername,
		memberDisplayName: connection.ownerDisplayName,
		accountLabel: connection.accountLabel,
		connectedAt: connection.connectedAt ?? connection.createdAt,
		yours: connection.ownerPersonId === personId,
	}
}

export async function loadOrgAppMemberConnections(input: {
	env: Env
	user: WebsiteUser
	appSlug: string
}): Promise<OrgAppMemberConnectionsData> {
	const orgId = input.user.request.org.id
	if (await isPersonalOrg(input.env.APP_DB, orgId)) {
		return {
			teamOrg: false,
			canConnectOwn: false,
			canManage: false,
			own: null,
			connections: [],
		}
	}
	const personId = input.user.mcpUser.userId
	const [target, canManage, all] = await Promise.all([
		resolvePinnedConnectTarget({
			env: input.env,
			request: input.user.request,
			mcpUser: input.user.mcpUser,
			appSlug: input.appSlug,
		}),
		canManageMemberConnections(input.env, input.user),
		listPinnedConnectionsForOrg({
			db: input.env.APP_DB,
			pinnedOrgId: orgId,
			appSlug: input.appSlug,
		}),
	])
	const own = all.find((connection) => connection.ownerPersonId === personId)
	return {
		teamOrg: true,
		canConnectOwn: target.ok,
		canManage,
		own: own ? toView(own, personId) : null,
		connections: canManage
			? all.map((connection) => toView(connection, personId))
			: [],
	}
}

export async function revokeOrgAppMemberConnection(input: {
	env: Env
	user: WebsiteUser
	credentialId: string
}) {
	const orgId = input.user.request.org.id
	const [connection] = await listPinnedConnectionsForOrg({
		db: input.env.APP_DB,
		pinnedOrgId: orgId,
		credentialId: input.credentialId,
	})
	if (!connection) {
		return operationResult({ ok: false, error: 'Connection not found.' }, 404)
	}
	const yours = connection.ownerPersonId === input.user.mcpUser.userId
	if (!yours && !(await canManageMemberConnections(input.env, input.user))) {
		return operationResult(
			{
				ok: false,
				error:
					"Revoking a member's connection needs the integration:manage_access permission in this org.",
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
