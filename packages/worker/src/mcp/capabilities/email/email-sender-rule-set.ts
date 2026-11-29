import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { McpCallerError } from '#mcp/caller-error.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	EmailSenderRuleLimitError,
	EmailSenderRuleValidationError,
	upsertEmailSenderRule,
} from '#worker/email/sender-rules.ts'
import {
	emailSenderRuleEffectValues,
	emailSenderRuleKindValues,
} from '#worker/email/types.ts'
import {
	emailOwnerOrgId,
	requireVerifiedEmailAccountUser,
} from './require-verified-user.ts'
import { emailSenderRuleSchema, toSenderRule } from './shared.ts'

export const emailSenderRuleSetCapability = defineDomainCapability(
	capabilityDomainNames.email,
	{
		name: 'emailSenderRuleSet',
		contextRuns: 'allow',
		orgPermission: 'email:write',
		description:
			'Create or update a sender rule for the current org. Classification matches rules on RFC5322 From after trusted Cloudflare Authentication-Results: allow/block/quarantine by address or domain (address beats domain; subdomain suffix matching). Allow overrides auto-quarantine for failed sender authentication; block rejects at SMTP before quota; quarantine stores mail and fires email.message.quarantined instead of email.message.received.',
		keywords: [
			'email',
			'sender',
			'rule',
			'allow',
			'block',
			'quarantine',
			'spam',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			kind: z.enum(emailSenderRuleKindValues),
			value: z.string().min(1),
			effect: z.enum(emailSenderRuleEffectValues),
			note: z.string().optional(),
		}),
		outputSchema: z.object({
			rule: emailSenderRuleSchema,
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const user = yield* requireVerifiedEmailAccountUser(ctx)
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const rule = yield* legacy('upsertEmailSenderRule', () =>
								upsertEmailSenderRule({
									db: ctx.env.APP_DB,
									userId: emailOwnerOrgId(ctx, user),
									kind: args.kind,
									value: args.value,
									effect: args.effect,
									note: args.note,
								}),
							)
							return { rule: toSenderRule(rule) }
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						if (
							error instanceof EmailSenderRuleValidationError ||
							error instanceof EmailSenderRuleLimitError
						) {
							return yield* Effect.fail(new McpCallerError(error.message))
						}
						return yield* Effect.fail(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)
