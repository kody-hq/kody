-- Org directory only. Per-message writes stay in the room's SQLite DO.
-- A direct conversation can never grow a third party through a broader grant.
CREATE TABLE chat_rooms (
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
CREATE INDEX chat_rooms_directory ON chat_rooms(org_id, created_at DESC, id)
	WHERE deleted_at IS NULL;
CREATE INDEX chat_rooms_creator ON chat_rooms(created_by, org_id);
CREATE INDEX chat_rooms_recipient ON chat_rooms(direct_user_id, org_id)
	WHERE direct_user_id IS NOT NULL;
