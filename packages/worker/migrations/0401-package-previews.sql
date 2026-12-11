ALTER TABLE publish_builds ADD COLUMN purpose TEXT NOT NULL DEFAULT 'git'
	CHECK (purpose IN ('git', 'direct_assets'));

CREATE TABLE package_previews (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	creator_user_id TEXT NOT NULL,
	source_package_id TEXT,
	source_id TEXT,
	destination_leaf TEXT NOT NULL,
	host_label TEXT NOT NULL UNIQUE,
	kind TEXT NOT NULL CHECK (kind IN ('static', 'full_stack')),
	build_id TEXT UNIQUE,
	deployment_digest TEXT,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	revoked_at TEXT,
	cleanup_claim_until TEXT,
	CHECK ((source_package_id IS NULL) = (source_id IS NULL))
);

CREATE INDEX package_previews_org_active
	ON package_previews (org_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX package_previews_source_active
	ON package_previews (source_package_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX package_previews_expiry
	ON package_previews (expires_at);

CREATE TABLE package_preview_passes (
	token_sha256 TEXT PRIMARY KEY NOT NULL,
	preview_id TEXT NOT NULL REFERENCES package_previews(id) ON DELETE CASCADE,
	origin TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	revoked_at TEXT
);

CREATE INDEX package_preview_passes_preview
	ON package_preview_passes (preview_id);

CREATE TRIGGER package_previews_revoke_on_source_delete
AFTER DELETE ON saved_packages
BEGIN
	UPDATE package_previews
	SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE source_package_id = OLD.id AND revoked_at IS NULL;
END;

CREATE TRIGGER package_previews_revoke_on_source_change
AFTER UPDATE OF user_id, source_id, deleting_at, deleted_at ON saved_packages
WHEN NEW.user_id <> OLD.user_id OR NEW.source_id <> OLD.source_id
	OR NEW.deleting_at IS NOT NULL OR NEW.deleted_at IS NOT NULL
BEGIN
	UPDATE package_previews
	SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE source_package_id = OLD.id AND revoked_at IS NULL;
END;
