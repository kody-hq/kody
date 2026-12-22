import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'
import {
	findExactServingRollback,
	readLegacyMigrationEvidence,
	readLegacyPlaceholderBaseline,
	scanLegacyPlaceholderSites,
} from './legacy-migration-sites.ts'

const livePackageSource = `
	FROM saved_packages p
	JOIN entity_sources s ON s.id = p.source_id AND s.entity_id = p.id AND s.user_id = p.user_id
	WHERE p.id = ?1 AND p.user_id = ?2 AND p.deleted_at IS NULL AND s.deleted_at IS NULL
		AND s.entity_kind = 'package'`

const mappingHistoryNeed = `json_extract(json_extract(o.payload_json, '$.detailsJson'), '$.needKey')`
const mappingHistoryRows = `FROM org_audit_outbox o
	WHERE o.org_id = ?2
		AND json_extract(o.payload_json, '$.resourceId') = ?1
		AND json_extract(o.payload_json, '$.action') = 'credential.mapping.update'`
const pendingMappingHistory = `SELECT 1 ${mappingHistoryRows}
		AND (${mappingHistoryNeed} IS NULL OR ${mappingHistoryNeed} IN (?6, ?15))`

async function loadAuditedMappingHistory(env: Env, source: EntitySourceRow) {
	const pending = await env.APP_DB.prepare(
		`SELECT ${mappingHistoryNeed} AS need_key ${mappingHistoryRows}`,
	)
		.bind(source.entity_id, source.user_id)
		.all<{ need_key: string | null }>()
	const { results } = await env.AUDIT_DB.prepare(
		`SELECT json_extract(details_json, '$.needKey') AS need_key
		FROM org_audit_events WHERE org_id = ? AND resource_type = 'package'
			AND resource_id = ? AND action = 'credential.mapping.update'`,
	)
		.bind(source.user_id, source.entity_id)
		.all<{ need_key: string | null }>()
	return {
		pending: new Set(pending.results.map(({ need_key }) => need_key)),
		delivered: new Set(results.map(({ need_key }) => need_key)),
	}
}

