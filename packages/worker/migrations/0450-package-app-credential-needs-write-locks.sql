CREATE TABLE package_app_credential_needs_write_locks (
	source_id TEXT NOT NULL,
	published_commit TEXT NOT NULL,
	token TEXT NOT NULL,
	PRIMARY KEY (source_id, published_commit)
) WITHOUT ROWID;
