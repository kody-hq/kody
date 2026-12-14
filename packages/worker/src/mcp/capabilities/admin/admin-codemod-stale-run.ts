import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	listStalePackageCodemodRuns,
	recoverStalePackageCodemodRuns,
} from '#worker/package-codemods/ledger.ts'
import {
	adminCapabilityAccess,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const staleRunSchema = z.object({
	runId: z.string(),
	codemodId: z.string(),
	mode: z.string(),
	scopeUserId: z.string().nullable().describe('Null for a fleet run.'),
	filtersJson: z
		.string()
		.describe('Stored run scope filters, including user and package IDs.'),
	revertOfRunId: z.string().nullable().describe('Source run for a revert.'),
	startedAt: z.string(),
	lastHeartbeatAt: z.string(),
	status: z.literal('running'),
	action: z.literal('abandon'),
})

export const adminCodemodStaleRunListCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminCodemodStaleRunList',
		contextRuns: 'deny',
		description:
			'List running package codemod runs whose last heartbeat is more than one hour old. Read-only preview of runs the admin history would abandon, including history repair runs, which can only be abandoned. Page with nextCursor.',
		tags: ['codemod'],
		keywords: ['admin', 'codemod', 'stale', 'heartbeat', 'recovery'],
		inputSchema: z.object({
			cursor: z.string().min(1).optional(),
			limit: z.number().int().min(1).max(50).optional(),
		}),
		outputSchema: z.object({
			runs: z.array(staleRunSchema),
			nextCursor: z.string().nullable(),
		}),
		async handler(args, ctx) {
			const limit = args.limit ?? 20
			const runs = await listStalePackageCodemodRuns(ctx.env.APP_DB, {
				afterId: args.cursor,
				limit: limit + 1,
			})
			const page = runs.slice(0, limit)
			return {
				runs: page.map((run) => ({
					runId: run.id,
					codemodId: run.codemodId,
					mode: run.mode,
					scopeUserId: run.scopeUserId,
					filtersJson: run.filtersJson,
					revertOfRunId: run.revertOfRunId,
					startedAt: run.createdAt,
					lastHeartbeatAt: run.updatedAt,
					status: 'running' as const,
					action: 'abandon' as const,
				})),
				nextCursor: runs.length > limit ? page.at(-1)!.id : null,
			}
		},
	},
)

export const adminCodemodStaleRunRecoverCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminCodemodStaleRunRecover',
		contextRuns: 'deny',
		description:
			'Recover one package codemod run. Abandon requires a running run with a heartbeat more than one hour old. Resume reopens a stale running, abandoned, or failed run with a fresh heartbeat, except for history repair runs, which cannot be resumed by runId. No packages are processed. Continue fleet runs with the matching codemod capability and user-scoped runs with the site-admin codemod operation.',
		tags: ['codemod'],
		keywords: ['admin', 'codemod', 'stale', 'heartbeat', 'abandon', 'resume'],
		inputSchema: z.object({
			runId: z.string().min(1),
			action: z.enum(['abandon', 'resume']),
		}),
		outputSchema: z.object({
			runId: z.string(),
			codemodId: z.string(),
			revertOfRunId: z.string().nullable().describe('Source run for a revert.'),
			status: z.enum(['abandoned', 'running']),
			updatedAt: z.string(),
		}),
		async handler(args, ctx) {
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminCodemodStaleRunRecover',
				async () => {
					const [run] = await recoverStalePackageCodemodRuns(
						ctx.env.APP_DB,
						args,
					)
					if (!run) {
						throw new McpCallerError(
							`Cannot ${args.action} codemod run "${args.runId}": it was not found or is no longer eligible.`,
						)
					}
					return run
				},
				{
					successReason: (run) =>
						`run_id=${run.runId};codemod_id=${run.codemodId};action=${args.action};status=${run.status}`,
				},
			)
		},
	},
)
