-- Empty target selects the org default. Each app override pins its own revision.
CREATE TABLE build_provider_bindings (
 org_id TEXT NOT NULL,
 target_package_id TEXT NOT NULL,
 provider_id TEXT NOT NULL,
 provider_package_id TEXT NOT NULL,
 provider_commit TEXT NOT NULL,
 approved_by_user_id TEXT NOT NULL,
 approved_at TEXT NOT NULL,
 PRIMARY KEY (org_id, target_package_id)
);
