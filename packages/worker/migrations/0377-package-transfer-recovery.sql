ALTER TABLE package_transfer_staged_releases ADD COLUMN cleanup_retry_at INTEGER;
ALTER TABLE package_transfers ADD COLUMN completion_json TEXT;
