import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emailOwnerOrgId,
	requireVerifiedEmailAccountUser,
} from './require-verified-user.ts'
import { sendOutboundEmail } from '#worker/email/outbound.ts'
import {
	emailMessageSummarySchema,
	emailOutboundAttachmentsInputSchema,
	toMessageSummary,
	toOutboundEmailAttachments,
} from './shared.ts'

const emailSendInputSchema = z
	.object({
		to: z
			.union([z.string().min(1), z.array(z.string().min(1)).min(1)])
			.optional(),
		subject: z.string().min(1),
		text: z.string().min(1).optional(),
		html: z.string().min(1).optional(),
		from: z.string().min(1).optional(),
		reply_to: z.string().min(1).optional(),
		attachments: emailOutboundAttachmentsInputSchema,
	})
	.refine((value) => value.text || value.html, {
		message: 'Email text or HTML body is required.',
		path: ['text'],
	})

export const emailSendCapability = defineDomainCapability(
	capabilityDomainNames.email,
	{
		name: 'emailSend',
		contextRuns: 'allow',
		orgPermission: 'email:send',
		description:
			'Send from your platform address to verified destinations only. Omit to for the default; one missing/unverified recipient rejects the send. from may be your plus alias ({username}+{tag}@<platform domain>; letters, digits, ".", "_", "-"); other From addresses are refused. An alias sets Reply-To unless reply_to is given. With base64 attachments the whole message must fit email_message_bytes. Use emailReply for stored inbound mail.',
		keywords: [
			'email',
			'send',
			'mail',
			'outbound',
			'notify',
			'attachment',
			'alias',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: emailSendInputSchema,
		outputSchema: z.object({
			message: emailMessageSummarySchema,
			provider_message_id: z.string().nullable(),
			status: z.string(),
			error: z.string().nullable(),
		}),
		async handler(args, ctx) {
			const user = await requireVerifiedEmailAccountUser(ctx)
			const result = await sendOutboundEmail({
				env: ctx.env,
				userId: emailOwnerOrgId(ctx, user),
				actorPersonId: user.userId,
				request: ctx.callerContext.request,
				accountEmail: user.email,
				recipientPolicy: 'self',
				to: args.to ?? null,
				subject: args.subject,
				text: args.text ?? null,
				html: args.html ?? null,
				from: args.from ?? null,
				replyTo: args.reply_to ?? null,
				attachments: toOutboundEmailAttachments(args.attachments),
			})
			return {
				message: toMessageSummary(result.message),
				provider_message_id: result.providerMessageId,
				status: result.status,
				error: result.error,
			}
		},
	},
)
