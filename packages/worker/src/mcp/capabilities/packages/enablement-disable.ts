// effect-edge: MCP capability handler must return a Promise
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { orgAuditCauseFromCaller } from '#worker/orgs/org-audit.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { disableEnablementForCaller } from '#worker/enablements/service.ts'
import { enablementSchema, toEnablementOutput } from './enablement-shared.ts'

const enablementDisableInputSchema = z.object({
	enablementId: z.string().min(1).describe('Enablement id.'),
	reason: z
		.string()
		.trim()
		.max(500)
		.optional()
		.describe(
			'Optional short reason for turning it off. Recorded in the org audit log with who turned it off, when, and from where.',
		),
})

const enablementDisableEffect = Effect.fn(
	'enablement-disable.enablementDisable',
)(function* (
	args: InferCapabilitySchema<typeof enablementDisableInputSchema>,
	ctx: CapabilityContext,
) {
	const enablement = yield* legacy('disableEnablementForCaller', () =>
		disableEnablementForCaller({
			env: ctx.env,
			request: requireMcpRequest(ctx.callerContext),
			enablementId: args.enablementId,
			reason: args.reason,
			cause: orgAuditCauseFromCaller(ctx.callerContext),
		}),
	)
	return { enablement: toEnablementOutput(enablement) }
})

export const enablementDisableCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'enablementDisable',
		contextRuns: 'deny',
		orgPermission: 'org:read',
		description:
			'Turn one enablement off for good; it stops on the next event. Its enabler or an org Owner may turn it off. A webhook turned off this way answers 404; turning it back on requires a person to Approve its URL again.',
		keywords: ['disable', 'enablement', 'turn off', 'stop', 'trigger'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: enablementDisableInputSchema,
		outputSchema: z.object({ enablement: enablementSchema }),
		handler: (args, ctx) => runEdge(enablementDisableEffect(args, ctx)),
	},
)
