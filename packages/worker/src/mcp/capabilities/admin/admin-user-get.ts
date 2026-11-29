// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { loadAdminUserByTarget } from '#worker/admin/users-data.ts'
import { listAdminUserOrgMemberships } from '#worker/admin/orgs-data.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminCapabilityAccess,
	adminUserMetadataSchema,
	auditAdminCapabilityInvocation,
	stableUserIdSchema,
} from './admin-shared.ts'

const inputSchema = z
	.object({
		stableUserId: stableUserIdSchema.optional(),
		email: z.string().email().optional().describe('Email address to look up.'),
		username: z.string().min(1).optional().describe('Username to look up.'),
	})
	.refine(
		(value) =>
			[value.stableUserId, value.email, value.username].filter(
				(item) => item !== undefined,
			).length === 1,
		{ message: 'Provide exactly one of stableUserId, email, or username.' },
	)

const outputSchema = z.object({
	user: adminUserMetadataSchema
		.extend({
			orgs: z.array(
				z.object({
					orgId: z.string(),
					slug: z.string(),
					displayName: z.string().nullable(),
					kind: z.enum(['personal', 'team']),
					role: z.enum(['owner', 'admin', 'member', 'billing']),
					effectivePlan: z.enum(['free', 'standard', 'pro', 'max']),
					deleted: z.boolean(),
				}),
			),
		})
		.nullable(),
})

export const adminUserGetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminUserGet',
		contextRuns: 'deny',
		description:
			'Get one user account metadata record and roles by stable user id, email, or username. Admin-only; never returns user content.',
		keywords: ['admin', 'user', 'account', 'roles', 'lookup', 'rbac'],
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminUserGet',
					Effect.gen(function* () {
						const user = yield* legacy('loadAdminUserByTarget', () =>
							loadAdminUserByTarget(ctx.env.APP_DB, args),
						)
						if (!user) return { user: null }
						const orgs = yield* legacy('listAdminUserOrgMemberships', () =>
							listAdminUserOrgMemberships(ctx.env.APP_DB, user.stableUserId),
						)
						return {
							user: {
								...user,
								orgs: orgs.map((org) => ({
									orgId: org.orgId,
									slug: org.slug,
									displayName: org.displayName,
									kind: org.kind,
									role: org.role,
									effectivePlan: org.effectivePlan,
									deleted: org.orgDeletedAt !== null,
								})),
							},
						}
					}),
				),
			)
		},
	},
)
