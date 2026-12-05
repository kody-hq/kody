ALTER TABLE user_oauth_apps ADD COLUMN id TEXT;

UPDATE user_oauth_apps SET id = lower(hex(randomblob(16))) WHERE id IS NULL;
CREATE UNIQUE INDEX user_oauth_apps_id ON user_oauth_apps (id);

CREATE TRIGGER user_oauth_apps_assign_id
AFTER INSERT ON user_oauth_apps
WHEN NEW.id IS NULL
BEGIN
	UPDATE user_oauth_apps SET id = lower(hex(randomblob(16)))
	WHERE rowid = NEW.rowid;
END;
