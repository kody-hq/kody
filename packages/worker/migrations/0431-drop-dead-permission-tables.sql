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
WITH ranked_grants AS (
	SELECT id, expires_at, FIRST_VALUE(id) OVER (
		PARTITION BY org_id, resource_type, resource_id, subject_type, subject_id
		ORDER BY (backfill_source IS NOT NULL), created_at, id
	) AS survivor_id, COUNT(*) OVER (
		PARTITION BY org_id, resource_type, resource_id, subject_type, subject_id
	) AS group_size
	FROM grants
	WHERE deleted_at IS NULL
)
SELECT id, survivor_id, expires_at,
	expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS active
FROM ranked_grants
WHERE group_size > 1;

-- If an expired survivor inherits a live expiry, do not reactivate its permissions.
DELETE FROM grant_permissions
WHERE grant_id IN (
	SELECT duplicate.survivor_id
	FROM __migration_duplicate_grants AS duplicate
	JOIN __migration_duplicate_grants AS survivor ON survivor.id = duplicate.survivor_id
	WHERE duplicate.id <> duplicate.survivor_id
	  AND NOT survivor.active
	  AND duplicate.active
);

INSERT OR IGNORE INTO grant_permissions (grant_id, permission)
SELECT duplicate.survivor_id, gp.permission
FROM __migration_duplicate_grants AS duplicate
JOIN grant_permissions AS gp ON gp.grant_id = duplicate.id
WHERE duplicate.id <> duplicate.survivor_id AND duplicate.active;

WITH merged_expiries AS (
	SELECT survivor_id, CASE WHEN COUNT(expires_at) = COUNT(*) THEN MAX(expires_at) END AS expires_at
	FROM __migration_duplicate_grants
	GROUP BY survivor_id
)
UPDATE grants
SET expires_at = merged_expiries.expires_at, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM merged_expiries
WHERE grants.id = merged_expiries.survivor_id AND grants.expires_at IS NOT merged_expiries.expires_at;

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
