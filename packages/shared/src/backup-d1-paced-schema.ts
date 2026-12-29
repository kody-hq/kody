import type { PacedD1SchemaExtra } from './backup-d1-paced.ts'

// Before views were captured, APP snapshots with the 0501 INSTEAD OF
// trigger had this set of views. Replay only their definitions, never the
// migrations' data changes. A captured schema always takes precedence.
const legacyAppViews = {
	committed_org_transfer_artifact_publications: `CREATE VIEW committed_org_transfer_artifact_publications AS
	SELECT p.source_id, p.published_commit, p.transfer_id
	FROM org_transfer_artifact_publications p
	INNER JOIN org_transfer_staging t ON t.transfer_id = p.transfer_id
	WHERE t.state = 'committed'`,
	all_grants: `CREATE VIEW IF NOT EXISTS all_grants AS
SELECT rowid AS rowid, id, org_id, resource_type, resource_id, subject_type,
	subject_id, preset, created_by_user_id, created_at, updated_at, deleted_at,
	origin, expires_at, allow_unmappable_credential_changes, backfill_source
FROM grants WHERE resource_type <> 'chat'
UNION ALL
SELECT rowid AS rowid, id, org_id, resource_type, resource_id, subject_type,
	subject_id, preset, created_by_user_id, created_at, updated_at, deleted_at,
	origin, expires_at, allow_unmappable_credential_changes, NULL AS backfill_source
FROM chat_grants`,
	credential_policy_outbox_events: `CREATE VIEW credential_policy_outbox_events AS
SELECT id, org_id, json_extract(payload_json, '$.resourceId') AS credential_id,
	julianday(created_at) AS changed_at
FROM org_audit_outbox
WHERE json_extract(payload_json, '$.resourceType') IN ('credential', 'secret', 'integration')
	AND json_extract(payload_json, '$.result') = 'success'
	AND (
		json_extract(payload_json, '$.action') IN (
			'credential.renamed', 'credential.fields_updated', 'credential.hosts_updated',
			'credential.allowed_packages_updated', 'credential.placement_declaration_repaired',
			'credential.pinned_connection_moved'
		)
		OR (json_extract(payload_json, '$.action') = 'credential.details_updated' AND EXISTS (
			SELECT 1 FROM json_each(json_extract(payload_json, '$.detailsJson'), '$.fields')
			WHERE value IN ('name', 'provider', 'inject', 'placement', 'hosts', 'account_label', 'config')
		))
	)`,
	legacy_credential_migration_outbox_outcomes: `CREATE VIEW legacy_credential_migration_outbox_outcomes AS
SELECT id, org_id, package_id, json_extract(details, '$.servingCommit') AS commit_sha,
	json_extract(details, '$.needKey') AS need_key, details, created_at
FROM (
	SELECT id, org_id, created_at, json_extract(payload_json, '$.resourceId') AS package_id,
		json_extract(payload_json, '$.detailsJson') AS details
	FROM org_audit_outbox
	WHERE json_extract(payload_json, '$.action') = 'package.serving.legacy_credential_migration'
)
WHERE package_id IS NOT NULL AND json_type(details, '$.servingCommit') = 'text'
	AND json_type(details, '$.needKey') = 'text'`,
	credential_mapping_outbox_decisions: `CREATE VIEW credential_mapping_outbox_decisions AS
SELECT id, org_id, created_at,
	CASE WHEN action = 'approval.bundle.deny'
		THEN json_extract(details, '$.packageId') ELSE resource_id END AS package_id,
	CASE WHEN action = 'approval.bundle.deny' THEN ''
		ELSE coalesce(json_extract(details, '$.needKey'), '') END AS need_key,
	CASE WHEN action = 'approval.bundle.deny' THEN 'declined'
		WHEN json_type(details, '$.afterCredentialIds') IN ('null', 'array')
			AND coalesce(json_array_length(details, '$.afterCredentialIds'), 0) = 0
		THEN 'removed' ELSE 'changed' END AS kind,
	CASE WHEN json_type(details, '$.afterCredentialIds') = 'array'
			AND json_array_length(details, '$.afterCredentialIds') > 0
		THEN json_extract(details, '$.afterCredentialIds')
		WHEN json_type(details, '$.beforeCredentialIds') = 'array'
		THEN json_extract(details, '$.beforeCredentialIds')
	END AS credential_refs_json
FROM (
	SELECT id, org_id, created_at, json_extract(payload_json, '$.action') AS action,
		json_extract(payload_json, '$.resourceType') AS resource_type,
		json_extract(payload_json, '$.resourceId') AS resource_id,
		json_extract(payload_json, '$.result') AS result,
		json_extract(payload_json, '$.detailsJson') AS details
	FROM org_audit_outbox
) event
WHERE (action = 'credential.mapping.update' AND resource_type = 'package'
		AND json_extract(details, '$.reason') IS NOT 'legacy_migration_grandfathered')
	OR (action = 'approval.bundle.deny' AND result = 'success'
		AND json_extract(details, '$.type') = 'credential-picks')`,
	grandfathered_mapping_rollback: `CREATE VIEW grandfathered_mapping_rollback AS
SELECT id, org_id, package_id,
	CASE WHEN json_valid(grandfathered_json)
		THEN json_extract(grandfathered_json, '$.revision') END AS revision
FROM credential_mappings
WHERE target = 'org' AND updated_by_user_id IS NULL AND grandfathered_json IS NOT NULL`,
}

export function orderedPacedD1Extras(extras: Array<PacedD1SchemaExtra>) {
	const ordered = [...extras]
	if (
		!extras.some((extra) => extra.type === 'view') &&
		extras.some(
			(extra) =>
				extra.type === 'trigger' &&
				extra.table === 'grandfathered_mapping_rollback' &&
				extra.name === 'grandfathered_mapping_rollback_delete',
		)
	) {
		for (const [name, sql] of Object.entries(legacyAppViews))
			ordered.push({ name, table: name, sql, type: 'view' })
	}
	const rank = { index: 0, view: 1, trigger: 2 }
	return ordered.sort(
		(a, b) => rank[a.type] - rank[b.type] || a.name.localeCompare(b.name),
	)
}
