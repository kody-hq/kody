-- A package can be a grant subject, so "this package may use this credential"
-- can be a grant row like every other Use (Kent, 2026-12-13). The package-list
-- columns and `secret_provider_grants` still decide package access today;
-- nothing writes or reads a package-subject grant yet.
--
-- SQLite cannot alter a CHECK, so this rebuilds the table the way 0276 did, and
-- stops enumerating `subject_type` in the schema so a later subject needs no
-- rebuild; the Worker validates the type on every write. Ids, rows and columns
-- are unchanged and grant_permissions is untouched. No access_epoch bump: no
-- grant row changes.
--
-- One-way: an older Worker keeps working against the wider table, but a
-- rollback cannot narrow it again. Fix forward.
CREATE TABLE __migration_assertions (message TEXT NOT NULL CHECK (0));

-- The package delete cascade names `grants`; drop it across the rebuild.
DROP TRIGGER package_grants_revoke_on_saved_package_delete;

CREATE TABLE grants_next (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	resource_type TEXT NOT NULL CHECK (
		resource_type IN (
			'package',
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

INSERT INTO grants_next (
	id, org_id, resource_type, resource_id, subject_type, subject_id,
	preset, created_by_user_id, created_at, updated_at, deleted_at, origin,
	expires_at, allow_unmappable_credential_changes, backfill_source
)
SELECT id, org_id, resource_type, resource_id, subject_type, subject_id,
	preset, created_by_user_id, created_at, updated_at, deleted_at, origin,
	expires_at, allow_unmappable_credential_changes, backfill_source
FROM grants;

INSERT INTO __migration_assertions (message)
SELECT 'grants_next does not match grants; aborting 0423.'
WHERE EXISTS (
	SELECT id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, deleted_at, origin,
		expires_at, allow_unmappable_credential_changes, backfill_source
	FROM grants
	EXCEPT
	SELECT id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, deleted_at, origin,
		expires_at, allow_unmappable_credential_changes, backfill_source
	FROM grants_next
) OR EXISTS (
	SELECT id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, deleted_at, origin,
		expires_at, allow_unmappable_credential_changes, backfill_source
	FROM grants_next
	EXCEPT
	SELECT id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, deleted_at, origin,
		expires_at, allow_unmappable_credential_changes, backfill_source
	FROM grants
);

DROP TABLE grants;
ALTER TABLE grants_next RENAME TO grants;

CREATE INDEX grants_subject ON grants (subject_type, subject_id)
	WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX grants_live_subject ON grants (
	org_id, resource_type, resource_id, subject_type, subject_id
) WHERE deleted_at IS NULL AND backfill_source IS NULL;

CREATE UNIQUE INDEX grants_live_backfill ON grants (
	org_id, resource_type, resource_id, subject_type, subject_id, backfill_source
) WHERE deleted_at IS NULL AND backfill_source IS NOT NULL;

-- The 0394 cascade, plus the grants a deleted package holds as a subject.
CREATE TRIGGER package_grants_revoke_on_saved_package_delete
AFTER DELETE ON saved_packages
BEGIN
	UPDATE orgs
	SET access_epoch = access_epoch + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE id = OLD.user_id
		AND deleted_at IS NULL
		AND EXISTS (
			SELECT 1 FROM grants
			WHERE org_id = OLD.user_id
				AND resource_type IN ('package', 'app')
				AND resource_id = OLD.id
				AND deleted_at IS NULL
		);
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE org_id = OLD.user_id
		AND resource_type IN ('package', 'app')
		AND resource_id = OLD.id
		AND deleted_at IS NULL;
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE subject_type = 'package'
		AND subject_id = OLD.id
		AND deleted_at IS NULL;
	UPDATE invites
	SET status = 'revoked'
	WHERE org_id = OLD.user_id
		AND kind = 'grant'
		AND resource_type IN ('package', 'app')
		AND resource_id = OLD.id
		AND status = 'pending';
END;

DROP TABLE __migration_assertions;
