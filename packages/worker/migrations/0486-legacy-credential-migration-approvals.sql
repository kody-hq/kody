CREATE TABLE legacy_credential_migration_approvals (
	org_id TEXT NOT NULL,
	package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	source_id TEXT NOT NULL REFERENCES entity_sources(id) ON DELETE CASCADE,
	commit_sha TEXT NOT NULL,
	need_key TEXT NOT NULL,
	baseline_commit_sha TEXT NOT NULL,
	approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1)),
	PRIMARY KEY (package_id, org_id, source_id, commit_sha, need_key)
) WITHOUT ROWID;
