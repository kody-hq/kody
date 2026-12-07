import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { orgTransferWorkflows } from '#worker/package-transfer/apply-workflow.ts'
import { adminCapabilityAccess } from './admin-shared.ts'

const findingSchema = z.object({
	code: z.string(),
	message: z.string(),
	table: z.string().optional(),
	subject: z.string().nullable().optional(),
})

export const adminOrgTransferApplyStatusCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminOrgTransferApplyStatus',
		contextRuns: 'deny',
		description:
			'Admin-only: status of an adminCredentialTransfer apply workflow (workflow.instance_id from apply). status is queued, running, waiting, complete, errored or terminated. When complete, result.outcome is applied or refused (refusals carry the same codes and next steps as a dry run). errored means a step failed after its bounded retries; nothing re-runs on its own, and nothing moved unless result says applied.',
		keywords: ['admin', 'credential', 'transfer', 'workflow', 'status'],
		inputSchema: z.object({
			instanceId: z
				.string()
				.regex(/^org-transfer-[0-9a-f-]{36}$/)
				.describe('workflow.instance_id from adminCredentialTransfer apply.'),
		}),
		outputSchema: z.object({
			instance_id: z.string(),
			status: z.string(),
			result: z
				.object({
					outcome: z.enum(['refused', 'failed', 'applied']),
					applied: z.boolean(),
					fingerprint: z.string(),
					refusals: z.array(findingSchema),
					failure: z
						.object({ failed_step: z.string(), message: z.string() })
						.nullable(),
					backup_key: z.string().nullable(),
					parked_releases: z
						.array(z.object({ source_id: z.string(), reason: z.string() }))
						.optional(),
					scan: z.object({
						pages: z.number().int().nonnegative(),
						scanned: z.number().int().nonnegative(),
						// Absent on instances that finished before it was reported.
						cached: z.number().int().nonnegative().optional(),
						rechecked: z.number().int().nonnegative(),
					}),
				})
				.nullable(),
			error: z.string().nullable(),
		}),
		async handler(args, ctx) {
			let instance
			try {
				instance = await orgTransferWorkflows(ctx.env).get(args.instanceId)
			} catch {
				throw new McpCallerError(
					`No org transfer workflow instance ${args.instanceId} (completed instances are kept 7 days).`,
				)
			}
			const status = await instance.status()
			return {
				instance_id: args.instanceId,
				status: status.status,
				result:
					status.output && typeof status.output === 'object'
						? (status.output as never)
						: null,
				error: status.error
					? `${status.error.name}: ${status.error.message}`
					: null,
			}
		},
	},
)
