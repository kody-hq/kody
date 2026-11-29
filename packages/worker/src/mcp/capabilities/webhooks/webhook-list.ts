import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { listWebhooksForUser } from '#worker/webhooks/service.ts'
import {
	packageIdLookupDescription,
	packageKodyIdOptionalCamelInput,
} from '#worker/package-registry/package-name.ts'
import {
	listedWebhookSchema,
	orphanedWebhookEndpointSchema,
	toListedWebhookCapability,
	toOrphanedWebhookEndpointCapability,
} from './shared.ts'

export const webhookListCapability = defineDomainCapability(
	capabilityDomainNames.webhooks,
	{
		name: 'webhookList',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			"List package.json#kody.webhooks declarations across the signed-in user's saved packages, joined with minted handles and approval state. Declaring a webhook does not open ingress until webhookUrlMint is called; open approval_url and click Approve to turn it on, or use enablementDisable to turn it off. orphaned_endpoints lists minted URLs whose webhook name the package no longer declares; remove one with webhookEndpointDelete. URL secrets and credential URLs are never returned.",
		keywords: [
			'webhook',
			'list',
			'package.json#kody.webhooks',
			'inbound',
			'manifest',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			packageId: z
				.string()
				.min(1)
				.optional()
				.describe(packageIdLookupDescription),
			kodyId: packageKodyIdOptionalCamelInput(),
		}),
		outputSchema: z.object({
			webhooks: z.array(listedWebhookSchema),
			orphaned_endpoints: z
				.array(orphanedWebhookEndpointSchema)
				.describe(
					'Minted URLs whose webhook name the package no longer declares. They cannot run. Remove one with webhookEndpointDelete.',
				),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				requireMcpUser(ctx.callerContext)
				const { webhooks, orphanedEndpoints } = yield* legacy(
					'listWebhooksForUser',
					() =>
						listWebhooksForUser({
							env: ctx.env,
							request: requireMcpRequest(ctx.callerContext),
							baseUrl: ctx.callerContext.baseUrl,
							userId: ownerIdFromCaller(ctx.callerContext),
							packageId: args.packageId,
							kodyId: args.kodyId,
						}),
				)
				return {
					webhooks: webhooks.map(toListedWebhookCapability),
					orphaned_endpoints: orphanedEndpoints.map(
						toOrphanedWebhookEndpointCapability,
					),
				}
			})
		},
	},
)
