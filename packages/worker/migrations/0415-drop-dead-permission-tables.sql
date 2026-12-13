-- Retire duplicate live grants before collapsing the two partial indexes.
-- Bump the affected orgs' epochs before updating grants so cached access is refreshed.
UPDATE orgs
SET access_epoch = access_epoch + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE deleted_at IS NULL AND id IN (
	SELECT org_id FROM grants
	WHERE deleted_at IS NULL
	GROUP BY org_id, resource_type, resource_id, subject_type, subject_id
	HAVING COUNT(*) > 1
);

WITH grant_survivors AS (
	SELECT id, FIRST_VALUE(id) OVER (
		PARTITION BY org_id, resource_type, resource_id, subject_type, subject_id
		ORDER BY (backfill_source IS NOT NULL), created_at, id
	) AS survivor_id
	FROM grants
	WHERE deleted_at IS NULL
)
INSERT OR IGNORE INTO grant_permissions (grant_id, permission)
SELECT survivor.survivor_id, gp.permission
FROM grant_survivors AS survivor
JOIN grant_permissions AS gp ON gp.grant_id = survivor.id
WHERE survivor.id <> survivor.survivor_id;

WITH ranked_grants AS (
	SELECT id, ROW_NUMBER() OVER (
		PARTITION BY org_id, resource_type, resource_id, subject_type, subject_id
		ORDER BY (backfill_source IS NOT NULL), created_at, id
	) AS grant_rank
	FROM grants
	WHERE deleted_at IS NULL
)
UPDATE grants
SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (SELECT id FROM ranked_grants WHERE grant_rank > 1);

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
