import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { OrgAppMemberConnectionsData } from '#universal/loader-data.ts'

type WebsiteUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

const canManageMemberConnections = Effect.fn(
	'org-member-connections.canManageMemberConnections',
)(function* (env: Env, user: WebsiteUser) {
	return yield* Effect.gen(function* () {
		yield* legacy(
			'org-member-connections.canManageMemberConnections.authorizeOrgWide',
			() =>
				authorizeOrgWide(
					{ env, request: user.request },
					'integration:manage_access',
				),
		)
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof AuthorizationError) return false
				return yield* Effect.fail(error)
			}),
		),
	)
})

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

export const loadOrgAppMemberConnections = Effect.fn(
	'org-member-connections.loadOrgAppMemberConnections',
)(function* (input: {
	env: Env
	user: WebsiteUser
	appSlug: string
}): Effect.fn.Return<OrgAppMemberConnectionsData, unknown> {
	const orgId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	if (
		yield* legacy(
			'org-member-connections.loadOrgAppMemberConnections.isPersonalOrg',
			() => isPersonalOrg(input.env.APP_DB, orgId),
		)
	) {
		return {
			teamOrg: false,
			canConnectOwn: false,
			canManage: false,
			own: null,
			connections: [],
		}
	}
	const ownOrgId = personalOrgIdForPerson(input.user.mcpUser)
	const [target, canManage, all] = yield* Effect.all(
		[
			legacy(
				'org-member-connections.loadOrgAppMemberConnections.resolvePinnedConnectTarget',
				() =>
					resolvePinnedConnectTarget({
						env: input.env,
						request: input.user.request,
						mcpUser: input.user.mcpUser,
						appSlug: input.appSlug,
					}),
			),
			canManageMemberConnections(input.env, input.user),
			legacy(
				'org-member-connections.loadOrgAppMemberConnections.listPinnedConnectionsForOrg',
				() =>
					listPinnedConnectionsForOrg({
						db: input.env.APP_DB,
						pinnedOrgId: orgId,
						appSlug: input.appSlug,
					}),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const own = all.find((connection) => connection.ownerOrgId === ownOrgId)
	return {
		teamOrg: true,
		canConnectOwn: target.ok,
		canManage,
		own: own ? toView(own, ownOrgId) : null,
		connections: canManage
			? all.map((connection) => toView(connection, ownOrgId))
			: [],
	}
})

export const revokeOrgAppMemberConnection = Effect.fn(
	'org-member-connections.revokeOrgAppMemberConnection',
)(function* (input: { env: Env; user: WebsiteUser; credentialId: string }) {
	const orgId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const [connection] = yield* legacy(
		'org-member-connections.revokeOrgAppMemberConnection.listPinnedConnectionsForOrg',
		() =>
			listPinnedConnectionsForOrg({
				db: input.env.APP_DB,
				pinnedOrgId: orgId,
				credentialId: input.credentialId,
			}),
	)
	if (!connection) {
		return operationResult(
			{ ok: false as const, error: 'Connection not found.' as const },
			404,
		)
	}
	const yours =
		connection.ownerOrgId === personalOrgIdForPerson(input.user.mcpUser)
	if (!yours && !(yield* canManageMemberConnections(input.env, input.user))) {
		return operationResult(
			{
				ok: false as const,
				error:
					"Revoking a member's connection needs the integration:manage_access permission in this org." as const,
			},
			403,
		)
	}
	const result = yield* legacy(
		'org-member-connections.revokeOrgAppMemberConnection.wipePinnedConnection',
		() =>
			wipePinnedConnection({
				env: input.env,
				connection,
				reason: yours ? 'owner_disconnected' : 'admin_revoked',
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	return operationResult({
		ok: true as const,
		revoked: result.wiped,
		upstream: result.upstream.outcome,
	})
})
