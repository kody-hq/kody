// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminPackageCodemodRevertInputSchema,
	packageCodemodHeavyPagingHint,
	packageCodemodStepResultSchema,
	runFleetPackageCodemodStep,
} from '#mcp/capabilities/packages/package-codemod-shared.ts'
import { getPackageCodemodRunById } from '#worker/package-codemods/ledger.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminPackageCodemodRevertCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminPackageCodemodRevert',
		contextRuns: 'deny',
		description: `Fleet-revert a prior adminPackageCodemodApply (or other apply) run by republishing stored pre-codemod snapshots. ${packageCodemodHeavyPagingHint}`,
		keywords: [
			'admin',
			'package',
			'codemod',
			'revert',
			'undo',
			'fleet',
			'migration',
			'package codemod',
		],
		tags: ['codemod'],
		inputSchema: adminPackageCodemodRevertInputSchema,
		outputSchema: packageCodemodStepResultSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminPackageCodemodRevert',
						Effect.gen(function* () {
							const priorRun = yield* legacy('getPackageCodemodRunById', () =>
								getPackageCodemodRunById(ctx.env.APP_DB, args.revertOfRunId),
							)
							if (!priorRun) {
								return yield* Effect.fail(
									new McpCallerError(
										`Package codemod run "${args.revertOfRunId}" was not found.`,
									),
								)
							}
							return yield* legacy('runFleetPackageCodemodStep', () =>
								runFleetPackageCodemodStep(ctx, {
									codemodId: priorRun.codemodId,
									mode: 'revert',
									filters: args.filters,
									runId: args.runId,
									cursor: args.cursor,
									limit: args.limit,
									revertOfRunId: args.revertOfRunId,
								}),
							)
						}),
						{
							successReason: (result) =>
								`codemod=${result.codemodId};run=${result.runId};revert_of=${args.revertOfRunId}`,
						},
					)
				}),
			)
		},
	},
)
