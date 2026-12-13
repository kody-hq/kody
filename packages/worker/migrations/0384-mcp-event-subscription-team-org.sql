ALTER TABLE mcp_event_subscriptions ADD COLUMN team_org_id TEXT;

CREATE INDEX idx_mcp_event_subscriptions_team_org_event
ON mcp_event_subscriptions(team_org_id, event_name, id)
WHERE team_org_id IS NOT NULL;
