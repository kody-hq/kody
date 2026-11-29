// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminPackageCodemodStepInputSchema,
	packageCodemodPagingHint,
	packageCodemodStepResultSchema,
	runFleetPackageCodemodStep,
} from '#mcp/capabilities/packages/package-codemod-shared.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminPackageCodemodScanCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPackageCodemodScan',
		contextRuns: 'deny',
		description: `Fleet-scan saved packages for matches of a registered package codemod (detect only; no writes). Optional filters canary by userIds or packageIds, or keep the run to the credential-need enforcement scope. ${packageCodemodPagingHint}`,
		keywords: [
			'admin',
			'package',
			'codemod',
			'scan',
			'detect',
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
						'adminPackageCodemodScan',
						Effect.gen(function* () {
							return yield* legacy('runFleetPackageCodemodStep', () =>
								runFleetPackageCodemodStep(ctx, {
									codemodId: args.codemodId,
									mode: 'scan',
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