export async function planServingLegacyMigrationApprovals(input: {
	env: Env
	source: EntitySourceRow
	commit: string
}) {
	const { env, source, commit } = input
	if (!source.serving_commit || source.serving_commit === commit) return []
	const [next, baseline] = await Promise.all([
		readLegacyPlaceholderBaseline({
			env,
			source,
			servingCommit: commit,
		}),
		readLegacyPlaceholderBaseline({
			env,
			source,
			servingCommit: source.serving_commit,
		}),
	])
	if (!next) return []
	const nextSource = {
		...source,
		manifest_path: next.manifestPath,
		source_root: next.sourceRoot,
	}
	const rollback = await findExactServingRollback({
		env,
		source: nextSource,
		files: next.files,
	})
	if (rollback.kind === 'unavailable') {
		const { files } = packageSourceFiles({
			source: nextSource,
			files: next.files,
		})
		const scan = await scanLegacyPlaceholderSites(files)
		if (!scan.complete || scan.sites.size > 0)
			throw new Error('Could not verify legacy credential rollback history.')
	}
	const db = env.APP_DB
	const guarded = `EXISTS (SELECT 1 ${livePackageSource}
		AND s.id = ?3 AND s.published_commit = ?4 AND s.serving_commit = ?4)`
	const copyPending = (from: string, needKeys: ReadonlyArray<string> | null) =>
		db
			.prepare(
				`INSERT INTO legacy_credential_migration_approvals
				(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			SELECT ?2, ?1, ?3, ?4, a.need_key, a.baseline_commit_sha
			FROM legacy_credential_migration_approvals a
			WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.source_id = ?3
				AND a.commit_sha = ?5 AND a.approved = 0
				AND (?6 IS NULL OR a.need_key IN (SELECT value FROM json_each(?6)))
				AND ${guarded}
			ON CONFLICT DO NOTHING`,
			)
			.bind(
				source.entity_id,
				source.user_id,
				source.id,
				commit,
				from,
				needKeys === null ? null : JSON.stringify(needKeys),
			)
	if (rollback.kind === 'match') return [copyPending(rollback.commit, null)]
	if (!baseline) return []
	const evidence = await readLegacyMigrationEvidence({
		env,
		source: nextSource,
		nextCommit: commit,
		files: next.files,
		baseline,
	})
	if (
		evidence.status !== 'compared' ||
		!evidence.complete ||
		!evidence.declaredNeedKeys.length
	)
		return []
	const proof = evidence.needKeys.length
		? await import('./prove-legacy-migration-bindings.ts')
				.then(({ proveLegacyMigrationBindings }) =>
					proveLegacyMigrationBindings({
						env,
						source,
						baseline,
						next,
						evidence,
					}),
				)
				.then(async (bindings) => {
					if (!bindings.length) return bindings
					const history = await loadAuditedMappingHistory(env, source)
					return bindings.filter(
						({ needKey, legacyNeed, legacyMapped }) =>
							!history.pending.has(null) &&
							!history.pending.has(needKey) &&
							!history.pending.has(legacyNeed) &&
							!history.delivered.has(null) &&
							!history.delivered.has(needKey) &&
							(legacyMapped || !history.delivered.has(legacyNeed)),
					)
				})
				.then(
					(bindings) => ({ ok: true as const, bindings }),
					() => ({ ok: false as const }),
				)
		: { ok: false as const }
	const proofs = proof.ok ? proof.bindings : []
	return [
		copyPending(evidence.servingCommit, evidence.declaredNeedKeys),
		db
			.prepare(
				`INSERT INTO legacy_credential_migration_approvals
				(org_id, package_id, source_id, commit_sha, need_key, baseline_commit_sha)
			SELECT ?2, ?1, ?3, ?4, keys.value, ?5
			FROM json_each(?6) keys
			WHERE ${guarded}
			ON CONFLICT DO NOTHING`,
			)
			.bind(
				source.entity_id,
				source.user_id,
				source.id,
				commit,
				evidence.servingCommit,
				JSON.stringify(evidence.needKeys),
			),
		...proofs.flatMap(
			({
				needKey,
				credentialId,
				credentialName,
				credentialWriteFence,
				kind,
				legacyNeed,
				legacyMapped,
				restriction,
			}) => {
				const audit = planOrgAuditOutbox(
					{
						appDb: db,
						db: env.AUDIT_DB,
						actorUserId: null,
						actorUsername: null,
						credentialId: null,
						credentialKind: null,
					},
					{
						orgId: source.user_id,
						action: 'credential.mapping.update',
						resourceType: 'package',
						resourceId: source.entity_id,
						details: {
							needKey,
							reason: 'legacy_migration_grandfathered',
							baselineCommit: evidence.servingCommit,
							servingCommit: commit,
						},
					},
				)
				return [
					db
						.prepare(
							`INSERT INTO credential_mappings (
						id, org_id, package_id, need_key, target, person_user_id, enablement_id,
						credential_ids_json, grandfathered_json, created_at, updated_at
					)
					SELECT ?5, ?2, ?1, ?6, 'org', '', '', ?7, ?8, ?9, ?9
					WHERE ${guarded}
						AND NOT EXISTS (SELECT 1 FROM credential_mappings
							WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?6)
						AND NOT EXISTS (SELECT 1 FROM credential_mapping_removals
							WHERE package_id = ?1 AND org_id = ?2 AND need_key IN (?6, ?15))
						AND NOT EXISTS (${pendingMappingHistory})
						AND NOT EXISTS (
							SELECT 1 FROM credential_mapping_proposals cp
							JOIN approval_bundle_decisions d ON d.item_key = 'credential-picks:' || cp.id
							JOIN approval_bundles b ON b.id = d.bundle_id AND b.org_id = cp.org_id
							WHERE cp.package_id = ?1 AND cp.org_id = ?2 AND d.decision = 'denied'
						)
						AND (?16 = 0 OR (
							(SELECT COUNT(*) FROM credential_mappings
								WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?15) = 1
							AND EXISTS (SELECT 1 FROM credential_mappings
								WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?15
									AND target = 'org' AND grandfathered_json IS NULL
									AND credential_ids_json = ?7)
						))
						AND (?16 <> 0 OR NOT EXISTS (SELECT 1 FROM credential_mappings
							WHERE package_id = ?1 AND org_id = ?2 AND need_key = ?15))
						AND NOT EXISTS (SELECT 1 FROM legacy_credential_migration_approvals a
							WHERE a.package_id = ?1 AND a.org_id = ?2 AND a.source_id = ?3
								AND a.commit_sha = ?14 AND a.need_key = ?6 AND a.approved = 0)
						AND EXISTS (SELECT 1 FROM credentials
							WHERE id = ?10 AND org_id = ?2 AND name = ?11 AND kind = ?12 AND deleted_at IS NULL)
						AND (SELECT COUNT(*) FROM credentials
							WHERE org_id = ?2 AND name = ?11 AND kind = ?12 AND deleted_at IS NULL) = 1
						AND EXISTS (SELECT 1 FROM ${kind === 'secret' ? 'secret_entries' : 'user_integrations'}
							WHERE id = ?10 AND policy_changed_at = ?13)
					ON CONFLICT DO NOTHING`,
						)
						.bind(
							source.entity_id,
							source.user_id,
							source.id,
							commit,
							crypto.randomUUID(),
							needKey,
							JSON.stringify([credentialId]),
							JSON.stringify(restriction),
							audit.payload.createdAt,
							credentialId,
							credentialName,
							kind === 'oauth' ? 'integration' : 'secret',
							credentialWriteFence,
							evidence.servingCommit,
							legacyNeed,
							legacyMapped ? 1 : 0,
						),
					orgAuditOutboxInsertStatement(db, audit, { onlyIfChanged: true }),
				]
			},
		),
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
