CREATE TABLE package_preview_shares (
	id TEXT PRIMARY KEY NOT NULL,
	preview_id TEXT NOT NULL REFERENCES package_previews(id) ON DELETE CASCADE,
	artifact_digest TEXT NOT NULL,
	origin TEXT NOT NULL,
	token_digest TEXT NOT NULL,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	revoked_at TEXT,
	CHECK (expires_at > created_at)
);

CREATE INDEX package_preview_shares_by_preview
	ON package_preview_shares (preview_id, expires_at) WHERE revoked_at IS NULL;
