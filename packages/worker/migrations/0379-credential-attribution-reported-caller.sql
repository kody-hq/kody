ALTER TABLE credential_attribution_log RENAME TO credential_attribution_log_previous;

CREATE TABLE credential_attribution_log (
	day TEXT NOT NULL,
	owner_id TEXT NOT NULL,
	credential_id TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('ad_hoc', 'run_package_unbound', 'listed_package_unbound', 'intrinsics_changed')),
	surface TEXT NOT NULL CHECK (surface IN ('hosted', 'app')),
	pattern TEXT NOT NULL CHECK (pattern IN ('shared_fetch', 'shared_capability', 'bound_fetch')),
	run_package_id TEXT NOT NULL DEFAULT '',
	bound_package_id TEXT NOT NULL DEFAULT '',
	changed_intrinsics TEXT NOT NULL DEFAULT '',
	credential_name TEXT NOT NULL,
	first_seen_at TEXT NOT NULL,
	last_seen_at TEXT NOT NULL,
	observations INTEGER NOT NULL DEFAULT 0 CHECK (observations >= 0),
	reported_caller_module TEXT,
	reported_caller_revision TEXT,
	reported_caller_declared_key_match INTEGER CHECK (reported_caller_declared_key_match IN (0, 1))
);

INSERT INTO credential_attribution_log (
	day, owner_id, credential_id, kind, surface, pattern, run_package_id,
	bound_package_id, changed_intrinsics, credential_name, first_seen_at,
	last_seen_at, observations
)
SELECT day, owner_id, credential_id, kind, surface, pattern, run_package_id,
	bound_package_id, changed_intrinsics, credential_name, first_seen_at,
	last_seen_at, observations
FROM credential_attribution_log_previous;

DROP TABLE credential_attribution_log_previous;

CREATE INDEX credential_attribution_log_owner_idx
	ON credential_attribution_log (owner_id, day);

CREATE UNIQUE INDEX credential_attribution_log_group_idx ON credential_attribution_log (
	day, owner_id, credential_id, kind, surface, pattern, run_package_id, bound_package_id, changed_intrinsics,
	coalesce(reported_caller_module, ''), coalesce(reported_caller_revision, ''), coalesce(reported_caller_declared_key_match, -1)
);
