// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { updateAppStarter } from '#worker/app-starters/service.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import {
	appStarterNoteSchema,
	appStarterRankSchema,
	appStartersOutputSchema,
} from './app-starter-shared.ts'

export const adminAppStarterUpdateCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		name: 'adminAppStarterUpdate',
		contextRuns: 'deny',
		description:
			'Rank, enable, disable, or change the note of an app starter on the recommended list. Admin-only.',
		keywords: ['admin', 'app starter', 'starter', 'rank', 'enable', 'disable'],
		inputSchema: z.object({
			package_id: z
				.string()
				.min(1)
				.describe('Starter package id from adminAppStarterList.'),
			rank: appStarterRankSchema,
			enabled: z.boolean().optional(),
			note: appStarterNoteSchema,
		}),
		outputSchema: appStartersOutputSchema,
		handler(args, ctx: CapabilityContext) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminAppStarterUpdate',
					Effect.gen(function* () {
						return {
							starters: yield* legacy('updateAppStarter', () =>
								updateAppStarter({
									env: ctx.env,
									packageId: args.package_id,
									rank: args.rank,
									enabled: args.enabled,
									note: args.note,
								}),
							),
						}
					}),
					{ successReason: () => `package_id=${args.package_id}` },
				),
			)
		},
	},
)
