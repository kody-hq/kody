import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { authorizeEmailMessageInbox } from '#worker/email/authorize-email-message.ts'
import {
	getOwnerEmailMessageById,
	listOwnerEmailAttachmentsForMessage,
} from '#worker/email/owner-email-reader.ts'
import {
	emailOwnerOrgId,
	requireVerifiedEmailAccountUser,
} from './require-verified-user.ts'
import { emailMessageDetailSchema, toMessageDetail } from './shared.ts'

export const emailMessageGetCapability = defineDomainCapability(
	capabilityDomainNames.email,
	{
		name: 'emailMessageGet',
		contextRuns: 'allow',
		orgPermission: 'email:read',
		description:
			'Get one stored email message, including parsed bodies, headers, attachment metadata, and processing state.',
		keywords: ['email', 'message', 'get', 'headers', 'attachments'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			message_id: z.string().min(1),
		}),
		outputSchema: emailMessageDetailSchema,
		handler(args, ctx) {
			return Effect.gen(function* () {
				const user = yield* requireVerifiedEmailAccountUser(ctx)
				const message = yield* legacy('getOwnerEmailMessageById', () =>
					getOwnerEmailMessageById({
						env: ctx.env,
						ownerId: emailOwnerOrgId(ctx, user),
						messageId: args.message_id,
					}),
				)
				if (!message) {
					return yield* Effect.fail(
						new McpCallerError(`Email message not found: ${args.message_id}`),
					)
				}
				yield* legacy('authorizeEmailMessageInbox', () =>
					authorizeEmailMessageInbox({
						env: ctx.env,
						request: ctx.callerContext.request,
						ownerId: emailOwnerOrgId(ctx, user),
						message,
						permission: 'email:read',
					}),
				)
				const attachments = yield* legacy(
					'listOwnerEmailAttachmentsForMessage',
					() =>
						listOwnerEmailAttachmentsForMessage({
							env: ctx.env,
							ownerId: emailOwnerOrgId(ctx, user),
							messageId: message.id,
						}),
				)
				return toMessageDetail(message, attachments)
			})
		},
	},
)
