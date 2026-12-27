import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emptyCapabilityInputSchema,
	type CapabilityContext,
} from '#mcp/capabilities/types.ts'
import {
	hostedMcpPublicSchema,
	listPublishedHostedMcpPresets,
} from '#worker/integrations/hosted-mcp-catalog.ts'
import { hostedMcpSetupHref } from '#universal/hosted-mcp-presets.ts'
import { isOrganizationSlug } from '#universal/org-pages.ts'
import { listAvailablePlatformApps } from '#worker/integrations/service.ts'
import {
	platformOauthAppPublicSchema,
	toPlatformOauthAppPublic,
} from './platform-app-shared.ts'

const outputSchema = z.object({
	apps: z.array(platformOauthAppPublicSchema),
	hostedMcp: z.array(
		hostedMcpPublicSchema.extend({
			connectHref: z
				.string()
				.nullable()
				.describe(
					'Setup path for this workspace. Resolve against the current Kody deployment. Null if the workspace handle is unavailable.',
				),
		}),
	),
})

export const integrationPlatformAppListCapability = defineDomainCapability(
	capabilityDomainNames.integrations,
	{
		name: 'integrationPlatformAppList',
		contextRuns: 'allow',
		orgPermission: 'integration:read',
		description:
			'List published built-in OAuth apps and provider-hosted MCP tools. Prefer a matching direct app at /connect/oauth?provider=<unused-name>&platform=<slug>. A saved name opens a reconnect. Append &org=<destination> for a team. Otherwise use hostedMcp[].connectHref when tools fit the task. MCP is a separate callTool credential and cannot fill a fetch or OAuth requirement. Verify a real read after sign-in.',
		keywords: [
			'integration',
			'oauth',
			'platform',
			'built-in',
			'connect',
			'provider',
			'managed',
			'hosted',
			'mcp',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: emptyCapabilityInputSchema,
		outputSchema,
		async handler(_args, ctx: CapabilityContext) {
			const [apps, hosted] = await Promise.all([
				listAvailablePlatformApps({ env: ctx.env }),
				listPublishedHostedMcpPresets(ctx.env.APP_DB),
			])
			// Never change a team request into a personal setup link.
			const org = ctx.callerContext.request?.org.slug
			return {
				apps: apps.map(toPlatformOauthAppPublic),
				hostedMcp: hosted.map((preset) => ({
					...preset,
					connectHref:
						org && isOrganizationSlug(org)
							? hostedMcpSetupHref(org, preset)
							: null,
				})),
			}
		},
	},
)
