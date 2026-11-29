// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import {
	buildProviderMarkLogoPath,
	PlatformProviderMarkValidationError,
	setPlatformProviderMarkLogo,
	upsertPlatformProviderMark,
	type PlatformProviderMark,
} from '#worker/integrations/provider-marks.ts'

export const platformProviderMarkPublicSchema = z.object({
	slug: z.string().min(1),
	label: z.string().min(1),
	aliases: z.array(z.string()),
	logoPath: z.string().nullable(),
	createdAt: z.string().min(1),
	updatedAt: z.string().min(1),
})

export function toPlatformProviderMarkPublic(mark: PlatformProviderMark) {
	return {
		slug: mark.slug,
		label: mark.label,
		aliases: mark.aliases,
		logoPath: buildProviderMarkLogoPath(mark),
		createdAt: mark.createdAt,
		updatedAt: mark.updatedAt,
	}
}

const inputSchema = z
	.object({
		slug: z
			.string()
			.min(1)
			.describe(
				'Stable mark id (for example "google"). Family keys like google-youtube match this slug.',
			),
		label: z.string().min(1).optional(),
		aliases: z
			.array(z.string())
			.optional()
			.describe(
				'Extra provider keys and authorize hosts that should use this mark (accounts.google.com, twitter).',
			),
		logoBase64: z
			.string()
			.nullable()
			.optional()
			.describe(
				'Base64-encoded mark (SVG, PNG, JPEG, or WebP). Kody fits the image to 256px WebP before storage. Omit to keep the current mark, pass null to remove it.',
			),
	})
	.strict()

const outputSchema = z.object({
	mark: platformProviderMarkPublicSchema,
})

export const adminPlatformProviderMarkSaveCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminPlatformProviderMarkSave',
		contextRuns: 'deny',
		description:
			'Create or update an operator-owned provider brand mark used after an explicit upload and before auto-favicon on saved integrations and MCP servers. Admin-only.',
		keywords: [
			'admin',
			'platform',
			'provider',
			'mark',
			'logo',
			'icon',
			'favicon',
			'integration',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminPlatformProviderMarkSave',
					Effect.gen(function* () {
						return yield* Effect.gen(function* () {
							const slug = canonicalIntegrationName(args.slug)
							let logoBytes: Uint8Array | null | undefined
							const logoBase64 = args.logoBase64
							if (logoBase64 !== undefined) {
								if (!ctx.env.COMMUNITY_ASSETS || !ctx.env.IMAGES) {
									return yield* Effect.fail(
										new McpCallerError('Logo storage is not configured.'),
									)
								}
								if (logoBase64 === null) {
									logoBytes = null
								} else {
									yield* Effect.sync(() => {
										logoBytes = base64ToBytes(logoBase64)
									}).pipe(
										catchThrown((error) =>
											Effect.gen(function* () {
												return yield* Effect.fail(
													new McpCallerError('Logo file is not valid base64.', {
														cause: error,
													}),
												)
											}),
										),
									)
								}
							}
							let mark = yield* legacy('upsertPlatformProviderMark', () =>
								upsertPlatformProviderMark({
									db: ctx.env.APP_DB,
									slug: args.slug,
									label: args.label,
									aliases: args.aliases,
								}),
							)
							const sourceBytes = logoBytes
							if (sourceBytes !== undefined) {
								mark = yield* legacy('setPlatformProviderMarkLogo', () =>
									setPlatformProviderMarkLogo({
										db: ctx.env.APP_DB,
										env: ctx.env,
										slug: mark.slug || slug,
										sourceBytes,
									}),
								)
							}
							return { mark: toPlatformProviderMarkPublic(mark) }
						}).pipe(
							catchThrown((error) =>
								Effect.gen(function* () {
									if (error instanceof PlatformProviderMarkValidationError) {
										return yield* Effect.fail(
											new McpCallerError(error.message, { cause: error }),
										)
									}
									return yield* Effect.fail(error)
								}),
							),
						)
					}),
					{
						successReason: ({ mark }) => `platform_provider_mark=${mark.slug}`,
					},
				),
			)
		},
	},
)
