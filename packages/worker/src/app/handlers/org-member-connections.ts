/**
 * Website reads and revokes for members' own connections made through an org
 * OAuth app. Each member can see and disconnect only their own connection.
 */
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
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

function toView(connection: PinnedConnection) {
	return {
		credentialId: connection.credentialId,
		accountLabel: connection.accountLabel,
		connectedAt: connection.connectedAt ?? connection.createdAt,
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
			own: null,
		}
	}
	const ownOrgId = personalOrgIdForPerson(input.user.mcpUser)
	const [target, [own]] = await Promise.all([
		resolvePinnedConnectTarget({
			env: input.env,
			request: input.user.request,
			mcpUser: input.user.mcpUser,
			appSlug: input.appSlug,
		}),
		listPinnedConnectionsForOrg({
			db: input.env.APP_DB,
			pinnedOrgId: orgId,
			appSlug: input.appSlug,
			ownerOrgId: ownOrgId,
		}),
	])
	return {
		teamOrg: true,
		canConnectOwn: target.ok,
		own: own ? toView(own) : null,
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
		ownerOrgId: personalOrgIdForPerson(input.user.mcpUser),
	})
	if (!connection) {
		return operationResult({ ok: false, error: 'Connection not found.' }, 404)
	}
	const result = await wipePinnedConnection({
		env: input.env,
		connection,
		reason: 'owner_disconnected',
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
	})
	return operationResult({
		ok: true,
		revoked: result.wiped,
		upstream: result.upstream.outcome,
	})
}
