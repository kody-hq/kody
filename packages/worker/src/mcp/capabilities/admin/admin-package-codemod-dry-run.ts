// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminPackageCodemodStepInputSchema,
	packageCodemodHeavyPagingHint,
	packageCodemodStepResultSchema,
	runFleetPackageCodemodStep,
} from '#mcp/capabilities/packages/package-codemod-shared.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminPackageCodemodDryRunCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPackageCodemodDryRun',
		contextRuns: 'deny',
		description: `Fleet dry-run a registered package codemod: transform in memory and run publish checks without writing. Optional filters canary by userIds or packageIds. ${packageCodemodHeavyPagingHint}`,
		keywords: [
			'admin',
			'package',
			'codemod',
			'dry-run',
			'preview',
			'fleet',
			'migration',
			'package codemod',
		],
		tags: ['codemod'],
		inputSchema: adminPackageCodemodStepInputSchema,
		outputSchema: packageCodemodStepResultSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminPackageCodemodDryRun',
						Effect.gen(function* () {
							return yield* legacy('runFleetPackageCodemodStep', () =>
								runFleetPackageCodemodStep(ctx, {
									codemodId: args.codemodId,
									mode: 'dry-run',
									packageIds: args.packageIds,
									filters: args.filters,
									runId: args.runId,
									cursor: args.cursor,
									limit: args.limit,
								}),
							)
						}),
						{
							successReason: (result) =>
								`codemod=${result.codemodId};run=${result.runId}`,
						},
					)
				}),
			)
		},
	},
)
