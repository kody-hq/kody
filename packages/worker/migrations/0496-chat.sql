-- The existing grants CHECK enumerates resource types. Keep its table, rows,
-- triggers and indexes intact during rollout. Chat is a separate partition of
-- the same grant model, sharing grant_permissions, access epochs and audits.
CREATE TABLE IF NOT EXISTS chat_grants (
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

CREATE INDEX IF NOT EXISTS chat_grants_subject ON chat_grants (subject_type, subject_id)
	WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS chat_grants_live_subject ON chat_grants (
	org_id, resource_type, resource_id, subject_type, subject_id
) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_grants_org ON chat_grants (org_id);

-- Polymorphic reads use one query. Keep predicates and indexes available to
-- SQLite on both sides. Each table has its own rowid space. Writers route by
-- resource_type, never by a caller-provided table name or an unqualified rowid.
CREATE VIEW IF NOT EXISTS all_grants AS
SELECT rowid AS rowid, id, org_id, resource_type, resource_id, subject_type,
	subject_id, preset, created_by_user_id, created_at, updated_at, deleted_at,
	origin, expires_at, allow_unmappable_credential_changes, backfill_source
FROM grants WHERE resource_type <> 'chat'
UNION ALL
SELECT rowid AS rowid, id, org_id, resource_type, resource_id, subject_type,
	subject_id, preset, created_by_user_id, created_at, updated_at, deleted_at,
	origin, expires_at, allow_unmappable_credential_changes, NULL AS backfill_source
FROM chat_grants;

-- Org directory only. Per-message writes stay in the room's SQLite DO.
-- A direct conversation can never grow a third party through a broader grant.
-- A PR preview may already have the directory under its former prefix.
CREATE TABLE IF NOT EXISTS chat_rooms (
	org_id TEXT NOT NULL,
	id TEXT NOT NULL,
	name TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('room', 'direct')),
	created_by TEXT NOT NULL,
	direct_user_id TEXT,
	created_at TEXT NOT NULL,
	deleted_at TEXT,
	PRIMARY KEY (org_id, id),
	CHECK (kind = 'direct' OR direct_user_id IS NULL)
);
CREATE INDEX IF NOT EXISTS chat_rooms_directory ON chat_rooms(org_id, created_at DESC, id)
	WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_rooms_creator ON chat_rooms(created_by, org_id);
CREATE INDEX IF NOT EXISTS chat_rooms_recipient ON chat_rooms(direct_user_id, org_id)
	WHERE direct_user_id IS NOT NULL;

-- Both orders of a pair claim one live DM. Anonymizing two former partners
-- to the same marker during account deletion must never merge their histories.
CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_direct_pair ON chat_rooms(
	org_id, min(created_by, direct_user_id), max(created_by, direct_user_id)
) WHERE kind = 'direct' AND deleted_at IS NULL
	AND created_by <> 'deleted-user' AND direct_user_id <> 'deleted-user';
