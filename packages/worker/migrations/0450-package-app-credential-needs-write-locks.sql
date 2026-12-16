CREATE TABLE package_app_credential_needs_write_leases (
	org_id TEXT NOT NULL,
	package_id TEXT NOT NULL,
	source_id TEXT NOT NULL,
	published_commit TEXT NOT NULL,
	token TEXT NOT NULL,
	expires_at INTEGER NOT NULL,
	PRIMARY KEY (org_id, package_id, source_id, published_commit),
	UNIQUE (source_id, published_commit)
) WITHOUT ROWID;
