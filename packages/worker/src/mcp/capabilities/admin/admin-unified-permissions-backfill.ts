import { z } from 'zod'
import { authorizeOrgWide } from '#worker/authorization/authorize.ts'
import { compileAccessForConfer } from '#worker/authorization/access-compile.ts'
import {
	backfillUnifiedPermissions,
	verifyUnifiedPermissions,
} from '#worker/orgs/unified-permissions-backfill.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { adminMutationCapabilityAccess } from './admin-shared.ts'

const cursor = z.object({
	orgId: z.string().min(1),
	afterGrant: z.string().nullable(),
})
const diff = z.object({
	userId: z.string(),
	permission: z.string(),
	resource: z.string().nullable(),
	before: z.boolean(),
	after: z.boolean(),
})

export const adminUnifiedPermissionsBackfillCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		name: 'adminUnifiedPermissionsBackfill',
		contextRuns: 'deny',
		description:
			'Plan tagged concrete grants for the active org, or apply one snapshot page. Requires an org Owner who is also a site admin. Defaults to dry run. Submit nextCursor to continue; use verify to report parity and enablement eligibility without writing.',
		keywords: ['admin', 'permission', 'backfill', 'parity', 'enablement'],
		inputSchema: z.object({
			apply: z.boolean().optional(),
			verify: z.boolean().optional(),
			cursor: cursor.optional(),
		}),
		outputSchema: z.union([
			z.object({
				orgId: z.string().nullable(),
				planned: z.number(),
				written: z.number(),
				applied: z.number(),
				nextCursor: cursor.nullable(),
				grants: z.array(
					z.object({
						member: z.object({ user_id: z.string(), role: z.string() }),
						resource: z.object({ type: z.string(), id: z.string() }),
						permissions: z.array(z.string()).readonly(),
					}),
				),
			}),
			z.object({
				orgId: z.string(),
				decisions: z.number(),
				failures: z.array(diff),
				expectedDeltas: z.array(
					z.object({
						userId: z.string(),
						kind: z.string(),
						permission: z.string().optional(),
					}),
				),
				enablements: z.array(
					z.object({
						id: z.string(),
						enablerUserId: z.string(),
						triggerKind: z.string(),
						state: z.string(),
						eligible: z.boolean(),
						legacyEligible: z.boolean().nullable(),
						change: z.enum(['unchanged', 'lost', 'gained']),
						packageId: z.string(),
						instanceId: z.string(),
						credentialIds: z.array(z.string()),
						pause: z
							.object({
								reason: z.string(),
								permission: z.string().nullable(),
								resourceType: z.string().nullable(),
								resourceId: z.string().nullable(),
								credentialId: z.string().nullable(),
							})
							.nullable(),
					}),
				),
			}),
		]),
		async handler(args, ctx) {
			const request = requireMcpRequest(ctx.callerContext)
			if (
				!request.actor ||
				request.credential.profileId ||
				request.credential.scopes !== null ||
				!['session', 'mcp-oauth', 'cli'].includes(request.credential.kind)
			) {
				throw new Error('The active org Owner is required.')
			}
			const orgId = request.org.id
			const { role } = await compileAccessForConfer({
				db: ctx.env.APP_DB,
				orgId,
				userId: request.actor.userId,
				now: new Date().toISOString(),
				through: null,
			})
			if (role !== 'owner') throw new Error('The active org Owner is required.')
			if (args.verify) {
				if (args.apply || args.cursor)
					throw new Error('Verify cannot apply or paginate writes.')
				return verifyUnifiedPermissions({ env: ctx.env, orgId })
			}
			if (args.apply === true)
				await authorizeOrgWide({ env: ctx.env, request }, 'org:write')
			return backfillUnifiedPermissions({
				env: ctx.env,
				orgId,
				cursor: args.cursor,
				mode: args.apply === true ? 'apply' : 'dry_run',
				actorUserId: request.actor.userId,
			})
		},
	},
)
