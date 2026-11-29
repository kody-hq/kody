// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	adminUserMetadataSchema,
	auditAdminCapabilityInvocation,
	planNameSchema,
	stableUserIdSchema,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { resolvePlanWrite } from '#universal/plans.ts'
import {
	AdminOrgBillingMutationError,
	setAdminOrgPlan,
} from '#worker/admin/org-billing-mutations.ts'
import { FreeOrgLimitError } from '#worker/orgs/billing.ts'
import {
	legacyAuditWriter,
	legacyReason,
	resolveLegacyPersonalOrg,
} from './admin-legacy-billing.ts'
import { orgLimitOverrideReasonMaxLength } from '#worker/admin/org-limit-overrides.ts'

const inputSchema = z
	.object({
		stableUserId: stableUserIdSchema.optional(),
		email: z.string().email().optional().describe('Email address to update.'),
		username: z.string().min(1).optional().describe('Username to update.'),
		plan: planNameSchema
			.nullable()
			.describe(
				'Manual entitlement grant to set (orgs.plan on the personal org). Null maps to free (never persists NULL). Does not change the Stripe subscription.',
			),
		reason: z
			.string()
			.trim()
			.max(orgLimitOverrideReasonMaxLength)
			.optional()
			.describe('Why the manual plan changed.'),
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
})

export const adminUserUpdateCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminUserUpdate',
		contextRuns: 'deny',
		description:
			'Deprecated: use adminOrgPlanSet with an org handle. Update account metadata for one user by stable user id, email, or username. Supports setting the manual entitlement grant on that user’s personal organization (null maps to free; Stripe subscriptions stay on stripe_plan). Admin-only; never touches user content. Use adminOrgPlanSet for plan changes on any organization.',
		keywords: ['admin', 'user', 'update', 'account', 'plan', 'entitlements'],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				Effect.gen(function* () {
					const reason = legacyReason('adminUserUpdate', args.reason)
					const { admin, audit } = yield* legacyAuditWriter(ctx)
					return yield* auditAdminCapabilityInvocation(
						ctx,
						'adminUserUpdate',
						Effect.gen(function* () {
							const { user: target, orgId } = yield* resolveLegacyPersonalOrg(
								ctx,
								args,
							)
							yield* Effect.gen(function* () {
								yield* legacy('setAdminOrgPlan', () =>
									setAdminOrgPlan({
										env: ctx.env,
										audit: {
											...audit,
											actorUserId: audit.actorUserId ?? admin.stableUserId,
										},
										target: { orgId },
										plan: resolvePlanWrite(args.plan),
										reason,
										platformAudit: false,
									}),
								)
							}).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										if (
											error instanceof FreeOrgLimitError ||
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
							const { user } = yield* resolveLegacyPersonalOrg(ctx, {
								stableUserId: target.stableUserId,
							})
							return { user }
						}),
						{
							successReason: ({ user }) =>
								`target_stable_user_id=${user.stableUserId};plan=${user.plan};reason=${reason}`,
						},
					)
				}),
			)
		},
	},
)
