import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emptyCapabilityInputSchema,
	type CapabilityContext,
} from '#mcp/capabilities/types.ts'
import { listAvailablePlatformApps } from '#worker/integrations/service.ts'
import {
	platformOauthAppPublicSchema,
	toPlatformOauthAppPublic,
} from './platform-app-shared.ts'

const outputSchema = z.object({
	apps: z.array(platformOauthAppPublicSchema),
})

export const integrationPlatformAppListCapability = defineDomainCapability(
	capabilityDomainNames.integrations,
	{
		name: 'integrationPlatformAppList',
		contextRuns: 'allow',
		orgPermission: 'integration:read',
		description:
			'List published built-in OAuth apps. Connect at /connect/oauth?provider=<name>&platform=<slug> using the app slug for platform and an unused connection name for provider. Use the slug as the name if available. A saved name opens a reconnect. Append &org=<destination> for a team. If no app fits, use a custom OAuth app at /connect/oauth.',
		keywords: [
			'integration',
			'oauth',
			'platform',
			'built-in',
			'connect',
			'provider',
			'managed',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: emptyCapabilityInputSchema,
		outputSchema,
		async handler(_args, ctx: CapabilityContext) {
			const apps = await listAvailablePlatformApps({ env: ctx.env })
			return { apps: apps.map(toPlatformOauthAppPublic) }
		},
	},
)
