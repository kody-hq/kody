import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	readLegacyMigrationEvidence,
	readLegacyPlaceholderBaseline,
} from './legacy-migration-sites.ts'

const livePackageSource = `
	FROM saved_packages p
	JOIN entity_sources s ON s.id = p.source_id AND s.entity_id = p.id AND s.user_id = p.user_id
	WHERE p.id = ?1 AND p.user_id = ?2 AND p.deleted_at IS NULL AND s.deleted_at IS NULL
		AND s.entity_kind = 'package'`

export async function planServingLegacyMigrationApprovals(input: {
	env: Env
	source: EntitySourceRow
	commit: string
}) {
	const { env, source, commit } = input
	if (!source.serving_commit || source.serving_commit === commit) return []
	const next = await readLegacyPlaceholderBaseline({
		env,
		source,
		servingCommit: commit,
	})
	if (!next) return []
	const evidence = await readLegacyMigrationEvidence({
		env,
		source: {
			...source,
			manifest_path: next.manifestPath,
			source_root: next.sourceRoot,
		},
		nextCommit: commit,
		files: next.files,
	})
	if (
		evidence.status !== 'compared' ||
		!evidence.complete ||
		!evidence.declaredNeedKeys.length
	)
		return []
	return [
		env.APP_DB.prepare(
			`INSERT INTO legacy_credential_migration_approvals
				(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			SELECT ?2, ?1, ?3, ?4, a.need_key, a.baseline_commit_sha
			FROM legacy_credential_migration_approvals a
			WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.source_id = ?3
				AND a.commit_sha = ?5 AND a.approved = 0
				AND a.need_key IN (SELECT value FROM json_each(?6))
				AND EXISTS (SELECT 1 ${livePackageSource}
					AND s.id = ?3 AND s.published_commit = ?4 AND s.serving_commit = ?4)
			ON CONFLICT DO NOTHING`,
		).bind(
			source.entity_id,
			source.user_id,
			source.id,
			commit,
			evidence.servingCommit,
			JSON.stringify(evidence.declaredNeedKeys),
		),
		...(evidence.needKeys.length
			? [
					env.APP_DB.prepare(
						`INSERT INTO legacy_credential_migration_approvals
				(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			SELECT ?2, ?1, ?3, ?4, keys.value, ?5
			FROM json_each(?6) keys
			WHERE EXISTS (SELECT 1 ${livePackageSource}
				AND s.id = ?3 AND s.published_commit = ?4 AND s.serving_commit = ?4)
			ON CONFLICT DO NOTHING`,
					).bind(
						source.entity_id,
						source.user_id,
						source.id,
						commit,
						evidence.servingCommit,
						JSON.stringify(evidence.needKeys),
					),
				]
			: []),
	]
}

export async function loadLegacyMigrationApprovalKeys(input: {
	db: D1Database
	orgId: OwnerId
	packageId: string
	needKey?: string
	commit?: string | null
}) {
	const rows = await input.db
		.prepare(
			`SELECT a.need_key FROM legacy_credential_migration_approvals a
		WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.approved = 0
			AND (?3 IS NULL OR a.need_key = ?3)
			AND EXISTS (SELECT 1 ${livePackageSource}
				AND s.id = a.source_id AND a.commit_sha = COALESCE(?4, s.serving_commit, s.published_commit))`,
		)
		.bind(
			input.packageId,
			input.orgId,
			input.needKey ?? null,
			input.commit ?? null,
		)
		.all<{ need_key: string }>()
	return new Set(rows.results.map(({ need_key }) => need_key))
}

export function prepareAssertLegacyMigrationServingCommit(input: {
	db: D1Database
	orgId: OwnerId
	packageId: string
	sourceId: string
	commit: string
	needsRevision: string | null
}) {
	return input.db
		.prepare(
			`SELECT CASE WHEN EXISTS (SELECT 1 ${livePackageSource}
				AND s.id = ?3 AND s.serving_commit = ?4)
				AND (SELECT revision FROM package_app_credential_needs
					WHERE package_id = ?1 AND org_id = ?2 AND source_id = ?3
						AND published_commit = ?4) IS ?5
				THEN 1 ELSE json('legacy migration serving needs changed') END AS unchanged`,
		)
		.bind(
			input.packageId,
			input.orgId,
			input.sourceId,
			input.commit,
			input.needsRevision,
		)
}

export function prepareApproveLegacyMigrationNeeds(input: {
	db: D1Database
	orgId: OwnerId
	packageId: string
	commit: string
	needKeys: ReadonlyArray<string>
}) {
	return input.db
		.prepare(
			`UPDATE legacy_credential_migration_approvals AS a
		SET approved = 1
		WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.commit_sha = ?3
			AND a.approved = 0 AND a.need_key IN (SELECT value FROM json_each(?4))
			AND EXISTS (SELECT 1 ${livePackageSource}
				AND s.id = a.source_id AND s.serving_commit = ?3)`,
		)
		.bind(
			input.packageId,
			input.orgId,
			input.commit,
			JSON.stringify(input.needKeys),
		)
}
