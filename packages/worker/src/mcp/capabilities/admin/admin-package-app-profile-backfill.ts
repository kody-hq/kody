import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { reconcilePackageAppProfile } from '#worker/package-runtime/package-app-profile-publish.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceByEntity } from '#worker/repo/entity-sources.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const statusNames = [
	'granted',
	'needs-approval',
	'missing',
	'skipped',
	'failed',
] as const

const outputSchema = z.object({
	processed: z.number().int().nonnegative(),
	remaining: z
		.number()
		.int()
		.nonnegative()
		.describe('Apps still without reconciled profile grants; run again.'),
	counts: z.record(z.enum(statusNames), z.number().int().nonnegative()),
	apps: z
		.array(
			z.object({
				org: z.string(),
				package: z.string(),
				status: z.enum(statusNames),
				detail: z
					.array(z.string())
					.describe('Missing grants, approval reasons, or the error.'),
			}),
		)
		.describe('One row per app processed in this run.'),
})

type Backfill = z.infer<typeof outputSchema>

const pendingAppsFrom = `FROM package_app_authority a
	JOIN saved_packages p ON p.id = a.package_id AND p.user_id = a.owner_id`
const pendingAppsWhere = `WHERE TRIM(COALESCE(a.published_by_person_id, '')) != ''
		AND (
			a.profile_grants_commit IS NULL
			OR NOT EXISTS (
				SELECT 1 FROM profiles pr
				WHERE pr.id = a.profile_id
					AND pr.acting_user_id = a.published_by_person_id
					AND pr.revoked_at IS NULL
			)
		)
		AND p.has_app = 1${andLiveDeletedAtSql('p')}`

/**
 * Gives apps published before every publish built an app profile the profile
 * a republish of their live commit would (ADR 0104).
 * Remove when: the profiles flag is removed (#5694).
 */
export async function backfillPackageAppProfiles(input: {
	env: Env
	limit: number
}): Promise<Backfill> {
	const db = input.env.APP_DB
	const { results } = await db
		.prepare(
			`SELECT a.owner_id, a.package_id, a.published_by_person_id,
				COALESCE(o.slug, a.owner_id) AS org, p.name AS package
			${pendingAppsFrom}
			LEFT JOIN orgs o ON o.id = a.owner_id
			${pendingAppsWhere}
			ORDER BY a.owner_id, a.package_id LIMIT ?`,
		)
		.bind(input.limit)
		.all<{
			owner_id: string
			package_id: string
			published_by_person_id: string
			org: string
			package: string
		}>()
	const counts = Object.fromEntries(
		statusNames.map((name) => [name, 0]),
	) as Backfill['counts']
	const apps: Backfill['apps'] = []
	for (const row of results) {
		const app = { org: row.org, package: row.package }
		try {
			// A publish that finished since the batch was read owns the profile.
			const current = await db
				.prepare(
					`SELECT published_by_person_id FROM package_app_authority
					 WHERE package_id = ? AND owner_id = ?`,
				)
				.bind(row.package_id, row.owner_id)
				.first<{ published_by_person_id: string | null }>()
			if (current?.published_by_person_id !== row.published_by_person_id) {
				counts.skipped += 1
				apps.push({
					...app,
					status: 'skipped',
					detail: ['Republished meanwhile.'],
				})
				continue
			}
			const source = await getEntitySourceByEntity(db, {
				userId: ownerIdFromStored(row.owner_id),
				entityKind: 'package',
				entityId: row.package_id,
			})
			const snapshot = source
				? await readPublishedSourceSnapshot({
						env: input.env,
						sourceId: source.id,
						publishedCommit: source.published_commit,
					})
				: null
			if (!source?.published_commit || !snapshot) {
				throw new Error('No published source snapshot.')
			}
			const result = await reconcilePackageAppProfile({
				env: input.env,
				source,
				publishedCommit: source.published_commit,
				publisherId: row.published_by_person_id,
				files: snapshot.files,
				baseUrl: source.source_root,
			})
			counts[result.status] += 1
			apps.push({
				...app,
				status: result.status,
				detail:
					result.status === 'missing'
						? result.missing.map((need) => need.label)
						: result.status === 'needs-approval'
							? result.reasons
							: [],
			})
		} catch (error) {
			console.error('package app profile backfill failed', {
				packageId: row.package_id,
				error,
			})
			counts.failed += 1
			apps.push({
				...app,
				status: 'failed',
				detail: [error instanceof Error ? error.message : String(error)],
			})
		}
	}
	const remaining = await db
		.prepare(`SELECT COUNT(*) AS n ${pendingAppsFrom} ${pendingAppsWhere}`)
		.first<{ n: number }>()
	return {
		processed: results.length,
		remaining: remaining?.n ?? 0,
		counts,
		apps,
	}
}

export const adminPackageAppProfileBackfillCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPackageAppProfileBackfill',
		contextRuns: 'deny',
		description:
			'One-off: reconcile the hidden app profile of live app packages whose grants were never reconciled, exactly as republishing their live commit as the recorded publisher would (ADR 0104). Re-runnable; apps that fail stay pending. Admin-only; the list names orgs and packages, so keep it out of public places.',
		keywords: ['admin', 'package app', 'profile', 'backfill'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			limit: z.number().int().min(1).max(200).default(50),
		}),
		outputSchema,
		async handler(args, ctx) {
			await resolveActingAdminPerson(ctx)
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminPackageAppProfileBackfill',
				async () =>
					await backfillPackageAppProfiles({ env: ctx.env, limit: args.limit }),
				{
					successReason: (result) =>
						`processed=${String(result.processed)} remaining=${String(result.remaining)}`,
				},
			)
		},
	},
)
