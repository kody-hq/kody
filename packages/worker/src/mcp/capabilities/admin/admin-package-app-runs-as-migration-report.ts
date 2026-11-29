import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const outputSchema = z.object({
	switchedApps: z
		.number()
		.int()
		.nonnegative()
		.describe(
			'Live app packages whose stored runs-as pick is not their last publisher. They switch to acting as the publisher (or fail closed with no publisher) once the pick is removed.',
		),
	apps: z
		.array(
			z.object({
				org: z.string().describe('Owning org slug.'),
				package: z.string().describe('Package name.'),
				runsAs: z
					.string()
					.describe(
						'Username of the old runs-as pick (their stored id if the account is gone).',
					),
				publisher: z
					.string()
					.nullable()
					.describe(
						'Username of the last publisher (their stored id if the account is gone), or null if no publisher was recorded.',
					),
			}),
		)
		.describe('One row per app that switches, for the migration report.'),
})

export type PackageAppRunsAsMigrationReport = z.infer<typeof outputSchema>

/**
 * Apps whose old runs-as pick differs from their publisher (ADR 0104).
 * Remove when: package_app_authority.runs_as_person_id is dropped (after #5689).
 */
export async function buildPackageAppRunsAsMigrationReport(
	db: D1Database,
): Promise<PackageAppRunsAsMigrationReport> {
	const { results } = await db
		.prepare(
			`SELECT COALESCE(o.slug, a.owner_id) AS org, p.name AS package,
				COALESCE(r.username, a.runs_as_person_id) AS runs_as,
				COALESCE(pub.username, a.published_by_person_id) AS publisher
			FROM package_app_authority a
			JOIN saved_packages p ON p.id = a.package_id AND p.user_id = a.owner_id
			LEFT JOIN orgs o ON o.id = a.owner_id
			LEFT JOIN users r ON r.stable_user_id = a.runs_as_person_id
			LEFT JOIN users pub ON pub.stable_user_id = a.published_by_person_id
			WHERE TRIM(COALESCE(a.runs_as_person_id, '')) != ''
				AND a.runs_as_person_id IS NOT a.published_by_person_id
				AND p.has_app = 1${andLiveDeletedAtSql('p')}
			ORDER BY org, package`,
		)
		.all<{
			org: string
			package: string
			runs_as: string
			publisher: string | null
		}>()
	const apps = results.map((row) => ({
		org: row.org,
		package: row.package,
		runsAs: row.runs_as,
		publisher: row.publisher,
	}))
	return { switchedApps: apps.length, apps }
}

export const adminPackageAppRunsAsMigrationReportCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminPackageAppRunsAsMigrationReport',
		contextRuns: 'deny',
		description:
			'Read-only list of live app packages whose Owner-picked runs-as person is not their last publisher. Those apps now act as their publisher (ADR 0104). Admin-only; the list names orgs, packages, and people, so keep it out of public places.',
		keywords: ['admin', 'package app', 'runs as', 'publisher', 'report'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({}),
		outputSchema,
		async handler(_args, ctx) {
			await resolveActingAdminPerson(ctx)
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminPackageAppRunsAsMigrationReport',
				async () => await buildPackageAppRunsAsMigrationReport(ctx.env.APP_DB),
				{
					successReason: (result) => `apps=${String(result.switchedApps)}`,
				},
			)
		},
	})
