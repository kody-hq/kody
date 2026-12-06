import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { prunePublishedCredentialMappings } from '#worker/repo/prune-published-credential-mappings.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const pageSize = 20

export const adminStaleCredentialMappingsCleanupCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		name: 'adminStaleCredentialMappingsCleanup',
		contextRuns: 'deny',
		description:
			'Admin-only cleanup of credential mapping rows for needs no longer declared by a published package. Examines one page within one org. Defaults to preview, and apply is idempotent and audited. Unreadable needs and packages with an older serving commit are not changed.',
		keywords: ['admin', 'credential', 'mapping', 'stale', 'cleanup'],
		destructive: true,
		inputSchema: z.object({
			org_id: z.string().min(1).describe('The owner org ID to examine.'),
			cursor: z
				.string()
				.min(1)
				.optional()
				.describe('The next_cursor from the previous page.'),
			apply: z
				.boolean()
				.optional()
				.describe('Delete stale rows when true. Defaults to preview.'),
		}),
		outputSchema: z.object({
			applied: z.boolean(),
			packages_scanned: z.number().int().nonnegative(),
			packages_unreadable: z.number().int().nonnegative(),
			stale_count: z.number().int().nonnegative(),
			deleted_count: z.number().int().nonnegative(),
			next_cursor: z.string().nullable(),
		}),
		async handler(args, ctx) {
			const apply = args.apply === true
			return auditAdminCapabilityInvocation(
				ctx,
				'adminStaleCredentialMappingsCleanup',
				async () => {
					const request = ctx.callerContext.request
					if (apply && !request)
						throw new Error('Apply requires a signed-in admin.')
					const audit =
						apply && request
							? orgAuditWriterFromRequest(ctx.env, request)
							: null
					const { results } = await ctx.env.APP_DB.prepare(
						`SELECT p.id, s.id AS source_id, s.published_commit
							 FROM saved_packages p
							 JOIN entity_sources s ON s.id = p.source_id AND s.user_id = p.user_id
							 WHERE p.user_id = ?1 AND p.id > ?2
							   AND p.deleted_at IS NULL AND s.deleted_at IS NULL
							   AND s.published_commit IS NOT NULL
							   AND COALESCE(s.serving_commit, s.published_commit) = s.published_commit
							   AND EXISTS (
								 SELECT 1 FROM credential_mappings m WHERE m.org_id = ?1 AND m.package_id = p.id
							   )
							 ORDER BY p.id LIMIT ?3`,
					)
						.bind(args.org_id, args.cursor ?? '', pageSize + 1)
						.all<{ id: string; source_id: string; published_commit: string }>()
					const packages = results.slice(0, pageSize)
					let deleted = 0
					let stale = 0
					let unreadable = 0
					for (const pkg of packages) {
						const result = await prunePublishedCredentialMappings({
							env: ctx.env,
							ownerId: args.org_id,
							packageId: pkg.id,
							sourceId: pkg.source_id,
							publishedCommit: pkg.published_commit,
							audit,
							apply,
						})
						deleted += result.deleted
						stale += result.stale
						unreadable += Number(result.unreadable)
					}
					return {
						applied: apply,
						packages_scanned: packages.length,
						packages_unreadable: unreadable,
						stale_count: stale,
						deleted_count: deleted,
						next_cursor: results.length > pageSize ? packages.at(-1)!.id : null,
					}
				},
				{
					successReason: (result) =>
						`applied=${result.applied ? 1 : 0};deleted=${result.deleted_count};stale=${result.stale_count}`,
				},
			)
		},
	})
