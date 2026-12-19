ALTER TABLE orgs ADD COLUMN require_dedicated_connection INTEGER NOT NULL DEFAULT 0 CHECK (require_dedicated_connection IN (0, 1));

ALTER TABLE oauth_device_authorizations ADD COLUMN org_access_json TEXT;

CREATE TABLE oauth_org_access_lifecycle (
	version INTEGER PRIMARY KEY AUTOINCREMENT,
	person_id TEXT NOT NULL,
	org_id TEXT NOT NULL,
	at TEXT NOT NULL,
	replacement_org_id TEXT,
	UNIQUE (person_id, org_id, at)
);

CREATE INDEX oauth_org_access_lifecycle_person_version
	ON oauth_org_access_lifecycle (person_id, version);
