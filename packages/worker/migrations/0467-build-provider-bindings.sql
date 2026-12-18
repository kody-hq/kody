-- Empty target selects the org default. Each app override pins its own revision.
CREATE TABLE build_provider_bindings (
 org_id TEXT NOT NULL,
 target_package_id TEXT NOT NULL,
 provider_id TEXT NOT NULL,
 provider_package_id TEXT NOT NULL,
 provider_commit TEXT NOT NULL,
 approved_by_user_id TEXT NOT NULL,
 approved_at TEXT NOT NULL,
 approval_id TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
 priority INTEGER NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 7),
 PRIMARY KEY (org_id, target_package_id, priority),
 UNIQUE (org_id, target_package_id, provider_package_id)
);

-- Set by dispatch only after the provider acknowledges and seals a build.
ALTER TABLE publish_builds ADD COLUMN provider_release_id TEXT;
