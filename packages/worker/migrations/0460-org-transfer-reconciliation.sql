ALTER TABLE org_transfer_staging ADD COLUMN cleanup_attempted_at_ms INTEGER;
ALTER TABLE org_transfer_staging ADD COLUMN committed_at_ms INTEGER;
ALTER TABLE org_transfer_staging ADD COLUMN job_undo_json TEXT;
