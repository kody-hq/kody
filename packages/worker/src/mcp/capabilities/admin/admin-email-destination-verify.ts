// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	adminUserMetadataSchema,
	auditAdminCapabilityInvocation,
	stableUserIdSchema,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import {
	AdminEmailDestinationVerificationError,
	markAdminEmailDestinationVerified,
} from '#worker/email/destination-verification-admin.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	emailDestinationSchema,
	toEmailDestination,
} from '../email/email-destination-shared.ts'

const inputSchema = z
	.object({
		stableUserId: stableUserIdSchema.optional(),
		email: z
			.string()
			.email()
			.optional()
			.describe('Account identity email of the destination owner.'),
		username: z
			.string()
			.min(1)
			.optional()
			.describe('Username of the destination owner.'),
		destinationEmail: z
			.string()
			.email()
			.describe(
				'Additional destination address to mark verified after operator-confirmed ownership.',
			),
	})
	.refine(
		(value) =>
			[value.stableUserId, value.email, value.username].filter(
				(item) => item !== undefined,
			).length === 1,
		{ message: 'Provide exactly one of stableUserId, email, or username.' },
	)

const outputSchema = z.object({
	user: adminUserMetadataSchema,
	destination: emailDestinationSchema,
})

export const adminEmailDestinationVerifyCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminEmailDestinationVerify',
		contextRuns: 'deny',
		description:
			'Mark one additional email destination verified after the operator confirms ownership (for example the person replied from that address to their inbox). Use when destination verification mail never arrives, including when the account is younger than 24 hours or a verification-mail cap blocked the send. A blocked add still stores the address, so this marks that saved row verified. Admin-only; audited; does not send mail and does not consume the new-account wait or those caps.',
		keywords: [
			'admin',
			'email destination',
			'verify',
			'mark verified',
			'destination verification',
			'unblock',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminEmailDestinationVerify',
					Effect.gen(function* () {
						const target = {
							stableUserId: args.stableUserId,
							email: args.email,
							username: args.username,
						}
						return yield* Effect.gen(function* () {
							const result = yield* legacy(
								'markAdminEmailDestinationVerified',
								() =>
									markAdminEmailDestinationVerified({
										db: ctx.env.APP_DB,
										target,
										destinationEmail: args.destinationEmail,
									}),
							)
							return {
								user: result.user,
								destination: toEmailDestination(result.destination),
							}
						}).pipe(
							catchThrown((error) =>
								Effect.gen(function* () {
									// Missing user/destination and invalid email are caller-clearable.
									if (error instanceof AdminEmailDestinationVerificationError) {
										return yield* Effect.fail(
											new McpCallerError(error.message, { cause: error }),
										)
									}
									return yield* Effect.fail(error)
								}),
							),
						)
					}),
					{
						successReason: ({ user, destination }) =>
							`target_stable_user_id=${user.stableUserId};destination=${destination.email}`,
					},
				),
			)
		},
	},
)
