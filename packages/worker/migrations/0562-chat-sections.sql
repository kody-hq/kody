-- Sections belong to a workspace. Direct conversations never join a section.
CREATE TABLE chat_sections (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  defaults_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(defaults_json)),
  invite_preset TEXT NOT NULL DEFAULT 'contribute' CHECK (invite_preset IN ('read','use','contribute')),
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, name COLLATE NOCASE)
);

ALTER TABLE chat_rooms ADD COLUMN section_id TEXT CHECK (section_id IS NULL OR kind = 'room');
ALTER TABLE chat_rooms ADD COLUMN inherit_permissions INTEGER NOT NULL DEFAULT 0
  CHECK (inherit_permissions IN (0,1) AND (inherit_permissions = 0 OR section_id IS NOT NULL));
ALTER TABLE chat_rooms ADD COLUMN topic TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_rooms ADD COLUMN settings_revision INTEGER NOT NULL DEFAULT 0;

CREATE INDEX chat_rooms_section ON chat_rooms(org_id, section_id)
  WHERE section_id IS NOT NULL AND deleted_at IS NULL;

-- A change to the set of affected rooms invalidates an open permissions
-- editor, just like a change to the rules. Never widen access to history
-- that was added after the admin reviewed the section.
CREATE TRIGGER chat_section_room_added
AFTER INSERT ON chat_rooms WHEN NEW.section_id IS NOT NULL
BEGIN
  UPDATE chat_sections SET revision = revision + 1
  WHERE org_id = NEW.org_id AND id = NEW.section_id;
END;

CREATE TRIGGER chat_section_room_changed
AFTER UPDATE OF section_id, inherit_permissions ON chat_rooms
WHEN OLD.section_id IS NOT NEW.section_id OR OLD.inherit_permissions <> NEW.inherit_permissions
BEGIN
  UPDATE chat_sections SET revision = revision + 1
  WHERE org_id = NEW.org_id AND id IN (OLD.section_id, NEW.section_id);
END;

-- A stale delete matches no section, so it cannot detach any rooms.
CREATE TRIGGER chat_section_removed
AFTER DELETE ON chat_sections
BEGIN
  UPDATE chat_rooms
  SET section_id = NULL, inherit_permissions = 0, settings_revision = settings_revision + 1
  WHERE org_id = OLD.org_id AND section_id = OLD.id AND deleted_at IS NULL;
END;
