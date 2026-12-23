import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { noteCredentialMappingWritesCommitted } from '#worker/credentials/credential-mappings.ts'
import { readGrandfatheredBinding } from '#worker/credentials/grandfathered-credential-binding.ts'
import { readLegacyPlaceholderBaseline } from '#worker/credentials/legacy-migration-sites.ts'
import { publishedSourceSnapshotFilesMatch } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { adminMutationCapabilityAccess } from './admin-shared.ts'

const eligibleLineage = `p.id = m.package_id AND p.user_id = m.org_id AND p.deleted_at IS NULL
	AND s.user_id = p.user_id AND s.entity_id = p.id AND s.deleted_at IS NULL
	AND s.serving_commit = ?4 AND s.previous_serving_commit = ?3
	AND o.commit_sha = ?3 AND json_extract(o.details_json, '$.outcome') = 'bound'
	AND json_type(o.details_json, '$.baselineCommit') = 'text'`
const lineageTables = `saved_packages p JOIN entity_sources s ON s.id = p.source_id
	JOIN legacy_credential_migration_outcomes o ON o.org_id = m.org_id
		AND o.package_id = m.package_id AND o.need_key = m.need_key`
const eligibleMapping = `m.package_id = ?1 AND m.need_key = ?2
	AND m.target = 'org' AND m.updated_by_user_id IS NULL
	AND CASE WHEN json_valid(m.grandfathered_json) THEN
		json_type(m.grandfathered_json, '$.revision') IS NULL
		OR json_extract(m.grandfathered_json, '$.revision') = ?3 END
	AND m.created_at = m.updated_at`

export const adminLegacyMigrationRollbackCleanupCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		name: 'adminLegacyMigrationRollbackCleanup',
		contextRuns: 'deny',
		destructive: true,
		idempotent: true,
		description:
			'Preview cleanup of a grandfathered credential mapping left by a legacy migration rollback. Pass dryRun: false to remove it and audit the operator cleanup without recording an owner decision.',
		inputSchema: z.object({
			packageId: z.string().trim().min(1).describe('Saved package ID.'),
			needKey: z.string().trim().min(1).describe('Credential need key.'),
			restoredRevision: z
				.string()
				.trim()
				.min(1)
				.describe('Current serving revision created by the restore.'),
			abandonedRevision: z
				.string()
				.trim()
				.min(1)
				.describe('Previous serving revision that auto-bound the need.'),
			dryRun: z.boolean().default(true),
		}),
		outputSchema: z.object({
			dryRun: z.boolean(),
			mappingId: z.string().nullable(),
			removed: z.boolean(),
		}),
		async handler(
			{
				packageId,
				needKey,
				restoredRevision: restored,
				abandonedRevision: abandoned,
				dryRun,
			},
			ctx,
		) {
			const actor = ctx.callerContext.user
			if (!actor)
				throw new McpCallerError('Cleanup requires a signed-in admin.')
			const db = ctx.env.APP_DB
			const mapping = await db
				.prepare(
					`SELECT m.id, m.org_id, m.grandfathered_json, s.id AS source_id,
						json_extract(o.details_json, '$.baselineCommit') AS baseline_commit
					FROM credential_mappings m, ${lineageTables}
					WHERE ${eligibleMapping} AND ${eligibleLineage} LIMIT 2`,
				)
				.bind(packageId, needKey, abandoned, restored)
				.all<{
					id: string
					org_id: string
					grandfathered_json: string
					source_id: string
					baseline_commit: string
				}>()
			if (mapping.results.length > 1)
				throw new McpCallerError('The rollback mapping is ambiguous.')
			const row = mapping.results[0]
			const none = { dryRun, mappingId: null, removed: false }
			if (!row || !readGrandfatheredBinding(row.grandfathered_json)) return none
			const candidate = row
			if (candidate.baseline_commit === abandoned || restored === abandoned)
				return none
			const source = await readEntitySourceById(db, candidate.source_id)
			if (!source || source.serving_commit !== restored) return none
			const [baseline, current] = await Promise.all(
				[candidate.baseline_commit, restored].map((servingCommit) =>
					readLegacyPlaceholderBaseline({
						env: ctx.env,
						source,
						servingCommit,
					}),
				),
			)
			if (
				!baseline ||
				!current ||
				[baseline, current].some(
					(snapshot) =>
						snapshot.repoId !== source.repo_id ||
						snapshot.entityId !== source.entity_id ||
						snapshot.manifestPath !== source.manifest_path ||
						snapshot.sourceRoot !== source.source_root,
				) ||
				!publishedSourceSnapshotFilesMatch(baseline, current.files)
			)
				return none
			const mappingId = candidate.id
			if (dryRun) return { dryRun, mappingId, removed: false }
			const audit = planOrgAuditOutbox(
				{
					actorUserId: actor.userId,
					actorUsername: actor.username ?? null,
					credentialKind: ctx.callerContext.request?.credential.kind ?? null,
					credentialId: ctx.callerContext.request?.credential.id ?? null,
				},
				{
					orgId: candidate.org_id,
					action: 'admin.credential_mapping.rollback_cleanup',
					resourceType: 'package',
					resourceId: packageId,
					details: { mappingId, needKey, abandoned, restored },
				},
			)
			const [, queued] = await db.batch([
				db
					.prepare(`UPDATE credential_mappings AS m
					SET grandfathered_json = json_set(m.grandfathered_json, '$.revision', ?3)
					WHERE ${eligibleMapping} AND m.id = ?5 AND m.org_id = ?6
						AND m.grandfathered_json = ?7
						AND EXISTS (SELECT 1 FROM ${lineageTables} WHERE ${eligibleLineage}
							AND json_extract(o.details_json, '$.baselineCommit') = ?8
							AND s.id = ?9 AND s.repo_id = ?10
							AND s.manifest_path = ?11 AND s.source_root = ?12)`)
					.bind(
						packageId,
						needKey,
						abandoned,
						restored,
						candidate.id,
						candidate.org_id,
						candidate.grandfathered_json,
						candidate.baseline_commit,
						candidate.source_id,
						source.repo_id,
						source.manifest_path,
						source.source_root,
					),
				orgAuditOutboxInsertStatement(db, audit, { onlyIfChanged: true }),
				db
					.prepare(`DELETE FROM grandfathered_mapping_rollback
					WHERE id = ? AND org_id = ? AND package_id = ? AND revision = ?
						AND changes() = 1`)
					.bind(candidate.id, candidate.org_id, packageId, abandoned),
			])
			const removed = Number(queued?.meta.changes) === 1
			if (removed) noteCredentialMappingWritesCommitted(db)
			return { dryRun, mappingId, removed }
		},
	})
