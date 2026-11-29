// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emptyCapabilityInputSchema,
	type CapabilityContext,
} from '#mcp/capabilities/types.ts'
import { missingSuccessMetricNotice } from '#universal/feature-flags/registry.ts'
import { listFeatureFlagsForAdmin } from '#worker/feature-flags/service.ts'
import { attachFeatureFlagMetricReadouts } from '#worker/feature-flags/success-metric-readout.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import { adminFeatureFlagSchema } from './feature-flag-shared.ts'

const outputSchema = z.object({
	flags: z.array(
		adminFeatureFlagSchema.extend({
			successMetricNotice: z.string().optional(),
		}),
	),
})

export const adminFeatureFlagListCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminFeatureFlagList',
		contextRuns: 'deny',
		description:
			"List feature flags for admin review, including registry metadata, global state, per-user overrides, and each flag's declared success metric with its on/off cohort readout (exposures joined with usage events, current month to date). Registry flags without a success metric carry a successMetricNotice strongly recommending one. Admin-only; never returns user content.",
		keywords: [
			'admin',
			'feature flags',
			'flags',
			'rollout',
			'overrides',
			'toggles',
			'success metric',
			'metrics',
			'readout',
			'experiment',
		],
		inputSchema: emptyCapabilityInputSchema,
		outputSchema,
		handler(_args, ctx: CapabilityContext) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminFeatureFlagList',
					Effect.gen(function* () {
						const flags = yield* legacy('listFeatureFlagsForAdmin', () =>
							listFeatureFlagsForAdmin(ctx.env.APP_DB),
						)
						yield* legacy('attachFeatureFlagMetricReadouts', () =>
							attachFeatureFlagMetricReadouts(ctx.env, flags),
						)
						return {
							flags: flags.map((flag) => ({
								...flag,
								...(flag.stale || flag.successMetric
									? {}
									: { successMetricNotice: missingSuccessMetricNotice }),
							})),
						}
					}),
				),
			)
		},
	},
)
