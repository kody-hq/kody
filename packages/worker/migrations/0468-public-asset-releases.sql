-- Existing releases were private. Changing visibility only changes who can
-- read the current release. It never makes past private files public.
ALTER TABLE package_app_asset_releases ADD COLUMN was_public INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER package_app_record_asset_release;
CREATE TRIGGER package_app_record_asset_release
AFTER UPDATE OF serving_commit, assets_manifest_digest ON entity_sources
WHEN NEW.entity_kind = 'package' AND NEW.deleted_at IS NULL
	AND NEW.serving_commit IS NOT NULL AND NEW.assets_manifest_digest IS NOT NULL
	AND (NEW.assets_manifest_digest IS NOT OLD.assets_manifest_digest
		OR NEW.serving_commit IS NOT OLD.serving_commit)
BEGIN
	INSERT OR REPLACE INTO package_app_asset_releases
		(package_id, published_commit, assets_manifest_digest, served_at, was_public)
	SELECT id, NEW.serving_commit, NEW.assets_manifest_digest, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		is_internet_visible AND EXISTS (
			SELECT 1 FROM package_capability_approvals AS approval
			WHERE approval.package_id = NEW.entity_id AND approval.owner_user_id = NEW.user_id
				AND approval.published_commit = NEW.serving_commit
		)
	FROM saved_packages
	WHERE id = NEW.entity_id AND source_id = NEW.id AND user_id = NEW.user_id
		AND has_app = 1 AND deleted_at IS NULL;

	DELETE FROM package_app_asset_releases WHERE rowid IN (
		SELECT rowid FROM package_app_asset_releases WHERE package_id = NEW.entity_id
		ORDER BY served_at DESC, rowid DESC LIMIT -1 OFFSET 20
	);
END;
