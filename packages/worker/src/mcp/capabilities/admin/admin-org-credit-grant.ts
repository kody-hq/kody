// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	AdminOrgBillingMutationError,
	grantAdminCreditsToOrg,
} from '#worker/admin/org-billing-mutations.ts'
import {
	AdminOrgLimitOverrideError,
	orgLimitOverrideReasonMaxLength,
} from '#worker/admin/org-limit-overrides.ts'
import {
	creditAdminGrantIdempotencyKeyMaxLength,
	creditAdminGrantMaxCents,
	creditAdminGrantNoteMaxLength,
} from '#universal/credits.ts'
import {
	orgAuditWriterForPerson,
	orgAuditWriterFromRequest,
} from '#worker/orgs/org-audit.ts'
import { adminOrgTargetSchema } from './org-limit-override-shared.ts'

const inputSchema = z.intersection(
	adminOrgTargetSchema,
	z.object({
		amountCents: z
			.number()
			.int()
			.min(1)
			.max(creditAdminGrantMaxCents)
			.describe('House-funded prepaid credit grant, in whole US cents.'),
		reason: z
			.string()
			.min(1)
			.max(
				Math.min(
					orgLimitOverrideReasonMaxLength,
					creditAdminGrantNoteMaxLength,
				),
			),
		idempotencyKey: z
			.string()
			.trim()
			.min(1)
			.max(creditAdminGrantIdempotencyKeyMaxLength)
			.optional()
			.describe(
				'Optional caller-chosen key, unique per grant. A retry with the same key returns the original grant (replayed: true) instead of granting again; reusing it for a different org or amount fails.',
			),
	}),
)

const outputSchema = z.object({
	orgId: z.string(),
	entryId: z.string(),
	amountCents: z.number().int(),
	replayed: z
		.boolean()
		.describe(
			'True when an earlier call with this idempotencyKey made the grant.',
		),
})

export const adminOrgCreditGrantCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminOrgCreditGrant',
		contextRuns: 'deny',
		description:
			'Add a positive house-funded prepaid credit grant to one live organization wallet. No clawback or Stripe charge. Requires a reason and writes platform and organization audit events. Pass idempotencyKey so retries never grant twice.',
		keywords: ['admin', 'org', 'organization', 'credits', 'wallet', 'grant'],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					const admin = yield* resolveActingAdminPerson(ctx)
					const audit = ctx.callerContext.request
						? orgAuditWriterFromRequest(ctx.env, ctx.callerContext.request)
						: orgAuditWriterForPerson(ctx.env, {
								userId: admin.stableUserId,
								username: admin.username,
							})
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminOrgCreditGrant',
						Effect.gen(function* () {
							return yield* Effect.gen(function* () {
								return yield* legacy('grantAdminCreditsToOrg', () =>
									grantAdminCreditsToOrg({
										env: ctx.env,
										audit: {
											...audit,
											actorUserId: audit.actorUserId ?? admin.stableUserId,
										},
										target: { orgId: args.orgId, org: args.org },
										grantedBy: {
											stableUserId: admin.stableUserId,
											email: admin.email,
										},
										amountCents: args.amountCents,
										reason: args.reason,
										idempotencyKey: args.idempotencyKey,
										platformAudit: false,
									}),
								)
							}).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										if (
											error instanceof AdminOrgLimitOverrideError ||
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
								`org_id=${result.orgId};amount_cents=${result.amountCents};entry_id=${result.entryId};replayed=${result.replayed};reason=${args.reason}`,
						},
					)
				}),
			)
		},
	},
)
