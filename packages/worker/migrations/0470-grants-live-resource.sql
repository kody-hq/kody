-- The two uniqueness indexes only cover one source of grants each.
CREATE INDEX grants_live_resource ON grants (org_id, resource_type, resource_id)
    WHERE deleted_at IS NULL;
