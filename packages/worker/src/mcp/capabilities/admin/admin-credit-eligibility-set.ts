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
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { creditAdminGrantNoteMaxLength } from '#universal/credits.ts'
import {
	AdminCreditGrantError,
	formatAdminCreditEligibilityAuditReason,
	loadAdminCreditWallet,
} from '#worker/admin/credit-grants.ts'
import {
	AdminOrgBillingMutationError,
	setAdminOrgCreditEligibility,
} from '#worker/admin/org-billing-mutations.ts'
import { orgLimitOverrideReasonMaxLength } from '#worker/admin/org-limit-overrides.ts'
import {
	legacyAuditWriter,
	legacyReason,
	resolveLegacyPersonalOrg,
} from './admin-legacy-billing.ts'
import {
	adminCreditTargetSchema,
	adminCreditWalletSchema,
} from './admin-credit-shared.ts'

const inputSchema = z.intersection(
	adminCreditTargetSchema,
	z.object({
		creditsEligible: z
			.boolean()
			.describe(
				'True turns on admin credit eligibility; false clears it (the balance stays on hold).',
			),
		note: z
			.string()
			.max(creditAdminGrantNoteMaxLength)
			.optional()
			.describe('Why eligibility changed. Stored on the admin audit event.'),
		reason: z
			.string()
			.trim()
			.max(orgLimitOverrideReasonMaxLength)
			.optional()
			.describe('Why eligibility changed. Defaults to the legacy note.'),
	}),
)

const outputSchema = z.object({
	previousAdminCreditsEligible: z.boolean(),
	wallet: adminCreditWalletSchema,
})

export const adminCreditEligibilitySetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminCreditEligibilitySet',
		contextRuns: 'deny',
		description:
			'Deprecated: use adminOrgCreditEligibilitySet with an org handle. Turn admin prepaid-credit eligibility on or off for one account by stable user id, email, or username (users.admin_credits_eligible). Stripe refreshes never overwrite it. With an effective Pro plan (for example a manual adminUserUpdate plan grant), eligibility gives the account the same credit wallet as the purchasable Pro subscription: usage past the Pro include runs on credits and debits the wallet, and stops at the include when the balance runs out. Turning it off leaves the balance on hold. Does not create Stripe customers or subscriptions, and does not enable buying credits or auto-refill. Audited, with an optional note. Use adminOrgCreditEligibilitySet to change eligibility for any organization.',
		keywords: [
			'admin',
			'credits',
			'wallet',
			'eligible',
			'eligibility',
			'unlock',
			'pro',
		],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					const reason = legacyReason(
						'adminCreditEligibilitySet',
						args.reason,
						args.note,
					)
					const note = args.note?.trim() || null
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminCreditEligibilitySet',
						Effect.gen(function* () {
							return yield* Effect.gen(function* () {
								const { user, orgId } = yield* resolveLegacyPersonalOrg(
									ctx,
									args,
								)
								const { audit } = yield* legacyAuditWriter(ctx)
								const result = yield* legacy(
									'setAdminOrgCreditEligibility',
									() =>
										setAdminOrgCreditEligibility({
											env: ctx.env,
											audit,
											target: { orgId },
											creditsEligible: args.creditsEligible,
											reason,
											platformAudit: false,
										}),
								)
								const wallet = yield* legacy('loadAdminCreditWallet', () =>
									loadAdminCreditWallet(ctx.env, {
										stableUserId: user.stableUserId,
									}),
								)
								if (!wallet)
									return yield* Effect.fail(
										new McpCallerError('User not found.'),
									)
								const { ok: _ok, ...legacyWallet } = wallet
								return {
									previousAdminCreditsEligible: result.previous,
									wallet: legacyWallet,
								}
							}).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										if (
											error instanceof AdminCreditGrantError ||
											error instanceof AdminOrgBillingMutationError
										) {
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
							successReason: (result) =>
								`${formatAdminCreditEligibilityAuditReason({
									stableUserId: result.wallet.stableUserId,
									creditsEligible: args.creditsEligible,
									previousAdminCreditsEligible:
										result.previousAdminCreditsEligible,
									note,
								})};reason=${reason}`,
						},
					)
				}),
			)
		},
	},
)
