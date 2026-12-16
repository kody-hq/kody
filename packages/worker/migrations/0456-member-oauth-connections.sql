ALTER TABLE user_integrations ADD COLUMN member_connection INTEGER NOT NULL DEFAULT 0
	CHECK (member_connection IN (0, 1));

CREATE UNIQUE INDEX user_integrations_member_app
ON user_integrations (user_id, app_slug, connected_by_user_id)
WHERE member_connection = 1 AND deleted_at IS NULL;
