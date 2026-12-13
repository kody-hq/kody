CREATE TABLE credential_attribution_callers (
	day TEXT NOT NULL,
	owner_id TEXT NOT NULL,
	credential_id TEXT NOT NULL,
	kind TEXT NOT NULL,
	surface TEXT NOT NULL,
	pattern TEXT NOT NULL,
	run_package_id TEXT NOT NULL,
	bound_package_id TEXT NOT NULL,
	changed_intrinsics TEXT NOT NULL,
	reported_caller_module TEXT NOT NULL,
	reported_caller_revision TEXT NOT NULL,
	reported_caller_declared_key_match INTEGER NOT NULL CHECK (reported_caller_declared_key_match IN (-1, 0, 1)),
	first_seen_at TEXT NOT NULL,
	last_seen_at TEXT NOT NULL,
	observations INTEGER NOT NULL CHECK (observations >= 0),
	PRIMARY KEY (
		day, owner_id, credential_id, kind, surface, pattern, run_package_id,
		bound_package_id, changed_intrinsics, reported_caller_module,
		reported_caller_revision, reported_caller_declared_key_match
	),
	FOREIGN KEY (
		day, owner_id, credential_id, kind, surface, pattern, run_package_id,
		bound_package_id, changed_intrinsics
	) REFERENCES credential_attribution_log (
		day, owner_id, credential_id, kind, surface, pattern, run_package_id,
		bound_package_id, changed_intrinsics
	) ON DELETE CASCADE
);
