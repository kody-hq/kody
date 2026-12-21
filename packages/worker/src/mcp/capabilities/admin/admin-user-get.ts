import { orgRoles } from '@kody-internal/shared/request-context.ts'
import { z } from 'zod'
import { loadAdminUserByTarget } from '#worker/admin/users-data.ts'
import { listAdminUserOrgMemberships } from '#worker/admin/orgs-data.ts'
import {
	adminAccountDeletionStatuses,
	loadAdminDeletedAccountStatus,
} from '#worker/admin/account-deletion-status.ts'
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
					role: z.enum(orgRoles),
					effectivePlan: z.enum(['free', 'standard', 'pro', 'max']),
					deleted: z.boolean(),
				}),
			),
		})
		.nullable(),
	deletion: z
		.object({
			stableUserId: stableUserIdSchema,
			handle: z.string(),
			deletedAt: z.string(),
			cleanupStatus: z.enum(adminAccountDeletionStatuses),
			handleReleased: z.literal(false),
		})
		.nullable()
		.describe(
			'Deletion metadata for a tombstoned account. Null when no tombstone matches.',
		),
})

export const adminUserGetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminUserGet',
		contextRuns: 'deny',
		description:
			'Get one user account metadata record and roles, or deletion and handle state for a tombstoned account, by stable user id, email, or username. Admin-only; never returns user content.',
		keywords: ['admin', 'user', 'account', 'roles', 'lookup', 'rbac'],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(ctx, 'adminUserGet', async () => {
				const user = await loadAdminUserByTarget(ctx.env.APP_DB, args)
				if (!user) {
					return {
						user: null,
						deletion: await loadAdminDeletedAccountStatus(
							ctx.env.APP_DB,
							args,
							ctx.env.AUDIT_DB,
						),
					}
				}
				const orgs = await listAdminUserOrgMemberships(
					ctx.env.APP_DB,
					user.stableUserId,
				)
				return {
					deletion: null,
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
			})
		},
	},
)
