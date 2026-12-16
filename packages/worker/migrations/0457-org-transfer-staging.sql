CREATE TABLE org_transfer_staging (
	transfer_id TEXT PRIMARY KEY,
	source_owner_id TEXT NOT NULL,
	target_owner_id TEXT NOT NULL,
	fingerprint TEXT NOT NULL,
	storage_ids_json TEXT NOT NULL,
	expires_at_ms INTEGER NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('staging', 'committed', 'aborted')),
	verified_at_ms INTEGER,
	cleaned_at_ms INTEGER
);

CREATE INDEX org_transfer_staging_cleanup
	ON org_transfer_staging (expires_at_ms, transfer_id)
	WHERE cleaned_at_ms IS NULL;

CREATE TABLE org_transfer_staged_resources (
	transfer_id TEXT NOT NULL REFERENCES org_transfer_staging (transfer_id),
	kind TEXT NOT NULL CHECK (kind IN ('storage', 'artifact')),
	resource_key TEXT NOT NULL,
	PRIMARY KEY (transfer_id, kind, resource_key)
);
