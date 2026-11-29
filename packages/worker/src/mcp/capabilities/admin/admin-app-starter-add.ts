// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { addAppStarter } from '#worker/app-starters/service.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import {
	appStarterNoteSchema,
	appStarterRankSchema,
	appStartersOutputSchema,
} from './app-starter-shared.ts'

export const adminAppStarterAddCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminAppStarterAdd',
		contextRuns: 'deny',
		description:
			'Recommend an existing @kody package to agents as an app starter. Kody checks the published package.json kody.starter manifest, the app entry, and the public listing, and refuses the package with the failed fields named. Never creates packages. Admin-only.',
		keywords: ['admin', 'app starter', 'starter', 'template', 'add'],
		inputSchema: z.object({
			package: z
				.string()
				.min(1)
				.describe('The starter package, as `@kody/package-name`.'),
			rank: appStarterRankSchema,
			enabled: z
				.boolean()
				.optional()
				.describe('Defaults to true. Disabled starters stay on the list.'),
			note: appStarterNoteSchema,
		}),
		outputSchema: appStartersOutputSchema,
		handler(args, ctx: CapabilityContext) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminAppStarterAdd',
					Effect.gen(function* () {
						return {
							starters: yield* legacy('addAppStarter', () =>
								addAppStarter({
									env: ctx.env,
									packageRef: args.package,
									rank: args.rank,
									enabled: args.enabled,
									note: args.note,
								}),
							),
						}
					}),
					{ successReason: () => `package=${args.package}` },
				),
			)
		},
	},
)
