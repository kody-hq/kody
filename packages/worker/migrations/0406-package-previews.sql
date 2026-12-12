CREATE TABLE package_previews (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	creator_user_id TEXT NOT NULL,
	source_package_id TEXT NOT NULL,
	source_id TEXT NOT NULL,
	source_commit TEXT NOT NULL,
	target TEXT NOT NULL CHECK (target IN ('mock', 'prod')),
	artifact_digest TEXT,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	revoked_at TEXT,
	CHECK (expires_at > created_at)
);

CREATE INDEX package_previews_org_active
	ON package_previews (org_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX package_previews_source_active
	ON package_previews (source_package_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX package_previews_expiry ON package_previews (expires_at);
CREATE INDEX package_previews_revoked ON package_previews (revoked_at)
	WHERE revoked_at IS NOT NULL;

CREATE TABLE package_preview_storage (
	preview_id TEXT NOT NULL REFERENCES package_previews(id) ON DELETE CASCADE,
	storage_id TEXT NOT NULL,
	PRIMARY KEY (preview_id, storage_id)
);

CREATE TRIGGER package_previews_revoke_on_source_delete
AFTER DELETE ON saved_packages
BEGIN
	UPDATE package_previews
	SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE source_package_id = OLD.id AND revoked_at IS NULL;
END;

CREATE TRIGGER package_previews_revoke_on_source_change
AFTER UPDATE OF user_id, source_id, deleting_at, deleted_at ON saved_packages
WHEN NEW.user_id IS NOT OLD.user_id OR NEW.source_id IS NOT OLD.source_id
	OR NEW.deleting_at IS NOT NULL OR NEW.deleted_at IS NOT NULL
BEGIN
	UPDATE package_previews
	SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE source_package_id = OLD.id AND revoked_at IS NULL;
END;
