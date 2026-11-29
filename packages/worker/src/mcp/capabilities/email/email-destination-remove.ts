import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	loadEmailDestinationAccount,
	removeEmailNotificationDestination,
} from '#worker/email/destinations.ts'
import { requireVerifiedEmailAccountUser } from './require-verified-user.ts'
import {
	emailDestinationSchema,
	mapEmailDestinationError,
	toEmailDestination,
} from './email-destination-shared.ts'

export const emailDestinationRemoveCapability = defineDomainCapability(
	capabilityDomainNames.email,
	{
		name: 'emailDestinationRemove',
		contextRuns: 'allow',
		orgPermission: 'email:write',
		description:
			'Remove an additional email destination. The account identity email cannot be removed. If the removed address was the default, emailSend without `to` falls back to the identity email.',
		keywords: ['email', 'destination', 'remove', 'delete'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			id: z.string().min(1),
		}),
		outputSchema: z.object({
			destinations: z.array(emailDestinationSchema),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const user = yield* requireVerifiedEmailAccountUser(ctx)
				const account = yield* legacy('loadEmailDestinationAccount', () =>
					loadEmailDestinationAccount({
						db: ctx.env.APP_DB,
						stableUserId: user.userId,
					}),
				)
				if (!account) {
					return yield* Effect.fail(new Error('Account was not found.'))
				}
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const destinations = yield* legacy(
								'removeEmailNotificationDestination',
								() =>
									removeEmailNotificationDestination({
										db: ctx.env.APP_DB,
										dbUserId: account.id,
										destinationId: args.id,
									}),
							)
							return { destinations: destinations.map(toEmailDestination) }
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						mapEmailDestinationError(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)
