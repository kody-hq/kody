// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	deletePlatformProviderMark,
	deletePlatformProviderMarkLogoAsset,
	getPlatformProviderMarkBySlug,
} from '#worker/integrations/provider-marks.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const inputSchema = z
	.object({
		slug: z.string().min(1).describe('Provider mark slug to delete.'),
	})
	.strict()

const outputSchema = z.object({
	deleted: z.boolean(),
})

export const adminPlatformProviderMarkDeleteCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPlatformProviderMarkDelete',
		contextRuns: 'deny',
		description:
			'Delete an operator-owned provider brand mark and its stored logo. Admin-only.',
		keywords: [
			'admin',
			'platform',
			'provider',
			'mark',
			'logo',
			'icon',
			'integration',
			'delete',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminPlatformProviderMarkDelete',
					Effect.gen(function* () {
						const existing = yield* legacy(
							'getPlatformProviderMarkBySlug',
							() =>
								getPlatformProviderMarkBySlug({
									db: ctx.env.APP_DB,
									slug: args.slug,
								}),
						)
						if (existing?.logoKey && !ctx.env.COMMUNITY_ASSETS) {
							return yield* Effect.fail(
								new McpCallerError('Logo storage is not configured.'),
							)
						}
						const deleted = yield* legacy('deletePlatformProviderMark', () =>
							deletePlatformProviderMark({
								db: ctx.env.APP_DB,
								slug: args.slug,
							}),
						)
						if (deleted && ctx.env.COMMUNITY_ASSETS) {
							yield* legacy('deletePlatformProviderMarkLogoAsset', () =>
								deletePlatformProviderMarkLogoAsset({
									env: { COMMUNITY_ASSETS: ctx.env.COMMUNITY_ASSETS },
									logoKey: existing?.logoKey ?? null,
								}),
							)
						}
						return { deleted }
					}),
					{
						successReason: () => `platform_provider_mark=${args.slug.trim()}`,
					},
				),
			)
		},
	},
)
