-- Widen the grants resource_type CHECK to include chat rooms. Recreate
-- grants under its original name so the package and credential triggers
-- from 0430 and 0433 keep their references throughout the migration.
-- Rollback: older Workers can keep using the wider table. Fix forward.
CREATE TABLE _mig0487_grants AS SELECT rowid AS old_rowid, * FROM grants;
DROP TABLE grants;

CREATE TABLE grants (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	resource_type TEXT NOT NULL CHECK (
		resource_type IN (
			'package',
			'chat',
			'file',
			'app',
			'job',
			'credential',
			'memory',
			'email',
			'org',
			'execution_context',
			'machine_capability'
		)
	),
	resource_id TEXT NOT NULL,
	subject_type TEXT NOT NULL,
	subject_id TEXT NOT NULL,
	preset TEXT CHECK (preset IN ('read', 'use', 'contribute', 'manage')),
	created_by_user_id TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT,
	origin TEXT NOT NULL DEFAULT 'manual'
		CHECK (origin IN ('manual', 'created')),
	expires_at TEXT,
	allow_unmappable_credential_changes INTEGER NOT NULL DEFAULT 0,
	backfill_source TEXT,
	CHECK (subject_type != 'org' OR subject_id = org_id)
);

INSERT INTO grants (
	rowid, id, org_id, resource_type, resource_id, subject_type, subject_id,
	preset, created_by_user_id, created_at, updated_at, deleted_at, origin,
	expires_at, allow_unmappable_credential_changes, backfill_source
)
SELECT * FROM _mig0487_grants;

CREATE TABLE __migration_assertions (message TEXT NOT NULL CHECK (0));
INSERT INTO __migration_assertions (message)
SELECT 'Grant rows changed while applying 0487.'
WHERE EXISTS (SELECT * FROM _mig0487_grants EXCEPT SELECT rowid, * FROM grants)
	OR EXISTS (SELECT rowid, * FROM grants EXCEPT SELECT * FROM _mig0487_grants);
DROP TABLE __migration_assertions;
DROP TABLE _mig0487_grants;

CREATE INDEX grants_subject ON grants (subject_type, subject_id)
	WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX grants_live_subject ON grants (
	org_id, resource_type, resource_id, subject_type, subject_id
) WHERE deleted_at IS NULL AND backfill_source IS NULL;

CREATE UNIQUE INDEX grants_live_backfill ON grants (
	org_id, resource_type, resource_id, subject_type, subject_id, backfill_source
) WHERE deleted_at IS NULL AND backfill_source IS NOT NULL;

CREATE INDEX grants_package_mirror ON grants (resource_id)
	WHERE deleted_at IS NULL AND backfill_source = 'allowed_packages';

CREATE INDEX grants_live_resource ON grants (org_id, resource_type, resource_id)
	WHERE deleted_at IS NULL;
