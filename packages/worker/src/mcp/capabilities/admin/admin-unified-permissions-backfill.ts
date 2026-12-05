import { z } from 'zod'
import { authorizeOrgWide } from '#worker/authorization/authorize.ts'
import { compileAccessForConfer } from '#worker/authorization/access-compile.ts'
import {
	backfillProgressSchema,
	readBackfillProgress,
	requestPermissionBackfill,
} from '#worker/orgs/unified-permission-backfill-ledger.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { adminMutationCapabilityAccess } from './admin-shared.ts'

export const adminUnifiedPermissionsBackfillCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		name: 'adminUnifiedPermissionsBackfill',
		contextRuns: 'deny',
		description:
			'Read progress or start or resume unified permission backfill for the active org. Requires an org Owner who is also a site admin.',
		keywords: ['admin', 'permission', 'backfill', 'parity', 'enablement'],
		inputSchema: z.object({ apply: z.boolean().optional() }),
		outputSchema: z.object({
			workflowId: z.string().optional(),
			progress: backfillProgressSchema.nullable(),
		}),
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
			if (!args.apply)
				return { progress: await readBackfillProgress(ctx.env.APP_DB, orgId) }
			await authorizeOrgWide({ env: ctx.env, request }, 'org:write')
			return requestPermissionBackfill(ctx.env, orgId, request.actor.userId)
		},
	},
)
