ALTER TABLE mcp_event_subscriptions ADD COLUMN oauth_grant_id TEXT;

CREATE INDEX idx_mcp_event_subscriptions_oauth_grant
ON mcp_event_subscriptions(user_id, oauth_client_id, oauth_grant_id)
WHERE oauth_grant_id IS NOT NULL;
