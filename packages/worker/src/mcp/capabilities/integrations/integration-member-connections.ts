/**
 * OAuth app access never grants visibility into another member's connection.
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
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'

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
			"List only your own OAuth connections made through this org's OAuth apps on which you hold integration:manage_access. Other members' connections are private.",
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
			const user = requireMcpUser(ctx.callerContext)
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
				ownerOrgId: await loadPersonalOrgIdForPerson(
					ctx.env.APP_DB,
					user.userId,
				),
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
			"Disconnect your own OAuth connection made through an app on which you hold integration:manage_access. This cannot remove another member's connection.",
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
			const user = requireMcpUser(ctx.callerContext)
			const [connection] = await listPinnedConnectionsForOrg({
				db: ctx.env.APP_DB,
				pinnedOrgId: ownerIdFromCaller(ctx.callerContext),
				ownerOrgId: await loadPersonalOrgIdForPerson(
					ctx.env.APP_DB,
					user.userId,
				),
				credentialId: args.credential_id,
			})
			if (!connection) {
				throw new McpCallerError(
					"No connection you own with that credential_id uses this org's OAuth apps.",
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
				reason: 'owner_disconnected',
				audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
			})
			return { revoked: result.wiped, upstream: result.upstream.outcome }
		},
	})
