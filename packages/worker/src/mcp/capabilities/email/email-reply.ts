import { McpCallerError } from '#worker/errors/caller-error.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emailOwnerOrgId,
	requireVerifiedEmailAccountUser,
} from './require-verified-user.ts'
import { authorizeEmailMessageInbox } from '#worker/email/authorize-email-message.ts'
import { sendOutboundEmail } from '#worker/email/outbound.ts'
import { mailboxRpc } from '#worker/email/mailbox-client.ts'
import { mailboxMessageToEmailMessageRecord } from '#worker/email/mailbox-record-mappers.ts'
import {
	emailMessageSummarySchema,
	emailOutboundAttachmentsInputSchema,
	stringArray,
	toMessageSummary,
	toOutboundEmailAttachments,
} from './shared.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const recipientsNotAccepted = z
	.unknown()
	.optional()
	.describe(
		'Not accepted. Recipients come only from the stored message; use reply_all and drop_recipients.',
	)

const emailReplyOutputSchema = emailMessageSummarySchema.extend({
	cc_addresses: z.array(z.string()),
})

export const emailReplyCapability = defineDomainCapability(
	capabilityDomainNames.email,
	{
		name: 'emailReply',
		contextRuns: 'allow',
		orgPermission: 'email:send',
		description:
			'Reply to stored inbound mail with thread headers and optional base64 attachments. From is the addressed platform mailbox/plus alias (alias also sets Reply-To), else your base platform address. Pass from only to pick another alias of your own. Default recipient: stored Reply-To, else From. reply_all: true adds stored To and Cc minus this inbox; only a thread where a verified inbox-owner destination sent to this inbox in To/Cc qualifies, including later participant replies. Otherwise reply_all_not_allowed. drop_recipients can remove, never add; to, cc and bcc inputs are refused. Reply-all allows 5 sends per thread per 24h (reply_all_thread_limit). quarantined_inbound_reply refuses before send/quota use. Release with emailMessageClassify (classification "accepted") or Not spam, then retry.',
		keywords: [
			'email',
			'reply',
			'thread',
			'message',
			'attachment',
			'quarantine',
			'alias',
			'plus',
			'reply-all',
			'cc',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z
			.object({
				message_id: z.string().min(1),
				from: z.string().min(1).optional(),
				text: z.string().min(1).optional(),
				html: z.string().min(1).optional(),
				attachments: emailOutboundAttachmentsInputSchema,
				reply_all: z
					.boolean()
					.optional()
					.describe(
						'Reply to everyone on the stored message (Reply-To or From, To, Cc), minus this inbox. Only on threads the inbox owner put the inbox on.',
					),
				drop_recipients: z
					.array(z.string().min(1))
					.max(100)
					.optional()
					.describe(
						'With reply_all, addresses to leave off. Each must already be a recipient of the stored message.',
					),
				to: recipientsNotAccepted,
				cc: recipientsNotAccepted,
				bcc: recipientsNotAccepted,
			})
			.refine((value) => value.text !== undefined || value.html !== undefined, {
				message: 'Email text or HTML body is required.',
				path: ['text'],
			})
			.superRefine((value, ctx) => {
				for (const key of ['to', 'cc', 'bcc'] as const) {
					if (value[key] !== undefined) {
						ctx.addIssue({
							code: 'custom',
							path: [key],
							message: `emailReply does not accept ${key}: recipients come only from the stored message, and Bcc is never used. Use reply_all to include its To and Cc, and drop_recipients to leave addresses off.`,
						})
					}
				}
				if (value.drop_recipients !== undefined && value.reply_all !== true) {
					ctx.addIssue({
						code: 'custom',
						path: ['drop_recipients'],
						message: 'drop_recipients only applies with reply_all: true.',
					})
				}
			}),
		outputSchema: emailReplyOutputSchema,
		async handler(args, ctx) {
			const user = await requireVerifiedEmailAccountUser(ctx)
			const originalRecord = await withDeadline(
				{
					label: 'mailbox.get_message',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					mailboxRpc({
						env: ctx.env,
						userId: emailOwnerOrgId(ctx, user),
					}).getMessage({
						messageId: args.message_id,
					}),
			)
			const original = originalRecord
				? mailboxMessageToEmailMessageRecord(
						originalRecord,
						emailOwnerOrgId(ctx, user),
					)
				: null
			if (!original)
				throw new McpCallerError(`Email message not found: ${args.message_id}`)
			for (const permission of ['email:read', 'email:send'] as const) {
				await authorizeEmailMessageInbox({
					env: ctx.env,
					request: ctx.callerContext.request,
					ownerId: emailOwnerOrgId(ctx, user),
					message: original,
					permission,
				})
			}
			// The recipient is derived from the stored message inside
			// sendOutboundEmail; this capability never chooses it.
			const result = await sendOutboundEmail({
				env: ctx.env,
				userId: emailOwnerOrgId(ctx, user),
				actorPersonId: user.userId,
				request: ctx.callerContext.request,
				accountEmail: user.email,
				recipientPolicy: 'reply',
				replyToMessageId: original.id,
				replyAll: args.reply_all
					? { dropRecipients: args.drop_recipients ?? [] }
					: null,
				from: args.from ?? null,
				subject: original.subject?.toLowerCase().startsWith('re:')
					? original.subject
					: `Re: ${original.subject ?? '(no subject)'}`,
				text: args.text ?? null,
				html: args.html ?? null,
				attachments: toOutboundEmailAttachments(args.attachments),
				inReplyToHeader: original.messageIdHeader ?? null,
				references: Array.from(
					new Set([
						...stringArray(original.references),
						...(original.messageIdHeader ? [original.messageIdHeader] : []),
					]),
				),
				threadId: original.threadId,
				inboxId: original.inboxId,
			})
			if (result.status === 'failed') {
				throw new Error(
					`Email reply delivery failed: ${result.error ?? 'Unknown provider error.'}`,
				)
			}
			return {
				...toMessageSummary(result.message),
				cc_addresses: stringArray(result.message.ccAddresses),
			}
		},
	},
)
