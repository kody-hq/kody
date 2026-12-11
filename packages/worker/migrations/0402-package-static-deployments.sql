ALTER TABLE package_previews ADD COLUMN base_serving_commit TEXT;
ALTER TABLE package_previews ADD COLUMN base_deployment_digest TEXT;
ALTER TABLE publish_builds ADD COLUMN direct_assets_cleanup_claim_until TEXT;

CREATE TABLE package_static_deployments (
	package_id TEXT PRIMARY KEY NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	source_id TEXT NOT NULL REFERENCES entity_sources(id) ON DELETE CASCADE,
	build_id TEXT NOT NULL REFERENCES publish_builds(id),
	deployment_digest TEXT NOT NULL
);

CREATE INDEX package_static_deployments_build ON package_static_deployments (build_id);

CREATE TRIGGER package_static_deployments_clear_on_serving_change
AFTER UPDATE OF serving_commit ON entity_sources
WHEN NEW.serving_commit IS NOT OLD.serving_commit
BEGIN
	DELETE FROM package_static_deployments WHERE source_id = NEW.id;
END;

CREATE TRIGGER package_static_deployments_clear_on_package_source_change
AFTER UPDATE OF source_id, deleted_at ON saved_packages
WHEN NEW.source_id IS NOT OLD.source_id OR NEW.deleted_at IS NOT NULL
BEGIN
	DELETE FROM package_static_deployments WHERE package_id = NEW.id;
END;
