-- "Run as me" consent is per app of a package. `app_id` is '' for the
-- package's `default` app (every app that existed before named apps), else
-- the app id from `kody.app`.
CREATE TABLE package_app_run_consents_next (
	person_id TEXT NOT NULL,
	package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	app_id TEXT NOT NULL DEFAULT '',
	approved_at TEXT NOT NULL,
	PRIMARY KEY (person_id, package_id, app_id)
);

INSERT INTO package_app_run_consents_next (person_id, package_id, app_id, approved_at)
SELECT person_id, package_id, '', approved_at FROM package_app_run_consents;

DROP TABLE package_app_run_consents;

ALTER TABLE package_app_run_consents_next RENAME TO package_app_run_consents;

CREATE INDEX package_app_run_consents_package_idx
	ON package_app_run_consents (package_id);
