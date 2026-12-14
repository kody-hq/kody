import { z } from 'zod'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { parseCredentialMappingIds } from '#worker/credentials/credential-mappings.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	applyPublishedCredentialMappingPrune,
	planPublishedCredentialMappingPrune,
} from '#worker/repo/prune-published-credential-mappings.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const pageSize = 20

async function credentialNames(
	db: D1Database,
	orgId: string,
	ids: ReadonlyArray<string>,
) {
	if (!ids.length) return new Map<string, string>()
	const { results } = await db
		.prepare(
			`WITH wanted AS (SELECT value FROM json_each(?2))
			 SELECT e.id, e.name FROM secret_entries e
			 JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE b.user_id = ?1 AND e.id IN wanted AND e.deleted_at IS NULL AND b.deleted_at IS NULL
			 UNION ALL
			 SELECT id, name FROM user_integrations
			 WHERE user_id = ?1 AND id IN wanted AND deleted_at IS NULL
			 UNION ALL
			 SELECT id, name FROM mcp_server_settings
			 WHERE user_id = ?1 AND id IN wanted AND deleted_at IS NULL`,
		)
		.bind(orgId, JSON.stringify(ids))
		.all<{ id: string; name: string }>()
	return new Map(results.map((row) => [row.id, row.name]))
}

export const adminStaleCredentialMappingsCleanupCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		name: 'adminStaleCredentialMappingsCleanup',
		contextRuns: 'deny',
		description:
			'Preview stale credential mappings for one page of packages in an org. A need must be absent from the package and its checked dependency versions. If any credential dependency scan is incomplete, the entire page is refused. To delete the reviewed rows, apply the same page with its fingerprint. Apply is audited; packages serving an older commit are skipped.',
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
			expectedFingerprint: z
				.string()
				.min(1)
				.optional()
				.describe(
					'On apply, require the fingerprint from a preview of this org and cursor.',
				),
		}),
		outputSchema: z.object({
			applied: z.boolean(),
			packages_scanned: z.number().int().nonnegative(),
			packages_unreadable: z.number().int().nonnegative(),
			stale_count: z.number().int().nonnegative(),
			deleted_count: z.number().int().nonnegative(),
			fingerprint: z
				.string()
				.describe('Fingerprint of this page before any deletes.'),
			stale_mappings: z
				.array(
					z.object({
						package: z.string(),
						need: z.string(),
						credentials: z.array(
							z.object({ id: z.string(), name: z.string().nullable() }),
						),
						mapping_id: z.string(),
						target: z.string(),
						reason: z.string(),
					}),
				)
				.describe(
					'Stale rows in preview, or only successfully deleted rows on apply.',
				),
			unreadable_packages: z.array(
				z.object({ package: z.string(), reason: z.string() }),
			),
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
						`SELECT p.id, p.name, s.id AS source_id, s.published_commit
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
						.all<{
							id: string
							name: string
							source_id: string
							published_commit: string
						}>()
					const packages = results.slice(0, pageSize)
					const plans = []
					for (const pkg of packages) {
						const scope = {
							env: ctx.env,
							ownerId: args.org_id,
							packageId: pkg.id,
							sourceId: pkg.source_id,
							publishedCommit: pkg.published_commit,
						}
						const plan = await planPublishedCredentialMappingPrune(scope)
						if (plan.unreadableReason) {
							throw new McpCallerError(
								`Credential cleanup refused: the scan is incomplete for ${pkg.name}. ${plan.unreadableReason} No mappings were returned or deleted. Retry this page after the scan can complete.`,
							)
						}
						if (plan.rows.length) plans.push({ pkg, scope, ...plan })
					}
					const candidates = plans.flatMap(({ pkg, rows, checkedVersions }) =>
						rows.map((row) => ({ pkg, row, checkedVersions })),
					)
					const fingerprint = await sha256Hex(
						JSON.stringify({
							org: args.org_id,
							cursor: args.cursor ?? '',
							dependencies: plans.map(({ pkg, dependencyVersions }) => [
								pkg.id,
								dependencyVersions,
							]),
							unreadable: [],
							rows: candidates.toSorted((a, b) =>
								a.row.id.localeCompare(b.row.id),
							),
						}),
					)
					if (
						apply &&
						args.expectedFingerprint !== undefined &&
						args.expectedFingerprint !== fingerprint
					) {
						throw new McpCallerError(
							'Stale credential mappings changed since preview. Run a new preview before applying. No mappings were deleted.',
						)
					}
					const names = await credentialNames(ctx.env.APP_DB, args.org_id, [
						...new Set(
							candidates.flatMap(
								({ row }) =>
									parseCredentialMappingIds(row.credential_ids_json) ?? [],
							),
						),
					])
					const deletedIds = new Set<string>()
					if (audit) {
						for (const plan of plans) {
							const deleted = await applyPublishedCredentialMappingPrune(
								{ ...plan.scope, audit },
								plan,
							)
							for (const row of deleted) deletedIds.add(row.id)
						}
					}
					return {
						applied: apply,
						packages_scanned: packages.length,
						packages_unreadable: 0,
						stale_count: candidates.length,
						deleted_count: deletedIds.size,
						fingerprint,
						stale_mappings: candidates
							.filter(({ row }) => !apply || deletedIds.has(row.id))
							.map(({ pkg, row, checkedVersions }) => ({
								package: pkg.name,
								need: row.need_key,
								credentials: (
									parseCredentialMappingIds(row.credential_ids_json) ?? []
								).map((id) => ({ id, name: names.get(id) ?? null })),
								mapping_id: row.id,
								target: row.target,
								reason: `No checked package version declares or resolves this need. Checked stored credential needs and manifests for: ${checkedVersions.map(([source, commit]) => `${source}@${commit}`).join(', ')}.`,
							})),
						unreadable_packages: [],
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
