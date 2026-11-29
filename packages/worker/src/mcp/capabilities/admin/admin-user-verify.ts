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
import { recordMarketingVerifiedAccount } from '#worker/newsletter/consent-outbox.ts'
import { onEmailVerified } from '#worker/identity/email-verified.ts'
import { z } from 'zod'
import {
	AdminEmailVerificationError,
	markAdminUserEmailVerified,
	mintAdminEmailVerificationUrl,
} from '#worker/identity/email-verification-admin.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'

const inputSchema = z
	.object({
		stableUserId: stableUserIdSchema.optional(),
		email: z.string().email().optional().describe('Email address to verify.'),
		username: z.string().min(1).optional().describe('Username to verify.'),
		action: z
			.enum(['mark_verified', 'mint_verify_url'])
			.describe(
				'mark_verified sets email_verified_at after operator-confirmed ownership. mint_verify_url returns a one-time /verify-email link without sending kody.codes mail.',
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
	verifyUrl: z
		.string()
		.nullable()
		.describe(
			'One-time verification URL when action is mint_verify_url; otherwise null.',
		),
	expiresAt: z
		.number()
		.int()
		.nullable()
		.describe('Unix ms expiry of the minted token, or null.'),
})

export const adminUserVerifyCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminUserVerify',
		contextRuns: 'deny',
		description:
			'Mark one account email verified, or mint a one-time verify URL to send over a path that is not kody.codes. Admin-only; audited; never touches user content.',
		keywords: [
			'admin',
			'user',
			'verify',
			'email verification',
			'bounce',
			'fastmail',
			'mark verified',
			'verify link',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminUserVerify',
					Effect.gen(function* () {
						const target = {
							stableUserId: args.stableUserId,
							email: args.email,
							username: args.username,
						}
						return yield* Effect.gen(function* () {
							if (args.action === 'mark_verified') {
								const user = yield* legacy('markAdminUserEmailVerified', () =>
									markAdminUserEmailVerified(ctx.env.APP_DB, target),
								)
								yield* legacy('recordMarketingVerifiedAccount', () =>
									recordMarketingVerifiedAccount({
										env: ctx.env,
										stableUserId: user.stableUserId,
									}),
								)
								yield* legacy('onEmailVerified', () =>
									onEmailVerified({
										env: ctx.env,
										stableUserId: user.stableUserId,
									}),
								)
								return { user, verifyUrl: null, expiresAt: null }
							}
							const minted = yield* legacy(
								'mintAdminEmailVerificationUrl',
								() =>
									mintAdminEmailVerificationUrl({
										db: ctx.env.APP_DB,
										appBaseUrl: ctx.callerContext.baseUrl,
										target,
									}),
							)
							return {
								user: minted.user,
								verifyUrl: minted.verifyUrl,
								expiresAt: minted.expiresAt,
							}
						}).pipe(
							catchThrown((error) =>
								Effect.gen(function* () {
									// Missing users / already-verified are caller-clearable.
									if (error instanceof AdminEmailVerificationError) {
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
						successReason: ({ user }) =>
							`target_stable_user_id=${user.stableUserId};action=${args.action}`,
					},
				),
			)
		},
	},
)
