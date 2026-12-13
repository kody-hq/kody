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
