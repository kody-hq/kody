import { orgAuditCauseFromCaller } from '#worker/orgs/org-audit.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { disableEnablementForCaller } from '#worker/enablements/service.ts'
import { enablementSchema, toEnablementOutput } from './enablement-shared.ts'

export const enablementDisableCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'enablementDisable',
		contextRuns: 'deny',
		orgPermission: 'org:read',
		description:
			'Turn one enablement off for good; it stops on the next event. Its enabler or an org Owner may turn it off. A webhook turned off this way answers 404. Its enabler can turn it (or an email sender rule) back on with enablementEnable while nothing changed since its approval; otherwise a person Approves its URL again.',
		keywords: ['disable', 'enablement', 'turn off', 'stop', 'trigger'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: z.object({
			enablementId: z.string().min(1).describe('Enablement id.'),
			reason: z
				.string()
				.trim()
				.max(500)
				.optional()
				.describe(
					'Optional short reason for turning it off. Recorded in the org audit log with who turned it off, when, and from where.',
				),
		}),
		outputSchema: z.object({ enablement: enablementSchema }),
		async handler(args, ctx) {
			const enablement = await disableEnablementForCaller({
				env: ctx.env,
				request: requireMcpRequest(ctx.callerContext),
				enablementId: args.enablementId,
				reason: args.reason,
				cause: orgAuditCauseFromCaller(ctx.callerContext),
				baseUrl: ctx.callerContext.baseUrl,
			})
			return { enablement: toEnablementOutput(enablement) }
		},
	},
)
