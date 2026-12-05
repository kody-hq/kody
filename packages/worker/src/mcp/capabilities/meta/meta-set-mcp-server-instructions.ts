import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { maxUserMcpServerInstructionsChars } from '#mcp/mcp-user-server-instruction-limits.ts'
import { describeUserMcpServerInstructionOverlay } from '#mcp/mcp-server-instruction-overlay.ts'
import {
	getMcpUserServerInstructions,
	saveMcpUserServerInstructions,
} from '#mcp/user-server-instructions-repo.ts'
import { requireMcpUser } from './require-user.ts'

const outputSchema = z.object({
	ok: z.literal(true),
	max_length: z.number().int().positive(),
	/** Effective stored text after trim (null if cleared). */
	instructions: z.string().nullable(),
	assembled_chars: z.number().int().nonnegative(),
	warning: z.string().nullable(),
})

export const metaSetMcpServerInstructionsCapability = defineDomainCapability(
	capabilityDomainNames.meta,
	{
		name: 'metaSetMcpServerInstructions',
		contextRuns: 'allow',
		orgPermission: 'org:write',
		description:
			'Set the signed-in user\'s MCP instruction overlay, or clear with an empty string. It applies to new connections; reconnect clients that cache instructions. Use it only for always-on session policy, not package docs or inventories; use memories for durable facts/preferences. See search({ entity: "guide:agent_guidance" }) or /docs/agent-guidance. Returns assembled_chars and any truncation warning.',
		keywords: [
			'instructions',
			'server',
			'overlay',
			'preferences',
			'memory',
			'mcp',
			'prompt',
			'agent guidance',
			'progressive disclosure',
		],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			instructions: z
				.string()
				.max(
					maxUserMcpServerInstructionsChars,
					`instructions must be at most ${maxUserMcpServerInstructionsChars} characters`,
				)
				.describe(
					'Full replacement text for the user overlay, or empty string to remove it.',
				),
		}),
		outputSchema,
		async handler(args, ctx: CapabilityContext) {
			const user = requireMcpUser(ctx.callerContext)
			await saveMcpUserServerInstructions(
				ctx.env.APP_DB,
				user.userId,
				args.instructions,
			)
			const stored = await getMcpUserServerInstructions(
				ctx.env.APP_DB,
				user.userId,
			)
			const assembly = describeUserMcpServerInstructionOverlay({
				overlay: stored,
			})
			return {
				ok: true as const,
				max_length: maxUserMcpServerInstructionsChars,
				instructions: stored,
				assembled_chars: assembly.assembled_chars,
				warning: assembly.warning,
			}
		},
	},
)
