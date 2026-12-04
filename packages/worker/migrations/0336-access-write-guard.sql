CREATE TABLE access_write_guard (
	id INTEGER PRIMARY KEY,
	ok INTEGER NOT NULL CONSTRAINT confer_authority_changed CHECK (ok = 1)
);

ALTER TABLE grants ADD COLUMN backfill_source TEXT;

DROP INDEX grants_live_subject;
CREATE UNIQUE INDEX grants_live_subject ON grants (
	org_id, resource_type, resource_id, subject_type, subject_id
) WHERE deleted_at IS NULL AND backfill_source IS NULL;

CREATE UNIQUE INDEX grants_live_backfill ON grants (
	org_id, resource_type, resource_id, subject_type, subject_id, backfill_source
) WHERE deleted_at IS NULL AND backfill_source IS NOT NULL;
