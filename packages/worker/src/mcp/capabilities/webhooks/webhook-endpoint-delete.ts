import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { deleteOrphanedWebhookEndpointForUser } from '#worker/webhooks/service.ts'
import { requirePackageRef, webhookPackageRefSchema } from './shared.ts'

export const webhookEndpointDeleteCapability = defineDomainCapability(
	capabilityDomainNames.webhooks,
	{
		name: 'webhookEndpointDelete',
		contextRuns: 'deny',
		orgPermission: 'package:write',
		description:
			'Remove a minted webhook URL whose webhook name the package no longer declares (an orphaned endpoint from webhookList orphaned_endpoints). The URL stops resolving and any enablement for it is turned off. A URL for a webhook the package still declares is refused: turn that off with enablementDisable, or rotate it.',
		keywords: [
			'webhook',
			'delete',
			'remove',
			'orphaned',
			'endpoint',
			'cleanup',
		],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z
			.object({
				...webhookPackageRefSchema,
				endpointId: z
					.string()
					.min(1)
					.describe('endpoint_id from webhookList orphaned_endpoints.'),
			})
			.superRefine((input, ctx) => {
				try {
					requirePackageRef(input)
				} catch (error) {
					ctx.addIssue({
						code: 'custom',
						path: ['packageId'],
						message:
							error instanceof Error ? error.message : 'Invalid package ref.',
					})
				}
			}),
		outputSchema: z.object({
			deleted: z.literal(true),
			package_kody_id: z.string(),
			name: z.string(),
			endpoint_id: z.string(),
		}),
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const audit = (
				result: 'success' | 'failure',
				packageRef: string,
				reason?: string,
			) =>
				logAuditEvent({
					db: auditDatabaseFromEnv(ctx.env),
					category: 'account',
					action: 'webhook_endpoint_delete',
					result,
					email: user.email,
					reason: [
						`package=${packageRef}`,
						`endpoint=${args.endpointId}`,
						...(reason ? [reason] : []),
					].join(' '),
				})
			try {
				const removed = await deleteOrphanedWebhookEndpointForUser({
					env: ctx.env,
					request: requireMcpRequest(ctx.callerContext),
					baseUrl: ctx.callerContext.baseUrl,
					userId: ownerIdFromCaller(ctx.callerContext),
					packageId: args.packageId,
					kodyId: args.kodyId,
					endpointId: args.endpointId,
				})
				await audit('success', removed.packageKodyId, `webhook=${removed.name}`)
				return {
					deleted: true as const,
					package_kody_id: removed.packageKodyId,
					name: removed.name,
					endpoint_id: removed.endpointId,
				}
			} catch (error) {
				await audit(
					'failure',
					args.kodyId ?? args.packageId ?? '',
					error instanceof Error ? error.message : undefined,
				)
				throw error
			}
		},
	},
)
