CREATE INDEX idx_jobs_permission_inventory
ON jobs (user_id, id)
WHERE deleted_at IS NULL AND deleting_at IS NULL;
