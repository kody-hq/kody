import { z } from 'zod'
import { routes } from '#universal/routes.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	AdminAccountHardDeleteError,
	createAdminAccountDeletionApproval,
} from '#worker/admin/account-hard-delete.ts'
import { adminAccountDeletionAcknowledgementReasons } from '#universal/admin-account-deletion.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
	stableUserIdSchema,
} from './admin-shared.ts'

const inputSchema = z
	.object({
		stableUserId: stableUserIdSchema
			.optional()
			.describe('Stable users.stable_user_id of the account to delete.'),
		email: z
			.string()
			.email()
			.optional()
			.describe('Email address of the account to delete.'),
		username: z
			.string()
			.min(1)
			.optional()
			.describe('Handle of the account to delete.'),
	})
	.refine(
		(value) =>
			[value.stableUserId, value.email, value.username].filter(
				(item) => item !== undefined,
			).length === 1,
		{ message: 'Provide exactly one of stableUserId, email, or username.' },
	)

const outputSchema = z.object({
	status: z.literal('approval_required'),
	approvalUrl: z
		.string()
		.describe(
			'Open this page, review the account, and click Approve. Nothing is deleted until then.',
		),
	expiresAt: z.string(),
	resuming: z
		.boolean()
		.describe(
			'True when the approval page will resume cleanup for a tombstoned account.',
		),
	acknowledgementRequired: z.boolean(),
	acknowledgementReasons: z.array(
		z.enum(adminAccountDeletionAcknowledgementReasons),
	),
	message: z.string(),
})

export const adminUserAccountDeleteCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminUserAccountDelete',
		contextRuns: 'deny',
		description:
			'Admin only. Start hard deletion or obtain a new approval for incomplete cleanup of one account. Returns a 24h approval URL without deleting anything. Open it, verify identity, plan and resource counts, then approve. Packages, sole ownership of a team org or paid billing require extra acknowledgement for a live account. Cleanup frees the handle, removes the personal org and preserves orgs the person does not solely own.',
		keywords: [
			'admin',
			'user',
			'account',
			'delete',
			'hard delete',
			'handle',
			'approval',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminUserAccountDelete',
				async () => {
					const admin = await resolveActingAdminPerson(ctx)
					let created: Awaited<
						ReturnType<typeof createAdminAccountDeletionApproval>
					>
					try {
						created = await createAdminAccountDeletionApproval({
							env: ctx.env,
							actor: {
								stableUserId: admin.stableUserId,
								email: admin.email,
								username: admin.username,
							},
							target: {
								stableUserId: args.stableUserId,
								email: args.email,
								username: args.username,
							},
						})
					} catch (error) {
						if (error instanceof AdminAccountHardDeleteError) {
							throw new McpCallerError(error.message, { cause: error })
						}
						throw error
					}
					const approvalUrl = new URL(
						routes.adminAccountDeletion.href({
							approvalId: created.approvalId,
						}),
						ctx.callerContext.baseUrl,
					).toString()
					const acknowledgement = created.summary.acknowledgementRequired
						? ` The page requires an extra acknowledgement (${created.summary.acknowledgementReasons.join(', ')}) before Approve is enabled.`
						: ''
					return {
						status: 'approval_required' as const,
						approvalUrl,
						expiresAt: created.expiresAt,
						resuming: created.resuming,
						acknowledgementRequired: created.summary.acknowledgementRequired,
						acknowledgementReasons: created.summary.acknowledgementReasons,
						message: created.resuming
							? `Cleanup is incomplete. Send the admin to ${approvalUrl} to review @${created.summary.handle} and click Resume cleanup.${acknowledgement}`
							: `Nothing was deleted. Send the admin to ${approvalUrl} to review @${created.summary.handle} and click Approve.${acknowledgement}`,
					}
				},
				{
					successReason: (result) =>
						`approval_required;acknowledgement=${result.acknowledgementRequired};expires_at=${result.expiresAt}`,
				},
			)
		},
	},
)
