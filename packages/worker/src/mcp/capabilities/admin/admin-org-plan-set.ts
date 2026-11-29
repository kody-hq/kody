// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	planNameSchema,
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
	setAdminOrgPlan,
} from '#worker/admin/org-billing-mutations.ts'
import {
	AdminOrgLimitOverrideError,
	orgLimitOverrideReasonMaxLength,
} from '#worker/admin/org-limit-overrides.ts'
import { FreeOrgLimitError } from '#worker/orgs/billing.ts'
import {
	orgAuditWriterForPerson,
	orgAuditWriterFromRequest,
} from '#worker/orgs/org-audit.ts'
import { adminOrgTargetSchema } from './org-limit-override-shared.ts'

const inputSchema = z.intersection(
	adminOrgTargetSchema,
	z.object({
		plan: planNameSchema,
		reason: z.string().min(1).max(orgLimitOverrideReasonMaxLength),
	}),
)

const outputSchema = z.object({
	orgId: z.string(),
	previous: planNameSchema,
	next: planNameSchema,
	changed: z.boolean(),
})

export const adminOrgPlanSetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminOrgPlanSet',
		contextRuns: 'deny',
		description:
			'Set the manual plan grant on one live organization. Stripe subscriptions are unchanged. A downgrade to free is blocked when it would exceed an owner’s two-free-organization cap. Requires a reason and writes platform and organization audit events.',
		keywords: ['admin', 'org', 'organization', 'plan', 'billing', 'grant'],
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
						'adminOrgPlanSet',
						Effect.gen(function* () {
							return yield* Effect.gen(function* () {
								return yield* legacy('setAdminOrgPlan', () =>
									setAdminOrgPlan({
										env: ctx.env,
										audit: {
											...audit,
											actorUserId: audit.actorUserId ?? admin.stableUserId,
										},
										target: { orgId: args.orgId, org: args.org },
										plan: args.plan,
										reason: args.reason,
										platformAudit: false,
									}),
								)
							}).pipe(
								catchThrown((error) =>
									Effect.gen(function* () {
										if (
											error instanceof FreeOrgLimitError ||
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
								`org_id=${result.orgId};plan=${result.next};previous=${result.previous};changed=${result.changed};reason=${args.reason}`,
							skipSuccessAudit: (result) => !result.changed,
						},
					)
				}),
			)
		},
	},
)
