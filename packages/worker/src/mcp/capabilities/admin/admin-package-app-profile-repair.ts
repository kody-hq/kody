import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { recordPackageAppPublisher } from '#worker/package-runtime/package-app-authority.ts'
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
	'pending',
	'granted',
	'needs-approval',
	'missing',
	'skipped',
	'failed',
] as const

const outputSchema = z.object({
	applied: z.boolean(),
	counts: z.record(z.enum(statusNames), z.number().int().nonnegative()),
	apps: z.array(
		z.object({
			org: z.string(),
			package: z.string(),
			reason: z.enum(['personal-org-no-publisher', 'profile-denied']),
			status: z.enum(statusNames),
			detail: z.array(z.string()),
		}),
	),
})

type Repair = z.infer<typeof outputSchema>

type Candidate = {
	owner_id: string
	package_id: string
	publisher_id: string
	org: string
	package: string
	reason: Repair['apps'][number]['reason']
}

const liveAppJoin = `JOIN saved_packages p ON p.id = a.package_id AND p.user_id = a.owner_id
	LEFT JOIN orgs o ON o.id = a.owner_id${andLiveDeletedAtSql('o')}`

/**
 * One-off (ADR 0104): reconciles a live app's profile the way republishing
 * its live commit as `publisher_id` does. A personal org's app with no recorded
 * publisher acts as the org owner, the one person who can publish there.
 * Remove when: it has run once in production.
 */
export async function repairPackageAppProfiles(input: {
	env: Env
	baseUrl: string
	apply: boolean
}): Promise<Repair> {
	const db = input.env.APP_DB
	const { results: personal } = await db
		.prepare(
			`SELECT p.user_id AS owner_id, p.id AS package_id,
				u.stable_user_id AS publisher_id,
				COALESCE(o.slug, p.user_id) AS org, p.name AS package
			FROM saved_packages p
			LEFT JOIN package_app_authority a
				ON a.package_id = p.id AND a.owner_id = p.user_id
			LEFT JOIN orgs o ON o.id = p.user_id${andLiveDeletedAtSql('o')}
			JOIN users u ON (u.personal_org_id = p.user_id OR u.stable_user_id = p.user_id)
				AND u.suspended_at IS NULL AND u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
			WHERE TRIM(COALESCE(a.published_by_person_id, '')) = ''
				AND p.has_app = 1${andLiveDeletedAtSql('p')}
			ORDER BY p.user_id, p.id`,
		)
		.all<Omit<Candidate, 'reason'>>()
	const { results: denied } = await db
		.prepare(
			`SELECT a.owner_id, a.package_id, a.published_by_person_id AS publisher_id,
				COALESCE(o.slug, a.owner_id) AS org, p.name AS package
			FROM package_app_authority a
			${liveAppJoin}
			WHERE TRIM(COALESCE(a.published_by_person_id, '')) != ''
				AND p.has_app = 1${andLiveDeletedAtSql('p')}
				AND EXISTS (
					SELECT 1 FROM package_app_authority_rejections r
					WHERE r.package_id = a.package_id AND r.owner_id = a.owner_id
						AND r.difference_kind = 'profile_denied'
						AND r.last_seen_at > COALESCE(a.profile_grants_applied_at, '')
				)
			ORDER BY a.owner_id, a.package_id`,
		)
		.all<Omit<Candidate, 'reason'>>()
	const candidates: Array<Candidate> = [
		...personal.map((row) => ({
			...row,
			reason: 'personal-org-no-publisher' as const,
		})),
		...denied.map((row) => ({ ...row, reason: 'profile-denied' as const })),
	]
	const counts = Object.fromEntries(
		statusNames.map((name) => [name, 0]),
	) as Repair['counts']
	const apps: Repair['apps'] = []
	for (const row of candidates) {
		const app = { org: row.org, package: row.package, reason: row.reason }
		try {
			const source = await getEntitySourceByEntity(db, {
				userId: ownerIdFromStored(row.owner_id),
				entityKind: 'package',
				entityId: row.package_id,
			})
			if (!source?.published_commit) throw new Error('Not published.')
			if (source.held_commit != null) {
				counts.skipped += 1
				apps.push({
					...app,
					status: 'skipped',
					detail: ['A held release awaits owner approval.'],
				})
				continue
			}
			if (!input.apply) {
				counts.pending += 1
				apps.push({ ...app, status: 'pending', detail: [] })
				continue
			}
			const snapshot = await readPublishedSourceSnapshot({
				env: input.env,
				sourceId: source.id,
				publishedCommit: source.published_commit,
			})
			if (!snapshot) throw new Error('No published source snapshot.')
			const result = await reconcilePackageAppProfile({
				env: input.env,
				source,
				publishedCommit: source.published_commit,
				publisherId: row.publisher_id,
				files: snapshot.files,
				baseUrl: input.baseUrl,
			})
			if (
				row.reason === 'personal-org-no-publisher' &&
				result.status !== 'missing'
			) {
				await recordPackageAppPublisher({
					db,
					scope: {
						orgId: ownerIdFromStored(row.owner_id),
						packageId: row.package_id,
					},
					personId: row.publisher_id,
				})
			}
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
			console.error('package app profile repair failed', {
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
	return { applied: input.apply, counts, apps }
}

export const adminPackageAppProfileRepairCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminPackageAppProfileRepair',
		contextRuns: 'deny',
		description:
			'One-off: reconcile the hidden app profile of live app packages in personal orgs with no recorded publisher (as the org owner) or whose calls were denied since their grants were last applied (as the recorded publisher), exactly as republishing their live commit as that person would (ADR 0104). Lists the apps without changing anything unless `apply` is true. Admin-only; the list names orgs and packages, so keep it out of public places.',
		keywords: ['admin', 'package app', 'profile', 'repair', 'runs as'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			apply: z
				.boolean()
				.default(false)
				.describe('False lists the apps; true reconciles them.'),
		}),
		outputSchema,
		async handler(args, ctx) {
			await resolveActingAdminPerson(ctx)
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminPackageAppProfileRepair',
				async () =>
					await repairPackageAppProfiles({
						env: ctx.env,
						baseUrl: ctx.callerContext.baseUrl,
						apply: args.apply,
					}),
				{
					successReason: (result) =>
						`applied=${String(result.applied)} apps=${String(result.apps.length)}`,
				},
			)
		},
	},
)
