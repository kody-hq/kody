-- Snapshot the rollout boundary, including soft-deleted apps that could return.
CREATE TABLE package_app_guide (
  package_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  grandfathered INTEGER NOT NULL DEFAULT 0,
  prompted_at TEXT,
  confirmed_at TEXT,
  PRIMARY KEY (package_id, app_id)
);

INSERT INTO package_app_guide(package_id, app_id, grandfathered)
SELECT id, 'default', 1 FROM saved_packages WHERE has_app = 1
UNION
SELECT p.id, app.value, 1 FROM saved_packages p, json_each(p.app_ids_json) app;

-- A positive creation event, never a missing acknowledgment, makes an app eligible.
CREATE TRIGGER app_guide_insert AFTER INSERT ON saved_packages
WHEN NEW.has_app = 1
BEGIN
  INSERT INTO package_app_guide(package_id, app_id) VALUES(NEW.id, 'default')
  ON CONFLICT DO NOTHING;
  INSERT INTO package_app_guide(package_id, app_id)
  SELECT NEW.id, value FROM json_each(NEW.app_ids_json) WHERE value IS NOT NULL
  ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER app_guide_first_app AFTER UPDATE OF has_app ON saved_packages
WHEN OLD.has_app = 0 AND NEW.has_app = 1
BEGIN
  INSERT INTO package_app_guide(package_id, app_id) VALUES(NEW.id, 'default')
  ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER app_guide_named AFTER UPDATE OF app_ids_json ON saved_packages
WHEN NEW.app_ids_json IS NOT NULL AND NEW.app_ids_json IS NOT OLD.app_ids_json
BEGIN
  INSERT INTO package_app_guide(package_id, app_id)
  SELECT NEW.id, value FROM json_each(NEW.app_ids_json)
  WHERE value NOT IN (SELECT value FROM json_each(OLD.app_ids_json))
  ON CONFLICT DO NOTHING;
END;

-- Unpublished forks have an entity source before they have a saved package.
CREATE TRIGGER app_guide_delete_package AFTER DELETE ON saved_packages
BEGIN
  DELETE FROM package_app_guide WHERE package_id = OLD.id;
END;

CREATE TRIGGER app_guide_delete_source AFTER DELETE ON entity_sources
WHEN OLD.entity_kind = 'package'
BEGIN
  DELETE FROM package_app_guide WHERE package_id = OLD.entity_id;
END;
