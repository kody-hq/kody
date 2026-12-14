-- This table has no foreign keys: deleted or reassigned identities must leave their
-- old KV keys available for post-commit invalidation.
CREATE TABLE package_app_admission_cache_keys (
	cache_key TEXT PRIMARY KEY,
	host_handle TEXT NOT NULL,
	host_slug TEXT NOT NULL,
	host_org_id TEXT NOT NULL,
	package_org_id TEXT NOT NULL,
	package_id TEXT NOT NULL,
	source_id TEXT NOT NULL,
	expires_at_ms INTEGER NOT NULL,
	invalidated INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE INDEX package_app_admission_cache_handle ON package_app_admission_cache_keys (host_handle);
CREATE INDEX package_app_admission_cache_host_org ON package_app_admission_cache_keys (host_org_id, host_slug);
CREATE INDEX package_app_admission_cache_package_org ON package_app_admission_cache_keys (package_org_id);
CREATE INDEX package_app_admission_cache_package ON package_app_admission_cache_keys (package_id);
CREATE INDEX package_app_admission_cache_source ON package_app_admission_cache_keys (source_id);
CREATE INDEX package_app_admission_cache_expiry ON package_app_admission_cache_keys (expires_at_ms);
CREATE INDEX package_app_admission_cache_invalidated ON package_app_admission_cache_keys (invalidated) WHERE invalidated = 1;

CREATE TABLE package_app_admission_cache_revision (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	revision INTEGER NOT NULL
);

INSERT INTO package_app_admission_cache_revision (id, revision) VALUES (1, 0);

-- Invalidation is recorded in the same transaction as the authoritative write.
-- Both sides of an UPDATE matter: an old alias can still have a KV snapshot.
CREATE TRIGGER package_app_admission_handles_insert
AFTER INSERT ON handles
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_handle = NEW.handle OR host_org_id = NEW.org_id)));
END;

CREATE TRIGGER package_app_admission_handles_update
AFTER UPDATE ON handles
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_handle = OLD.handle OR host_org_id = OLD.org_id)) OR ((host_handle = NEW.handle OR host_org_id = NEW.org_id)));
END;

CREATE TRIGGER package_app_admission_handles_delete
AFTER DELETE ON handles
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_handle = OLD.handle OR host_org_id = OLD.org_id)));
END;

CREATE TRIGGER package_app_admission_orgs_insert
AFTER INSERT ON orgs
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_handle = NEW.slug OR host_org_id = NEW.id OR package_org_id = NEW.id)));
END;

CREATE TRIGGER package_app_admission_orgs_update
AFTER UPDATE OF id, slug, display_name, deleted_at, suspended_at ON orgs
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_handle = OLD.slug OR host_org_id = OLD.id OR package_org_id = OLD.id)) OR ((host_handle = NEW.slug OR host_org_id = NEW.id OR package_org_id = NEW.id)));
END;

CREATE TRIGGER package_app_admission_orgs_delete
AFTER DELETE ON orgs
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_handle = OLD.slug OR host_org_id = OLD.id OR package_org_id = OLD.id)));
END;

CREATE TRIGGER package_app_admission_saved_packages_insert
AFTER INSERT ON saved_packages
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_org_id = NEW.user_id OR package_id = NEW.id)));
END;

CREATE TRIGGER package_app_admission_saved_packages_update
AFTER UPDATE ON saved_packages
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_org_id = OLD.user_id OR package_id = OLD.id)) OR ((host_org_id = NEW.user_id OR package_id = NEW.id)));
END;

CREATE TRIGGER package_app_admission_saved_packages_delete
AFTER DELETE ON saved_packages
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((host_org_id = OLD.user_id OR package_id = OLD.id)));
END;

CREATE TRIGGER package_app_admission_entity_sources_insert
AFTER INSERT ON entity_sources
WHEN (NEW.entity_kind = 'package')
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((NEW.entity_kind = 'package') AND (source_id = NEW.id)));
END;

CREATE TRIGGER package_app_admission_entity_sources_update
AFTER UPDATE ON entity_sources
WHEN (OLD.entity_kind = 'package') OR (NEW.entity_kind = 'package')
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((OLD.entity_kind = 'package') AND (source_id = OLD.id)) OR ((NEW.entity_kind = 'package') AND (source_id = NEW.id)));
END;

CREATE TRIGGER package_app_admission_entity_sources_delete
AFTER DELETE ON entity_sources
WHEN (OLD.entity_kind = 'package')
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((OLD.entity_kind = 'package') AND (source_id = OLD.id)));
END;

CREATE TRIGGER package_app_admission_package_slug_redirects_insert
AFTER INSERT ON package_slug_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = NEW.user_id AND host_slug = NEW.old_slug) OR package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_slug_redirects_update
AFTER UPDATE ON package_slug_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = OLD.user_id AND host_slug = OLD.old_slug) OR package_id = OLD.package_id)) OR (((host_org_id = NEW.user_id AND host_slug = NEW.old_slug) OR package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_slug_redirects_delete
AFTER DELETE ON package_slug_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = OLD.user_id AND host_slug = OLD.old_slug) OR package_id = OLD.package_id)));
END;

CREATE TRIGGER package_app_admission_package_kody_id_redirects_insert
AFTER INSERT ON package_kody_id_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = NEW.user_id AND host_slug = NEW.old_kody_id) OR package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_kody_id_redirects_update
AFTER UPDATE ON package_kody_id_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = OLD.user_id AND host_slug = OLD.old_kody_id) OR package_id = OLD.package_id)) OR (((host_org_id = NEW.user_id AND host_slug = NEW.old_kody_id) OR package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_kody_id_redirects_delete
AFTER DELETE ON package_kody_id_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = OLD.user_id AND host_slug = OLD.old_kody_id) OR package_id = OLD.package_id)));
END;

CREATE TRIGGER package_app_admission_package_owner_redirects_insert
AFTER INSERT ON package_owner_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = NEW.old_owner_id AND host_slug = NEW.old_slug) OR package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_owner_redirects_update
AFTER UPDATE ON package_owner_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = OLD.old_owner_id AND host_slug = OLD.old_slug) OR package_id = OLD.package_id)) OR (((host_org_id = NEW.old_owner_id AND host_slug = NEW.old_slug) OR package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_owner_redirects_delete
AFTER DELETE ON package_owner_redirects
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND ((((host_org_id = OLD.old_owner_id AND host_slug = OLD.old_slug) OR package_id = OLD.package_id)));
END;

CREATE TRIGGER package_app_admission_package_capability_approvals_insert
AFTER INSERT ON package_capability_approvals
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_capability_approvals_update
AFTER UPDATE ON package_capability_approvals
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((package_id = OLD.package_id)) OR ((package_id = NEW.package_id)));
END;

CREATE TRIGGER package_app_admission_package_capability_approvals_delete
AFTER DELETE ON package_capability_approvals
BEGIN
	UPDATE package_app_admission_cache_revision SET revision = revision + 1 WHERE id = 1;
	UPDATE package_app_admission_cache_keys
		SET invalidated = 1
		WHERE invalidated = 0 AND (((package_id = OLD.package_id)));
END;
