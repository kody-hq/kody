CREATE INDEX idx_org_audit_permission_inventory
ON org_audit_events (org_id, resource_type, resource_id, action, created_at, id)
WHERE result = 'success' AND actor_user_id IS NOT NULL;
