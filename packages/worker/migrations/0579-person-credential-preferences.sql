-- Retain stale ids so deletion never silently selects a different account.
CREATE TABLE credential_provider_defaults (
 org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
 person_id TEXT NOT NULL,
 provider TEXT NOT NULL,
 credential_id TEXT NOT NULL,
 PRIMARY KEY (org_id, person_id, provider)
);

CREATE TABLE package_credential_picks (
 org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
 person_id TEXT NOT NULL,
 package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
 need_key TEXT NOT NULL,
 provider TEXT NOT NULL,
 credential_id TEXT NOT NULL,
 PRIMARY KEY (org_id, person_id, package_id, need_key, provider)
);
CREATE INDEX package_credential_picks_package ON package_credential_picks(package_id);

CREATE TRIGGER credential_preferences_person_purge
AFTER DELETE ON users
BEGIN
 DELETE FROM credential_provider_defaults WHERE person_id = OLD.stable_user_id;
 DELETE FROM package_credential_picks WHERE person_id = OLD.stable_user_id;
END;

CREATE TRIGGER package_credential_picks_owner_change
AFTER UPDATE OF user_id ON saved_packages
WHEN NEW.user_id <> OLD.user_id
BEGIN
 DELETE FROM package_credential_picks WHERE package_id = OLD.id;
END;
