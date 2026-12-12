import { z } from 'zod'
import {
	cleanupOrphanedPackageEntitySources,
	orphanedEntitySourcesDefaultMinAgeMinutes,
	orphanedEntitySourcesMaxLimit,
	orphanedEntitySourcesMaxSourceIds,
} from '#worker/package-registry/orphan-entity-sources.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const orphanedEntitySourceSchema = z.object({
	id: z.string(),
	user_id: z.string(),
	entity_id: z.string(),
	repo_id: z.string(),
	published_commit: z.string().nullable(),
	serving_commit: z.string().nullable(),
	created_at: z.string(),
	updated_at: z.string(),
})

export const adminOrphanEntitySourcesCleanupCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminOrphanEntitySourcesCleanup',
		contextRuns: 'deny',
		description: `Admin-only maintenance for orphaned package entity_sources rows: live \`entity_kind = "package"\` rows older than min_age_minutes (default ${orphanedEntitySourcesDefaultMinAgeMinutes}m to protect in-flight saves, forks, and copies) whose package has no saved_packages row (soft-deleted packages count as present) and no community_forks row reserving the source or package id. apply defaults to false (preview). When true, atomically soft-deletes each matching row (setting deleted_at without dropping data or touching live package history), skipping any row claimed concurrently. Optional source_ids restricts the scan to those ids (max ${orphanedEntitySourcesMaxSourceIds}). Audited.`,
		keywords: [
			'admin',
			'package',
			'entity_sources',
			'source',
			'orphan',
			'cleanup',
			'maintenance',
		],
		destructive: true,
		inputSchema: z.object({
			apply: z
				.boolean()
				.optional()
				.describe(
					'When true, soft-delete the listed orphan entity_sources rows. Defaults to false (preview only).',
				),
			limit: z
				.number()
				.int()
				.min(1)
				.max(orphanedEntitySourcesMaxLimit)
				.optional()
				.describe(
					`Max orphan entity_sources rows to preview or soft-delete in one call (default ${orphanedEntitySourcesMaxLimit}).`,
				),
			source_ids: z
				.array(z.string().min(1))
				.min(1)
				.max(orphanedEntitySourcesMaxSourceIds)
				.optional()
				.describe(
					`Optional entity_sources row ids to inspect (max ${orphanedEntitySourcesMaxSourceIds}). When set, only those ids that are true orphans are previewed or soft-deleted.`,
				),
			min_age_minutes: z
				.number()
				.int()
				.min(1)
				.optional()
				.describe(
					`Minimum age in minutes before an unclaimed source is considered orphaned (default ${orphanedEntitySourcesDefaultMinAgeMinutes}).`,
				),
		}),
		outputSchema: z.object({
			applied: z.boolean(),
			soft_deleted_count: z.number().int().nonnegative(),
			skipped_count: z.number().int().nonnegative(),
			orphans: z.array(orphanedEntitySourceSchema),
		}),
		async handler(args, ctx) {
			const apply = args.apply === true
			return auditAdminCapabilityInvocation(
				ctx,
				'adminOrphanEntitySourcesCleanup',
				async () => {
					const result = await cleanupOrphanedPackageEntitySources({
						env: ctx.env,
						apply,
						limit: args.limit,
						sourceIds: args.source_ids,
						minAgeMinutes: args.min_age_minutes,
					})
					return {
						applied: result.applied,
						soft_deleted_count: result.softDeletedCount,
						skipped_count: result.skippedCount,
						orphans: result.orphans.map((orphan) => ({
							id: orphan.id,
							user_id: orphan.userId,
							entity_id: orphan.entityId,
							repo_id: orphan.repoId,
							published_commit: orphan.publishedCommit,
							serving_commit: orphan.servingCommit,
							created_at: orphan.createdAt,
							updated_at: orphan.updatedAt,
						})),
					}
				},
				{
					successReason: (result) =>
						`applied=${result.applied ? 1 : 0};soft_deleted=${result.soft_deleted_count};skipped=${result.skipped_count};orphans=${result.orphans.length}`,
				},
			)
		},
	},
)
