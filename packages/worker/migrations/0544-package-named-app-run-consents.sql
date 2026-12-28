-- "Run as me" consent is per app of a package. The `default` app of a package
-- (every app that existed before named apps) keeps its row in
-- `package_app_run_consents`; a named app from `kody.app` gets a row here.
CREATE TABLE package_named_app_run_consents (
	person_id TEXT NOT NULL,
	package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	app_id TEXT NOT NULL,
	approved_at TEXT NOT NULL,
	PRIMARY KEY (person_id, package_id, app_id)
);

CREATE INDEX package_named_app_run_consents_package_idx
	ON package_named_app_run_consents (package_id);
