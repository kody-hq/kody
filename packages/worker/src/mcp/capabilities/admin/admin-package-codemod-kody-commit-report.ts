import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

/**
 * Codemod writes before this went through a destructive repo session publish
 * that committed with no parent (fixed by "apply writes only changed text
 * files and keeps the parent commit").
 */
export const codemodParentFixAt = '2026-11-16T16:10:56.000Z'

const count = z.number().int().nonnegative()

const outputSchema = z.object({
	parentFixAt: z.string(),
	byCodemod: z.array(
		z.object({
			codemodId: z.string(),
			packages: count.describe('Live packages a codemod wrote a commit to.'),
			packagesBeforeParentFix: count.describe(
				'Of those, packages written before the parent fix: upper bound on packages given a parentless commit (published-only writes to kody-published kept their parent).',
			),
			packagesStillServingKodyCommit: count.describe(
				'Packages still serving the codemod commit; packageGet reads the serving commit while a publish is held, so it reports kody_commit for them.',
			),
		}),
	),
	packagesBeforeParentFix: count.describe(
		'Distinct live packages any codemod wrote to before the parent fix.',
	),
})

export type PackageCodemodKodyCommitReport = z.infer<typeof outputSchema>

/** Counts only; never package, org, or person ids. */
export async function buildPackageCodemodKodyCommitReport(
	db: D1Database,
): Promise<PackageCodemodKodyCommitReport> {
	const writes = `FROM package_codemod_run_items i
			JOIN package_codemod_runs r ON r.id = i.run_id
			JOIN saved_packages p ON p.id = i.package_id AND p.user_id = i.user_id${andLiveDeletedAtSql('p')}
			LEFT JOIN entity_sources s ON s.id = p.source_id${andLiveDeletedAtSql('s')}
			WHERE i.status IN ('applied', 'reverted') AND i.after_commit IS NOT NULL`
	const rows = await db
		.prepare(
			`SELECT r.codemod_id AS codemod_id,
				COUNT(DISTINCT i.package_id) AS packages,
				COUNT(DISTINCT CASE WHEN i.created_at < ?1 THEN i.package_id END) AS before_fix,
				COUNT(DISTINCT CASE WHEN COALESCE(s.serving_commit, s.published_commit) = i.after_commit THEN i.package_id END) AS serving
			${writes}
			GROUP BY r.codemod_id
			ORDER BY r.codemod_id`,
		)
		.bind(codemodParentFixAt)
		.all<Record<string, unknown>>()
	const total = await db
		.prepare(
			`SELECT COUNT(DISTINCT i.package_id) AS before_fix ${writes} AND i.created_at < ?1`,
		)
		.bind(codemodParentFixAt)
		.first<{ before_fix: number }>()
	return {
		parentFixAt: codemodParentFixAt,
		byCodemod: rows.results.map((row) => ({
			codemodId: String(row['codemod_id']),
			packages: Number(row['packages'] ?? 0),
			packagesBeforeParentFix: Number(row['before_fix'] ?? 0),
			packagesStillServingKodyCommit: Number(row['serving'] ?? 0),
		})),
		packagesBeforeParentFix: Number(total?.before_fix ?? 0),
	}
}

export const adminPackageCodemodKodyCommitReportCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminPackageCodemodKodyCommitReport',
		contextRuns: 'deny',
		description:
			'Read-only counts of live packages each codemod wrote a commit to: how many were written before codemod commits kept their parent (so may have a parentless commit) and how many still serve the codemod commit. Counts only. Admin-only.',
		keywords: [
			'admin',
			'codemod',
			'parentless',
			'root commit',
			'kody commit',
			'blast radius',
			'report',
		],
		tags: ['codemod'],
		inputSchema: z.object({}),
		outputSchema,
		async handler(_args, ctx) {
			await resolveActingAdminPerson(ctx)
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminPackageCodemodKodyCommitReport',
				async () => await buildPackageCodemodKodyCommitReport(ctx.env.APP_DB),
				{
					successReason: (result) =>
						`before_fix=${String(result.packagesBeforeParentFix)}`,
				},
			)
		},
	})
