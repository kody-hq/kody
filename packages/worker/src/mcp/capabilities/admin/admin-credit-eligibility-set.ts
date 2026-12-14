import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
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
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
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
			'Deprecated: use adminOrgCreditEligibilitySet with an org handle. Set account prepaid-credit eligibility by stable user ID, email or username. Stripe refreshes do not override it. Effective Pro debits the wallet after include; empty balance stops usage. Turning off holds the balance. No Stripe customer/subscription, credit purchase or auto-refill. Audited; optional note.',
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
		async handler(args, ctx) {
			const reason = legacyReason(
				'adminCreditEligibilitySet',
				args.reason,
				args.note,
			)
			const note = args.note?.trim() || null
			return auditAdminCapabilityInvocation(
				ctx,
				'adminCreditEligibilitySet',
				async () => {
					try {
						const { user, orgId } = await resolveLegacyPersonalOrg(ctx, args)
						const { audit } = await legacyAuditWriter(ctx)
						const result = await setAdminOrgCreditEligibility({
							env: ctx.env,
							audit,
							target: { orgId },
							creditsEligible: args.creditsEligible,
							reason,
							platformAudit: false,
						})
						const wallet = await loadAdminCreditWallet(ctx.env, {
							stableUserId: user.stableUserId,
						})
						if (!wallet) throw new McpCallerError('User not found.')
						const { ok: _ok, ...legacyWallet } = wallet
						return {
							previousAdminCreditsEligible: result.previous,
							wallet: legacyWallet,
						}
					} catch (error) {
						if (
							error instanceof AdminCreditGrantError ||
							error instanceof AdminOrgBillingMutationError
						) {
							throw new McpCallerError(error.message, { cause: error })
						}
						throw error
					}
				},
				{
					successReason: (result) =>
						`${formatAdminCreditEligibilityAuditReason({
							stableUserId: result.wallet.stableUserId,
							creditsEligible: args.creditsEligible,
							previousAdminCreditsEligible: result.previousAdminCreditsEligible,
							note,
						})};reason=${reason}`,
				},
			)
		},
	},
)
