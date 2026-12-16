CREATE TABLE package_app_credential_needs_rollout (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	epoch INTEGER NOT NULL CHECK (epoch >= 0),
	enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

INSERT INTO package_app_credential_needs_rollout (id, epoch, enabled) VALUES (1, 0, 0);

CREATE TABLE package_app_credential_needs (
	org_id TEXT NOT NULL,
	package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	source_id TEXT NOT NULL REFERENCES entity_sources(id) ON DELETE CASCADE,
	published_commit TEXT NOT NULL,
	epoch INTEGER NOT NULL,
	revision TEXT NOT NULL,
	payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
	complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
	PRIMARY KEY (org_id, package_id, source_id, published_commit)
) WITHOUT ROWID;

CREATE INDEX package_app_credential_needs_package_idx ON package_app_credential_needs (package_id);
CREATE INDEX package_app_credential_needs_source_idx ON package_app_credential_needs (source_id);

CREATE TRIGGER package_app_credential_needs_source_identity_change
AFTER UPDATE OF user_id, entity_id, deleted_at ON entity_sources
WHEN OLD.user_id IS NOT NEW.user_id OR OLD.entity_id IS NOT NEW.entity_id OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
	DELETE FROM package_app_credential_needs WHERE source_id = OLD.id;
END;

CREATE TRIGGER package_app_credential_needs_package_identity_change
AFTER UPDATE OF user_id, source_id, deleted_at ON saved_packages
WHEN OLD.user_id IS NOT NEW.user_id OR OLD.source_id IS NOT NEW.source_id OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
	DELETE FROM package_app_credential_needs WHERE package_id = OLD.id;
END;
