import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	createOrg,
	OrgSlugValidationError,
} from '#worker/orgs/access-writes.ts'
import {
	orgAuditWriterForPerson,
	orgAuditWriterFromRequest,
} from '#worker/orgs/org-audit.ts'
import { orgProfileVisibilitySchema } from '#worker/orgs/org-profile-visibility-schema.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const inputSchema = z.object({
	slug: z
		.string()
		.min(1)
		.describe('Reserved kody-prefixed handle, for example kody-ops.'),
	display_name: z.string().min(1).max(80).optional(),
	profile_visibility: orgProfileVisibilitySchema.default('private'),
	reason: z.string().min(1).max(500),
})

const outputSchema = z.object({
	org: z.object({
		id: z.string(),
		slug: z.string(),
		profile_visibility: orgProfileVisibilitySchema,
	}),
})

export const adminFirstPartyOrgCreateCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminFirstPartyOrgCreate',
		contextRuns: 'deny',
		description:
			'Create a first-party organization on a reserved kody-prefixed handle (for example kody-ops). The calling site admin becomes its owner. Uses the same create path as orgCreate but skips only the reserved-name check and the free-org cap; the handle stays reserved for everyone else. Give it a plan with adminOrgPlanSet and add its id to FIRST_PARTY_ORG_IDS. Requires a reason and writes platform and organization audit events.',
		keywords: [
			'admin',
			'org',
			'organization',
			'create',
			'first-party',
			'reserved',
		],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			const admin = await resolveActingAdminPerson(ctx)
			const audit = ctx.callerContext.request
				? orgAuditWriterFromRequest(ctx.env, ctx.callerContext.request)
				: orgAuditWriterForPerson(ctx.env, {
						userId: admin.stableUserId,
						username: admin.username,
					})
			return auditAdminCapabilityInvocation(
				ctx,
				'adminFirstPartyOrgCreate',
				async () => {
					try {
						const created = await createOrg({
							db: ctx.env.APP_DB,
							env: ctx.env,
							slug: args.slug,
							displayName: args.display_name,
							profileVisibility: args.profile_visibility,
							createdByUserId: admin.stableUserId,
							audit: {
								...audit,
								actorUserId: audit.actorUserId ?? admin.stableUserId,
							},
							firstParty: { reason: args.reason },
						})
						return {
							org: {
								id: created.id,
								slug: created.slug,
								profile_visibility: created.profileVisibility,
							},
						}
					} catch (error) {
						if (error instanceof OrgSlugValidationError) {
							throw new McpCallerError(error.message, { cause: error })
						}
						throw error
					}
				},
				{
					successReason: (result) =>
						`org_id=${result.org.id};slug=${result.org.slug};reason=${args.reason}`,
				},
			)
		},
	},
)
