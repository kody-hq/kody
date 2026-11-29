// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { loadAdminCreditWallet } from '#worker/admin/credit-grants.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'
import {
	adminCreditTargetSchema,
	adminCreditWalletSchema,
} from './admin-credit-shared.ts'

export const adminCreditWalletGetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminCreditWalletGet',
		contextRuns: 'deny',
		description:
			'Deprecated: use adminOrgGet with an org handle. Read one account’s prepaid credit wallet: balance, whether it is on the credit-eligible Pro plan, whether usage past the include runs on credits, and the 20 most recent ledger entries (top-ups, auto-refills, debits, and admin grants with the granting admin and note).',
		keywords: ['admin', 'credits', 'wallet', 'balance', 'ledger', 'audit'],
		inputSchema: adminCreditTargetSchema,
		outputSchema: adminCreditWalletSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminCreditWalletGet',
					Effect.gen(function* () {
						const wallet = yield* legacy('loadAdminCreditWallet', () =>
							loadAdminCreditWallet(ctx.env, {
								stableUserId: args.stableUserId,
								email: args.email,
								username: args.username,
							}),
						)
						// Missing target is caller-supplied; keep off Sentry via McpCallerError.
						if (!wallet)
							return yield* Effect.fail(new McpCallerError('User not found.'))
						const { ok: _ok, ...rest } = wallet
						return rest
					}),
					{
						successReason: (wallet) =>
							`target_stable_user_id=${wallet.stableUserId}`,
					},
				),
			)
		},
	},
)
