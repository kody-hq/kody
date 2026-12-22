-- The existing grants CHECK enumerates resource types. Keep its table, rows,
-- triggers and indexes intact during rollout. Chat is a separate partition of
-- the same grant model, sharing grant_permissions, access epochs and audits.
CREATE TABLE chat_grants (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	resource_type TEXT NOT NULL CHECK (resource_type = 'chat'),
	resource_id TEXT NOT NULL,
	subject_type TEXT NOT NULL,
	subject_id TEXT NOT NULL,
	preset TEXT CHECK (preset IN ('read', 'use', 'contribute', 'manage')),
	created_by_user_id TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	deleted_at TEXT,
	origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'created')),
	expires_at TEXT,
	allow_unmappable_credential_changes INTEGER NOT NULL DEFAULT 0
		CHECK (allow_unmappable_credential_changes = 0),
	CHECK (subject_type != 'org' OR subject_id = org_id)
);

CREATE INDEX chat_grants_subject ON chat_grants (subject_type, subject_id)
	WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX chat_grants_live_subject ON chat_grants (
	org_id, resource_type, resource_id, subject_type, subject_id
) WHERE deleted_at IS NULL;
CREATE INDEX chat_grants_org ON chat_grants (org_id);

-- Polymorphic reads use one query. Keep predicates and indexes available to
-- SQLite on both sides. Each table has its own rowid space. Writers route by
-- resource_type, never by a caller-provided table name or an unqualified rowid.
CREATE VIEW all_grants AS
SELECT rowid AS rowid, id, org_id, resource_type, resource_id, subject_type,
	subject_id, preset, created_by_user_id, created_at, updated_at, deleted_at,
	origin, expires_at, allow_unmappable_credential_changes, backfill_source
FROM grants WHERE resource_type <> 'chat'
UNION ALL
SELECT rowid AS rowid, id, org_id, resource_type, resource_id, subject_type,
	subject_id, preset, created_by_user_id, created_at, updated_at, deleted_at,
	origin, expires_at, allow_unmappable_credential_changes, NULL AS backfill_source
FROM chat_grants;
