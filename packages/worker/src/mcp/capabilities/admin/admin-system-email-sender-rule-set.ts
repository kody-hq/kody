// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	EmailSenderRuleLimitError,
	EmailSenderRuleValidationError,
	upsertEmailSenderRule,
} from '#worker/email/sender-rules.ts'
import { systemEmailOwnerId } from '#worker/email/system-email.ts'
import {
	emailSenderRuleEffectValues,
	emailSenderRuleKindValues,
} from '#worker/email/types.ts'
import {
	emailSenderRuleSchema,
	toSenderRule,
} from '#mcp/capabilities/email/shared.ts'

const inputSchema = z.object({
	kind: z.enum(emailSenderRuleKindValues),
	value: z.string().min(1),
	effect: z.enum(emailSenderRuleEffectValues),
	note: z.string().optional(),
})

const outputSchema = z.object({
	ownerId: z
		.string()
		.describe(
			'Reserved operator-owned storage owner id; not a user account id.',
		),
	rule: emailSenderRuleSchema,
})

export const adminSystemEmailSenderRuleSetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminSystemEmailSenderRuleSet',
		contextRuns: 'deny',
		description:
			'Create or update a sender rule that controls inbound spam policy for operator system inboxes (kody@, abuse@, and other reserved locals on the apex domain). Admin-only; never mutates user-owned email rules.',
		keywords: [
			'admin',
			'system email',
			'sender rule',
			'allow',
			'block',
			'quarantine',
			'spam',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminSystemEmailSenderRuleSet',
					Effect.gen(function* () {
						return yield* Effect.gen(function* () {
							const rule = yield* legacy('upsertEmailSenderRule', () =>
								upsertEmailSenderRule({
									db: ctx.env.APP_DB,
									userId: systemEmailOwnerId,
									kind: args.kind,
									value: args.value,
									effect: args.effect,
									note: args.note,
								}),
							)
							return {
								ownerId: systemEmailOwnerId,
								rule: toSenderRule(rule),
							}
						}).pipe(
							catchThrown((error) =>
								Effect.gen(function* () {
									if (
										error instanceof EmailSenderRuleValidationError ||
										error instanceof EmailSenderRuleLimitError
									) {
										return yield* Effect.fail(new Error(error.message))
									}
									return yield* Effect.fail(error)
								}),
							),
						)
					}),
					{
						successReason: ({ rule }) =>
							`rule_id=${rule.id};kind=${rule.kind};effect=${rule.effect}`,
					},
				),
			)
		},
	},
)
