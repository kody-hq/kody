CREATE TABLE unified_permission_credential_preflight (
	org_id TEXT NOT NULL,
	enablement_id TEXT NOT NULL,
	access_epoch INTEGER NOT NULL,
	inventory_verified INTEGER NOT NULL CHECK (inventory_verified IN (0, 1)),
	observed_granted INTEGER NOT NULL,
	configured_unobserved INTEGER NOT NULL,
	member_dependency INTEGER NOT NULL CHECK (member_dependency IN (0, 1)),
	unresolved INTEGER NOT NULL,
	at_risk_json TEXT NOT NULL CHECK (json_valid(at_risk_json)),
	PRIMARY KEY (org_id, enablement_id)
);

CREATE TABLE unified_permission_schedule_writes (
	org_id TEXT NOT NULL,
	write_id TEXT NOT NULL,
	started_at TEXT NOT NULL,
	PRIMARY KEY (org_id, write_id)
);

CREATE INDEX unified_permission_schedule_write_id ON unified_permission_schedule_writes (write_id);

CREATE TRIGGER unified_preflight_mapping_insert
AFTER INSERT ON credential_mappings
BEGIN
	UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = NEW.org_id
		AND NOT EXISTS (SELECT 1 FROM unified_permission_coverage WHERE org_id = NEW.org_id AND activated_at IS NOT NULL);
END;

CREATE TRIGGER unified_preflight_mapping_update
AFTER UPDATE OF credential_ids_json ON credential_mappings
WHEN OLD.credential_ids_json IS NOT NEW.credential_ids_json
BEGIN
	UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = NEW.org_id
		AND NOT EXISTS (SELECT 1 FROM unified_permission_coverage WHERE org_id = NEW.org_id AND activated_at IS NOT NULL);
END;

CREATE TRIGGER unified_preflight_mapping_delete
AFTER DELETE ON credential_mappings
BEGIN
	UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = OLD.org_id
		AND NOT EXISTS (SELECT 1 FROM unified_permission_coverage WHERE org_id = OLD.org_id AND activated_at IS NOT NULL);
END;

CREATE TRIGGER unified_preflight_package_publication
AFTER UPDATE OF published_commit, serving_commit, held_commit, deleted_at ON entity_sources
WHEN NEW.entity_kind = 'package' AND (
	OLD.published_commit IS NOT NEW.published_commit
	OR OLD.serving_commit IS NOT NEW.serving_commit
	OR OLD.held_commit IS NOT NEW.held_commit
	OR OLD.deleted_at IS NOT NEW.deleted_at
)
BEGIN
	UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = NEW.user_id
		AND NOT EXISTS (SELECT 1 FROM unified_permission_coverage WHERE org_id = NEW.user_id AND activated_at IS NOT NULL);
END;

CREATE TRIGGER unified_preflight_package_insert
AFTER INSERT ON entity_sources
WHEN NEW.entity_kind = 'package' AND NEW.published_commit IS NOT NULL
BEGIN
	UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = NEW.user_id
		AND NOT EXISTS (SELECT 1 FROM unified_permission_coverage WHERE org_id = NEW.user_id AND activated_at IS NOT NULL);
END;

CREATE TRIGGER unified_preflight_package_delete
AFTER DELETE ON entity_sources
WHEN OLD.entity_kind = 'package'
BEGIN
	UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = OLD.user_id
		AND NOT EXISTS (SELECT 1 FROM unified_permission_coverage WHERE org_id = OLD.user_id AND activated_at IS NOT NULL);
END;
