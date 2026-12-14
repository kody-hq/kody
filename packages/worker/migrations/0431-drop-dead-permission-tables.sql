-- Bump affected orgs' epochs so cached access is refreshed after grant deduplication.
UPDATE orgs
SET access_epoch = access_epoch + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE deleted_at IS NULL AND id IN (
	SELECT org_id FROM grants
	WHERE deleted_at IS NULL
	GROUP BY org_id, resource_type, resource_id, subject_type, subject_id
	HAVING COUNT(*) > 1
);

-- Snapshot the duplicate groups and evaluate expiry once for the whole merge.
CREATE TABLE __migration_duplicate_grants AS
WITH live_grants AS (
	SELECT *, expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS active
	FROM grants
	WHERE deleted_at IS NULL
), ranked_grants AS (
	SELECT id, expires_at, active, origin, allow_unmappable_credential_changes,
		FIRST_VALUE(id) OVER survivor_order AS survivor_id,
		FIRST_VALUE(expires_at) OVER survivor_order AS survivor_expires_at,
		COUNT(*) OVER grant_key AS group_size
	FROM live_grants
	WINDOW grant_key AS (
		PARTITION BY org_id, resource_type, resource_id, subject_type, subject_id
	), survivor_order AS (
		grant_key ORDER BY active DESC, (expires_at IS NULL) DESC, expires_at DESC,
			(backfill_source IS NOT NULL), created_at, id
	)
)
SELECT id, survivor_id, origin, allow_unmappable_credential_changes,
	id <> survivor_id AND active
		AND (expires_at IS NULL OR (survivor_expires_at IS NOT NULL AND expires_at >= survivor_expires_at)) AS contributes
FROM ranked_grants
WHERE group_size > 1;

INSERT OR IGNORE INTO grant_permissions (grant_id, permission)
SELECT duplicate.survivor_id, gp.permission
FROM __migration_duplicate_grants AS duplicate
JOIN grant_permissions AS gp ON gp.grant_id = duplicate.id
WHERE duplicate.contributes;

-- Preserve the transfer blocker for manually granted access.
UPDATE grants
SET origin = 'manual', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE origin = 'created' AND id IN (
	SELECT survivor_id
	FROM __migration_duplicate_grants
	WHERE contributes AND origin = 'manual'
);

UPDATE grants
SET allow_unmappable_credential_changes = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE allow_unmappable_credential_changes <> 1 AND id IN (
	SELECT survivor_id
	FROM __migration_duplicate_grants
	WHERE contributes AND allow_unmappable_credential_changes = 1
);

UPDATE grants
SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (SELECT id FROM __migration_duplicate_grants WHERE id <> survivor_id);

DROP TABLE __migration_duplicate_grants;

DROP TABLE access_write_guard;
DROP TABLE unified_permission_cutover;
DROP TABLE unified_permission_backfill_progress;
DROP TABLE unified_permission_backfill_snapshots;
DROP TABLE unified_permission_cutover_members;

DROP INDEX grants_live_backfill;
DROP INDEX grants_live_subject;
ALTER TABLE grants DROP COLUMN backfill_source;

CREATE UNIQUE INDEX grants_live_subject ON grants (
	org_id,
	resource_type,
	resource_id,
	subject_type,
	subject_id
) WHERE deleted_at IS NULL;
