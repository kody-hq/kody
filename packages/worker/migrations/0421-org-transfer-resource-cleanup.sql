ALTER TABLE org_transfer_staged_resources ADD COLUMN cleanup_attempts INTEGER NOT NULL DEFAULT 0;

CREATE INDEX org_transfer_staged_resources_cleanup
	ON org_transfer_staged_resources (transfer_id, cleanup_attempts, kind DESC, resource_key);
