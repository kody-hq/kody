/**
 * Holders of `integration:manage_access` on an OAuth app can list and revoke
 * member connections made through that app. The member owns each connection;
 * the app grant never permits using it or reading its tokens.
 */
import { z } from 'zod'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { loadIntegrationListScope } from './authorize-integration.ts'
import { authorizeOauthApp } from '#worker/integrations/oauth-app-access.ts'
import { listOauthApps } from '#worker/integrations/service.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	listPinnedConnectionsForOrg,
	wipePinnedConnection,
} from '#worker/integrations/pinned-connections.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { McpCallerError } from '#mcp/caller-error.ts'

const memberConnectionSchema = z.object({
	credential_id: z.string(),
	member: z.object({
		username: z.string().nullable(),
		display_name: z.string().nullable(),
	}),
	app_slug: z.string(),
	app_label: z.string().nullable(),
	provider: z.string().nullable(),
	account_label: z.string().nullable(),
	connected_at: z.string().nullable(),
	created_at: z.string(),
})

export const integrationMemberConnectionListCapability = defineDomainCapability(
	capabilityDomainNames.integrations,
	{
		name: 'integrationMemberConnectionList',
		contextRuns: 'deny',
		orgPermission: 'integration:manage_access',
		description:
			"List members' OAuth connections made through this org's OAuth apps on which you hold integration:manage_access. Each connection belongs to the member and works only in this org, only in that member's runs. Shows the member, app, account label, and connected date; never tokens or scopes.",
		keywords: [
			'integration',
			'oauth',
			'member',
			'personal',
			'connection',
			'list',
			'admin',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			app_slug: z
				.string()
				.min(1)
				.optional()
				.describe('Only connections made through this org OAuth app.'),
		}),
		outputSchema: z.object({ connections: z.array(memberConnectionSchema) }),
		async handler(args, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			const scope = await loadIntegrationListScope(
				ctx,
				'integration:manage_access',
			)
			const userId = ownerIdFromCaller(ctx.callerContext)
			if (scope.kind === 'granted') {
				const apps = await listOauthApps({ env: ctx.env, userId })
				if (!apps.some((app) => scope.ids.has(app.credentialId))) {
					await authorizeOauthApp(
						{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
						'integration:manage_access',
						'OAuth apps',
						null,
					)
				}
			}
			const connections = await listPinnedConnectionsForOrg({
				db: ctx.env.APP_DB,
				pinnedOrgId: userId,
				...(args.app_slug ? { appSlug: args.app_slug } : {}),
			})
			return {
				connections: connections
					.filter(
						({ appCredentialId }) =>
							appCredentialId != null &&
							(scope.kind === 'all' || scope.ids.has(appCredentialId)),
					)
					.map((connection) => ({
						credential_id: connection.credentialId,
						member: {
							username: connection.ownerUsername,
							display_name: connection.ownerDisplayName,
						},
						app_slug: connection.appSlug,
						app_label: connection.appLabel,
						provider: connection.provider,
						account_label: connection.accountLabel,
						connected_at: connection.connectedAt,
						created_at: connection.createdAt,
					})),
			}
		},
	},
)

export const integrationMemberConnectionRevokeCapability =
	defineDomainCapability(capabilityDomainNames.integrations, {
		name: 'integrationMemberConnectionRevoke',
		contextRuns: 'deny',
		orgPermission: 'integration:manage_access',
		description:
			"Revoke a member's OAuth connection made through an app on which you hold integration:manage_access. Wipes it from the member's personal org, removes its grant to this org, and revokes the token with the provider when supported. `upstream` says what the provider did; a provider failure never blocks the local wipe.",
		keywords: [
			'integration',
			'oauth',
			'member',
			'personal',
			'connection',
			'revoke',
			'admin',
		],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			credential_id: z
				.string()
				.min(1)
				.describe('credential_id from integrationMemberConnectionList.'),
		}),
		outputSchema: z.object({
			revoked: z.boolean(),
			upstream: z.enum([
				'revoked',
				'already_invalid',
				'unsupported',
				'no_token',
				'failed',
			]),
		}),
		async handler(args, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			const [connection] = await listPinnedConnectionsForOrg({
				db: ctx.env.APP_DB,
				pinnedOrgId: ownerIdFromCaller(ctx.callerContext),
				credentialId: args.credential_id,
			})
			if (!connection) {
				throw new McpCallerError(
					"No member connection with that credential_id uses this org's OAuth apps.",
				)
			}
			await authorizeOauthApp(
				{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
				'integration:manage_access',
				connection.appSlug,
				connection.appCredentialId,
			)
			const result = await wipePinnedConnection({
				env: ctx.env,
				connection,
				reason: 'admin_revoked',
				audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
			})
			return { revoked: result.wiped, upstream: result.upstream.outcome }
		},
	})
