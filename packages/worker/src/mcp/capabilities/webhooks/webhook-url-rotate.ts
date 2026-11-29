import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { rotateWebhookUrlForUser } from '#worker/webhooks/service.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	mintedWebhookHandleSchema,
	packageRefError,
	toMintedWebhookCapability,
	webhookPackageRefSchema,
} from './shared.ts'

export const webhookUrlRotateCapability = defineDomainCapability(
	capabilityDomainNames.webhooks,
	{
		name: 'webhookUrlRotate',
		contextRuns: 'deny',
		orgPermission: 'package:write',
		description:
			'Rotate the URL secret for a minted package webhook and return a new opaque handle without changing its on/off state. The previous URL stays active for 24 hours, or until the first accepted delivery arrives on the new URL. Register the new URL with webhookUrlApply — the credential is never returned.',
		keywords: ['webhook', 'rotate', 'secret', 'handle', 'url'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z
			.object({
				...webhookPackageRefSchema,
				webhookName: z.string().min(1),
				endpointId: z
					.string()
					.min(1)
					.optional()
					.describe(
						'Minted endpoint to rotate. Required when several URLs share the webhook name.',
					),
			})
			.superRefine((input, ctx) => {
				const message = packageRefError(input)
				if (message) {
					ctx.addIssue({
						code: 'custom',
						path: ['packageId'],
						message,
					})
				}
			}),
		outputSchema: z.object({
			webhook: mintedWebhookHandleSchema,
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const user = requireMcpUser(ctx.callerContext)
				const rotated = yield* legacy('rotateWebhookUrlForUser', () =>
					rotateWebhookUrlForUser({
						env: ctx.env,
						request: requireMcpRequest(ctx.callerContext),
						userId: ownerIdFromCaller(ctx.callerContext),
						email: user.email,
						username: user.username,
						packageId: args.packageId,
						kodyId: args.kodyId,
						webhookName: args.webhookName,
						endpointId: args.endpointId,
						requestUrl: ctx.callerContext.baseUrl,
					}),
				)
				return { webhook: toMintedWebhookCapability(rotated) }
			})
		},
	},
)
