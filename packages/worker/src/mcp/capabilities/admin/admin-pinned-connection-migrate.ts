import { z } from 'zod'
import {
	migratePinnedConnections,
	scanPinnedConnectionNameReferences,
} from '#worker/integrations/pinned-connection-migration.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const nameReference = z.object({ source: z.string(), count: z.number() })

export const adminPinnedConnectionMigrateCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		idempotent: true,
		contextRuns: 'deny',
		name: 'adminPinnedConnectionMigrate',
		description:
			'Admin-only move of legacy member OAuth connections to their app org. First dryRun and check published code for direct name references, then apply with the same rename overrides. Stable IDs, destination package bindings and token values are retained. scanName inspects persisted D1 binding selections without moving anything. Continue with nextCursor or retry blocked rows from the beginning.',
		keywords: ['admin', 'OAuth', 'member connection', 'credential migration'],
		inputSchema: z
			.object({
				mode: z.enum(['dryRun', 'apply', 'scanName']).default('dryRun'),
				name: z.string().min(1).max(100).optional(),
				afterId: z.string().min(1).optional(),
				limit: z.number().int().min(1).max(10).default(5),
				rename: z.record(z.string(), z.string().min(1).max(100)).optional(),
			})
			.refine((input) => input.mode !== 'scanName' || input.name !== undefined),
		outputSchema: z.union([
			z.object({ nameReferences: z.array(nameReference) }),
			z.object({
				entries: z.array(
					z.object({
						credentialId: z.string(),
						fromOrg: z.string(),
						toOrg: z.string(),
						oldName: z.string(),
						newName: z.string().nullable(),
						status: z.enum(['planned', 'moved', 'blocked']),
						reasons: z.array(z.string()),
						nameReferences: z.array(nameReference),
					}),
				),
				nextCursor: z.string().nullable(),
			}),
		]),
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPinnedConnectionMigrate',
				async () => {
					if (args.mode === 'scanName') {
						return {
							nameReferences: await scanPinnedConnectionNameReferences(
								ctx.env.APP_DB,
								args.name!,
							),
						}
					}
					return migratePinnedConnections({
						...args,
						mode: args.mode,
						env: ctx.env,
						audit: orgAuditWriterFromCaller(ctx.env, ctx.callerContext),
					})
				},
			)
		},
	},
)
