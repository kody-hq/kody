import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { resetFailedPackageInvocationRecords } from '#worker/run-records/service.ts'
import { buildWebhookDeliveryIdempotencyKey } from '#worker/webhooks/crypto.ts'
import { getWebhookEndpointByIdForUser } from '#worker/webhooks/repo.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const inputSchema = z.object({
	owner_id: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.describe('Org id that owns the webhook endpoint.'),
	endpoint_id: z.string().min(1).max(200),
	delivery_ids: z
		.array(z.string().min(1).max(200))
		.min(1)
		.max(100)
		.describe(
			'Provider delivery ids (the header named by the webhook replay.deliveryIdHeader).',
		),
	apply: z
		.boolean()
		.default(false)
		.describe('false lists the saved records; true deletes the failed ones.'),
})

const recordSchema = z.object({
	delivery_id: z.string(),
	invocation_id: z.string(),
	status: z.string(),
	export_name: z.string(),
	created_at: z.string(),
	deleted: z.boolean(),
})

const outputSchema = z.object({
	endpoint_id: z.string(),
	applied: z.boolean(),
	records: z.array(recordSchema),
	unmatched_delivery_ids: z.array(z.string()),
	deleted_count: z.number().int().nonnegative(),
})

export const adminWebhookDeliveryLedgerResetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		destructive: true,
		name: 'adminWebhookDeliveryLedgerReset',
		contextRuns: 'deny',
		description:
			'List, then optionally delete, the saved failed package-invocation results for provider delivery ids on one webhook endpoint. A provider redelivery reuses the delivery id, so Kody replays a saved failure instead of running the export again; deleting it lets the redelivery run. Only failed records are deleted; others are reported. Defaults to a dry run. Admin-only and audit-logged.',
		keywords: [
			'admin',
			'webhook',
			'redelivery',
			'replay',
			'idempotency',
			'ledger',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			await resolveActingAdminPerson(ctx)
			return auditAdminCapabilityInvocation(
				ctx,
				'adminWebhookDeliveryLedgerReset',
				async () => {
					const endpoint = await getWebhookEndpointByIdForUser({
						db: ctx.env.APP_DB,
						userId: args.owner_id,
						endpointId: args.endpoint_id,
					})
					if (!endpoint) {
						throw new McpCallerError(
							`Webhook endpoint not found: owner_id=${args.owner_id};endpoint_id=${args.endpoint_id}.`,
						)
					}
					const deliveryIds = [...new Set(args.delivery_ids)]
					const deliveryIdByKey = new Map<string, string>()
					for (const deliveryId of deliveryIds) {
						const key = await buildWebhookDeliveryIdempotencyKey({
							userId: endpoint.userId,
							packageId: endpoint.packageId,
							webhookName: endpoint.webhookName,
							deliveryId,
						})
						deliveryIdByKey.set(key, deliveryId)
					}
					const reset = await resetFailedPackageInvocationRecords({
						env: ctx.env,
						userId: endpoint.userId,
						tokenId: `internal:webhook:${endpoint.id}`,
						packageId: endpoint.packageId,
						idempotencyKeyPrefixes: [...deliveryIdByKey.keys()],
						apply: args.apply,
					})
					const deleted = new Set(reset.deletedIds)
					const records = reset.records.map((record) => ({
						delivery_id:
							deliveryIdByKey.get(record.idempotencyKey.split(':')[0] ?? '') ??
							'',
						invocation_id: record.id,
						status: record.status,
						export_name: record.exportName,
						created_at: record.createdAt,
						deleted: deleted.has(record.id),
					}))
					const matched = new Set(records.map((record) => record.delivery_id))
					return {
						endpoint_id: endpoint.id,
						applied: args.apply,
						records,
						unmatched_delivery_ids: deliveryIds.filter(
							(deliveryId) => !matched.has(deliveryId),
						),
						deleted_count: deleted.size,
					}
				},
				{
					successReason: (result) =>
						`endpoint_id=${result.endpoint_id};applied=${result.applied};records=${result.records.length};deleted=${result.deleted_count}`,
				},
			)
		},
	},
)
