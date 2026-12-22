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
