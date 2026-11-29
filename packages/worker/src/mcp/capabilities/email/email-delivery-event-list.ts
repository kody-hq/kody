import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { authorizeOrgWide } from '#worker/authorization/authorize.ts'
import { authorizeEmailMessageChange } from '#worker/email/authorize-email-message.ts'
import { listOwnerEmailDeliveryEvents } from '#worker/email/owner-email-reader.ts'
import { emailDeliveryEventTypeValues } from '#worker/email/types.ts'
import {
	emailOwnerOrgId,
	requireVerifiedEmailAccountUser,
} from './require-verified-user.ts'

const emailDeliveryEventSchema = z.object({
	id: z.string(),
	message_id: z.string().nullable(),
	inbox_id: z.string().nullable(),
	event_type: z.enum(emailDeliveryEventTypeValues),
	provider: z.string().nullable(),
	provider_message_id: z.string().nullable(),
	provider_event_id: z.string().nullable(),
	detail: z.record(z.string(), z.unknown()),
	created_at: z.string(),
})

const decodeDetail = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Unknown),
)

function parseDetail(value: string) {
	const parsed = Option.getOrUndefined(decodeDetail(value))
	if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
		return parsed as Record<string, unknown>
	}
	return {}
}

export const emailDeliveryEventListCapability = defineDomainCapability(
	capabilityDomainNames.email,
	{
		name: 'emailDeliveryEventList',
		contextRuns: 'allow',
		orgPermission: 'email:read',
		description:
			'List stored email delivery events, including outbound provider lifecycle updates and SMTP details.',
		keywords: [
			'email',
			'delivery',
			'status',
			'bounce',
			'complaint',
			'smtp',
			'events',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			message_id: z.string().min(1).optional(),
			event_type: z.enum(emailDeliveryEventTypeValues).optional(),
			limit: z.number().int().positive().max(100).default(25),
		}),
		outputSchema: z.object({
			events: z.array(emailDeliveryEventSchema),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const user = yield* requireVerifiedEmailAccountUser(ctx)
				const authorization = {
					env: ctx.env,
					request: ctx.callerContext.request,
				}
				const messageId = args.message_id
				if (messageId) {
					// Events of one message need read on that message's inbox.
					yield* legacy('authorizeEmailMessageChange', () =>
						authorizeEmailMessageChange({
							...authorization,
							ownerId: emailOwnerOrgId(ctx, user),
							messageId,
							permission: 'email:read',
						}),
					)
				} else {
					// Events across the whole mailbox need read org-wide.
					yield* legacy('authorizeOrgWide', () =>
						authorizeOrgWide(authorization, 'email:read'),
					)
				}
				const events = yield* legacy('listOwnerEmailDeliveryEvents', () =>
					listOwnerEmailDeliveryEvents({
						env: ctx.env,
						ownerId: emailOwnerOrgId(ctx, user),
						messageId: args.message_id ?? null,
						eventType: args.event_type ?? null,
						limit: args.limit,
					}),
				)
				return {
					events: events.map((event) => ({
						id: event.id,
						message_id: event.messageId,
						inbox_id: event.inboxId,
						event_type: event.eventType,
						provider: event.provider,
						provider_message_id: event.providerMessageId,
						provider_event_id: event.providerEventId,
						detail: parseDetail(event.detailJson),
						created_at: event.createdAt,
					})),
				}
			})
		},
	},
)
