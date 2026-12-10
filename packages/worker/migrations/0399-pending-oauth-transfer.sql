ALTER TABLE user_integrations ADD COLUMN oauth_grant_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_integrations ADD COLUMN pending_source_org_id TEXT;
ALTER TABLE user_integrations ADD COLUMN pending_source_id TEXT;
ALTER TABLE user_integrations ADD COLUMN pending_source_grant_version INTEGER;
ALTER TABLE user_integrations ADD COLUMN pending_source_access_revision TEXT;

CREATE UNIQUE INDEX user_integrations_pending_source
ON user_integrations(pending_source_id)
WHERE pending_source_id IS NOT NULL AND deleted_at IS NULL;
