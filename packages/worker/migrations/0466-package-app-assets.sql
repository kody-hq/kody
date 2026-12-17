ALTER TABLE entity_sources ADD COLUMN assets_manifest_digest TEXT;
ALTER TABLE entity_sources ADD COLUMN pending_assets_digest TEXT;
ALTER TABLE publish_builds ADD COLUMN assets_digest TEXT;
ALTER TABLE publish_builds ADD COLUMN assets_sealed INTEGER NOT NULL DEFAULT 0;

-- Several private releases can share one commit. Keep the existing commit
-- history intact for source-backed assets and Workers during rollout.
CREATE TABLE package_app_asset_releases (
	package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	published_commit TEXT NOT NULL,
	assets_manifest_digest TEXT NOT NULL,
	served_at TEXT NOT NULL,
	PRIMARY KEY (package_id, published_commit, assets_manifest_digest)
);

CREATE TRIGGER package_app_clear_asset_releases
AFTER UPDATE OF user_id ON saved_packages
WHEN OLD.user_id != NEW.user_id
BEGIN
	DELETE FROM package_app_asset_releases WHERE package_id = NEW.id;
END;

CREATE TRIGGER package_app_record_asset_release
AFTER UPDATE OF serving_commit, assets_manifest_digest ON entity_sources
WHEN NEW.entity_kind = 'package' AND NEW.deleted_at IS NULL
	AND NEW.serving_commit IS NOT NULL AND NEW.assets_manifest_digest IS NOT NULL
	AND (NEW.assets_manifest_digest IS NOT OLD.assets_manifest_digest
		OR NEW.serving_commit IS NOT OLD.serving_commit)
BEGIN
	INSERT OR REPLACE INTO package_app_asset_releases
		(package_id, published_commit, assets_manifest_digest, served_at)
	SELECT id, NEW.serving_commit, NEW.assets_manifest_digest, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	FROM saved_packages
	WHERE id = NEW.entity_id AND source_id = NEW.id AND user_id = NEW.user_id
		AND has_app = 1 AND is_internet_visible = 0 AND deleted_at IS NULL;

	DELETE FROM package_app_asset_releases WHERE rowid IN (
		SELECT rowid FROM package_app_asset_releases WHERE package_id = NEW.entity_id
		ORDER BY served_at DESC, rowid DESC LIMIT -1 OFFSET 20
	);
END;
