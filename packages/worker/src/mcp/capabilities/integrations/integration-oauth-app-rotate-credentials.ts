import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { authorizeOauthApp } from '#worker/integrations/oauth-app-access.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	getOauthApp,
	listJoinedIntegrations,
	rotateOauthAppClientCredentials,
} from '#worker/integrations/service.ts'
import { oauthAppPublicSchema, toOauthAppPublic } from './oauth-app-shared.ts'

const inputSchema = z
	.object({
		slug: z
			.string()
			.min(1)
			.describe('OAuth app slug whose client credentials should be rotated.'),
		clientId: z.string().min(1).describe('New OAuth client id (inline value).'),
	})
	.strict()

const outputSchema = z.object({
	app: oauthAppPublicSchema,
})

export const integrationOauthAppRotateCredentialsCapability =
	defineDomainCapability(capabilityDomainNames.integrations, {
		name: 'integrationOauthAppRotateCredentials',
		contextRuns: 'deny',
		orgPermission: 'integration:write',
		description:
			'Rotate the client id on a shared OAuth app you hold integration:write on. Every connection on that app sees the new client id on the next join — one write instead of updating each connection. A new client id drops the saved client secret; enter the new secret at /account/integrations.',
		keywords: [
			'integration',
			'oauth',
			'app',
			'client',
			'credentials',
			'rotate',
			'update',
			'secret',
		],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema,
		outputSchema,
		async handler(args, ctx: CapabilityContext) {
			requireMcpUser(ctx.callerContext)
			const existing = await getOauthApp({
				env: ctx.env,
				userId: ownerIdFromCaller(ctx.callerContext),
				slug: args.slug,
			})
			await authorizeOauthApp(
				{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
				'integration:write',
				args.slug,
				existing?.credentialId ?? null,
			)
			if (!existing) {
				throw new Error(
					`OAuth app "${args.slug.trim()}" was not found for this user.`,
				)
			}
			const rotated = await rotateOauthAppClientCredentials({
				env: ctx.env,
				userId: ownerIdFromCaller(ctx.callerContext),
				slug: args.slug,
				clientId: args.clientId,
				credentialId: existing.credentialId,
			})
			const joined = await listJoinedIntegrations({
				env: ctx.env,
				userId: ownerIdFromCaller(ctx.callerContext),
			})
			const connections = joined
				.filter(
					(entry) => entry.lane === 'user' && entry.app.slug === rotated.slug,
				)
				.map(({ connection }) => ({
					name: connection.name,
					accountLabel: connection.accountLabel,
				}))
			return {
				app: toOauthAppPublic(
					{ ...rotated, connectionCount: connections.length },
					connections,
				),
			}
		},
	})
