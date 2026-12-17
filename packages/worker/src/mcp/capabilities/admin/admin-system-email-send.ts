import { z } from 'zod'
import { redactEmailRecipient } from '#worker/audit-log.ts'
import {
	maxSystemOutboundRecipients,
	replyToSystemEmail,
	sendSystemEmail,
} from '#worker/email/system-outbound.ts'
import { transactionalSystemEmailLocals } from '#worker/email/system-email.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const inputSchema = z
	.object({
		to: z
			.union([
				z.string().min(1),
				z.array(z.string().min(1)).min(1).max(maxSystemOutboundRecipients),
			])
			.optional()
			.describe(
				`Recipient address, or up to ${maxSystemOutboundRecipients} addresses for one message. Required for a new message; omit for a stored-message reply.`,
			),
		subject: z
			.string()
			.min(1)
			.optional()
			.describe('Required for a new message; omit for a stored-message reply.'),
		reply_to_message_id: z
			.string()
			.min(1)
			.optional()
			.describe(
				'Stored inbound system inbox message id. Sets the reply recipient, subject, In-Reply-To, and References from that message.',
			),
		text: z.string().min(1).optional(),
		html: z.string().min(1).optional(),
		from_local: z
			.enum(transactionalSystemEmailLocals)
			.optional()
			.describe(
				'Reserved system sender local part. A reply defaults to the original addressed system sender when available. Otherwise defaults to kody.',
			),
		reply_to: z
			.string()
			.min(1)
			.optional()
			.describe(
				'Optional Reply-To. Mail from kody@ defaults to support@ on the same apex; an explicit value wins. Other system senders do not default.',
			),
		headers: z
			.record(z.string(), z.string())
			.optional()
			.describe(
				'Optional extra MIME headers, for example List-Unsubscribe on campaign previews. Headers with their own field (Reply-To, From, To, Cc, Bcc, Subject) or that Cloudflare generates (Message-ID, Date) are rejected.',
			),
	})
	.refine((value) => value.text || value.html, {
		message: 'Email text or HTML body is required.',
		path: ['text'],
	})
	.superRefine((value, ctx) => {
		for (const key of ['to', 'subject'] as const) {
			if (value.reply_to_message_id && value[key] !== undefined) {
				ctx.addIssue({
					code: 'custom',
					path: [key],
					message: `Omit ${key} when reply_to_message_id is provided.`,
				})
			} else if (!value.reply_to_message_id && value[key] === undefined) {
				ctx.addIssue({
					code: 'custom',
					path: [key],
					message: `${key} is required for a new message.`,
				})
			}
		}
	})

const outputSchema = z.object({
	from: z.string(),
	to: z.array(z.string()),
	provider_message_id: z.string().nullable(),
	message_id: z
		.string()
		.optional()
		.describe('Stored outbound reply id, when replying.'),
})

export const adminSystemEmailSendCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminSystemEmailSend',
		contextRuns: 'deny',
		description:
			'Send operator correspondence from a reserved system sender such as kody@, support@, or team@, or reply in thread to a stored system inbox message using reply_to_message_id. Admin-only and audit-logged; capped per sender per day. Mail from kody@ sets Reply-To to support@<apex> unless reply_to is provided. Use emailSend/emailReply for user mail.',
		keywords: [
			'admin',
			'system email',
			'send',
			'outreach',
			'transactional',
			'kody@',
			'psl@',
			'operator',
			'reply to feedback',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminSystemEmailSend',
				async () => {
					const input = {
						env: ctx.env,
						localPart: args.from_local,
						text: args.text ?? null,
						html: args.html ?? null,
						replyTo: args.reply_to ?? null,
						headers: args.headers,
						waitUntil: ctx.waitUntil,
					}
					const result = args.reply_to_message_id
						? await replyToSystemEmail({
								...input,
								messageId: args.reply_to_message_id,
							})
						: await sendSystemEmail({
								...input,
								to: args.to!,
								subject: args.subject!,
							})
					return {
						from: result.from,
						to: result.to,
						provider_message_id: result.providerMessageId,
						...(result.messageId ? { message_id: result.messageId } : {}),
					}
				},
				{
					successReason: (result) =>
						[
							`from=${result.from}`,
							`to=${result.to.map(redactEmailRecipient).join(',')}`,
						].join(';'),
				},
			)
		},
	},
)
